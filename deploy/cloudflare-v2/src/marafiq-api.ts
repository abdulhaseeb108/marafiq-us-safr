/**
 * The Marafiq API container, driven through the documented Durable Object container API
 * (`ctx.container`), not the legacy `Container` class of @cloudflare/containers.
 *
 * Doc pages this follows (README lists what is still unverified):
 *   https://developers.cloudflare.com/containers/get-started/
 *   https://developers.cloudflare.com/containers/api/durable-object-container/
 *
 * One fixed object name (src/index.ts) means one container, which matters because the API
 * keeps its public rate-limit counters in memory (docs/DEPLOY.md).
 */
import { DurableObject } from 'cloudflare:workers';
import { classifyDrift, probeCompatibility } from './drift';
import { containerEnv, fingerprint, forwardTimeouts, missingSecrets, type Env } from './env';
import { ForwardTimeoutError, gatewayTimeout, timeoutFor, withHeaderTimeout } from './forward';
import {
  DESTROY_ATTEMPTS,
  DESTROY_GAP_MS,
  GRACE_MS,
  SIGTERM,
  mayServeOld,
  retryAfterFor,
  scheduleFor,
  stuckDelayMs,
  withEnded,
  type RestartRecord,
  type RestartReason,
} from './restart';

/** The API's port (PORT in the Dockerfile). */
const PORT = 4000;
/** Open to callers without the origin secret (apps/api origin lock), so safe to poll. */
const HEALTH_PATH = '/api/v1/health';
const POLL_INTERVAL_MS = 200;
/** start() returns before the container is ready; wait this long for the API to answer. */
const READY_TIMEOUT_MS = 30_000;
/** The documented maximum for setInactivityTimeout (6 hours). */
const INACTIVITY_TIMEOUT_MS = 6 * 60 * 60 * 1000;
/** Retry-After for "still starting" answers. A cooldown answers with its real remaining time. */
const DEFAULT_RETRY_AFTER_SECONDS = 5;

/**
 * Restart throttle. A container that EXITS within STABLE_UPTIME_MS of starting is not started
 * again for a growing wait: COOLDOWN_BASE_MS, doubled for each further failure in a row, up
 * to COOLDOWN_MAX_MS. The decision is based on elapsed time only, never on how monitor()
 * settles (resolved or rejected, exit code or not). Without it, a deploy that cannot reach
 * Atlas would start a fresh container, and download the ClamAV signatures again, on every
 * request. The failure count is cleared when
 *   - the start-up settings change (secrets, variables or image: see `fingerprint`), so a
 *     fix is tried at once, or
 *   - a container has stayed up for STABLE_UPTIME_MS, or exits only after that long.
 */
const STABLE_UPTIME_MS = 5 * 60 * 1000;
const COOLDOWN_BASE_MS = 30_000;
const COOLDOWN_MAX_MS = 15 * 60 * 1000;

/** A request may nudge a pending restart forward at most this often. */
const RESUME_MIN_GAP_MS = 5_000;
/** A restart that is stuck is logged once, then at most this often. */
const STUCK_LOG_GAP_MS = 10 * 60_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const errorName = (error: unknown) => (error instanceof Error ? error.name : 'unknown');

/** What visitors see while the container is not ready. No detail: names go to the logs only. */
export function unavailable(retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS): Response {
  return new Response(
    JSON.stringify({ error: { code: 'unavailable', message: 'Service unavailable' } }),
    {
      status: 503,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))),
      },
    },
  );
}

type Readiness = { ready: true } | { ready: false; retryAfterSeconds: number };
const READY: Readiness = { ready: true };
const notReady = (retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS): Readiness => ({
  ready: false,
  retryAfterSeconds,
});

export class MarafiqApi extends DurableObject<Env> {
  private starting: Promise<Readiness> | undefined;
  /** The monitor now attached, and the start it belongs to (undefined: not known yet). */
  private observing: { startedAt: number | undefined } | undefined;
  private ready = false;
  /** When this container was started; loaded from storage after a Durable Object restart. */
  private startedAt: number | undefined;
  /** True once the failure count has been cleared for this container's uptime. */
  private stableChecked = false;
  /** When the cooldown already logged ends, so one cooldown is logged once, not per request. */
  private loggedCooldownEnd = 0;
  /** Exit bookkeeping runs one at a time, so "already recorded?" and "record it" cannot interleave. */
  private recording: Promise<unknown> = Promise.resolve();
  /** Settings drift is checked once per object and again after each start. */
  private driftChecked = false;
  /** One restart step and one restart beginning at a time. */
  private resuming: Promise<boolean> | undefined;
  private beginning: Promise<RestartRecord | undefined> | undefined;
  private lastResumeAt = 0;
  private loggedStuckAt = 0;
  private loggedAlarmFailureAt = 0;
  /**
   * Start initiation and restart reservation run one at a time through this chain, so a start
   * and a restart can never interleave: whichever enters first finishes its whole critical
   * section (checks AND writes, up to and including `container.start()` or the record `put`)
   * before the other looks at anything. In memory is enough: one Durable Object instance runs
   * at a time, and a new instance has no half-finished section of an older one.
   */
  private gate: Promise<unknown> = Promise.resolve();
  /** Restart steps and the image-drift demotion of a stuck record, one at a time. */
  private restartChain: Promise<unknown> = Promise.resolve();

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.gate.then(work, work);
    this.gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private restartExclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.restartChain.then(work, work);
    this.restartChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A Durable Object restart does not stop a running container: pick it up again.
    if (ctx.container?.running) this.observeExit();
  }

  async fetch(request: Request): Promise<Response> {
    const missing = missingSecrets(this.env);
    if (missing.length > 0) {
      console.error(`missing required secrets: ${missing.join(', ')}`);
      return unavailable();
    }
    try {
      // A controlled restart in progress comes first: while its record exists nothing here
      // starts a container, and every request is answered 503 unless the old container may
      // be served (a stuck restart, environment-only drift, probe says compatible).
      let held = await this.restartRecord();
      if (held) {
        // A record without an alarm (setAlarm failed, or the alarm was lost) is re-armed here:
        // requests are the recovery path of last resort.
        await this.ensureAlarm(held);
        if (!(await this.mayServe(held))) {
          if (Date.now() - this.lastResumeAt >= RESUME_MIN_GAP_MS) {
            this.lastResumeAt = Date.now();
            await this.resumeRestart();
            held = await this.restartRecord();
          }
          if (held && !(await this.mayServe(held))) {
            return unavailable(retryAfterFor(held, Date.now()));
          }
        }
      }
      if (!held) {
        const readiness = await this.ensureReady();
        if (!readiness.ready) return unavailable(readiness.retryAfterSeconds);
        const driftRetry = await this.handleDrift();
        if (driftRetry !== undefined) return unavailable(driftRetry);
        this.ctx.waitUntil(this.clearFailuresWhenStable());
      }
      const limit = timeoutFor(request, forwardTimeouts(this.env));
      const url = new URL(request.url);
      url.protocol = 'http:';
      url.host = 'container';
      const forwarded = new Request(url, request);
      forwarded.headers.delete('host');
      const port = this.container().getTcpPort(PORT);
      try {
        return await withHeaderTimeout((signal) => port.fetch(forwarded, { signal }), limit);
      } catch (error) {
        if (!(error instanceof ForwardTimeoutError)) throw error;
        // Slow, not necessarily dead: `ready` is left alone (a health check decides that).
        console.error('request to the container timed out');
        return gatewayTimeout();
      }
    } catch (error) {
      // The container stopped or failed between checks. The next request starts it again.
      this.ready = false;
      console.error(`request to the container failed: ${errorName(error)}`);
      return unavailable();
    }
  }

  /**
   * The alarm drives a pending restart and NOTHING else: it never starts a container (only a
   * request does, through ensureReady). A restart record is resumed before anything depends on
   * whether the container is running, because a restart that was interrupted may find it
   * stopped and still has to be confirmed and cleared.
   */
  async alarm(): Promise<void> {
    try {
      if (!(await this.restartRecord())) return;
      await this.resumeRestart();
      const left = await this.restartRecord();
      if (left && (await this.ctx.storage.getAlarm()) === null) {
        await this.ctx.storage.setAlarm(Math.max(left.nextRetryAt, Date.now() + 1_000));
      }
    } catch (error) {
      console.error(`restart step failed: ${errorName(error)}`);
      try {
        await this.ctx.storage.setAlarm(Date.now() + 60_000);
      } catch {
        // The next request resumes it instead.
      }
    }
  }

  /**
   * The old container may be served only for a stuck, environment-only restart whose probe said
   * compatible. Image drift overrides that at once, however old the classification is: the
   * image the container was started from is compared with the current one on every call, a
   * missing `startedImage` counts as a change, and the strict schedule is persisted.
   */
  private async mayServe(record: RestartRecord): Promise<boolean> {
    if (!mayServeOld(record) || this.ctx.container?.running !== true) return false;
    if (!(await this.imageDrifted())) return true;
    await this.restartExclusive(async () => {
      const current = await this.restartRecord();
      if (!current || current.imageChanged) return;
      console.log('drift: image');
      await this.saveRestart({
        ...current,
        imageChanged: true,
        class: 'image',
        schedule: 'strict',
        stuckRetries: 0, // a change of class starts the count again
        nextRetryAt: Math.min(current.nextRetryAt, Date.now() + stuckDelayMs('strict', 0)),
      });
    });
    return false;
  }

  /** True when the running container was not started from the image the Worker has now. */
  private async imageDrifted(): Promise<boolean> {
    const startedImage = await this.ctx.storage.get<string>('startedImage');
    return startedImage !== this.container().images.base;
  }

  private restartRecord(): Promise<RestartRecord | undefined> {
    return this.ctx.storage.get<RestartRecord>('restart');
  }

  /**
   * Writes the record, then arms the alarm for its next step. The record is what makes the
   * step safe, so a `put` failure stops the caller before any action. A `setAlarm` failure does
   * not: the record is durable, and requests re-arm the alarm (ensureAlarm).
   */
  private async saveRestart(record: RestartRecord): Promise<void> {
    await this.ctx.storage.put('restart', record);
    try {
      await this.ctx.storage.setAlarm(Math.max(record.nextRetryAt, Date.now() + 1));
    } catch (error) {
      this.logAlarmFailure(error);
    }
  }

  /** Arms the alarm again if a restart record exists and no alarm is set. */
  private async ensureAlarm(record: RestartRecord): Promise<void> {
    try {
      if ((await this.ctx.storage.getAlarm()) === null) {
        await this.ctx.storage.setAlarm(Math.max(record.nextRetryAt, Date.now() + 1_000));
      }
    } catch (error) {
      this.logAlarmFailure(error);
    }
  }

  private logAlarmFailure(error: unknown): void {
    const now = Date.now();
    if (this.loggedAlarmFailureAt !== 0 && now - this.loggedAlarmFailureAt < STUCK_LOG_GAP_MS) {
      return;
    }
    this.loggedAlarmFailureAt = now;
    console.error(`could not set the restart alarm: ${errorName(error)}`);
  }

  private async clearRestart(): Promise<void> {
    await this.ctx.storage.delete('restart');
    try {
      await this.ctx.storage.deleteAlarm();
    } catch (error) {
      // The record is gone; a stray alarm finds nothing to do.
      console.error(`could not delete the restart alarm: ${errorName(error)}`);
    }
    this.loggedStuckAt = 0;
  }

  /**
   * Compares what the running container was started with to what the Worker has now. Returns
   * the Retry-After to answer with when a restart began, otherwise undefined. Names the KIND
   * of drift in the log, never a value.
   */
  private async handleDrift(): Promise<number | undefined> {
    if (this.driftChecked) return undefined;
    const container = this.container();
    const current = await fingerprint({
      ...containerEnv(this.env),
      '#image': container.images.base,
    });
    const storage = this.ctx.storage;
    const [lifecycle, startedImage, stored, handled] = await Promise.all([
      storage.get<number>('startedAt'),
      storage.get<string>('startedImage'),
      storage.get<string>('settingsFingerprint'),
      storage.get<number>('driftHandledFor'),
    ]);
    if (lifecycle === undefined || handled === lifecycle) {
      this.driftChecked = true;
      return undefined;
    }
    const drift = classifyDrift({
      startedImage,
      currentImage: container.images.base,
      storedFingerprint: stored,
      currentFingerprint: current,
    });
    if (drift === 'none') {
      this.driftChecked = true;
      return undefined;
    }
    console.log(`drift: ${drift}`);
    const record = await this.beginRestart('settings', drift === 'image', lifecycle);
    this.driftChecked = true;
    return record ? retryAfterFor(record, Date.now()) : DEFAULT_RETRY_AFTER_SECONDS;
  }

  /**
   * Starts the controlled restart of the container whose start is `lifecycle`. The record is
   * written first; if the stored start is not `lifecycle` any more nothing is touched.
   */
  private beginRestart(
    reason: RestartReason,
    imageChanged: boolean,
    lifecycle: number,
  ): Promise<RestartRecord | undefined> {
    this.beginning ??= (async () => {
      // The reservation is one critical section shared with start initiation (`exclusive`):
      // it either finds the container's start already replaced (nothing to restart) or writes
      // the record before any start can look for it.
      const outcome = await this.exclusive(
        async (): Promise<{ existing?: RestartRecord; reserved: boolean }> => {
          if ((await this.ctx.storage.get<number>('startedAt')) !== lifecycle) {
            return { reserved: false };
          }
          const existing = await this.restartRecord();
          if (existing) return { existing, reserved: false };
          const now = Date.now();
          const record: RestartRecord = {
            lifecycle,
            reason,
            phase: 'signalling',
            since: now,
            destroyAttempts: 0,
            stuckRetries: 0,
            schedule: 'strict',
            nextRetryAt: now,
            class: imageChanged ? 'image' : reason === 'settings' ? 'unknown' : 'n/a',
            imageChanged,
          };
          await this.ctx.storage.put({
            restart: record,
            ...(reason === 'settings' ? { driftHandledFor: lifecycle } : {}),
          });
          return { reserved: true };
        },
      );
      if (!outcome.reserved) return outcome.existing;
      this.ready = false;
      await this.resumeRestart();
      return this.restartRecord();
    })().finally(() => {
      this.beginning = undefined;
    });
    return this.beginning;
  }

  /** One step of a pending restart. True when no record is left (the restart is complete). */
  private resumeRestart(): Promise<boolean> {
    this.resuming ??= this.restartExclusive(() => this.stepRestart()).finally(() => {
      this.resuming = undefined;
    });
    return this.resuming;
  }

  private async stepRestart(): Promise<boolean> {
    const container = this.container();
    const record = await this.restartRecord();
    if (!record) return true;
    const now = Date.now();

    // Another start has taken over: this record's container is not ours to signal. It is done
    // only if its end was recorded.
    if ((await this.ctx.storage.get<number>('startedAt')) !== record.lifecycle) {
      return this.confirmEnded(record, false);
    }

    if (!container.running) {
      // Stopped (by us, by itself, or while this object was evicted). Confirming is free of
      // side effects, so it is not held back by the grace period; a failed confirmation is.
      const waiting = record.phase === 'awaiting-confirm' || record.phase === 'stuck';
      if (waiting && now < record.nextRetryAt) return false;
      return this.confirmEnded(record, true);
    }

    if (record.phase === 'signalling') {
      // Written first: an eviction after this point never signals twice for free.
      await this.saveRestart({
        ...record,
        phase: 'destroying',
        signalledAt: now,
        nextRetryAt: now + GRACE_MS,
      });
      try {
        container.signal(SIGTERM);
      } catch (error) {
        console.error(`could not signal the container: ${errorName(error)}`);
      }
      return false;
    }
    if (now < record.nextRetryAt) return false; // grace period or back-off not over

    let next: RestartRecord;
    if (record.phase === 'destroying' && record.destroyAttempts < DESTROY_ATTEMPTS) {
      next = {
        ...record,
        destroyAttempts: record.destroyAttempts + 1,
        nextRetryAt: now + DESTROY_GAP_MS,
      };
    } else {
      const klass = await this.classify(record);
      // Once the image is seen to differ the restart stays an image restart for good.
      const imageChanged = record.imageChanged || klass === 'image';
      const schedule = scheduleFor({ reason: record.reason, imageChanged }, klass);
      const tries = record.phase === 'stuck' && klass === record.class ? record.stuckRetries : 0;
      next = {
        ...record,
        imageChanged,
        phase: 'stuck',
        class: klass,
        schedule,
        stuckRetries: tries + 1,
        nextRetryAt: now + stuckDelayMs(schedule, tries),
      };
      this.logStuck(next, now);
    }
    // The counters and the next time are stored BEFORE the attempt.
    await this.saveRestart(next);
    try {
      await container.destroy();
    } catch (error) {
      console.error(`could not stop the container: ${errorName(error)}`);
    }
    if (!container.running) return this.confirmEnded(next, true);
    return false;
  }

  /** What the old container can do with the Worker's current settings (see drift.ts). */
  private async classify(record: RestartRecord): Promise<RestartRecord['class']> {
    // The image check comes first and needs no probe: an image change is never compatible,
    // whatever an environment-only drift said earlier.
    if (record.imageChanged || (await this.imageDrifted())) return 'image';
    if (record.reason !== 'settings') return 'n/a';
    const verdict = await probeCompatibility(
      this.container().getTcpPort(PORT),
      this.env.ORIGIN_PROXY_SECRET,
    );
    console.log(`drift: ${verdict}`);
    return verdict;
  }

  /**
   * The old container is not running (or was superseded). The restart is complete only when
   * its end is on record: reconcile first (it logs and swallows its own errors, so "it did not
   * throw" proves nothing), then look for the lifecycle in `endedLifecycles`.
   */
  private async confirmEnded(record: RestartRecord, reconcile: boolean): Promise<boolean> {
    if (reconcile) await this.reconcileMissedExit();
    if (await this.endedOnRecord(record.lifecycle)) {
      await this.clearRestart();
      console.log('restart complete');
      return true;
    }
    const now = Date.now();
    const tries = record.phase === 'awaiting-confirm' ? record.stuckRetries : 0;
    const next: RestartRecord = {
      ...record,
      phase: 'awaiting-confirm',
      stuckRetries: tries + 1,
      nextRetryAt: now + stuckDelayMs('strict', tries),
    };
    this.logStuck(next, now);
    await this.saveRestart(next);
    return false;
  }

  /**
   * Is this lifecycle's end on record? The proof is `endedLifecycles`. A Worker version from
   * before that list existed (a rollback and roll-forward) wrote only `exitRecordedFor`, which
   * is the same proof: when it names exactly this lifecycle, the list is completed from it
   * (unique, last five) and persisted BEFORE this answers yes. Nothing else counts: no age, no
   * guess. A failed write is "not on record", so the restart is not cleared.
   */
  private endedOnRecord(lifecycle: number): Promise<boolean> {
    const run = async () => {
      const ended = (await this.ctx.storage.get<number[]>('endedLifecycles')) ?? [];
      if (ended.includes(lifecycle)) return true;
      if ((await this.ctx.storage.get<number>('exitRecordedFor')) !== lifecycle) return false;
      console.log('completing the list of ended starts from the recorded exit');
      await this.ctx.storage.put('endedLifecycles', withEnded(ended, lifecycle));
      return true;
    };
    // Serialised with recordEnd, which writes the same list.
    const next = this.recording.then(run, run);
    this.recording = next.catch(() => undefined);
    return next.catch((error: unknown) => {
      console.error(`could not complete the list of ended starts: ${errorName(error)}`);
      return false;
    });
  }

  private logStuck(record: RestartRecord, now: number): void {
    if (this.loggedStuckAt !== 0 && now - this.loggedStuckAt < STUCK_LOG_GAP_MS) return;
    this.loggedStuckAt = now;
    console.error(`restart ${record.phase}: retry ${record.stuckRetries}, serving 503`);
  }

  /** The container handle. Absent only if the class is not registered as a container. */
  private container() {
    const container = this.ctx.container;
    if (!container) throw new Error('This Durable Object has no container binding.');
    return container;
  }

  /** Ready once the API answers its health check. Concurrent callers share one start. */
  private ensureReady(): Promise<Readiness> {
    if (this.ready && this.ctx.container?.running) return Promise.resolve(READY);
    this.starting ??= this.startAndWait().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  /**
   * Starts the container if it is stopped and nothing forbids it. Returns a not-ready answer
   * when it must not or could not start, undefined when the container is running (or has just
   * been started) and only has to be waited for. Runs inside `exclusive`: no restart can be
   * reserved between the record check below and `container.start()`, because the reservation
   * runs in the same chain.
   */
  private async initiateStart(
    container: ReturnType<MarafiqApi['container']>,
  ): Promise<Readiness | undefined> {
    // While a restart is pending nothing may start a container, whoever asks.
    if (await this.restartRecord()) return notReady(60);
    if (container.running) return undefined;
    // An exit that happened while this object was evicted was never seen by monitor().
    await this.reconcileMissedExit();
    const environment = containerEnv(this.env);
    // Image reference included: a new build clears the failure count too (README, "Not verified").
    const settings = await fingerprint({ ...environment, '#image': container.images.base });
    const waitSeconds = await this.cooldownSeconds(settings);
    if (waitSeconds > 0) return notReady(waitSeconds);

    const startedAt = Date.now();
    this.startedAt = startedAt;
    this.stableChecked = false;
    this.driftChecked = false; // checked again once this start is serving
    await this.ctx.storage.put({
      startedAt,
      settingsFingerprint: settings,
      startedImage: container.images.base, // the exact reference, to detect image drift
    });
    try {
      container.start({
        image: container.images.base,
        instance: 'standard-2',
        enableInternet: true, // raw TCP to MongoDB Atlas (and signature mirrors) needs it
        env: environment,
      });
    } catch (error) {
      // start() throws at once (bad options, quota, a container still stopping). That is a
      // failed start like an early exit: count it, so the cooldown applies from the next
      // request. Failures that come later arrive through monitor() (observeExit).
      console.error(`container start failed: ${errorName(error)}`);
      await this.recordEnd(startedAt);
      const remaining = await this.cooldownSeconds(settings);
      return notReady(remaining > 0 ? remaining : DEFAULT_RETRY_AFTER_SECONDS);
    }
    console.log('container starting');
    return undefined;
  }
  private async startAndWait(): Promise<Readiness> {
    const container = this.container();
    const began = Date.now();
    // Everything from "may I start?" to the `container.start()` call is one critical section,
    // shared with the reservation of a restart (beginRestart): the two cannot interleave.
    const refused = await this.exclusive(() => this.initiateStart(container));
    if (refused) return refused;
    this.observeExit();
    // The docs say this is lost when the Durable Object restarts, so it is set again on every
    // start-up. It is NOT known that the container then stays up for the whole 6 hours: an idle
    // Durable Object can be evicted, and nothing sets the timeout again until the next request
    // (README, check 13). A failure here leaves the container NOT ready: the next request
    // comes through this method again and tries once more.
    try {
      await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
    } catch (error) {
      console.error(`could not set the inactivity timeout: ${errorName(error)}`);
      return notReady();
    }

    const port = container.getTcpPort(PORT);
    while (Date.now() - began < READY_TIMEOUT_MS) {
      try {
        const response = await port.fetch(`http://container${HEALTH_PATH}`, {
          signal: AbortSignal.timeout(1_000),
        });
        await response.body?.cancel();
        if (response.ok) {
          // A restart may have begun while this was waiting: it must not be undone.
          if (await this.restartRecord()) return notReady(60);
          this.ready = true;
          console.log(`container ready after ${Date.now() - began} ms`);
          return READY;
        }
      } catch {
        // Not listening yet.
      }
      await sleep(POLL_INTERVAL_MS);
    }
    console.error(`container not ready within ${READY_TIMEOUT_MS} ms`);
    return notReady();
  }

  /**
   * Seconds to wait before starting the container again, or 0 to start now. Changed settings
   * clear the failure count first. A running cooldown is logged once, however many requests
   * arrive during it.
   */
  private async cooldownSeconds(settings: string): Promise<number> {
    const failures = (await this.ctx.storage.get<number>('failures')) ?? 0;
    if (failures === 0) return 0;
    if ((await this.ctx.storage.get<string>('settingsFingerprint')) !== settings) {
      console.log('start-up settings changed: clearing the failed-start count');
      await this.ctx.storage.put('failures', 0);
      this.loggedCooldownEnd = 0;
      return 0;
    }
    const lastExitAt = (await this.ctx.storage.get<number>('lastExitAt')) ?? 0;
    const cooldownMs = Math.min(COOLDOWN_BASE_MS * 2 ** (failures - 1), COOLDOWN_MAX_MS);
    const endsAt = lastExitAt + cooldownMs;
    const remainingMs = endsAt - Date.now();
    if (remainingMs <= 0) return 0;
    if (this.loggedCooldownEnd !== endsAt) {
      this.loggedCooldownEnd = endsAt;
      console.error(
        `not starting the container: ${failures} failed start(s) in a row, waiting ${Math.ceil(remainingMs / 1000)} s`,
      );
    }
    return Math.ceil(remainingMs / 1000);
  }

  /**
   * Clears the failure count once this container has been up for STABLE_UPTIME_MS. Runs from
   * requests, so a container nobody calls keeps its old count, which does no harm: a clean
   * or late exit clears it too (recordEnd).
   */
  private async clearFailuresWhenStable(): Promise<void> {
    if (this.stableChecked) return;
    try {
      this.startedAt ??= await this.ctx.storage.get<number>('startedAt');
      if (this.startedAt === undefined || Date.now() - this.startedAt < STABLE_UPTIME_MS) return;
      this.stableChecked = true;
      if (((await this.ctx.storage.get<number>('failures')) ?? 0) > 0) {
        await this.ctx.storage.put('failures', 0);
        console.log('container stable: cleared the failed-start count');
      }
    } catch (error) {
      console.error(`could not clear the failed-start count: ${errorName(error)}`);
    }
  }

  /**
   * Remembers that the container ended, for the restart throttle. Any end sooner than
   * STABLE_UPTIME_MS after `startedAt` is a failed start; a later one resets the count.
   *
   * `startedAt` names WHICH start has ended. It is written down when the monitor is attached
   * (or when start() fails), never looked up later, so a report that arrives late from an older
   * container cannot touch a newer one: if the stored start is a different one, nothing is
   * recorded. A start is recorded once: `exitRecordedFor` holds the `startedAt` whose end is
   * already recorded, so the monitor, a failed start() and the reconciliation below cannot
   * count the same container twice. Calls run one at a time.
   */
  private recordEnd(startedAt: number): Promise<void> {
    const run = async () => {
      if ((await this.ctx.storage.get<number>('startedAt')) !== startedAt) return; // a newer start
      if ((await this.ctx.storage.get<number>('exitRecordedFor')) === startedAt) return;
      const now = Date.now();
      const failures = (await this.ctx.storage.get<number>('failures')) ?? 0;
      const failedStart = now - startedAt < STABLE_UPTIME_MS;
      const ended = await this.ctx.storage.get<number[]>('endedLifecycles');
      // One put: the end is on record (exitRecordedFor and endedLifecycles) or not at all.
      await this.ctx.storage.put({
        exitRecordedFor: startedAt,
        endedLifecycles: withEnded(ended, startedAt),
        lastExitAt: now,
        failures: failedStart ? failures + 1 : 0,
      });
    };
    const next = this.recording.then(run, run);
    this.recording = next.catch(() => undefined); // one failure must not block later calls
    return next;
  }

  /**
   * An exit that happened while this Durable Object was evicted was never seen by monitor().
   * Called before a start: when the container is not running and the last start has no
   * recorded end, record it once. Its real time is unknown, so the only certain fact is the
   * time since the start: if the whole of it is under STABLE_UPTIME_MS the exit was early, a
   * failed start; otherwise the container had outlived that, and the count is cleared (a
   * normal stop, such as the inactivity timeout, is not a failure). A failure to record is
   * logged and does not stop a start.
   */
  private async reconcileMissedExit(): Promise<void> {
    try {
      const startedAt = await this.ctx.storage.get<number>('startedAt');
      if (startedAt === undefined) return;
      if ((await this.ctx.storage.get<number>('exitRecordedFor')) === startedAt) return;
      console.log('container ended while the object was idle: recording the exit');
      await this.recordEnd(startedAt);
    } catch (error) {
      console.error(`could not reconcile a missed container exit: ${errorName(error)}`);
    }
  }

  /**
   * Learns when the container exits, so the next request starts a fresh one. A monitor() that
   * throws at once (the docs say it does when there is no container), or a failure while
   * recording the exit, is logged and never leaves the observer stuck.
   */
  private observeExit(): void {
    const container = this.ctx.container;
    if (!container) return;
    // Already watching THIS container. A watcher left over from an older one does not count:
    // it may still be waiting for that container's exit to be reported.
    const known = this.startedAt;
    if (this.observing && (known === undefined || this.observing.startedAt === known)) return;
    let monitored: Promise<void>;
    try {
      monitored = container.monitor();
    } catch (error) {
      console.error(`could not watch the container: ${errorName(error)}`);
      return;
    }
    const watcher = { startedAt: known };
    this.observing = watcher;
    // Which start this monitor belongs to, fixed now. After a Durable Object restart it is read
    // from storage; that read is queued before any later start() writes a new value.
    const lifecycle =
      known !== undefined
        ? Promise.resolve<number | undefined>(known)
        : this.ctx.storage.get<number>('startedAt');
    // Once read, the watcher knows its start, so a later call for the same container sees it.
    void lifecycle.then(
      (startedAt) => {
        if (watcher.startedAt === undefined) watcher.startedAt = startedAt;
      },
      () => undefined, // a failed read is reported where the exit is recorded
    );
    // Resolved and rejected both end up in recordEnd, which decides from elapsed time only.
    const finish = async (note: string) => {
      // Only the current watcher may change the live state: a late report from an older
      // container must not mark a newer one as not ready.
      if (this.observing === watcher) {
        this.observing = undefined;
        this.ready = false;
      }
      console.log(note);
      const startedAt = await lifecycle;
      if (startedAt !== undefined) await this.recordEnd(startedAt);
    };
    this.ctx.waitUntil(
      monitored
        .then(
          () => finish('container exited'),
          (error: unknown) => finish(`container failed: ${errorName(error)}`),
        )
        .catch((error: unknown) => {
          if (this.observing === watcher) this.observing = undefined;
          console.error(`could not record the container exit: ${errorName(error)}`);
        }),
    );
  }
}
