// When is the small "Translate" button shown under a message?
//
// Pure rules, no React and no SDK, so the unit test (scripts/test-inline-translate.mjs) runs them
// as they are. The Android app implements the same spec; the two account-data keys are shared:
//
//   room account data   website.chagai.translate            { "inline": true | false }   absent = false
//   global account data website.chagai.translate.settings   { "read_languages": ["en", ...] }
//
// 1. Off by default: no button in a chat unless its switch is on.
// 2. Switch on: the button shows only when the language of the text is known for sure AND it is
//    not one of the languages he reads. Short, mixed, emoji-only or unsure text gets no button.
// 3. "Translate" in the message menu is always there, and a translation that is already on screen
//    stays (with its "Hide translation" row).

export const ROOM_TRANSLATE_TYPE = 'website.chagai.translate';
export const TRANSLATE_SETTINGS_TYPE = 'website.chagai.translate.settings';

/** Used when the settings key does not exist. Same list in the Android app. */
export const DEFAULT_READ_LANGUAGES: readonly string[] = ['en', 'de', 'he'];

/** The per-chat switch. Anything but a literal `true` is off. */
export const readInlineSwitch = (content: unknown): boolean =>
  typeof content === 'object' &&
  content !== null &&
  (content as { inline?: unknown }).inline === true;

const normalizeCode = (code: unknown): string | undefined => {
  if (typeof code !== 'string') return undefined;
  // "de-CH" / "DE" -> "de"
  const short = code.trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(short) ? short : undefined;
};

/** The "languages I read" list. Key absent or malformed = the default; an empty list is kept. */
export const readLanguages = (content: unknown): string[] => {
  const list =
    typeof content === 'object' && content !== null
      ? (content as { read_languages?: unknown }).read_languages
      : undefined;
  if (!Array.isArray(list)) return [...DEFAULT_READ_LANGUAGES];
  const out: string[] = [];
  list.forEach((code) => {
    const c = normalizeCode(code);
    if (c && !out.includes(c)) out.push(c);
  });
  return out;
};

// ---------------------------------------------------------------------------------------------
// Text preparation

/** Fewer letters than this is never judged ("Merci", "ok danke", "Gracias"). */
export const MIN_LETTERS = 12;
/** Fewer words than this is never judged. */
export const MIN_WORDS = 3;
/** At least this share of the letters must be in one script, else the text counts as mixed. */
export const MIN_SCRIPT_SHARE = 0.85;
/** The detector's score for the winning language must reach this. */
export const MIN_SCORE = 0.6;
/** A language he reads that scores this close to the winner makes the text "mixed / unsure". */
export const READ_LANGUAGE_MARGIN = 0.15;

const URL_RE = /\b(?:https?:\/\/|www\.|mxc:\/\/|matrix:)\S+/gi;
const EMAIL_RE = /\S+@\S+\.\S+/g;
const MATRIX_ID_RE = /[@#!+$][^\s:]+:[\w.-]+/g;
const CODE_BLOCK_RE = /```[\s\S]*?```|`[^`\n]*`/g;
const LETTER_RE = /\p{L}/gu;
const NOT_TEXT_RE = /[^\p{L}\p{M}\s'’-]+/gu;

const SCRIPTS: [string, RegExp][] = [
  ['latin', /\p{Script=Latin}/gu],
  ['hebrew', /\p{Script=Hebrew}/gu],
  ['arabic', /\p{Script=Arabic}/gu],
  ['cyrillic', /\p{Script=Cyrillic}/gu],
  ['greek', /\p{Script=Greek}/gu],
  ['han', /\p{Script=Han}/gu],
  ['kana', /[\p{Script=Hiragana}\p{Script=Katakana}]/gu],
  ['hangul', /\p{Script=Hangul}/gu],
  ['thai', /\p{Script=Thai}/gu],
  ['devanagari', /\p{Script=Devanagari}/gu],
];

const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0;

export type PreparedText = {
  /** Text handed to the detector: no links, addresses, code, digits, emoji or punctuation. */
  clean: string;
  letters: number;
  words: number;
  /** Share of the letters that belong to the most used script (0..1). */
  scriptShare: number;
  /** Why the text cannot be judged, if it cannot. */
  skip?: 'too-short' | 'mixed-scripts';
};

/** Scripts written without spaces: one "word" can be a whole sentence. */
const UNSPACED = new Set(['han', 'kana', 'thai']);

export const prepareText = (text: string): PreparedText => {
  const clean = text
    .slice(0, 2000)
    .replace(CODE_BLOCK_RE, ' ')
    .replace(URL_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(MATRIX_ID_RE, ' ')
    .replace(NOT_TEXT_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const letters = count(clean, LETTER_RE);
  const words = clean.split(' ').filter((w) => count(w, LETTER_RE) > 0).length;
  let top = 0;
  let topScript = '';
  SCRIPTS.forEach(([name, re]) => {
    const n = count(clean, re);
    if (n > top) {
      top = n;
      topScript = name;
    }
  });
  const scriptShare = letters > 0 ? top / letters : 0;
  const prepared: PreparedText = { clean, letters, words, scriptShare };
  const enoughWords = UNSPACED.has(topScript) || words >= MIN_WORDS;
  if (letters < MIN_LETTERS || !enoughWords) prepared.skip = 'too-short';
  else if (scriptShare < MIN_SCRIPT_SHARE) prepared.skip = 'mixed-scripts';
  return prepared;
};

// ---------------------------------------------------------------------------------------------
// Judging the detector's answer

/** What the detector said about one text. Cached per message; independent of the read list. */
export type Detection = {
  /** ISO 639-1 code of the winner, '' when nothing was found. */
  language: string;
  /** The detector's own "this is reliable" flag. */
  reliable: boolean;
  /** Score per language code (0..1). */
  scores: Record<string, number>;
};

export type LanguageVerdict =
  /** For sure a language he does not read: the button may show. */
  | 'foreign'
  /** A language he reads. */
  | 'read'
  /** Too short, mixed, emoji-only, or the detector is not sure. */
  | 'unsure';

export const judgeDetection = (
  detection: Detection | undefined,
  readList: readonly string[]
): LanguageVerdict => {
  if (!detection || !detection.language) return 'unsure';
  const top = detection.language;
  if (readList.includes(top)) return 'read';
  const topScore = detection.scores[top] ?? 0;
  if (!detection.reliable || topScore < MIN_SCORE) return 'unsure';
  // Half English, half German — or Swiss German that looks a bit like Dutch: a language he reads
  // is a close second, so this is not "for sure foreign".
  const readIsClose = readList.some(
    (code) => (detection.scores[code] ?? 0) >= topScore - READ_LANGUAGE_MARGIN
  );
  return readIsClose ? 'unsure' : 'foreign';
};

export type DetectFn = (cleanText: string) => Detection;

/** Text in, verdict out. `detect` is the language library (injected so this file stays pure). */
export const judgeText = (
  text: string,
  readList: readonly string[],
  detect: DetectFn
): LanguageVerdict => {
  const prepared = prepareText(text);
  if (prepared.skip) return 'unsure';
  return judgeDetection(detect(prepared.clean), readList);
};

// ---------------------------------------------------------------------------------------------
// The visibility rule

export type InlineRuleInput = {
  /** This chat's "Show Translate button in this chat" switch. */
  inlineOn: boolean;
  /** undefined = not known yet (detection still running): show nothing. */
  verdict: LanguageVerdict | undefined;
  /** A translation of this message is on screen, loading, or just failed. */
  translationActive: boolean;
};

/** The row under a message (Translate / Hide translation + the language picker). */
export const showInlineTranslateRow = ({
  inlineOn,
  verdict,
  translationActive,
}: InlineRuleInput): boolean => translationActive || (inlineOn && verdict === 'foreign');

/** "Translate" in the message menu: every text message, whatever the switch and the language. */
export const showTranslateMenuItem = (input: {
  backendConfigured: boolean;
  hasText: boolean;
}): boolean => input.backendConfigured && input.hasText;
