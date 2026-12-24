/**
 * Getting a new version onto the screen.
 *
 * The app shell is served from the service worker's saved copy, so the first open after a release
 * still shows the OLD version while the new one is downloaded and takes over in the background
 * (sw.ts: skipWaiting + clients.claim). Without this file the new version only appeared on the open
 * after that — and an installed app that stays open never even looked for one.
 *
 *  - just opened, nothing touched yet -> reload into the new version at once
 *  - already in use                   -> "New version ready · Reload" (UpdateBanner.tsx)
 *  - left open                        -> look for a new version every hour and on coming back to it
 */

/** After opening, for how long an untouched app may reload itself. */
export const AUTO_RELOAD_MS = 20_000;
/** Never reload by itself again this soon after doing it. */
export const RELOAD_PAUSE_MS = 120_000;
const CHECK_EVERY_MS = 60 * 60_000;
const CHECK_ON_RETURN_MS = 10 * 60_000;
const RELOADED_AT_KEY = 'cinny_update_reloaded_at';

export const mayReloadByItself = (state: {
  openForMs: number;
  touched: boolean;
  sinceLastAutoReloadMs: number;
}): boolean =>
  !state.touched &&
  state.openForMs < AUTO_RELOAD_MS &&
  state.sinceLastAutoReloadMs > RELOAD_PAUSE_MS;

let ready = false;
const listeners = new Set<() => void>();

export const isUpdateReady = (): boolean => ready;
export const subscribeUpdateReady = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Call once at start-up, before the service worker is registered. */
export const watchForUpdates = (container: ServiceWorkerContainer): void => {
  // No controller = first visit or a hard reload: this page came from the network, not from an
  // older saved copy, and the worker that takes over is not newer than it.
  let controlled = container.controller !== null;
  let touched = false;
  const onTouch = () => {
    touched = true;
  };
  window.addEventListener('pointerdown', onTouch, { capture: true, once: true });
  window.addEventListener('keydown', onTouch, { capture: true, once: true });

  container.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    let lastAutoReload = 0;
    let storage = true;
    try {
      lastAutoReload = Number(sessionStorage.getItem(RELOADED_AT_KEY)) || 0;
      sessionStorage.setItem(RELOADED_AT_KEY, String(lastAutoReload));
    } catch {
      storage = false; // cannot remember it, so do not risk a loop
    }
    const now = Date.now();
    if (
      storage &&
      mayReloadByItself({
        openForMs: performance.now(),
        touched,
        sinceLastAutoReloadMs: now - lastAutoReload,
      })
    ) {
      sessionStorage.setItem(RELOADED_AT_KEY, String(now));
      window.location.reload();
      return;
    }
    ready = true;
    listeners.forEach((l) => l());
  });

  let checkedAt = Date.now();
  const check = () => {
    checkedAt = Date.now();
    container
      .getRegistration()
      .then((registration) => registration?.update())
      .catch(() => undefined); // offline
  };
  setInterval(check, CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - checkedAt > CHECK_ON_RETURN_MS) check();
  });
};
