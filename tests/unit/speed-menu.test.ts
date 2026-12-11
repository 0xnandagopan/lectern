import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MENU_SPEEDS, SpeedMenu, menuKeyAction } from '@/shared/player/speed-menu';
import { SUPPORTED_SPEEDS, nearestSpeed, unsupportedReason } from '@/shared/player/speeds';
import { SPEEDS, type Speed } from '@/shared/settings/settings';

describe('menuKeyAction', () => {
  it('moves with the arrows, wrapping at both ends', () => {
    expect(menuKeyAction('ArrowDown', 0, 6)).toEqual({ kind: 'focus', index: 1 });
    expect(menuKeyAction('ArrowDown', 5, 6)).toEqual({ kind: 'focus', index: 0 });
    expect(menuKeyAction('ArrowUp', 0, 6)).toEqual({ kind: 'focus', index: 5 });
    expect(menuKeyAction('ArrowUp', 3, 6)).toEqual({ kind: 'focus', index: 2 });
  });

  it('jumps with Home and End, chooses with Enter and Space, and closes with Escape and Tab', () => {
    expect(menuKeyAction('Home', 4, 6)).toEqual({ kind: 'focus', index: 0 });
    expect(menuKeyAction('End', 1, 6)).toEqual({ kind: 'focus', index: 5 });
    expect(menuKeyAction('Enter', 2, 6)).toEqual({ kind: 'choose' });
    expect(menuKeyAction(' ', 2, 6)).toEqual({ kind: 'choose' });
    expect(menuKeyAction('Escape', 2, 6)).toEqual({ kind: 'close' });
    expect(menuKeyAction('Tab', 2, 6)).toEqual({ kind: 'close' });
    expect(menuKeyAction('a', 2, 6)).toBeNull();
  });
});

describe('speeds per voice', () => {
  it('leaves 0.25x out for the browser voice only', () => {
    expect(SUPPORTED_SPEEDS.elevenlabs).toEqual(SPEEDS);
    // The built-in voice plays through the same audio element, measured at every speed.
    expect(SUPPORTED_SPEEDS.local).toEqual(SPEEDS);
    expect(unsupportedReason(0.25, 'local')).toBe("0.25x isn't available with the built-in voice.");
    expect(SUPPORTED_SPEEDS.timer).toEqual(SPEEDS);
    expect(SUPPORTED_SPEEDS.webspeech).toEqual([0.5, 1, 1.25, 1.5, 2]);
  });

  it('clamps to the nearest supported speed, the slower one on a tie', () => {
    expect(nearestSpeed(0.25, SUPPORTED_SPEEDS.webspeech)).toBe(0.5);
    expect(nearestSpeed(1.5, SUPPORTED_SPEEDS.webspeech)).toBe(1.5);
    expect(nearestSpeed(1.25, [1, 1.5])).toBe(1);
    expect(nearestSpeed(2, [0.5, 1])).toBe(1);
    expect(nearestSpeed(0.25, [1, 2])).toBe(1);
    expect(nearestSpeed(2, [])).toBe(2);
  });

  it('names the voice in the reason', () => {
    expect(unsupportedReason(0.25, 'webspeech')).toBe("0.25x isn't available with the browser voice.");
    expect(unsupportedReason(2, 'elevenlabs')).toBe("2x isn't available with ElevenLabs.");
  });
});

/** The player page's menu markup, so the tests use the real items. */
function mountMenu(speed: Speed = 1) {
  const html = readFileSync(join(process.cwd(), 'src/entrypoints/player/index.html'), 'utf8');
  const markup = /<div id="menu"[\s\S]*?\n {6}<\/div>/.exec(html)?.[0];
  if (!markup) throw new Error('menu markup not found');
  document.body.innerHTML = `<button id="speed" type="button">1x</button>${markup}<button id="other">x</button>`;
  const button = document.querySelector<HTMLButtonElement>('#speed')!;
  const menu = document.querySelector<HTMLElement>('#menu')!;
  const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
  const onChoose = vi.fn();
  const onOpenChange = vi.fn();
  const speedMenu = new SpeedMenu({ button, menu, speed, onChoose, onOpenChange });
  const item = (s: Speed) => items.find((i) => Number(i.dataset.speed) === s)!;
  const key = (target: Element, k: string) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  return { button, menu, items, item, speedMenu, onChoose, onOpenChange, key };
}

describe('SpeedMenu', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('lists the speeds fastest first, as the design does', () => {
    const { items } = mountMenu();
    expect(items.map((i) => Number(i.dataset.speed))).toEqual([...MENU_SPEEDS]);
    expect(MENU_SPEEDS).toEqual([2, 1.5, 1.25, 1, 0.5, 0.25]);
  });

  it('shows the speed on the button and checks its item', () => {
    const { button, items, speedMenu } = mountMenu(1.25);
    expect(button.textContent).toBe('1.25x');
    expect(button.getAttribute('aria-label')).toBe('Reading speed 1.25x');
    expect(items.filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.dataset.speed)).toEqual([
      '1.25',
    ]);
    speedMenu.speed = 2;
    expect(button.textContent).toBe('2x');
    expect(items.filter((i) => i.getAttribute('aria-checked') === 'true').map((i) => i.dataset.speed)).toEqual(['2']);
  });

  it('opens on click with focus on the checked item, and a second click closes it', () => {
    const { button, menu, item, speedMenu, onOpenChange } = mountMenu(1);
    button.click();
    expect(speedMenu.open).toBe(true);
    expect(menu.hidden).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(item(1));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    button.click();
    expect(speedMenu.open).toBe(false);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('opens from the button with the arrow keys', () => {
    const { button, item, speedMenu, key } = mountMenu(0.5);
    key(button, 'ArrowDown');
    expect(speedMenu.open).toBe(true);
    expect(document.activeElement).toBe(item(0.5));
  });

  it('moves with the arrows and chooses with Enter, returning focus to the button', () => {
    const { button, item, speedMenu, onChoose, key } = mountMenu(1);
    button.click();
    key(item(1), 'ArrowUp');
    expect(document.activeElement).toBe(item(1.25));
    key(item(1.25), 'Home');
    expect(document.activeElement).toBe(item(2));
    key(item(2), 'ArrowUp');
    expect(document.activeElement).toBe(item(0.25));
    key(item(0.25), 'ArrowDown');
    expect(document.activeElement).toBe(item(2));
    key(item(2), 'Enter');
    expect(onChoose).toHaveBeenCalledWith(2);
    expect(speedMenu.open).toBe(false);
    expect(speedMenu.speed).toBe(2);
    expect(button.textContent).toBe('2x');
    expect(document.activeElement).toBe(button);
  });

  it('chooses with Space and with a click', () => {
    const { button, item, onChoose, key } = mountMenu(1);
    button.click();
    key(item(1), ' ');
    expect(onChoose).toHaveBeenLastCalledWith(1);
    button.click();
    item(0.5).querySelector('span')!.click();
    expect(onChoose).toHaveBeenLastCalledWith(0.5);
  });

  it('closes on Escape without choosing, and focus goes back to the button', () => {
    const { button, item, speedMenu, onChoose, key } = mountMenu(1);
    button.click();
    key(item(1), 'Escape');
    expect(speedMenu.open).toBe(false);
    expect(onChoose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });

  it('closes on a press outside, and on the frame losing focus', () => {
    const { button, menu, speedMenu } = mountMenu(1);
    button.click();
    menu.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(speedMenu.open).toBe(true);
    document.querySelector('#other')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(speedMenu.open).toBe(false);
    button.click();
    window.dispatchEvent(new Event('blur'));
    expect(speedMenu.open).toBe(false);
  });

  it('disables unsupported speeds with a reason, and ignores choosing them', () => {
    const { button, item, items, speedMenu, onChoose, key } = mountMenu(0.5);
    speedMenu.setSupported(SUPPORTED_SPEEDS.webspeech, (s) => unsupportedReason(s, 'webspeech'));
    expect(items.filter((i) => i.getAttribute('aria-disabled') === 'true').map((i) => i.dataset.speed)).toEqual([
      '0.25',
    ]);
    expect(item(0.25).title).toBe("0.25x isn't available with the browser voice.");
    expect(item(0.5).hasAttribute('title')).toBe(false);

    button.click();
    item(0.25).click();
    key(item(0.25), 'Enter');
    expect(onChoose).not.toHaveBeenCalled();
    expect(speedMenu.open).toBe(true);
    expect(speedMenu.speed).toBe(0.5);

    // Every speed again: nothing disabled.
    speedMenu.setSupported(SPEEDS, () => 'unused');
    expect(items.some((i) => i.hasAttribute('aria-disabled'))).toBe(false);
  });

  it('puts a note in the button title', () => {
    const { button, speedMenu } = mountMenu(1);
    speedMenu.note = 'Reading speed';
    expect(button.title).toBe('Reading speed');
  });
});
