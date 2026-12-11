/*!
 * Text clean-up for the built-in voice. `prepareText` follows
 * `UnicodeProcessor.preprocessText` in Supertonic's web example
 * (https://github.com/supertone-oss-archive/supertonic, web/helper.js):
 *
 * Copyright (c) 2025 Supertone Inc.
 * Licensed under the MIT License. See THIRD_PARTY_NOTICES.txt.
 */

/** Longest text the model takes at once (Supertonic's own limit for these languages). */
export const MAX_MODEL_CHARS = 300;

const EMOJI =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu;

const REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  ['–', '-'],
  ['‑', '-'],
  ['—', '-'],
  ['_', ' '],
  ['“', '"'],
  ['”', '"'],
  ['‘', "'"],
  ['’', "'"],
  ['´', "'"],
  ['`', "'"],
  ['[', ' '],
  [']', ' '],
  ['|', ' '],
  ['/', ' '],
  ['#', ' '],
  ['→', ' '],
  ['←', ' '],
  ['@', ' at '],
  ['e.g.,', 'for example, '],
  ['i.e.,', 'that is, '],
];

const ENDS_WITH_PUNCTUATION = /[.!?;:,'"')\]}…。」』】〉》›»]$/u;

/**
 * Normalizes text the way the model was trained to read it and wraps it in
 * the language tag. Returns null when nothing speakable is left.
 */
export function prepareText(text: string, lang: string): string | null {
  let out = text.normalize('NFKD').replace(EMOJI, '');
  for (const [from, to] of REPLACEMENTS) out = out.replaceAll(from, to);
  out = out
    .replace(/[♥☆♡©\\]/g, '')
    .replace(/ ([,.!?;:'])/g, '$1')
    .replace(/"{2,}/g, '"')
    .replace(/'{2,}/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(out)) return null;
  if (!ENDS_WITH_PUNCTUATION.test(out)) out += '.';
  return `<${lang}>${out}</${lang}>`;
}

/**
 * Splits text into pieces the model can take: at sentence ends first, then
 * at commas or spaces for a sentence that is still too long.
 */
export function chunkForModel(text: string, maxChars = MAX_MODEL_CHARS): string[] {
  const sentences = text
    .split(/(?<=[.!?…])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const push = (piece: string) => {
    if (!current) current = piece;
    else if (current.length + 1 + piece.length <= maxChars) current += ` ${piece}`;
    else {
      chunks.push(current);
      current = piece;
    }
  };
  for (const sentence of sentences) {
    if (sentence.length <= maxChars) {
      push(sentence);
      continue;
    }
    for (const part of splitLong(sentence, maxChars)) push(part);
  }
  if (current) chunks.push(current);
  return chunks;
}

function splitLong(sentence: string, maxChars: number): string[] {
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    const comma = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '));
    const space = window.lastIndexOf(' ');
    const cut = comma >= maxChars / 2 ? comma + 1 : space >= maxChars / 2 ? space : maxChars;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
