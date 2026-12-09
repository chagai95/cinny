// A spam alert (posted by the server into "🚨 Connect Bern spam alerts") shown as a card:
// group, sender, the message excerpt, the score — and one big button that removes the sender
// from ALL Connect Bern groups and deletes the message (after the 5 s Undo).

import React, { useEffect, useState } from 'react';
import { Box, Button, Chip, Icon, Icons, Text, color, config } from 'folds';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useRoomNavigate } from '../../hooks/useRoomNavigate';
import { reviveSkippedRoom } from '../../../client/lite-room-load';
import { CbAlert, formatScore, isTrustedAlert } from './cbmodCore';
import { useCbmod } from './useCbmod';
import { useCbRemove } from './CbRemoveToasts';

const OPEN_TIMEOUT_MS = 20000;

/** The flagged message's text, when the alert does not carry it (read-only GET). */
const useExcerpt = (alert: CbAlert, fallback: string): string | undefined => {
  const mx = useMatrixClient();
  const [text, setText] = useState<string | undefined>(alert.excerpt);
  useEffect(() => {
    if (alert.excerpt) return undefined;
    let alive = true;
    const local = mx.getRoom(alert.roomId)?.findEventById(alert.eventId);
    const localBody = local?.getContent()?.body;
    if (typeof localBody === 'string') {
      setText(localBody);
      return undefined;
    }
    mx.fetchRoomEvent(alert.roomId, alert.eventId)
      .then((ev) => {
        const body = (ev?.content as { body?: unknown } | undefined)?.body;
        if (alive && typeof body === 'string') setText(body);
        else if (alive && ev?.unsigned && 'redacted_because' in ev.unsigned)
          setText('(message already deleted)');
      })
      .catch(() => {
        // not readable from here: the alert's own text starts with the message
        if (alive && fallback) setText(fallback.split('\n')[0]);
      });
    return () => {
      alive = false;
    };
  }, [mx, alert, fallback]);
  return text;
};

/** "telegram_invite_link" → "telegram invite link" */
const reasonText = (reason: string) => reason.replace(/_/g, ' ');

type TrustedAlertCardProps = { alert: CbAlert; canRemove: boolean; fallbackText: string };

function TrustedAlertCard({ alert, canRemove, fallbackText }: TrustedAlertCardProps) {
  const mx = useMatrixClient();
  const remove = useCbRemove();
  const { navigateRoom } = useRoomNavigate();
  const excerpt = useExcerpt(alert, fallbackText);
  const [opening, setOpening] = useState(false);
  const score = formatScore(alert.score);

  const handleOpen = async () => {
    try {
      if (!mx.getRoom(alert.roomId)) {
        setOpening(true);
        await Promise.race([
          reviveSkippedRoom(mx, alert.roomId),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('timeout')), OPEN_TIMEOUT_MS);
          }),
        ]);
      }
    } catch {
      /* navigate anyway: the room page explains what it can */
    } finally {
      setOpening(false);
    }
    navigateRoom(alert.roomId, alert.eventId);
  };

  return (
    <Box
      direction="Column"
      gap="200"
      data-cbmod-alert={alert.eventId}
      style={{
        border: `${config.borderWidth.B300} solid ${color.Critical.ContainerLine}`,
        background: color.Critical.Container,
        color: color.Critical.OnContainer,
        borderRadius: config.radii.R400,
        padding: config.space.S300,
        maxWidth: 560,
      }}
    >
      <Box alignItems="Center" gap="200" wrap="Wrap">
        <Icon size="100" src={Icons.Warning} />
        <Text size="L400">
          {alert.level === 'suspect' ? 'Maybe spam' : 'Spam'} in {alert.groupName}
        </Text>
        {score && (
          <Chip size="400" variant="Critical" radii="Pill" outlined data-cbmod-score>
            <Text size="T200">score {score}</Text>
          </Chip>
        )}
      </Box>
      <Text size="T300">
        From <b>{alert.senderName}</b>
        {alert.senderName !== alert.sender && (
          <Text as="span" size="T200" priority="300">
            {' '}
            ({alert.sender})
          </Text>
        )}
      </Text>
      {excerpt && (
        <Text
          size="T300"
          style={{
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            borderLeft: `3px solid ${color.Critical.Main}`,
            paddingLeft: config.space.S200,
            maxHeight: 160,
            overflow: 'hidden',
          }}
          data-cbmod-excerpt
        >
          {excerpt.length > 400 ? `${excerpt.slice(0, 400)}…` : excerpt}
        </Text>
      )}
      {alert.reason && (
        <Text size="T200" priority="300">
          Why: {reasonText(alert.reason)}
        </Text>
      )}
      {alert.deleted && (
        <Text size="T200" priority="300">
          The spam filter already deleted this message.
        </Text>
      )}
      <Box gap="200" wrap="Wrap">
        {canRemove && (
          <Button
            size="400"
            variant="Critical"
            fill="Solid"
            radii="300"
            before={<Icon size="100" src={Icons.Delete} />}
            onClick={() =>
              remove({
                userId: alert.sender,
                name: alert.senderName,
                eventId: alert.eventId,
                roomId: alert.roomId,
              })
            }
            data-cbmod-remove="alert"
          >
            <Text size="B400">
              {alert.deleted ? 'Remove from all groups' : 'Remove from all groups + delete'}
            </Text>
          </Button>
        )}
        <Button
          size="400"
          variant="Secondary"
          fill="Soft"
          radii="300"
          onClick={handleOpen}
          disabled={opening}
          data-cbmod-open
        >
          <Text size="B400">{opening ? 'Opening…' : 'Open message'}</Text>
        </Button>
      </Box>
    </Box>
  );
}

type CbAlertCardProps = {
  alert: CbAlert;
  /** The room this message is in (must be the alert room). */
  inRoomId: string;
  /** Shown instead of the card when the message is not from the real alert room. */
  fallbackText: string;
};

export function CbAlertCard({ alert, inRoomId, fallbackText }: CbAlertCardProps) {
  const mx = useMatrixClient();
  const cb = useCbmod(mx);
  const inRoom = mx.getRoom(inRoomId);
  const trusted = isTrustedAlert({
    alert,
    inRoomId,
    inRoomName: inRoom?.name,
    inRoomJoined: inRoom?.getJoinedMemberCount() ?? 0,
    alertRoomId: cb.alertRoomId,
    groups: cb.access === 'allowed' ? cb.groupIds : undefined,
  });
  if (!trusted) {
    return (
      <Text size="T400" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
        {fallbackText}
      </Text>
    );
  }
  return (
    <TrustedAlertCard
      alert={alert}
      canRemove={cb.access === 'allowed'}
      fallbackText={fallbackText}
    />
  );
}
