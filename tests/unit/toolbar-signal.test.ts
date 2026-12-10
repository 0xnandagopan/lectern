import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import {
  TOOLBAR_CLICK_MESSAGE,
  listenForToolbarClicks,
  notifyRunningSession,
} from '@/shared/player/toolbar-signal';

const FROM_BACKGROUND = { id: fakeBrowser.runtime.id };

async function deliver(message: unknown, sender: object) {
  let response: unknown;
  await fakeBrowser.runtime.onMessage.trigger(message, sender, (r: unknown) => (response = r));
  return response;
}

describe('toolbar click signal', () => {
  afterEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
  });

  it('reaches the running session and answers the background', async () => {
    const onClick = vi.fn();
    listenForToolbarClicks(onClick);

    expect(await deliver({ type: TOOLBAR_CLICK_MESSAGE }, FROM_BACKGROUND)).toBe(true);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('ignores other messages, other extensions and senders inside a tab', async () => {
    const onClick = vi.fn();
    listenForToolbarClicks(onClick);

    expect(await deliver({ type: 'lectern:other' }, FROM_BACKGROUND)).toBeUndefined();
    expect(await deliver({ type: TOOLBAR_CLICK_MESSAGE }, { id: 'another-extension' })).toBeUndefined();
    expect(await deliver({ type: TOOLBAR_CLICK_MESSAGE }, { ...FROM_BACKGROUND, tab: { id: 3 } })).toBeUndefined();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('stops listening', async () => {
    const onClick = vi.fn();
    listenForToolbarClicks(onClick)();

    await deliver({ type: TOOLBAR_CLICK_MESSAGE }, FROM_BACKGROUND);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('tells the background whether a session took the click', async () => {
    const send = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('Receiving end does not exist.'));
    fakeBrowser.tabs.sendMessage = send as never;

    expect(await notifyRunningSession(7)).toBe(true);
    expect(await notifyRunningSession(7)).toBe(false);
    expect(send).toHaveBeenCalledWith(7, { type: TOOLBAR_CLICK_MESSAGE }, { frameId: 0 });
  });
});
