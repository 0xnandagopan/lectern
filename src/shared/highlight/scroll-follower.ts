/**
 * Keeps the spoken sentence inside a reading band of the viewport
 * (architecture.md §5.4). M0 version: scrolls the window only, and pauses when
 * the user scrolls with the wheel, touch or keyboard. It resumes when the
 * user scrolls the current sentence back into the band. Scrollbar drags and
 * scrollable containers come later.
 */

export interface ReadingBand {
  /** Fractions of the viewport height. */
  top: number;
  bottom: number;
}

export const DEFAULT_BAND: ReadingBand = { top: 0.25, bottom: 0.65 };

export type FollowResult = 'in-band' | 'scrolled' | 'paused';

const SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
]);

/**
 * How far to scroll so `rect` sits in the band. 0 when it already does.
 * A rect taller than the band gets its top aligned with the band's top.
 */
export function scrollDeltaFor(
  rect: { top: number; bottom: number },
  viewportHeight: number,
  band: ReadingBand = DEFAULT_BAND,
): number {
  const bandTop = viewportHeight * band.top;
  const bandBottom = viewportHeight * band.bottom;
  if (rect.top >= bandTop && rect.bottom <= bandBottom) return 0;
  return Math.round(rect.top - bandTop);
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !=
    null
  );
}

type Followed = Pick<Range, 'getBoundingClientRect'>;

export class ScrollFollower {
  #paused = false;
  #current: Followed | null = null;
  readonly #abort = new AbortController();

  constructor(
    private readonly win: Window,
    private readonly band: ReadingBand = DEFAULT_BAND,
  ) {
    const options = { passive: true, capture: true, signal: this.#abort.signal };
    const pause = () => {
      this.#paused = true;
    };
    win.addEventListener('wheel', pause, options);
    win.addEventListener('touchmove', pause, options);
    win.addEventListener(
      'keydown',
      (event) => {
        if (SCROLL_KEYS.has(event.key) && !isEditable(event.target)) pause();
      },
      options,
    );
    win.addEventListener(
      'scroll',
      () => {
        if (this.#paused && this.#current && this.#deltaFor(this.#current) === 0) this.#paused = false;
      },
      options,
    );
  }

  get paused(): boolean {
    return this.#paused;
  }

  /** Clears a user pause, e.g. from a "Return to reading" chip. */
  resume(): void {
    this.#paused = false;
  }

  /**
   * Scrolls `range` into the band unless the user paused following. A paused
   * follower resumes when the range comes back into the band on its own.
   */
  follow(range: Followed): FollowResult {
    this.#current = range;
    const delta = this.#deltaFor(range);
    if (delta === 0) {
      this.#paused = false;
      return 'in-band';
    }
    if (this.#paused) return 'paused';
    const reduce = this.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.win.scrollBy({ top: delta, behavior: reduce ? 'auto' : 'smooth' });
    return 'scrolled';
  }

  dispose(): void {
    this.#abort.abort();
    this.#current = null;
  }

  #deltaFor(range: Followed): number {
    return scrollDeltaFor(range.getBoundingClientRect(), this.win.innerHeight, this.band);
  }
}
