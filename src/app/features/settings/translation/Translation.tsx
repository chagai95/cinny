import React, { MouseEventHandler, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  Icon,
  IconButton,
  Icons,
  Menu,
  MenuItem,
  PopOut,
  RectCords,
  Scroll,
  Switch,
  Text,
  config,
} from 'folds';
import FocusTrap from '../../../components/focus-trap';
import { Page, PageContent, PageHeader } from '../../../components/page';
import { SequenceCard } from '../../../components/sequence-card';
import { SettingTile } from '../../../components/setting-tile';
import { SequenceCardStyle } from '../styles.css';
import { stopPropagation } from '../../../utils/keyboard';
import { useTranslationConfig, useTranslationSettings } from '../../translation/useTranslation';
import {
  READ_LANGUAGE_OPTIONS,
  TRANSLATION_LANGUAGES,
  langFlag,
  langName,
  readLanguageName,
} from '../../translation/languages';
import { useReadLanguages } from '../../translation/useInlineTranslate';

type LanguageSelectProps = {
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
};
function LanguageSelect({ value, onChange, disabled }: LanguageSelectProps) {
  const [anchor, setAnchor] = useState<RectCords>();
  const openMenu: MouseEventHandler<HTMLButtonElement> = (evt) => {
    setAnchor(evt.currentTarget.getBoundingClientRect());
  };
  const close = () => setAnchor(undefined);

  return (
    <PopOut
      anchor={anchor}
      position="Bottom"
      align="End"
      content={
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: close,
            clickOutsideDeactivates: true,
            escapeDeactivates: stopPropagation,
          }}
        >
          <Menu>
            <Box direction="Column" gap="100" style={{ padding: config.space.S100 }}>
              {TRANSLATION_LANGUAGES.map((lang) => (
                <MenuItem
                  key={lang.code}
                  size="300"
                  variant={lang.code === value ? 'Primary' : 'Surface'}
                  radii="300"
                  before={<Text size="T300">{lang.flag}</Text>}
                  onClick={() => {
                    onChange(lang.code);
                    close();
                  }}
                >
                  <Text size="T300">{lang.name}</Text>
                </MenuItem>
              ))}
            </Box>
          </Menu>
        </FocusTrap>
      }
    >
      <Button
        size="300"
        variant="Secondary"
        outlined
        fill="Soft"
        radii="300"
        disabled={disabled}
        after={<Icon size="300" src={Icons.ChevronBottom} />}
        onClick={openMenu}
      >
        <Text size="T300">{`${langFlag(value)} ${langName(value)}`}</Text>
      </Button>
    </PopOut>
  );
}

function AutoTranslate() {
  const settings = useTranslationSettings();
  const { config: tconfig, setGlobalAuto, setGlobalTargetLang } = useTranslationConfig();

  const configured = Boolean(settings);

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Auto-translate</Text>

      {!configured && (
        <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column">
          <SettingTile
            title="Translation backend not configured"
            description="No translation endpoint is set in the app config, so translation is unavailable. Ask the server admin to set the translation.endpoint in config.json."
          />
        </SequenceCard>
      )}

      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column">
        <SettingTile
          title="Auto-translate all messages everywhere"
          description="Automatically translate every incoming message into your chosen language, in all chats. Runs on your own server (offline) — nothing is sent to a cloud translator. You can still translate any single message on demand from its menu (right-click or long-press)."
          after={
            <Switch
              variant="Primary"
              disabled={!configured}
              value={Boolean(tconfig.globalAuto)}
              onChange={(v) => setGlobalAuto(v)}
            />
          }
        />
      </SequenceCard>

      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column">
        <SettingTile
          title="Translate into"
          description="The language messages are translated into (both for auto-translate and as the default for the per-message Translate button)."
          after={
            <LanguageSelect
              value={tconfig.globalTargetLang ?? 'en'}
              onChange={(code) => setGlobalTargetLang(code)}
              disabled={!configured}
            />
          }
        />
      </SequenceCard>

      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column">
        <SettingTile
          title="Per-chat control"
          description="Auto-translate can also be turned on or off for a single chat from that chat's room settings, overriding this global setting."
        />
      </SequenceCard>
    </Box>
  );
}

function TranslateButton() {
  const { languages, setLanguages } = useReadLanguages();
  // a code set from another device that is not in the list still gets its chip
  const extra = languages.filter((code) => !READ_LANGUAGE_OPTIONS.some((l) => l.code === code));
  const options = [...READ_LANGUAGE_OPTIONS, ...extra.map((code) => ({ code, name: '' }))];
  const toggle = (code: string) => {
    const next = languages.includes(code)
      ? languages.filter((c) => c !== code)
      : [...languages, code];
    setLanguages(next).catch(() => undefined);
  };

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Translate button</Text>

      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column">
        <SettingTile
          title="Translate button under messages"
          description="Off in every chat until you turn it on for a chat: open the chat's settings, General, Show Translate button in this chat. Even then it only shows under messages in a language you do not read. Translate is always in a message's menu (right-click or long-press)."
        />
      </SequenceCard>

      <SequenceCard
        className={SequenceCardStyle}
        variant="SurfaceVariant"
        direction="Column"
        gap="400"
      >
        <SettingTile
          title="Languages I read"
          description="Messages in these languages never get a Translate button. The language of a message is worked out on this device; short or mixed messages get no button. Shared with your other devices."
        />
        <Box wrap="Wrap" gap="200" data-read-languages>
          {options.map((lang) => {
            const selected = languages.includes(lang.code);
            return (
              <Chip
                key={lang.code}
                variant={selected ? 'Primary' : 'Secondary'}
                outlined={!selected}
                radii="Pill"
                aria-pressed={selected}
                data-lang={lang.code}
                onClick={() => toggle(lang.code)}
                before={selected ? <Icon size="50" src={Icons.Check} /> : undefined}
              >
                <Text size="T300">{lang.name || readLanguageName(lang.code)}</Text>
              </Chip>
            );
          })}
        </Box>
      </SequenceCard>
    </Box>
  );
}

type TranslationProps = {
  requestClose: () => void;
};
export function Translation({ requestClose }: TranslationProps) {
  return (
    <Page>
      <PageHeader outlined={false}>
        <Box grow="Yes" gap="200">
          <Box grow="Yes" alignItems="Center" gap="200">
            <Text size="H3" truncate>
              Translation
            </Text>
          </Box>
          <Box shrink="No">
            <IconButton onClick={requestClose} variant="Surface">
              <Icon src={Icons.Cross} />
            </IconButton>
          </Box>
        </Box>
      </PageHeader>
      <Box grow="Yes">
        <Scroll hideTrack visibility="Hover">
          <PageContent>
            <Box direction="Column" gap="700">
              <TranslateButton />
              <AutoTranslate />
            </Box>
          </PageContent>
        </Scroll>
      </Box>
    </Page>
  );
}
