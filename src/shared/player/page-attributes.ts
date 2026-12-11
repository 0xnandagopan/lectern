/**
 * Attributes the content script sets on `<html>` to report the reading
 * session. Page scripts and tests can read them; the content script never
 * reads them back. Tests use them because they can't see content-script state.
 */
export const ATTR = {
  /** `mounting` | `connected` | `failed` */
  player: 'data-lectern-player',
  /** `scripting` | `style-element` | `none` (see HighlightCssMethod) */
  highlightCss: 'data-lectern-highlight-css',
  /** Number of sentences loaded into the player. */
  sentenceCount: 'data-lectern-sentence-count',
  /** PlayerState */
  state: 'data-lectern-state',
  /** Index of the highlighted sentence, absent when none is. */
  sentence: 'data-lectern-sentence',
  /** `<sentence>:<charIndex>:<charLength>` of the highlighted word. */
  word: 'data-lectern-word',
  /** `<code>: <message>` of the last player error. */
  error: 'data-lectern-error',
} as const;

/** e2e builds only. */
export const E2E_ATTR = {
  /** JSON: widest line box of every sentence, `[x, y, width, height]`. */
  sentenceRects: 'data-lectern-e2e-sentence-rects',
  /** JSON: the text of every span loaded into the player. */
  spans: 'data-lectern-e2e-spans',
  /** JSON: every `sentence-start` index since the last load, in order. */
  started: 'data-lectern-e2e-started',
  /** JSON: when each of those started, in ms since the load. */
  startedMs: 'data-lectern-e2e-started-ms',
  /** Prefix: `<prefix><probe name>` holds a frame probe's JSON result. */
  frameProbe: 'data-lectern-e2e-frame-probe-',
  /** Prefix for probes run in the content script itself. */
  contentProbe: 'data-lectern-e2e-content-probe-',
  /** The page's `userActivation.hasBeenActive` when an autoprobe started. */
  pageActivation: 'data-lectern-e2e-page-activation',
} as const;

/** Event the main world dispatches on `document` to drive an e2e build. */
export const E2E_COMMAND_EVENT = 'lectern-e2e';
