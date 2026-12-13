// In a Connect Bern group's member profile, from the server's history (/cbmod/member):
// a plain summary (first joined, current membership + adder, removed before, left, admin), then
// one section per CB group with every event and a small "how we know" label, plus the
// "Remove from all CB groups" button. "unknown" is said honestly when the history has no answer.

import React, { useEffect, useState } from 'react';
import { Box, Button, Icon, Icons, Spinner, Text, config } from 'folds';
import { Room } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { useSetting } from '../../state/hooks/settings';
import { settingsAtom } from '../../state/settings';
import { timeDayMonYear } from '../../utils/time';
import { getMemberDisplayName } from '../../utils/room';
import { getMxIdLocalPart } from '../../utils/matrix';
import { CutoutCard } from '../../components/cutout-card';
import {
  CbMemberInfo as Info,
  describeAdded,
  describeAdmin,
  groupTimelineRows,
  isCbGroup,
  memberSummary,
} from './cbmodCore';
import type { CbMemberGroupInfo } from './cbmodCore';
import { fetchCbMember } from './cbmodApi';
import { useCbmod } from './useCbmod';
import { useCbRemove } from './CbRemoveToasts';

type State =
  | { status: 'loading' }
  | { status: 'ok'; info: Info }
  | { status: 'error'; message: string };

export function CbMemberInfo({ room, userId }: { room: Room; userId: string }) {
  const mx = useMatrixClient();
  const cb = useCbmod(mx);
  const remove = useCbRemove();
  const [dateFormatString] = useSetting(settingsAtom, 'dateFormatString');
  const [state, setState] = useState<State>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // collapsed by default: the full history is long and made the profile popout overflow the screen
  const [expanded, setExpanded] = useState(false);
  const show =
    cb.access === 'allowed' && isCbGroup(room.roomId, cb.groupIds) && userId !== mx.getUserId();

  useEffect(() => {
    if (!show) return undefined;
    const ctrl = new AbortController();
    setState({ status: 'loading' });
    fetchCbMember(mx, userId, room.roomId, ctrl.signal)
      .then((info) => setState({ status: 'ok', info }))
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted)
          setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => ctrl.abort();
  }, [mx, userId, room.roomId, show, attempt]);

  if (!show) return null;

  const nameOf = (id: string) => {
    if (id === mx.getUserId()) return 'you';
    return (
      getMemberDisplayName(room, id) ?? mx.getUser(id)?.displayName ?? getMxIdLocalPart(id) ?? id
    );
  };
  const date = (ms: number) => timeDayMonYear(ms, dateFormatString);
  const name = getMemberDisplayName(room, userId) ?? getMxIdLocalPart(userId) ?? userId;

  const info = state.status === 'ok' ? state.info : undefined;
  // his own accounts: a removal by them is "by you" (on the phone or with this tool)
  const myId = mx.getUserId();
  const mine = new Set([...(myId ? [myId] : []), '@stayinginbern:chagai.website']);
  const groupNetworks = new Map(cb.groups.map((g) => [g.roomId, g.networks]));
  const summary = info
    ? memberSummary({ info, roomId: room.roomId, groupNetworks, nameOf, date, mine })
    : [];
  // One section per group: this group first, then the other CB groups they are in, then groups
  // they only appear in through the history (removed / left earlier).
  type Section = { roomId: string; name: string; current?: CbMemberGroupInfo };
  const sections: Section[] = [];
  if (info) {
    const cur = [...info.groups].sort(
      (a, b) => Number(b.roomId === room.roomId) - Number(a.roomId === room.roomId)
    );
    cur.forEach((g) => sections.push({ roomId: g.roomId, name: g.groupName, current: g }));
    if (!sections.some((x) => x.roomId === room.roomId))
      sections.unshift({ roomId: room.roomId, name: room.name ?? 'This group' });
    info.pastGroups.forEach((g) => {
      if (!sections.some((x) => x.roomId === g.roomId))
        sections.push({ roomId: g.roomId, name: g.groupName });
    });
    info.history.forEach((h) => {
      if (h.roomId && !sections.some((x) => x.roomId === h.roomId))
        sections.push({ roomId: h.roomId, name: h.groupName ?? h.roomId });
    });
  }

  return (
    <CutoutCard style={{ padding: config.space.S300 }} variant="SurfaceVariant" data-cbmod-member>
      <Box direction="Column" gap="200">
        <Text size="L400">Connect Bern{info?.networkId ? ` · ${info.networkId}` : ''}</Text>
        {state.status === 'loading' && (
          <Box alignItems="Center" gap="200">
            <Spinner size="100" variant="Secondary" />
            <Text size="T200">Looking up who added them…</Text>
          </Box>
        )}
        {state.status === 'error' && (
          <Box alignItems="Center" gap="200">
            <Text size="T200">Could not load the history ({state.message}).</Text>
            <Button
              size="300"
              variant="Secondary"
              fill="Soft"
              radii="300"
              onClick={() => setAttempt((n) => n + 1)}
            >
              <Text size="B300">Try again</Text>
            </Button>
          </Box>
        )}
        {summary.length > 0 && (
          <Box direction="Column" gap="100" data-cbmod-summary>
            {summary.map((line, i) => (
              <Text
                key={line}
                size="T300"
                style={!expanded && i >= 2 ? { display: 'none' } : undefined}
                data-cbmod-extra={i >= 2 ? '' : undefined}
              >
                {line}
              </Text>
            ))}
          </Box>
        )}
        {state.status === 'ok' && (
          <Box
            direction="Column"
            gap="300"
            style={expanded ? undefined : { display: 'none' }}
            data-cbmod-sections
          >
            {sections.map((sec) => {
              const timeline = groupTimelineRows(
                info?.history ?? [],
                sec.roomId,
                nameOf,
                date,
                mine
              );
              const admin = sec.current ? describeAdmin(sec.current, nameOf, date) : undefined;
              const isHere = sec.roomId === room.roomId;
              return (
                <Box key={sec.roomId} direction="Column" gap="100" data-cbmod-group={sec.roomId}>
                  <Text size="T300">
                    <b>{sec.name}</b>
                    {isHere ? ' (this group)' : ''}
                    {!sec.current ? ' — not in it now' : ''}
                  </Text>
                  {sec.current && (
                    <Text size="T300" data-cbmod-added={isHere ? '' : undefined}>
                      {describeAdded(sec.current, nameOf, date)}
                    </Text>
                  )}
                  {!sec.current && isHere && (
                    <Text size="T300" data-cbmod-added>
                      How they got in: unknown
                    </Text>
                  )}
                  {admin && (
                    <Text size="T300" data-cbmod-admin={isHere ? '' : undefined}>
                      {admin}
                    </Text>
                  )}
                  {timeline.length > 0 ? (
                    <Box
                      direction="Column"
                      gap="50"
                      style={{ paddingLeft: config.space.S200 }}
                      data-cbmod-timeline
                    >
                      {timeline.map((row, i) => (
                        // eslint-disable-next-line react/no-array-index-key
                        <Text key={i} size="T200" priority="300" data-cbmod-history>
                          {row.text}{' '}
                          <span
                            data-cbmod-how
                            style={{
                              fontSize: '0.85em',
                              opacity: 0.75,
                              border: '1px solid currentColor',
                              borderRadius: 6,
                              padding: '0 4px',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {row.how}
                          </span>
                        </Text>
                      ))}
                    </Box>
                  ) : (
                    <Text size="T200" priority="300">
                      No earlier changes recorded for this group.
                    </Text>
                  )}
                </Box>
              );
            })}
          </Box>
        )}
        {info?.protected && (
          <Text size="T200" priority="300" data-cbmod-protected>
            Protected{info.protectedReason ? `: ${info.protectedReason}` : ''}.
          </Text>
        )}
        {state.status === 'ok' && (
          <Box>
            <Button
              size="300"
              variant="Secondary"
              fill="None"
              radii="300"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              data-cbmod-toggle={expanded ? 'less' : 'more'}
            >
              <Text size="B300">{expanded ? 'Show less ▴' : 'Show more ▾'}</Text>
            </Button>
          </Box>
        )}
        <Box>
          <Button
            size="300"
            variant="Critical"
            fill="Soft"
            radii="300"
            before={<Icon size="50" src={Icons.Prohibited} />}
            onClick={() => remove({ userId, name, eventId: null, roomId: room.roomId })}
            data-cbmod-remove="member"
          >
            <Text size="B300">Remove from all CB groups</Text>
          </Button>
        </Box>
      </Box>
    </CutoutCard>
  );
}
