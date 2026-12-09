import React from 'react';
import { Box, Switch, Text } from 'folds';
import { SequenceCard } from '../../components/sequence-card';
import { SettingTile } from '../../components/setting-tile';
import { SequenceCardStyle } from '../settings/styles.css';
import { useRoom } from '../../hooks/useRoom';
import { useRoomShowEvents } from './useRoomShowEvents';

/** Room settings → General → "Chat history": the per-chat "Show room events" switch. */
export function RoomShowEventsSetting() {
  const room = useRoom();
  const { showEvents, setShowEvents } = useRoomShowEvents(room);

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Chat history</Text>
      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column">
        <SettingTile
          title="Show room events in this chat"
          description="Joins, leaves, name and picture changes, and WhatsApp notices like “sent message history”. Off: they are hidden and real messages stay. Shared with your other devices (also the Android app)."
          after={
            <Switch
              variant="Primary"
              value={showEvents}
              onChange={(v) => {
                setShowEvents(v).catch(() => undefined);
              }}
            />
          }
        />
      </SequenceCard>
    </Box>
  );
}
