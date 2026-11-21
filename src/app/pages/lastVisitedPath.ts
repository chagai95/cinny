const LAST_VISITED_PATH_KEY = 'cinny_last_visited_path';

/**
 * Only room-holding surfaces are worth restoring: /home, /direct and space
 * paths (a space segment is a room id `!…` or an alias `#…`/`%23…`). Auth,
 * explore, inbox and create screens are not.
 */
const RESTORABLE_PATH = /^\/(home|direct|!|%21|%23)/;

/**
 * An event-id segment (`$…`/`%24…`) pins the view to one old message — restore
 * the room, not that moment.
 */
const EVENT_ID_SEGMENT = /\/(\$|%24)[^/]*\/?$/;

export const saveLastVisitedPath = (pathname: string): void => {
  if (!RESTORABLE_PATH.test(pathname)) return;
  try {
    localStorage.setItem(LAST_VISITED_PATH_KEY, pathname.replace(EVENT_ID_SEGMENT, '/'));
  } catch {
    // localStorage unavailable — restoring is best-effort
  }
};

export const getLastVisitedPath = (): string | undefined => {
  try {
    const path = localStorage.getItem(LAST_VISITED_PATH_KEY);
    return path && RESTORABLE_PATH.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
};
