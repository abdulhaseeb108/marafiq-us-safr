/**
 * Sign-in hardening: guesses sent in parallel, lock-outs caused on purpose,
 * re-used 2FA codes and sessions that would otherwise never end.
 */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  CookieJar,
  TEST_PASSWORD,
  makeApp,
  seedUser,
  signInAs,
  totpCode,
} from '../../test/helpers.js';
import { SessionModel } from './session.model.js';

const LOGIN = '/api/v1/auth/login';
const TWO_FA = '/api/v1/auth/2fa';
const REFRESH = '/api/v1/auth/refresh';
const ME = '/api/v1/auth/me';
const WRONG = 'wrong-password-123';

type App = ReturnType<typeof makeApp>['app'];

const login = (app: App, email: string, password: string, ip: string) =>
  request(app).post(LOGIN).set('X-Forwarded-For', ip).send({ email, password });

describe('guesses sent at the same moment', () => {
  it('checks no more than 5 passwords', async () => {
    const { app } = makeApp();
    const seeded = await seedUser({ role: 'sales' });
    const results = await Promise.all(
      Array.from({ length: 15 }, () => login(app, seeded.email, WRONG, '10.20.0.1')),
    );
    expect(results.filter((r) => r.status === 401)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(10);
  });

  it('checks no more than 5 two-factor codes', async () => {
    const { app } = makeApp();
    const seeded = await seedUser({ role: 'admin' });
    const jar = new CookieJar().absorb(await login(app, seeded.email, TEST_PASSWORD, '10.20.1.1'));
    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        request(app).post(TWO_FA).set('Cookie', jar.header()).send({ code: '000000' }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      ...Array<number>(5).fill(401),
      ...Array<number>(10).fill(429),
    ]);
  });

  it('does not count correct sign-ins against the address they share', async () => {
    const { app } = makeApp();
    for (let i = 0; i < 7; i++) {
      const seeded = await seedUser({ role: 'sales' });
      expect((await login(app, seeded.email, TEST_PASSWORD, '10.20.2.1')).status).toBe(200);
    }
  });
});

describe('locking someone else out', () => {
  it('cannot be done from one address, but many addresses still lock the account', async () => {
    const { app } = makeApp();
    const seeded = await seedUser({ role: 'sales' });
    for (let i = 0; i < 8; i++) await login(app, seeded.email, WRONG, '10.21.0.1');
    expect((await login(app, seeded.email, TEST_PASSWORD, '10.21.0.2')).status).toBe(200);

    for (let ip = 1; ip <= 4; ip++) {
      for (let i = 0; i < 5; i++) await login(app, seeded.email, WRONG, `10.21.1.${ip}`);
    }
    expect((await login(app, seeded.email, TEST_PASSWORD, '10.21.2.1')).status).toBe(429);
  });
});

describe('two-factor codes', () => {
  it('works once: the same code cannot sign in a second time', async () => {
    const { app } = makeApp();
    const seeded = await seedUser({ role: 'admin' });
    const code = await totpCode(seeded.totpSecret as string);
    const step = async () => {
      const jar = new CookieJar().absorb(
        await login(app, seeded.email, TEST_PASSWORD, '10.22.0.1'),
      );
      return request(app).post(TWO_FA).set('Cookie', jar.header()).send({ code });
    };
    expect((await step()).status).toBe(200);
    const again = await step();
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe('invalid_code');
  });
});

describe('session lifetime', () => {
  it('ends a fixed time after sign-in, however often it is renewed', async () => {
    const { app } = makeApp({ sessionMaxSeconds: 3600 });
    const seeded = await seedUser({ role: 'ops' });
    const jar = await signInAs(app, seeded);

    // As if the sign-in happened just under an hour ago: renewing still works,
    // and the new token ends with the sign-in, not 7 days from now.
    const startedAt = new Date(Date.now() - 3_500_000);
    await SessionModel.updateMany({}, { startedAt });
    const renewed = await request(app).post(REFRESH).set('Cookie', jar.header());
    expect(renewed.status).toBe(200);
    jar.absorb(renewed);
    const live = await SessionModel.findOne({ revokedAt: null }).lean();
    expect(live?.startedAt?.getTime()).toBe(startedAt.getTime());
    expect(live?.expiresAt.getTime()).toBe(startedAt.getTime() + 3_600_000);

    await SessionModel.updateMany(
      {},
      { startedAt: new Date(Date.now() - 3_600_001), expiresAt: new Date(Date.now() - 1) },
    );
    expect((await request(app).post(REFRESH).set('Cookie', jar.header())).status).toBe(401);
    expect((await request(app).get(ME).set('Cookie', jar.header())).status).toBe(401);
  });
});
