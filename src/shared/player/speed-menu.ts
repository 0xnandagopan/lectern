/**
 * The player's reading-speed menu: a button that shows the current speed and
 * opens a menu of `menuitemradio` items (WAI-ARIA menu button pattern).
 *
 * - The button opens the menu on click, Enter, Space, ArrowDown or ArrowUp,
 *   and focus moves to the checked item.
 * - In the menu, ArrowUp and ArrowDown move (and wrap), Home and End jump,
 *   Enter, Space or a click choose. Escape and Tab close it. Choosing or
 *   closing from the keyboard returns focus to the button.
 * - A press outside the menu and the button, or the frame losing focus,
 *   closes it without moving focus.
 * - Speeds the current voice can't play stay in the menu, disabled
 *   (`aria-disabled`, still focusable as the pattern advises), with a
 *   `title` that says why.
 */
import { SPEEDS, formatSpeed, isSpeed, type Speed } from '../settings/settings';

/** Top to bottom, as the design lists them: fastest first. */
export const MENU_SPEEDS: readonly Speed[] = [...SPEEDS].reverse();

export type MenuKeyAction =
  | { kind: 'focus'; index: number }
  | { kind: 'choose' }
  | { kind: 'close' }
  | null;

/** What a key does in a menu of `count` items whose item `index` has focus. */
export function menuKeyAction(key: string, index: number, count: number): MenuKeyAction {
  switch (key) {
    case 'ArrowDown':
      return { kind: 'focus', index: (index + 1) % count };
    case 'ArrowUp':
      return { kind: 'focus', index: (index - 1 + count) % count };
    case 'Home':
      return { kind: 'focus', index: 0 };
    case 'End':
      return { kind: 'focus', index: count - 1 };
    case 'Enter':
    case ' ':
      return { kind: 'choose' };
    case 'Escape':
    case 'Tab':
      return { kind: 'close' };
    default:
      return null;
  }
}

export interface SpeedMenuOptions {
  button: HTMLButtonElement;
  /** Holds one `[role="menuitemradio"][data-speed]` element per speed. */
  menu: HTMLElement;
  speed: Speed;
  /** The user chose a speed, which may equal the current one. */
  onChoose(speed: Speed): void;
  onOpenChange?(open: boolean): void;
}

export class SpeedMenu {
  readonly #button: HTMLButtonElement;
  readonly #menu: HTMLElement;
  readonly #items: HTMLElement[];
  readonly #options: SpeedMenuOptions;
  #speed: Speed;
  #supported: ReadonlySet<Speed> = new Set(SPEEDS);
  #reasons = new Map<Speed, string>();

  constructor(options: SpeedMenuOptions) {
    this.#options = options;
    this.#button = options.button;
    this.#menu = options.menu;
    this.#items = [...this.#menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].filter((item) =>
      isSpeed(Number(item.dataset.speed)),
    );
    this.#speed = options.speed;
    this.#render();

    const doc = this.#button.ownerDocument;
    const win = doc.defaultView;
    this.#button.addEventListener('click', () => {
      if (this.open) this.close(true);
      else this.#show();
    });
    this.#button.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      this.#show();
    });
    this.#menu.addEventListener('keydown', (event) => this.#onMenuKey(event));
    this.#menu.addEventListener('click', (event) => {
      const item = (event.target as Element | null)?.closest<HTMLElement>('[role="menuitemradio"]');
      if (item && this.#items.includes(item)) this.#choose(item, true);
    });
    doc.addEventListener('pointerdown', (event) => {
      if (!this.open) return;
      const target = event.target as Node | null;
      if (target && (this.#menu.contains(target) || this.#button.contains(target))) return;
      this.close(false);
    });
    win?.addEventListener('blur', () => {
      if (this.open) this.close(false);
    });
  }

  get open(): boolean {
    return !this.#menu.hidden;
  }

  get speed(): Speed {
    return this.#speed;
  }

  /** Shows `speed` as the current one, without calling `onChoose`. */
  set speed(speed: Speed) {
    this.#speed = speed;
    this.#render();
  }

  /**
   * Disables every speed not in `supported`, with `reason(speed)` as its
   * title. The caller keeps the current speed among the supported ones.
   */
  setSupported(supported: readonly Speed[], reason: (speed: Speed) => string): void {
    this.#supported = new Set(supported);
    this.#reasons = new Map(SPEEDS.filter((s) => !this.#supported.has(s)).map((s) => [s, reason(s)]));
    this.#render();
  }

  /** The button's title, e.g. to explain that a saved speed was replaced. */
  set note(text: string) {
    this.#button.title = text;
  }

  /** Hides the menu. With `restoreFocus`, focus goes back to the button. */
  close(restoreFocus: boolean): void {
    if (!this.open) return;
    this.#menu.hidden = true;
    this.#button.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.#button.focus();
    this.#options.onOpenChange?.(false);
  }

  #show(): void {
    if (!this.open) {
      this.#menu.hidden = false;
      this.#button.setAttribute('aria-expanded', 'true');
      this.#options.onOpenChange?.(true);
    }
    const checked = this.#items.find((item) => Number(item.dataset.speed) === this.#speed) ?? this.#items[0];
    checked?.focus();
  }

  #onMenuKey(event: KeyboardEvent): void {
    const index = this.#items.indexOf(event.target as HTMLElement);
    const action = menuKeyAction(event.key, Math.max(0, index), this.#items.length);
    if (!action) return;
    event.preventDefault();
    if (action.kind === 'focus') this.#items[action.index]?.focus();
    else if (action.kind === 'close') this.close(true);
    else if (index >= 0) this.#choose(this.#items[index]!, true);
  }

  #choose(item: HTMLElement, restoreFocus: boolean): void {
    const speed = Number(item.dataset.speed);
    if (!isSpeed(speed) || !this.#supported.has(speed)) return;
    this.speed = speed;
    this.close(restoreFocus);
    this.#options.onChoose(speed);
  }

  #render(): void {
    const label = formatSpeed(this.#speed);
    this.#button.textContent = label;
    this.#button.setAttribute('aria-label', `Reading speed ${label}`);
    for (const item of this.#items) {
      const speed = Number(item.dataset.speed) as Speed;
      item.setAttribute('aria-checked', String(speed === this.#speed));
      const reason = this.#reasons.get(speed);
      if (reason) {
        item.setAttribute('aria-disabled', 'true');
        item.title = reason;
      } else {
        item.removeAttribute('aria-disabled');
        item.removeAttribute('title');
      }
    }
  }
}
