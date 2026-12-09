// Settings ▸ Notifications ▸ "Connect Bern spam alerts": the switch the server reads
// (global account data website.chagai.cbmod.settings {"spam_alerts": bool}, shared with the
// Android app). Follows changes made on another device live. Hidden for any other account.

import React, { useCallback, useEffect, useState } from 'react';
import { Box, Switch, Text, color } from 'folds';
import { ClientEvent, MatrixEvent } from 'matrix-js-sdk';
import { useMatrixClient } from '../../hooks/useMatrixClient';
import { SequenceCard } from '../../components/sequence-card';
import { SettingTile } from '../../components/setting-tile';
import { SequenceCardStyle } from '../settings/styles.css';
import { CBMOD_SETTINGS_TYPE, readSpamAlerts } from './cbmodCore';
import { useCbmod } from './useCbmod';

export const useSpamAlertsSetting = (): [boolean, (on: boolean) => Promise<void>] => {
  const mx = useMatrixClient();
  const read = useCallback(
    () => readSpamAlerts(mx.getAccountData(CBMOD_SETTINGS_TYPE as never)?.getContent()),
    [mx]
  );
  const [value, setValue] = useState(read);
  useEffect(() => {
    const onAccountData = (event: MatrixEvent) => {
      if (event.getType() === CBMOD_SETTINGS_TYPE) setValue(readSpamAlerts(event.getContent()));
    };
    setValue(read());
    mx.on(ClientEvent.AccountData, onAccountData);
    return () => {
      mx.removeListener(ClientEvent.AccountData, onAccountData);
    };
  }, [mx, read]);
  const set = useCallback(
    async (on: boolean) => {
      const previous = read();
      setValue(on);
      try {
        // keep whatever else the server / the other app stored under the same key
        const current = mx.getAccountData(CBMOD_SETTINGS_TYPE as never)?.getContent() ?? {};
        await mx.setAccountData(
          CBMOD_SETTINGS_TYPE as never,
          {
            ...current,
            spam_alerts: on,
          } as never
        );
      } catch (e) {
        setValue(previous);
        throw e;
      }
    },
    [mx, read]
  );
  return [value, set];
};

export function CbSpamAlertsSetting() {
  const mx = useMatrixClient();
  const cb = useCbmod(mx);
  const [on, setOn] = useSpamAlertsSetting();
  const [error, setError] = useState<string>();
  if (cb.access !== 'allowed') return null;
  return (
    <Box direction="Column" gap="100" data-cbmod-setting>
      <Text size="L400">Connect Bern</Text>
      <SequenceCard
        className={SequenceCardStyle}
        variant="SurfaceVariant"
        direction="Column"
        gap="400"
      >
        <SettingTile
          title="Connect Bern spam alerts"
          description="Get an alert in the chat “🚨 Connect Bern spam alerts” (and a notification) when a message in a Connect Bern group looks like spam, with a button to remove the sender from all groups and delete the message. On unless you switch it off."
          after={
            <Switch
              value={on}
              onChange={(next: boolean) => {
                setError(undefined);
                setOn(next).catch((e: unknown) =>
                  setError(e instanceof Error ? e.message : 'Could not save')
                );
              }}
            />
          }
        />
        {error && (
          <Text size="T200" style={{ color: color.Critical.Main }}>
            Could not save: {error}
          </Text>
        )}
      </SequenceCard>
    </Box>
  );
}
