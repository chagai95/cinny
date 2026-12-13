import React from 'react';
import { Menu, PopOut, toRem } from 'folds';
import FocusTrap from './focus-trap';
import { useCloseUserRoomProfile, useUserRoomProfileState } from '../state/hooks/userRoomProfile';
import { UserRoomProfile } from './user-profile';
import { UserRoomProfileState } from '../state/userRoomProfile';
import { useAllJoinedRoomsSet, useGetRoom } from '../hooks/useGetRoom';
import { stopPropagation } from '../utils/keyboard';
import { SpaceProvider } from '../hooks/useSpace';
import { RoomProvider } from '../hooks/useRoom';

function UserRoomProfileContextMenu({ state }: { state: UserRoomProfileState }) {
  const { roomId, spaceId, userId, cords, position } = state;
  const allJoinedRooms = useAllJoinedRoomsSet();
  const getRoom = useGetRoom(allJoinedRooms);
  const room = getRoom(roomId);
  const space = spaceId ? getRoom(spaceId) : undefined;

  const close = useCloseUserRoomProfile();

  if (!room) return null;

  // Keep the popout on screen: it opens above or below the tap point (whichever side has more
  // room) and never grows taller than that room; longer content scrolls inside it.
  const wanted = position ?? 'Top';
  const vh = window.innerHeight;
  const above = cords.y;
  const below = vh - (cords.y + cords.height);
  let side: typeof wanted = wanted;
  let maxH = vh - 24;
  if (wanted === 'Top' || wanted === 'Bottom') {
    side = (wanted === 'Top' ? above >= below : above > below) ? 'Top' : 'Bottom';
    maxH = Math.max(240, Math.min(vh - 24, (side === 'Top' ? above : below) - 12));
  }

  return (
    <PopOut
      anchor={cords}
      position={side}
      align="Start"
      content={
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: close,
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Menu
            style={{
              width: toRem(340),
              maxWidth: 'calc(100vw - 16px)',
              maxHeight: toRem(maxH),
              overflowY: 'auto',
              overscrollBehavior: 'contain',
            }}
            data-user-profile-menu
          >
            <SpaceProvider value={space ?? null}>
              <RoomProvider value={room}>
                <UserRoomProfile userId={userId} />
              </RoomProvider>
            </SpaceProvider>
          </Menu>
        </FocusTrap>
      }
    />
  );
}

export function UserRoomProfileRenderer() {
  const state = useUserRoomProfileState();

  if (!state) return null;
  return <UserRoomProfileContextMenu state={state} />;
}
