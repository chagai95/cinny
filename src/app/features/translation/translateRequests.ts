// "Translate this message" asked from somewhere else than the row under the message — the message
// menu (right-click / long-press / the "…" button). The message's own translation hook listens for
// its event id and runs the translation, exactly as if its Translate button had been pressed.

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();

export const onTranslateRequest = (eventId: string, listener: Listener): (() => void) => {
  let set = listeners.get(eventId);
  if (!set) {
    set = new Set();
    listeners.set(eventId, set);
  }
  set.add(listener);
  return () => {
    const current = listeners.get(eventId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(eventId);
  };
};

/** Returns how many listeners took the request (0 = that message is not on screen). */
export const requestEventTranslation = (eventId: string): number => {
  const set = listeners.get(eventId);
  if (!set) return 0;
  Array.from(set).forEach((listener) => listener());
  return set.size;
};
