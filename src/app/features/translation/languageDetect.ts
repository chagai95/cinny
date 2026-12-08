// Language detection for the inline Translate button — in the browser, on this device. The
// message text is never sent anywhere for this (the detector is a word-fragment table that ships
// with the app: the `eld` package, "extrasmall" table, 60 languages).
//
// The table is ~0.9 MB (~0.28 MB gzipped), so it is loaded lazily: only the first time a chat with
// the "Show Translate button in this chat" switch on shows a message. It is not part of the
// start-up bundle.
//
// Results are cached per message, so scrolling never detects the same message twice, and nothing
// here blocks rendering: `peekDetection` answers at once from the cache (or undefined), and
// `detectForEvent` fills the cache in the background.

import { prepareText } from './inlineTranslateRule';
import type { Detection, DetectFn } from './inlineTranslateRule';

type EldModule = {
  eld: {
    detect: (text: string) => {
      language: string;
      getScores: () => Record<string, number>;
      isReliable: () => boolean;
    };
  };
};

let detectorPromise: Promise<DetectFn> | undefined;

/** The loader, replaceable in tests. */
let importDetector = (): Promise<EldModule> => import('eld/extrasmall') as Promise<EldModule>;
export const setDetectorImportForTests = (fn: typeof importDetector): void => {
  importDetector = fn;
  detectorPromise = undefined;
};

export const loadDetector = (): Promise<DetectFn> => {
  if (!detectorPromise) {
    detectorPromise = importDetector().then(
      ({ eld }): DetectFn =>
        (text) => {
          const result = eld.detect(text);
          return {
            language: result.language,
            reliable: result.isReliable(),
            scores: result.getScores(),
          };
        }
    );
    // A failed download (offline) must not be remembered for ever.
    detectorPromise.catch(() => {
      detectorPromise = undefined;
    });
  }
  return detectorPromise;
};

const NOTHING: Detection = { language: '', reliable: false, scores: {} };

/** Detect one text. Never throws; too short / mixed text is answered without the library. */
export const detectText = async (text: string): Promise<Detection> => {
  const prepared = prepareText(text);
  if (prepared.skip) return NOTHING;
  const detect = await loadDetector();
  return detect(prepared.clean);
};

// Per-message cache. Keyed by event id; the text is kept so an edited message is detected again.
const MAX_CACHED = 4000;
const cache = new Map<string, { text: string; detection: Detection }>();
const running = new Map<string, Promise<Detection>>();

/** The cached answer for this message, or undefined when it is not known (yet). */
export const peekDetection = (eventId: string, text: string): Detection | undefined => {
  const hit = cache.get(eventId);
  if (hit && hit.text === text) return hit.detection;
  // Nothing to wait for: answer short / mixed text at once, without loading the library.
  if (prepareText(text).skip) return NOTHING;
  return undefined;
};

/** Detect (once) and cache. Resolves with the answer; a failed library load resolves "nothing". */
export const detectForEvent = (eventId: string, text: string): Promise<Detection> => {
  const known = peekDetection(eventId, text);
  if (known) return Promise.resolve(known);
  const key = `${eventId}\n${text}`;
  const inFlight = running.get(key);
  if (inFlight) return inFlight;
  const job = detectText(text)
    .then((detection) => {
      if (cache.size >= MAX_CACHED) {
        // drop the oldest quarter (Map keeps insertion order)
        Array.from(cache.keys())
          .slice(0, MAX_CACHED / 4)
          .forEach((k) => cache.delete(k));
      }
      cache.set(eventId, { text, detection });
      return detection;
    })
    // not cached: the next message that asks tries the download again
    .catch(() => NOTHING)
    .finally(() => {
      running.delete(key);
    });
  running.set(key, job);
  return job;
};

export const clearDetectionCacheForTests = (): void => {
  cache.clear();
  running.clear();
};
