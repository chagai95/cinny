// "Translate" in a message's menu (right-click, long-press, the "…" button). Always there for a
// text message — in every chat, whatever the "Show Translate button in this chat" switch says and
// whatever language the message is in. Picking it shows the translation under the message, the
// same as the inline Translate button does.

import React from 'react';
import { Icon, Icons, MenuItem, Text, as } from 'folds';
import { MatrixEvent } from 'matrix-js-sdk';
import { getEventPlainBody, useTranslationSettings } from './useTranslation';
import { showTranslateMenuItem } from './inlineTranslateRule';
import { requestEventTranslation } from './translateRequests';
import * as css from '../room/message/styles.css';

export const MessageTranslateItem = as<
  'button',
  {
    mEvent: MatrixEvent;
    onClose?: () => void;
  }
>(({ mEvent, onClose, ...props }, ref) => {
  const settings = useTranslationSettings();
  const eventId = mEvent.getId();
  const visible = showTranslateMenuItem({
    backendConfigured: Boolean(settings),
    hasText: getEventPlainBody(mEvent) !== null,
  });
  if (!visible || !eventId) return null;

  return (
    <MenuItem
      size="300"
      after={<Icon size="100" src={Icons.Globe} />}
      radii="300"
      onClick={() => {
        requestEventTranslation(eventId);
        onClose?.();
      }}
      {...props}
      ref={ref}
    >
      <Text className={css.MessageMenuItemText} as="span" size="T300" truncate>
        Translate
      </Text>
    </MenuItem>
  );
});
