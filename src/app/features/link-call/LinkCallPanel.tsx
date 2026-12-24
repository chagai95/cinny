// "Calling… / Cancel" and how it ended. Mounted once for the whole app, so the call keeps ringing
// (and can be cancelled) while he looks at another chat.

import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Icon, IconButton, Icons, Spinner, Text, color, config } from 'folds';
import { ClientEvent, MatrixEvent, MatrixEventEvent } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { CALL_REPLY_TYPES, displayCallLink } from './callLink';
import { getLinkCallController, useLinkCallState } from './linkCallClient';
import type { LinkCallState } from './LinkCallController';

const CLOSE_AFTER_MS = 8_000;

const headline = (state: Exclude<LinkCallState, { phase: 'idle' }>): string => {
  const { phase, name } = state;
  if (phase === 'answered') return `${name} answered`;
  if (phase === 'declined') return `${name} declined the call`;
  if (phase === 'no-answer') return `No answer from ${name}`;
  if (phase === 'ended') return 'Call ended';
  if (phase === 'failed') return "Couldn't start the call. Check your connection and try again.";
  return `Calling ${name}…`;
};

export function LinkCallPanel() {
  const mx = useMatrixClient();
  const controller = getLinkCallController(mx);
  const state = useLinkCallState(controller);
  const { phase } = state;
  const calling = phase === 'starting' || phase === 'ringing';
  const blocked = phase === 'answered' && !state.opened;

  useEffect(() => {
    const onEvent = (event: MatrixEvent) => {
      const roomId = event.getRoomId();
      if (!roomId || !CALL_REPLY_TYPES.includes(event.getType())) return;
      controller.onEvents(roomId, [
        { type: event.getType(), sender: event.getSender(), content: event.getContent() },
      ]);
    };
    const onClose = () => controller.cancel(true);
    mx.on(ClientEvent.Event, onEvent);
    mx.on(MatrixEventEvent.Decrypted, onEvent);
    window.addEventListener('pagehide', onClose);
    return () => {
      mx.removeListener(ClientEvent.Event, onEvent);
      mx.removeListener(MatrixEventEvent.Decrypted, onEvent);
      window.removeEventListener('pagehide', onClose);
      onClose(); // logged out
    };
  }, [mx, controller]);

  useEffect(() => {
    if (phase === 'idle' || calling || blocked) return undefined;
    const timer = setTimeout(() => controller.dismiss(), CLOSE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [controller, phase, calling, blocked]);

  if (state.phase === 'idle') return null;

  return createPortal(
    <Box
      role="status"
      direction="Column"
      gap="300"
      data-link-call-panel={phase}
      style={{
        position: 'fixed',
        top: 72,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'min(400px, calc(100vw - 32px))',
        zIndex: 9000,
        background: color.Surface.Container,
        color: color.Surface.OnContainer,
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        borderRadius: config.radii.R400,
        padding: config.space.S400,
        boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
      }}
    >
      <Box alignItems="Center" gap="300">
        {calling && <Spinner size="200" variant="Secondary" />}
        <Box grow="Yes" direction="Column">
          <Text size="H5">{headline(state)}</Text>
          {(calling || phase === 'answered') && (
            <Text size="T200" priority="300" truncate>
              {calling && 'Opens in a new tab once answered'}
              {phase === 'answered' && !blocked && 'The call opened in a new tab'}
              {blocked && displayCallLink(state.link)}
            </Text>
          )}
        </Box>
        {calling ? (
          <Button
            size="300"
            radii="300"
            variant="Critical"
            onClick={() => controller.cancel()}
            before={<Icon size="50" src={Icons.PhoneDown} filled />}
          >
            <Text size="B300">Cancel</Text>
          </Button>
        ) : (
          <IconButton
            size="300"
            radii="300"
            onClick={() => controller.dismiss()}
            aria-label="Close"
          >
            <Icon size="50" src={Icons.Cross} />
          </IconButton>
        )}
      </Box>
      {blocked && (
        <>
          <Button
            as="a"
            href={state.link}
            target="_blank"
            rel="noreferrer noopener"
            variant="Success"
            size="500"
            onClick={() => controller.dismiss()}
            before={<Icon size="100" src={Icons.Phone} filled />}
          >
            <Text size="B500">Join call</Text>
          </Button>
          <Text size="T200" priority="300">
            Your browser blocked the new tab. Allow pop-ups for {window.location.host} and it opens
            by itself next time.
          </Text>
        </>
      )}
    </Box>,
    document.body
  );
}
