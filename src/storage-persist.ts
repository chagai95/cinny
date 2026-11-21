import { getFallbackSession } from './app/state/sessions';

/**
 * Ask the browser to protect this origin's storage (IndexedDB sync + crypto
 * stores) from automatic eviction under disk pressure. Without it, Chrome may
 * silently wipe everything and the next open pays the 2-3 minute one-time full
 * load again. Chrome grants without any prompt once the site is installed or
 * engaged with; Firefox shows a prompt — so only ask while logged in, never on
 * the login screen.
 */
async function requestPersistentStorage(): Promise<void> {
  try {
    if (!navigator.storage?.persist || !getFallbackSession()) return;
    if (await navigator.storage.persisted()) return;
    const granted = await navigator.storage.persist();
    // eslint-disable-next-line no-console
    console.log(`[cinny] persistent storage ${granted ? 'granted' : 'not granted yet'}`);
  } catch {
    // storage API unavailable (old browser / private mode) — nothing to do
  }
}

/**
 * Try now, and again whenever the tab comes back to the foreground: the grant
 * is often denied before the user has engaged (or installed the app) and
 * becomes grantable later. Once granted it is permanent and the retries no-op.
 */
export function initPersistentStorageRequest(): void {
  requestPersistentStorage();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestPersistentStorage();
  });
}
