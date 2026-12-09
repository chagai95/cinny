// A new spam alert → a system notification. Where the browser supports notification buttons
// (Chrome desktop / Android) it carries "Remove from all groups + delete"; tapping it brings
// the app up and starts the same 5 s Undo as every other remove button. A tap on the
// notification itself opens the alert. Without buttons (Firefox, Safari) a tap opens the alert,
// whose card has the button.
//
// This app has no web push: like all of Cinny's notifications this works while the app is open
// (also in the background).

import { useEffect } from 'react';
import { MatrixEvent, Room, RoomEvent, RoomEventHandlerMap } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import { notificationPermission } from '../../utils/dom';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { CbAlert, isTrustedAlert, parseAlert } from './cbmodCore';
import { getCbmodStore, useCbmodBootstrap } from './useCbmod';
import { getRemoveQueue } from './CbRemoveToasts';

export const REMOVE_ACTION = 'cbmod-remove';

type ClickData = { alert: CbAlert; alertRoomId: string; alertEventId: string };

/** The alert in this event, only when it comes from the real alert room. */
export const trustedAlertOf = (
  mx: Parameters<typeof getCbmodStore>[0],
  room: Room | undefined,
  mEvent: MatrixEvent
): CbAlert | undefined => {
  if (!room) return undefined;
  const alert = parseAlert(mEvent.getContent());
  if (!alert) return undefined;
  const cb = getCbmodStore(mx).get();
  if (cb.access !== 'allowed') return undefined;
  const ok = isTrustedAlert({
    alert,
    inRoomId: room.roomId,
    inRoomName: room.name,
    inRoomJoined: room.getJoinedMemberCount(),
    alertRoomId: cb.alertRoomId,
    groups: cb.groupIds,
  });
  return ok ? alert : undefined;
};

export function CbAlertNotifier() {
  const mx = useMatrixClient();
  useCbmodBootstrap(mx);
  const [showNotifications] = useSetting(settingsAtom, 'showNotifications');
  const { navigateRoom } = useRoomNavigate();

  // clicks coming back from the service worker
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return undefined;
    const onMessage = (ev: MessageEvent) => {
      const d = ev.data as { type?: string; action?: string; cbmod?: ClickData } | undefined;
      if (d?.type !== 'cbmodNotificationClick' || !d.cbmod?.alert) return;
      const { alert, alertRoomId, alertEventId } = d.cbmod;
      navigateRoom(alertRoomId, alertEventId);
      if (d.action === REMOVE_ACTION) {
        getRemoveQueue(mx).request({
          userId: alert.sender,
          name: alert.senderName,
          eventId: alert.eventId,
          roomId: alert.roomId,
        });
      }
    };
    sw.addEventListener('message', onMessage);
    return () => sw.removeEventListener('message', onMessage);
  }, [mx, navigateRoom]);

  useEffect(() => {
    const onTimeline: RoomEventHandlerMap[RoomEvent.Timeline] = (
      mEvent,
      room,
      toStart,
      removed,
      data
    ) => {
      if (toStart || removed || !data.liveEvent || mx.getSyncState() !== 'SYNCING') return;
      if (mEvent.getSender() === mx.getUserId()) return;
      const alert = trustedAlertOf(mx, room, mEvent);
      const alertEventId = mEvent.getId();
      if (!alert || !room || !alertEventId) return;
      if (!showNotifications || !notificationPermission('granted')) return;

      const title = `🚨 Spam? ${alert.senderName} in ${alert.groupName}`;
      // the flagged message itself when this device has it, else the alert's own first line
      const original = mx.getRoom(alert.roomId)?.findEventById(alert.eventId)?.getContent()?.body;
      const alertLine = mEvent.getContent()?.body;
      const body =
        alert.excerpt ??
        (typeof original === 'string' ? original : undefined) ??
        (typeof alertLine === 'string' ? alertLine.split('\n')[0] : undefined) ??
        'Possible spam in a Connect Bern group';
      const click: ClickData = { alert, alertRoomId: room.roomId, alertEventId };
      const tag = `cbmod-${alert.eventId}`;

      const fallback = () => {
        const n = new window.Notification(title, { body, tag });
        n.onclick = () => {
          window.focus();
          navigateRoom(room.roomId, alertEventId);
          n.close();
        };
      };

      const reg = navigator.serviceWorker?.controller ? navigator.serviceWorker.ready : undefined;
      if (!reg) {
        fallback();
        return;
      }
      reg
        .then((r) =>
          r.showNotification(title, {
            body,
            tag,
            data: { cbmod: click },
            // `actions` is ignored where buttons are not supported; the tap still works
            actions: [{ action: REMOVE_ACTION, title: 'Remove from all groups + delete' }],
          } as Parameters<ServiceWorkerRegistration['showNotification']>[1])
        )
        .catch(fallback);
    };
    mx.on(RoomEvent.Timeline, onTimeline);
    return () => {
      mx.removeListener(RoomEvent.Timeline, onTimeline);
    };
  }, [mx, showNotifications, navigateRoom]);

  return null;
}
