// The "Removing <name>… Undo" toast (5 s) and, after the server answered, the per-group result.
// Mounted once for the whole app (ClientNonUIFeatures); every remove button goes through
// useCbRemove() → the one queue, so the same person is never sent twice.

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Icon, IconButton, Icons, Spinner, Text, color, config } from 'folds';
import type { MatrixClient } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { postCbRemove } from './cbmodApi';
import { summarizeRemoveResult } from './cbmodCore';
import { RemoveItem, RemoveQueue, RemoveTarget, createRemoveQueue } from './removeQueue';

const queues = new WeakMap<MatrixClient, RemoveQueue>();

export const getRemoveQueue = (mx: MatrixClient): RemoveQueue => {
  let q = queues.get(mx);
  if (!q) {
    q = createRemoveQueue((t) => postCbRemove(mx, t));
    queues.set(mx, q);
  }
  return q;
};

/** request({userId, name, eventId?, roomId?}) → starts the 5 s Undo countdown. */
export const useCbRemove = (): ((t: RemoveTarget) => number | undefined) => {
  const mx = useMatrixClient();
  return (t) => getRemoveQueue(mx).request(t);
};

function Countdown({ item }: { item: RemoveItem }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const h = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(h);
  }, []);
  const left = Math.max(0, Math.ceil((item.startedAt + item.undoMs - Date.now()) / 1000));
  return <span data-cbmod-countdown={left}>{left}</span>;
}

const toneColor = (tone: string) => {
  if (tone === 'success') return color.Success.Main;
  if (tone === 'partial') return color.Warning.Main;
  return color.Critical.Main;
};

function ToastItem({ item, queue }: { item: RemoveItem; queue: RemoveQueue }) {
  const base: React.CSSProperties = {
    background: color.Surface.Container,
    color: color.Surface.OnContainer,
    border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
    borderRadius: config.radii.R400,
    padding: config.space.S300,
    boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
    pointerEvents: 'auto',
  };

  if (item.phase === 'pending') {
    return (
      <Box style={base} alignItems="Center" gap="300" data-cbmod-toast="pending">
        <Box grow="Yes" direction="Column">
          <Text size="T300">
            Removing <b>{item.name}</b> from all Connect Bern groups
            {item.eventId ? ' and deleting the message' : ''}… <Countdown item={item} />
          </Text>
        </Box>
        <Button
          size="300"
          variant="Primary"
          fill="Solid"
          radii="300"
          onClick={() => queue.undo(item.id)}
          data-cbmod-undo
        >
          <Text size="B300">Undo</Text>
        </Button>
      </Box>
    );
  }

  if (item.phase === 'sending') {
    return (
      <Box style={base} alignItems="Center" gap="300" data-cbmod-toast="sending">
        <Spinner size="200" variant="Secondary" />
        <Text size="T300">
          Removing <b>{item.name}</b>…
        </Text>
      </Box>
    );
  }

  if (item.phase === 'undone') {
    return (
      <Box style={base} alignItems="Center" gap="300" data-cbmod-toast="undone">
        <Box grow="Yes">
          <Text size="T300">
            Cancelled — <b>{item.name}</b> was not removed.
          </Text>
        </Box>
        <IconButton
          size="300"
          radii="300"
          onClick={() => queue.dismiss(item.id)}
          aria-label="Close"
        >
          <Icon size="100" src={Icons.Cross} />
        </IconButton>
      </Box>
    );
  }

  const summary =
    item.phase === 'done' && item.result
      ? summarizeRemoveResult(item.name, item.result)
      : {
          tone: 'failure' as const,
          title: `${item.name} was not removed`,
          lines: [`The moderation service did not answer: ${item.error ?? 'unknown error'}`],
        };
  const canForce =
    item.phase === 'done' && !!item.result?.refused && !!item.result.forceAllowed && !item.force;

  return (
    <Box
      style={{ ...base, borderLeft: `4px solid ${toneColor(summary.tone)}` }}
      direction="Column"
      gap="200"
      data-cbmod-toast="result"
      data-cbmod-tone={summary.tone}
    >
      <Box alignItems="Start" gap="200">
        <Box grow="Yes">
          <Text size="L400">{summary.title}</Text>
        </Box>
        <IconButton
          size="300"
          radii="300"
          onClick={() => queue.dismiss(item.id)}
          aria-label="Close"
        >
          <Icon size="100" src={Icons.Cross} />
        </IconButton>
      </Box>
      <Box direction="Column" gap="100" style={{ maxHeight: '40vh', overflowY: 'auto' }}>
        {summary.lines.map((line, i) => (
          // eslint-disable-next-line react/no-array-index-key
          <Text key={i} size="T200" data-cbmod-result-line>
            {line}
          </Text>
        ))}
      </Box>
      {canForce && (
        <Box gap="200">
          <Button
            size="300"
            variant="Critical"
            fill="Soft"
            radii="300"
            onClick={() =>
              queue.request({
                userId: item.userId,
                name: item.name,
                eventId: item.eventId,
                roomId: item.roomId,
                force: true,
              })
            }
          >
            <Text size="B300">Remove anyway</Text>
          </Button>
        </Box>
      )}
    </Box>
  );
}

export function CbRemoveToasts() {
  const mx = useMatrixClient();
  const queue = getRemoveQueue(mx);
  const items = useSyncExternalStore(queue.subscribe, queue.items);

  // "Cancelled" disappears after a few seconds, a clean success after 15 s; anything that
  // failed or was refused stays until closed.
  useEffect(() => {
    const undone = items.filter((i) => i.phase === 'undone');
    const fine = items.filter(
      (i) =>
        i.phase === 'done' && i.result && summarizeRemoveResult(i.name, i.result).tone === 'success'
    );
    if (undone.length === 0 && fine.length === 0) return undefined;
    const h1 = setTimeout(() => undone.forEach((i) => queue.dismiss(i.id)), 4000);
    const h2 = setTimeout(() => fine.forEach((i) => queue.dismiss(i.id)), 15000);
    return () => {
      clearTimeout(h1);
      clearTimeout(h2);
    };
  }, [items, queue]);

  if (items.length === 0) return null;
  // On document.body, above every popup / profile card / dialog (they live in #portalContainer),
  // so the Undo is always reachable.
  return createPortal(
    <div
      style={{
        position: 'fixed',
        left: '50%',
        // top, so it never covers the message box at the bottom
        top: config.space.S400,
        transform: 'translateX(-50%)',
        width: 'min(480px, calc(100vw - 32px))',
        zIndex: 2147483000,
        display: 'flex',
        flexDirection: 'column',
        gap: config.space.S200,
        pointerEvents: 'none',
      }}
      role="status"
      aria-live="polite"
      data-cbmod-toasts
    >
      {items.map((item) => (
        <ToastItem key={item.id} item={item} queue={queue} />
      ))}
    </div>,
    document.body
  );
}
