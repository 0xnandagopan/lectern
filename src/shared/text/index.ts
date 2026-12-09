/**
 * Text pipeline entry: Readability → TextMap → sentences and words → chunks.
 *
 * ```ts
 * const model = buildReadingModel(document);
 * const s = model.sentences[0];
 * CSS.highlights.set('lectern-sentence', new Highlight(model.textMap.rangeFor(s.start, s.end)));
 * ```
 */
import { chunkSentences } from './chunk';
import { extractScope } from './extract';
import { segment } from './segment';
import { buildTextMap, type TextMap } from './text-map';
import type { Chunk, ExtractionInfo, ReadingOptions, Sentence, Word } from './types';

export interface ReadingModel {
  textMap: TextMap;
  sentences: Sentence[];
  words: Word[];
  chunks: Chunk[];
  extraction: ExtractionInfo;
}

export function buildReadingModel(doc: Document, options: ReadingOptions = {}): ReadingModel {
  const ruleOptions = {
    readFigureCaptions: options.readFigureCaptions ?? false,
    readTables: options.readTables ?? false,
    readFootnotes: options.readFootnotes ?? true,
    lang: options.lang,
  };
  let scope = extractScope(doc, options.useReadability ?? true);
  let textMap = buildTextMap(doc, scope, ruleOptions);
  if (scope.retained && textMap.text.length === 0) {
    // Everything Readability kept was skipped (hidden, code, tables).
    scope = extractScope(doc, false);
    scope.info.fallbackReason = 'no-live-text';
    textMap = buildTextMap(doc, scope, ruleOptions);
  }
  const { sentences, words } = segment(textMap);
  const chunks = chunkSentences(textMap, sentences, {
    maxChars: options.maxChunkChars,
    maxSentences: options.maxChunkSentences,
  });
  return { textMap, sentences, words, chunks, extraction: scope.info };
}

export { TextMap } from './text-map';
export { sentenceIndexAt, sentenceSpans } from './segment';
export { chunkSentences, type ChunkOptions } from './chunk';
export * from './types';
