import { useEffect } from 'react';

/** Staff are signed out after this long with no key press, click, touch or scroll. */
export const IDLE_LIMIT_MS = 20 * 60 * 1000;

/** Shared by every open admin tab, and still there after the browser is closed. */
const STORAGE_KEY = 'marafiq.admin.lastActivity';
const CHECK_EVERY_MS = 15 * 1000;
const WRITE_EVERY_MS = 5 * 1000;
const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart'];

let inMemory = 0;

function lastActivity(): number {
  try {
    return Number(localStorage.getItem(STORAGE_KEY)) || inMemory;
  } catch {
    return inMemory;
  }
}

export function recordActivity(): void {
  inMemory = Date.now();
  try {
    localStorage.setItem(STORAGE_KEY, String(inMemory));
  } catch {
    // Storage can be blocked; the timer then covers this tab only.
  }
}

function isIdle(): boolean {
  const last = lastActivity();
  return last > 0 && Date.now() - last >= IDLE_LIMIT_MS;
}

/**
 * While `active`, calls `onIdle` once nobody has used any admin tab for the limit.
 * Page requests made by timers are not activity.
 */
export function useIdleLogout(active: boolean, onIdle: () => void): void {
  useEffect(() => {
    if (!active) return;
    let done = false;
    const expire = () => {
      if (done || !isIdle()) return done;
      done = true;
      onIdle();
      return true;
    };
    // The check comes first, so the first click after a sleeping computer wakes
    // does not count as activity and revive an expired session.
    const onActivity = () => {
      if (!expire() && Date.now() - lastActivity() >= WRITE_EVERY_MS) recordActivity();
    };

    if (!expire()) recordActivity();
    const options = { capture: true, passive: true };
    for (const name of EVENTS) window.addEventListener(name, onActivity, options);
    document.addEventListener('visibilitychange', expire);
    const timer = setInterval(expire, CHECK_EVERY_MS);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', expire);
      for (const name of EVENTS) window.removeEventListener(name, onActivity, options);
    };
  }, [active, onIdle]);
}
