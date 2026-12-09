/**
 * Public types of the text pipeline (architecture.md §3).
 *
 * Every offset is a UTF-16 index into `TextMap.text`, and every span is
 * half-open: `[start, end)`.
 */

export interface ReadingOptions {
  /** Read `<figcaption>` text. Off by default (product-spec §6.1). */
  readFigureCaptions?: boolean;
  /**
   * Read data tables cell by cell. Off by default: data tables are skipped and
   * listed in `TextMap.skipped` so the player can say "Table skipped" later.
   * Layout tables (no `<th>`, `<caption>` or `<thead>`) are always read.
   */
  readTables?: boolean;
  /**
   * Read the endnotes section (`section.footnotes`, `[role=doc-endnotes]`).
   * On by default. Footnote markers in the prose and back-links in the notes
   * are never read.
   */
  readFootnotes?: boolean;
  /** BCP 47 tag for segmentation. Defaults to the nearest `lang` attribute, then `en`. */
  lang?: string;
  /** Run Readability. When false, or when it finds nothing, the pipeline reads `document.body`. */
  useReadability?: boolean;
  /** Character budget per synthesis chunk. Default {@link DEFAULT_MAX_CHUNK_CHARS}. */
  maxChunkChars?: number;
  /** Sentence cap per chunk, for untimed providers (architecture.md §3.4). Default: no cap. */
  maxChunkSentences?: number;
}

/** architecture.md §3.4: `min(provider.maxCharsPerRequest, ~1,500)`. */
export const DEFAULT_MAX_CHUNK_CHARS = 1500;

export type BlockKind =
  | 'heading'
  | 'paragraph'
  | 'quote'
  | 'list-item'
  | 'caption'
  | 'table-cell'
  | 'footnote';

/** A run of text from one block element: a paragraph, heading, list item and so on. */
export interface Block {
  index: number;
  kind: BlockKind;
  /** Heading level 1 to 6. Undefined for other blocks. */
  level?: number;
  /** Language used to segment this block. */
  lang: string;
  start: number;
  end: number;
  /** The live element the text came from. */
  element: Element;
}

/** One piece of a live text node that appears in `TextMap.text`. */
export interface TextSegment {
  node: Text;
  /** Offset of the piece inside `node.data`. */
  nodeOffset: number;
  /** Offset of the piece inside `TextMap.text`. */
  textOffset: number;
  length: number;
}

export type SkipReason =
  | 'code'
  | 'table'
  | 'caption'
  | 'hidden'
  | 'footnote-marker'
  | 'footnotes'
  /** Content of a closed `<details>`. */
  | 'collapsed';

/** A subtree inside the reading scope that the rules left out. */
export interface SkippedContent {
  reason: SkipReason;
  element: Element;
}

export interface Sentence {
  index: number;
  start: number;
  end: number;
  /** `TextMap.text.slice(start, end)`, equal to `rangeFor(start, end).toString()`. */
  text: string;
  blockIndex: number;
  /** Index of the first word in `ReadingModel.words`, and one past the last. */
  wordStart: number;
  wordEnd: number;
}

export interface Word {
  index: number;
  start: number;
  end: number;
  text: string;
  sentenceIndex: number;
}

export interface Chunk {
  index: number;
  start: number;
  end: number;
  /**
   * What to send to the TTS provider: `TextMap.spokenText.slice(start, end)`.
   * Same length and offsets as the source, so provider alignment maps back
   * one to one.
   */
  text: string;
  /** Sentences covered: `[sentenceStart, sentenceEnd)`. */
  sentenceStart: number;
  sentenceEnd: number;
  /** True when the chunk is a piece of one sentence longer than the budget. */
  partial: boolean;
}

export type ExtractionSource = 'readability' | 'body';

export interface ExtractionInfo {
  source: ExtractionSource;
  /** Readability's title, when it ran. */
  title: string | null;
  /** `isProbablyReaderable()` on the live document. */
  probablyReaderable: boolean;
  /** Why the body fallback ran, when it did. */
  fallbackReason?: 'disabled' | 'readability-error' | 'no-article' | 'no-live-text';
  /**
   * Non-blank text nodes in Readability's output with no live counterpart
   * (Readability created them). They are dropped, because nothing on the page
   * can be highlighted for them.
   */
  droppedTextNodes: number;
  droppedChars: number;
}
