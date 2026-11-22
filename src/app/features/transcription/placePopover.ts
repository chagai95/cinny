/** Gap between the mic button and the popover. */
export const POPOVER_OFFSET = 5;
/** The popover always keeps at least this much space to every screen edge. */
export const VIEWPORT_MARGIN = 8;

/**
 * Places the transcript popover fully inside the screen.
 *
 * folds' PopOut measures its content ONCE, when it opens. This popover opens in
 * its small loading state and only then grows to the full transcript, so the
 * size PopOut measured is wrong by the time the text is there: the box grew
 * past the top (it opens above the button) and past the left edge (it is
 * right-aligned to the button), and was cut off — until the second open, which
 * measured the cached text. So the popover positions itself, every time its
 * content changes size, the screen is resized or rotated, or the phone's
 * visible area changes:
 *  - right-aligned to the button, clamped so it never leaves the screen sideways;
 *  - above the button if the whole box fits there, else below, else on the
 *    side with more room — then capped to that room and scrolling inside.
 */
export const placePopover = (
  button: HTMLElement,
  menu: HTMLElement,
  content: HTMLElement
): void => {
  const vw = document.documentElement.clientWidth;
  const vh = window.visualViewport?.height ?? document.documentElement.clientHeight;
  const a = button.getBoundingClientRect();
  const frame = menu.offsetHeight - menu.clientHeight; // the menu's own borders
  const natural = content.offsetHeight + frame;
  const above = a.top - POPOVER_OFFSET - VIEWPORT_MARGIN;
  const below = vh - a.bottom - POPOVER_OFFSET - VIEWPORT_MARGIN;
  let up: boolean;
  if (natural <= above) up = true;
  else if (natural <= below) up = false;
  else up = above >= below;
  const room = Math.max(0, Math.floor(up ? above : below));
  const height = Math.min(natural, room);
  const width = menu.offsetWidth;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(a.right - width, vw - VIEWPORT_MARGIN - width));
  const top = up ? a.top - POPOVER_OFFSET - height : a.bottom + POPOVER_OFFSET;
  Object.assign(menu.style, {
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    maxHeight: `${room}px`,
  });
};
