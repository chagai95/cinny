// "Remove from all CB groups + delete" in a message's menu (right-click / long-press / "…"),
// only in a Connect Bern group, only on someone else's message, only for his main account.

import React from 'react';
import { Icon, Icons, MenuItem, Text, as } from 'folds';
import { MatrixEvent, Room } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { getMemberDisplayName } from '../../utils/room';
import { getMxIdLocalPart } from '../../utils/matrix';
import { isCbGroup } from './cbmodCore';
import { useCbmod } from './useCbmod';
import { useCbRemove } from './CbRemoveToasts';
import * as css from '../room/message/styles.css';

export const MessageCbRemoveItem = as<
  'button',
  {
    room: Room;
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ room, mEvent, onClose, ...props }, ref) => {
  const mx = useMatrixClient();
  const cb = useCbmod(mx);
  const remove = useCbRemove();
  const sender = mEvent.getSender();
  const eventId = mEvent.getId();
  if (
    cb.access !== 'allowed' ||
    !isCbGroup(room.roomId, cb.groupIds) ||
    !sender ||
    sender === mx.getUserId()
  ) {
    return null;
  }
  const name = getMemberDisplayName(room, sender) ?? getMxIdLocalPart(sender) ?? sender;
  // a join / leave line (state event) is not deleted, only the person removed
  const deletable =
    !!eventId && eventId.startsWith('$') && !mEvent.isRedacted() && !mEvent.isState();

  return (
    <MenuItem
      size="300"
      after={<Icon size="100" src={Icons.Prohibited} />}
      radii="300"
      fill="None"
      variant="Critical"
      onClick={() => {
        remove({
          userId: sender,
          name,
          eventId: deletable ? eventId : null,
          roomId: room.roomId,
        });
        onClose?.();
      }}
      data-cbmod-remove="menu"
      {...props}
      ref={ref}
    >
      <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
        {deletable ? 'Remove from all CB groups + delete' : `Remove ${name} from all CB groups`}
      </Text>
    </MenuItem>
  );
});
