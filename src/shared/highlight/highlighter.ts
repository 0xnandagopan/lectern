/**
 * Sentence and word highlights through the CSS Custom Highlight API.
 *
 * The highlighter only swaps `Range` objects in `CSS.highlights`; it never
 * touches the page DOM. The `::highlight()` styles come from
 * `highlight-css.ts`.
 */

export const SENTENCE_HIGHLIGHT = 'lectern-sentence';
export const WORD_HIGHLIGHT = 'lectern-word';

/** The parts of `CSS.highlights` and `Highlight` the highlighter uses. */
export interface HighlightEnv {
  set(name: string, range: AbstractRange): void;
  delete(name: string): void;
}

export function highlightApiAvailable(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    CSS.highlights != null &&
    typeof Highlight === 'function'
  );
}

/** `CSS.highlights` in the current world. Call only when the API exists. */
export function cssHighlightEnv(): HighlightEnv {
  return {
    set: (name, range) => void CSS.highlights.set(name, new Highlight(range)),
    delete: (name) => void CSS.highlights.delete(name),
  };
}

export class Highlighter {
  #sentence: AbstractRange | null = null;
  #word: AbstractRange | null = null;

  constructor(private readonly env: HighlightEnv = cssHighlightEnv()) {}

  get sentence(): AbstractRange | null {
    return this.#sentence;
  }

  get word(): AbstractRange | null {
    return this.#word;
  }

  /** Moves the sentence highlight. A new sentence also clears the word. */
  setSentence(range: AbstractRange | null): void {
    this.#sentence = range;
    this.#apply(SENTENCE_HIGHLIGHT, range);
    this.setWord(null);
  }

  setWord(range: AbstractRange | null): void {
    this.#word = range;
    this.#apply(WORD_HIGHLIGHT, range);
  }

  clear(): void {
    this.setSentence(null);
  }

  #apply(name: string, range: AbstractRange | null): void {
    if (range) this.env.set(name, range);
    else this.env.delete(name);
  }
}
