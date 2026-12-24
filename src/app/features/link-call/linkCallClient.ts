// The outgoing link call of a logged-in client: the controller wired to the server and the browser.

import { useSyncExternalStore } from 'react';
import { MatrixClient, Method } from 'matrix-js-sdk';
import { CALL_REPLY_TYPES, CallEvent } from './callLink';
import { LinkCallController, LinkCallState } from './LinkCallController';

/**
 * Opens `url` in a new tab; false when the browser's pop-up blocker stopped it (the answer comes
 * without a click). `noopener` as a window feature would make window.open return null in both
 * cases, so the link to this page is cut by hand, before the new page has loaded.
 */
export const openInNewTab = (url: string): boolean => {
  try {
    const tab = window.open(url, '_blank');
    if (!tab || tab.closed) return false;
    tab.opener = null;
    return true;
  } catch {
    return false;
  }
};

const controllers = new WeakMap<MatrixClient, LinkCallController>();

export const getLinkCallController = (mx: MatrixClient): LinkCallController => {
  let controller = controllers.get(mx);
  if (!controller) {
    controller = new LinkCallController({
      me: mx.getSafeUserId(),
      // Straight through the client API, not mx.sendEvent: like the Android app these events are
      // never encrypted, else the other phone is not rung (push rule `.m.rule.call`).
      send: (roomId, type, content, txnId) =>
        mx.http.authedRequest(
          Method.Put,
          `/rooms/${encodeURIComponent(roomId)}/send/${type}/${txnId}`,
          undefined,
          content,
          { keepAlive: true, localTimeoutMs: 15_000 } // keepAlive: a hangup survives closing the tab
        ),
      fetchReplies: async (roomId) => {
        const res = await mx.http.authedRequest<{ chunk?: CallEvent[] }>(
          Method.Get,
          `/rooms/${encodeURIComponent(roomId)}/messages`,
          {
            dir: 'b',
            limit: '40',
            filter: JSON.stringify({ types: CALL_REPLY_TYPES, lazy_load_members: true }),
          },
          undefined,
          { localTimeoutMs: 5_000 }
        );
        return res.chunk ?? [];
      },
      openTab: openInNewTab,
    });
    controllers.set(mx, controller);
  }
  return controller;
};

export const useLinkCallState = (controller: LinkCallController): LinkCallState =>
  useSyncExternalStore(controller.subscribe, controller.getState);
