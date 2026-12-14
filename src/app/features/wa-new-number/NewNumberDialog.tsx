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
import FocusTrap from '../../components/focus-trap';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { useAlive } from '../../hooks/useAlive';
import { stopPropagation } from '../../utils/keyboard';
import { NewNumberError, StartStep, startWhatsAppChat } from './startWhatsAppChat';
import { normalizeNumber, prettyNumber } from './waNewNumber';

const STEP_TEXT: Record<StartStep, string> = {
  asking: 'Asking WhatsApp…',
  opening: 'Opening the chat…',
};

type NewNumberDialogProps = {
  onClose: () => void;
};

/** "New number": phone number field + Start chat (see startWhatsAppChat.ts). */
export function NewNumberDialog({ onClose }: NewNumberDialogProps) {
  const mx = useMatrixClient();
  const { navigateRoom } = useRoomNavigate();
  const alive = useAlive();
  const [raw, setRaw] = useState('');
  const [step, setStep] = useState<StartStep>();
  const [error, setError] = useState<{ text: string; bridgeText?: string }>();
  const busy = !!step;
  const parsed = raw.trim() ? normalizeNumber(raw) : undefined;

  const handleSubmit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    if (busy) return;
    const result = normalizeNumber(raw);
    if ('error' in result) {
      setError({ text: result.error });
      return;
    }
    setError(undefined);
    try {
      const roomId = await startWhatsAppChat(mx, result.e164, (s) => alive() && setStep(s));
      if (!alive()) return;
      onClose();
      navigateRoom(roomId);
    } catch (e) {
      if (!alive()) return;
      setStep(undefined);
      if (e instanceof NewNumberError) {
        setError({
          text: e.message,
          bridgeText: e.bridgeText && e.bridgeText !== e.message ? e.bridgeText : undefined,
        });
      } else setError({ text: e instanceof Error ? e.message : String(e) });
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
          <Dialog variant="Surface" data-new-number-dialog>
            <Header
              style={{
                padding: `0 ${config.space.S200} 0 ${config.space.S400}`,
                borderBottomWidth: config.borderWidth.B300,
              }}
              variant="Surface"
              size="500"
            >
              <Box grow="Yes">
                <Text size="H4">New number</Text>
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
              <Box direction="Column" gap="100">
                <Input
                  name="newNumberInput"
                  value={raw}
                  onChange={(e) => setRaw(e.currentTarget.value)}
                  placeholder="+41 79 123 45 67"
                  variant="Background"
                  inputMode="tel"
                  autoComplete="off"
                  autoFocus
                  disabled={busy}
                  aria-label="Phone number"
                />
                <Text size="T200" priority="300" data-new-number-preview>
                  {parsed && 'e164' in parsed
                    ? `WhatsApp chat with ${prettyNumber(parsed.e164)}`
                    : 'Without a country code it is taken as a Swiss number.'}
                </Text>
              </Box>
              {error && (
                <Box direction="Column" gap="100" data-new-number-error>
                  <Text style={{ color: color.Critical.Main }} size="T300">
                    {error.text}
                  </Text>
                  {error.bridgeText && (
                    <Text size="T200" priority="300">
                      {`The bridge said: ${error.bridgeText}`}
                    </Text>
                  )}
                </Box>
              )}
              <Button
                type="submit"
                variant="Primary"
                aria-disabled={busy}
                before={busy ? <Spinner fill="Solid" variant="Primary" size="200" /> : undefined}
              >
                <Text size="B400">{step ? STEP_TEXT[step] : 'Start chat'}</Text>
              </Button>
            </Box>
          </Dialog>
        </FocusTrap>
      </OverlayCenter>
    </Overlay>
  );
}
