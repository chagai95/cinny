import React, { useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Icon, IconButton, Icons, Text, color, config } from 'folds';
import { isUpdateReady, subscribeUpdateReady } from '../../../app-update';

/** "New version ready · Reload" — see app-update.ts. */
export function UpdateBanner() {
  const ready = useSyncExternalStore(subscribeUpdateReady, isUpdateReady);
  const [closed, setClosed] = useState(false);
  if (!ready || closed) return null;

  return createPortal(
    <Box
      role="status"
      alignItems="Center"
      gap="300"
      data-update-banner
      style={{
        position: 'fixed',
        bottom: 88,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 'min(340px, calc(100vw - 32px))',
        zIndex: 8900,
        background: color.Surface.Container,
        color: color.Surface.OnContainer,
        border: `${config.borderWidth.B300} solid ${color.Surface.ContainerLine}`,
        borderRadius: config.radii.R400,
        padding: config.space.S300,
        boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
      }}
    >
      <Box grow="Yes">
        <Text size="T300">New version ready</Text>
      </Box>
      <Button size="300" radii="300" variant="Primary" onClick={() => window.location.reload()}>
        <Text size="B300">Reload</Text>
      </Button>
      <IconButton size="300" radii="300" onClick={() => setClosed(true)} aria-label="Later">
        <Icon size="50" src={Icons.Cross} />
      </IconButton>
    </Box>,
    document.body
  );
}
