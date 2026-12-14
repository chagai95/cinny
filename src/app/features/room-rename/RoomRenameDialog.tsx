import React, { FormEventHandler, useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  Header,
  Icon,
  IconButton,
  Icons,
  Input,
  Overlay,
  OverlayBackdrop,
  OverlayCenter,
  Spinner,
  Text,
  color,
  config,
} from 'folds';
import { Room } from 'matrix-js-sdk';
import FocusTrap from '../../components/focus-trap';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { stopPropagation } from '../../utils/keyboard';
import { RenameStep, renameRoom } from './renameRoom';
import { hasBridgeBot } from './bridgeRename';

const STEP_TEXT: Record<RenameStep, string> = {
  'asking-bridge': 'Asking the bridge for rights…',
  'waiting-bridge': 'Waiting for the bridge…',
  saving: 'Saving…',
};

type RoomRenameDialogProps = {
  room: Room;
  name: string;
  direct: boolean;
  onClose: () => void;
};

export function RoomRenameDialog({ room, name, direct, onClose }: RoomRenameDialogProps) {
  const mx = useMatrixClient();
  const [step, setStep] = useState<RenameStep>();
  const [error, setError] = useState<string>();
  const busy = !!step;
  const bridged = hasBridgeBot(
    room.getJoinedMembers().map((m) => m.userId),
    mx.getSafeUserId()
  );

  const handleSubmit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    if (busy) return;
    const input = (
      evt.currentTarget.elements.namedItem('roomNameInput') as HTMLInputElement | null
    )?.value.trim();
    if (!input || input === name) {
      onClose();
      return;
    }
    setError(undefined);
    try {
      await renameRoom(mx, room, input, setStep);
      onClose();
    } catch (e) {
      setStep(undefined);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Overlay open backdrop={<OverlayBackdrop />}>
      <OverlayCenter>
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: onClose,
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Dialog variant="Surface" data-room-rename-dialog>
            <Header
              style={{
                padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                borderBottomWidth: config.borderWidth.B300,
              }}
              variant="Surface"
              size="500"
            >
              <Box grow="Yes">
                <Text size="H4">{direct ? 'Rename chat' : 'Rename group'}</Text>
              </Box>
              <IconButton size="300" onClick={onClose} radii="300" aria-label="Close">
                <Icon src={Icons.Cross} />
              </IconButton>
            </Header>
            <Box
              as="form"
              onSubmit={handleSubmit}
              style={{ padding: config.space.S400 }}
              direction="Column"
              gap="400"
            >
              <Input
                name="roomNameInput"
                defaultValue={name}
                variant="Background"
                autoFocus
                disabled={busy}
                aria-label="Chat name"
              />
              {bridged && !direct && (
                <Text size="T200" priority="300">
                  This is a bridged group: the new name may also show up for everyone on the other
                  app (WhatsApp, Telegram, …).
                </Text>
              )}
              {error && (
                <Text style={{ color: color.Critical.Main }} size="T300" data-room-rename-error>
                  {error}
                </Text>
              )}
              <Button
                type="submit"
                variant="Primary"
                aria-disabled={busy}
                before={busy ? <Spinner fill="Solid" variant="Primary" size="200" /> : undefined}
              >
                <Text size="B400">{step ? STEP_TEXT[step] : 'Save'}</Text>
              </Button>
            </Box>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}
