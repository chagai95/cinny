import React from 'react';
import { Icon, IconButton, Icons, Text, Tooltip, TooltipProvider } from 'folds';
import { Room } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useRoomName } from '../../hooks/useRoomMeta';
import { getLinkCallController, useLinkCallState } from './linkCallClient';

/** Rings the other person's phone; both meet on the chat's call link. */
export function LinkCallButton({ room, link }: { room: Room; link: string }) {
  const controller = getLinkCallController(useMatrixClient());
  const { phase } = useLinkCallState(controller);
  const name = useRoomName(room);
  const calling = phase === 'starting' || phase === 'ringing';

  return (
    <TooltipProvider
      position="Bottom"
      offset={4}
      tooltip={
        <Tooltip>
          <Text>{calling ? 'Calling…' : 'Call'}</Text>
        </Tooltip>
      }
    >
      {(triggerRef) => (
        <IconButton
          fill="None"
          ref={triggerRef}
          onClick={() => controller.start({ roomId: room.roomId, name, link })}
          disabled={calling}
          aria-label="Call"
          data-link-call-button
        >
          <Icon size="400" src={Icons.Phone} filled={calling} />
        </IconButton>
      )}
    </TooltipProvider>
  );
}
