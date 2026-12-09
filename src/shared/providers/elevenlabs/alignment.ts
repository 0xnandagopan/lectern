/**
 * Maps ElevenLabs character alignment back onto the text we sent, then groups
 * it into word timings (roadmap M0 question 4).
 *
 * Map `alignment`, not `normalized_alignment`. In every spike probe
 * `alignment` was the input exactly, one entry per code point, with times,
 * even where the model expanded a token ("$1,234.50" is spoken as words but
 * timed per input char). `normalized_alignment` is the text as spoken
 * (padded, straightened, sometimes expanded or transliterated) and has no
 * offset relationship to the input. `refineWithNormalized` uses it only to
 * correct word times around expanded tokens. See references/spike-findings.md.
 *
 * The matcher still tolerates drift: alignment entries that don't match the
 * source are skipped, source characters with no entry get no time, and words
 * with no timed character get times interpolated from their neighbours.
 */
import type { CharAlignment } from './api.ts';
import type { TimingMark } from '../types.ts';

export interface WordSpan {
  /** UTF-16 offsets into the source, [start, end). */
  start: number;
  end: number;
}

export type WordSegmenter = (text: string) => WordSpan[];

export interface WordTiming extends TimingMark {
  /** True when no aligned character fell inside the word and the times were interpolated. */
  estimated: boolean;
}

export interface MappedAlignment {
  /** Per source UTF-16 unit, or null when no alignment entry covered it. */
  charTimes: Array<{ t0: number; t1: number } | null>;
  words: WordTiming[];
  stats: {
    /** Source UTF-16 units covered by an alignment entry. */
    matched: number;
    /** Alignment entries that matched nothing in the source. */
    skippedAlignment: number;
    estimatedWords: number;
    /** The alignment characters joined equal the source exactly. */
    exact: boolean;
  };
}

/** How far ahead the matcher looks to re-synchronise after a mismatch. */
const RESYNC_WINDOW = 64;
/** Alignment entries that must agree before a re-sync point is accepted. */
const RESYNC_RUN = 3;

/** Typographic variants a TTS front end might straighten. */
const FOLD: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'", '′': "'",
  '“': '"', '”': '"', '„': '"', '‟': '"', '″': '"',
  '–': '-', '—': '-', '−': '-', ' ': ' ', ' ': ' ', ' ': ' ',
};

function fold(s: string): string {
  let out = '';
  for (const c of s) out += FOLD[c] ?? c;
  return out.normalize('NFC');
}

function matchesAt(source: string, pos: number, entry: string): boolean {
  if (entry.length === 0) return false;
  if (source.startsWith(entry, pos)) return true;
  return fold(source.slice(pos, pos + entry.length)) === fold(entry);
}

function runMatches(source: string, pos: number, chars: string[], i: number): boolean {
  let p = pos;
  for (let k = 0; k < RESYNC_RUN; k++) {
    const e = chars[i + k];
    if (e === undefined) return k > 0; // a shorter run is fine at the very end
    if (!matchesAt(source, p, e)) return false;
    p += e.length;
  }
  return true;
}

/** Word-like segments from Intl.Segmenter. Swap in the text pipeline's segmenter when it lands. */
export const intlWordSegmenter: WordSegmenter = (text) => {
  const seg = new Intl.Segmenter(undefined, { granularity: 'word' });
  const out: WordSpan[] = [];
  for (const s of seg.segment(text)) {
    if (s.isWordLike) out.push({ start: s.index, end: s.index + s.segment.length });
  }
  return out;
};

export function mapAlignment(
  source: string,
  alignment: CharAlignment,
  segmentWords: WordSegmenter = intlWordSegmenter,
): MappedAlignment {
  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds;
  const ends = alignment.character_end_times_seconds;
  const charTimes: MappedAlignment['charTimes'] = new Array(source.length).fill(null);
  let matched = 0;
  let skippedAlignment = 0;

  let i = 0;
  let p = 0;
  while (i < chars.length && p < source.length) {
    const e = chars[i]!;
    if (matchesAt(source, p, e)) {
      const t = { t0: starts[i] ?? 0, t1: ends[i] ?? starts[i] ?? 0 };
      for (let k = 0; k < e.length; k++) charTimes[p + k] = t;
      matched += e.length;
      p += e.length;
      i++;
      continue;
    }
    // Mismatch: find the nearest (source skip, alignment skip) pair after which
    // a run of entries matches again. Prefer the smallest total skip.
    let best: { dp: number; di: number } | null = null;
    for (let total = 1; total <= RESYNC_WINDOW * 2 && !best; total++) {
      for (let di = 0; di <= Math.min(total, RESYNC_WINDOW); di++) {
        const dp = total - di;
        if (dp > RESYNC_WINDOW) continue;
        if (i + di >= chars.length || p + dp >= source.length) continue;
        if (runMatches(source, p + dp, chars, i + di)) {
          best = { dp, di };
          break;
        }
      }
    }
    if (!best) {
      skippedAlignment += chars.length - i;
      break;
    }
    skippedAlignment += best.di;
    i += best.di;
    p += best.dp;
  }
  if (i < chars.length && p >= source.length) skippedAlignment += chars.length - i;

  const words = timeWords(charTimes, segmentWords(source));
  return {
    charTimes,
    words,
    stats: {
      matched,
      skippedAlignment,
      estimatedWords: words.filter((w) => w.estimated).length,
      exact: chars.join('') === source,
    },
  };
}

function timeWords(
  charTimes: MappedAlignment['charTimes'],
  spans: WordSpan[],
): WordTiming[] {
  const words: Array<WordTiming & { known: boolean }> = spans.map(({ start, end }) => {
    let t0 = Infinity;
    let t1 = -Infinity;
    for (let k = start; k < end; k++) {
      const t = charTimes[k];
      if (!t) continue;
      t0 = Math.min(t0, t.t0);
      t1 = Math.max(t1, t.t1);
    }
    const known = t0 !== Infinity;
    return { start, end, t0: known ? t0 : 0, t1: known ? t1 : 0, estimated: !known, known };
  });

  // Interpolate runs of unknown words between the known neighbours, by length.
  const lastTime = charTimes.reduce((m, t) => (t ? Math.max(m, t.t1) : m), 0);
  for (let a = 0; a < words.length; a++) {
    if (words[a]!.known) continue;
    let b = a;
    while (b < words.length && !words[b]!.known) b++;
    const from = a > 0 ? words[a - 1]!.t1 : 0;
    const to = b < words.length ? words[b]!.t0 : Math.max(lastTime, from);
    const run = words.slice(a, b);
    const total = run.reduce((s, w) => s + (w.end - w.start), 0) || 1;
    let t = from;
    for (const w of run) {
      const d = ((to - from) * (w.end - w.start)) / total;
      w.t0 = t;
      w.t1 = t + d;
      t += d;
    }
    a = b - 1;
  }

  return monotonic(words.map(({ known: _known, ...w }) => w));
}

/** Keeps the timeline monotonic: the sync engine binary-searches on t0. */
function monotonic(words: WordTiming[]): WordTiming[] {
  let floor = 0;
  return words.map((w) => {
    const t0 = Math.max(w.t0, floor);
    const t1 = Math.max(w.t1, t0);
    floor = t0;
    return { ...w, t0, t1 };
  });
}

function wordKey(s: string): string {
  return fold(s).toLowerCase();
}

/**
 * Corrects word times with `normalized_alignment` where the two agree.
 *
 * With `apply_text_normalization: 'on'`, ElevenLabs spreads the time of an
 * expanded token ("12.5%" spoken as "twelve point five percent") over the
 * input characters imprecisely, so the words after it start early (the spike
 * saw "on" 0.6 s before it was spoken). `normalized_alignment` times the words
 * actually spoken. Source words that also appear verbatim in the normalized
 * text, in order (longest common subsequence), take the normalized times.
 * When a word repeats, the match closest to its `alignment` time wins.
 * Words in between keep their relative timing, rescaled into the gap between
 * those anchors. With no anchors the words come back unchanged.
 */
export function refineWithNormalized(
  source: string,
  words: WordTiming[],
  normalized: CharAlignment,
  segmentWords: WordSegmenter = intlWordSegmenter,
): WordTiming[] {
  const normText = normalized.characters.join('');
  // Entry index for every UTF-16 unit of the normalized text.
  const entryAt: number[] = [];
  normalized.characters.forEach((c, i) => {
    for (let k = 0; k < c.length; k++) entryAt.push(i);
  });
  const normWords = segmentWords(normText).map((s) => ({
    key: wordKey(normText.slice(s.start, s.end)),
    t0: normalized.character_start_times_seconds[entryAt[s.start]!] ?? 0,
    t1: normalized.character_end_times_seconds[entryAt[s.end - 1]!] ?? 0,
  }));
  const srcKeys = words.map((w) => wordKey(source.slice(w.start, w.end)));

  // Longest common subsequence over word keys. A repeated word can match
  // more than one spoken word ("100 one-dollar" is spoken "one hundred
  // one-dollar"), so among alignments with the most matches, prefer the one
  // whose matched words sit closest in time to their `alignment` times.
  // Chunks are a few sentences, so n*m stays small.
  const n = srcKeys.length;
  const m = normWords.length;
  const MATCH = 1e6; // one more match always beats any total time distance
  const gain = (i: number, j: number) =>
    srcKeys[i] === normWords[j]!.key ? MATCH - Math.abs(words[i]!.t0 - normWords[j]!.t0) : -Infinity;
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, gain(i, j) + best[i + 1]![j + 1]!);
    }
  }
  const anchorOf: Array<{ t0: number; t1: number } | null> = new Array(n).fill(null);
  let anchors = 0;
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (best[i]![j] === gain(i, j) + best[i + 1]![j + 1]!) {
      anchorOf[i] = { t0: normWords[j]!.t0, t1: normWords[j]!.t1 };
      anchors++;
      i++;
      j++;
    } else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  // Nothing was expanded (every spoken word is a source word), so
  // normalized_alignment adds nothing; or nothing lines up at all
  // (transliterated scripts). Either way, keep the alignment times.
  if (anchors === 0 || anchors === m) return words;

  const out = words.map((w, i) => (anchorOf[i] ? { ...w, ...anchorOf[i]!, estimated: false } : { ...w }));
  // Rescale each run of unanchored words into the gap its anchors leave.
  for (let a = 0; a < n; a++) {
    if (anchorOf[a]) continue;
    let b = a;
    while (b < n && !anchorOf[b]) b++;
    const lo = a > 0 ? out[a - 1]!.t1 : Math.min(words[a]!.t0, out[b]?.t0 ?? Infinity);
    const hi = Math.max(lo, b < n ? out[b]!.t0 : words[b - 1]!.t1);
    const from = words[a]!.t0;
    const to = words[b - 1]!.t1;
    const scale = to > from ? (hi - lo) / (to - from) : 0;
    for (let k = a; k < b; k++) {
      out[k]!.t0 = lo + (words[k]!.t0 - from) * scale;
      out[k]!.t1 = lo + (words[k]!.t1 - from) * scale;
    }
    a = b - 1;
  }
  return monotonic(out);
}

/**
 * Word marks for the text the caller asked for, when the adapter sent a
 * prefix in front of it (an audio tag like "[whispers] "). Marks inside the
 * prefix are dropped and the rest shift back by its length.
 */
export function marksForRequest(words: WordTiming[], prefixLength: number): TimingMark[] {
  return words
    .filter((w) => w.start >= prefixLength)
    .map((w) => ({ start: w.start - prefixLength, end: w.end - prefixLength, t0: w.t0, t1: w.t1 }));
}
