// "Translate" for the transcript of a voice or video message. It lives inside the transcript
// popover (which only opens when he asks for the transcript), so it is always available — in every
// chat, whatever the "Show Translate button in this chat" switch says — and never sits next to a
// message. Renders nothing when no translation backend is configured.
//
// The transcript and its translation are untrusted text: shown as plain text only.

import React, { useEffect, useRef, useState } from 'react';
import { Box, Chip, Icon, Icons, Spinner, Text, color } from 'folds';
import { useTranslationConfig, useTranslationSettings } from './useTranslation';
import { TranslateResult, translateText } from './translateApi';
import { DEFAULT_TARGET_LANG, langFlag, langName } from './languages';

type TranscriptTranslateProps = {
  /** The transcript as shown. A better version replaces it; the translation then starts over. */
  text: string;
};

export function TranscriptTranslate({ text }: TranscriptTranslateProps) {
  const settings = useTranslationSettings();
  const { config } = useTranslationConfig();
  const target = config.globalTargetLang || DEFAULT_TARGET_LANG;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [result, setResult] = useState<TranslateResult>();
  const [shown, setShown] = useState(false);
  const abortRef = useRef<AbortController>();

  // a new (better) transcript: the old translation no longer belongs to it
  useEffect(() => {
    abortRef.current?.abort();
    setResult(undefined);
    setShown(false);
    setLoading(false);
    setError(false);
    return () => abortRef.current?.abort();
  }, [text, target]);

  if (!settings || text.trim() === '') return null;

  const handleClick = () => {
    if (shown) {
      setShown(false);
      return;
    }
    if (result) {
      setShown(true);
      return;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    setError(false);
    translateText(settings, text, target, { signal: ctrl.signal })
      .then((r) => {
        if (ctrl.signal.aborted) return;
        setResult(r);
        setShown(true);
        setLoading(false);
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setError(true);
        setLoading(false);
      });
  };

  return (
    <Box direction="Column" gap="200" data-transcript-translate>
      {shown && result && (
        <Box direction="Column" gap="100">
          <Text size="T200" priority="300">
            {`${langFlag(result.target)} ${langName(result.target)} translation`}
            {!result.ok && result.reason === 'same-language' ? ' · already in this language' : ''}
          </Text>
          <Text size="T300" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {result.translated}
          </Text>
        </Box>
      )}
      {error && (
        <Text size="T200" style={{ color: color.Critical.Main }}>
          Could not translate. Try again.
        </Text>
      )}
      <Box>
        <Chip
          variant="Secondary"
          radii="Pill"
          onClick={handleClick}
          before={loading ? <Spinner size="100" /> : <Icon size="50" src={Icons.Globe} />}
        >
          <Text size="B300">{shown ? 'Hide translation' : 'Translate'}</Text>
        </Chip>
      </Box>
    </Box>
  );
}
