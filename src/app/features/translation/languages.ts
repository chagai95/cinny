// Languages offered by the in-app translation feature. These mirror the language packs installed
// on Chagai's offline "Libre"/argos backend (matrix-os/translate/translate.py). The backend can
// also report its installed pairs via GET /langs, but this static list drives the picker UI so it
// works even before the first API call.

export type TranslationLanguage = {
  code: string;
  name: string;
  flag: string;
};

export const TRANSLATION_LANGUAGES: TranslationLanguage[] = [
  { code: 'en', name: 'English', flag: '🇬🇧' },
  { code: 'de', name: 'German', flag: '🇩🇪' },
  { code: 'he', name: 'Hebrew', flag: '🇮🇱' },
  { code: 'it', name: 'Italian', flag: '🇮🇹' },
  { code: 'fr', name: 'French', flag: '🇫🇷' },
  { code: 'es', name: 'Spanish', flag: '🇪🇸' },
  { code: 'ar', name: 'Arabic', flag: '🇸🇦' },
];

const LANG_BY_CODE = new Map(TRANSLATION_LANGUAGES.map((l) => [l.code, l]));

export const langName = (code: string): string =>
  LANG_BY_CODE.get((code || '').toLowerCase())?.name ?? (code || '').toUpperCase();

export const langFlag = (code: string): string =>
  LANG_BY_CODE.get((code || '').toLowerCase())?.flag ?? '🌐';

export const isKnownLang = (code: string): boolean => LANG_BY_CODE.has((code || '').toLowerCase());

export const DEFAULT_TARGET_LANG = 'en';

// Languages offered in "Languages I read" (Settings, Translation). Wider than the list above: this
// is about what he can read, not what the backend can translate into. All are languages the
// in-browser detector knows.
export const READ_LANGUAGE_OPTIONS: { code: string; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'de', name: 'German' },
  { code: 'he', name: 'Hebrew' },
  { code: 'fr', name: 'French' },
  { code: 'it', name: 'Italian' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'ar', name: 'Arabic' },
  { code: 'ru', name: 'Russian' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'pl', name: 'Polish' },
  { code: 'tr', name: 'Turkish' },
  { code: 'fa', name: 'Persian' },
  { code: 'el', name: 'Greek' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'no', name: 'Norwegian' },
  { code: 'cs', name: 'Czech' },
  { code: 'ro', name: 'Romanian' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'hi', name: 'Hindi' },
];

const READ_NAME_BY_CODE = new Map(READ_LANGUAGE_OPTIONS.map((l) => [l.code, l.name]));
export const readLanguageName = (code: string): string =>
  READ_NAME_BY_CODE.get(code) ?? code.toUpperCase();
