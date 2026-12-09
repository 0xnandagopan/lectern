import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollFollower } from '@/shared/highlight/scroll-follower';
import { mountPlayerFrame, type PlayerFrame } from '@/shared/player/frame-host';
import { ATTR } from '@/shared/player/page-attributes';
import { startPageSession } from '@/shared/player/page-session';
import type { PageToFrame } from '@/shared/player/protocol';

vi.mock('@/shared/player/frame-host', () => ({ mountPlayerFrame: vi.fn() }));
// The highlight CSS request goes to the background; here it falls back.
vi.mock('@/shared/highlight/highlight-css', () => ({
  ensureHighlightCss: vi.fn(async () => 'style-element'),
}));

const mount = vi.mocked(mountPlayerFrame);
const root = document.documentElement;

function fakeFrame() {
  const sent: PageToFrame[] = [];
  const frame: PlayerFrame = { origin: 'chrome-extension://x', send: (m) => sent.push(m), remove: vi.fn() };
  return { frame, sent };
}

describe('startPageSession', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<p>Reading aloud is older than silent reading. For most of history, a page was something you heard.</p>';
    for (const name of Object.values(ATTR)) root.removeAttribute(name);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mount.mockReset();
    root.removeAttribute('lang');
  });

  it('normalises an invalid page language before segmenting', async () => {
    root.lang = 'en_US';
    const { frame, sent } = fakeFrame();
    mount.mockResolvedValue(frame);

    const session = await startPageSession(document);

    expect(session?.lang).toBe('en-US');
    expect(session?.spans).toHaveLength(2);
    expect(sent[0]).toMatchObject({ type: 'load', lang: 'en-US', driver: 'webspeech' });
    expect(root.getAttribute(ATTR.player)).toBe('connected');
  });

  it('removes its scroll listeners and reports when the frame fails', async () => {
    const dispose = vi.spyOn(ScrollFollower.prototype, 'dispose');
    mount.mockRejectedValue(new Error('player frame did not answer'));

    expect(await startPageSession(document)).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(root.getAttribute(ATTR.player)).toBe('failed');
    expect(root.getAttribute(ATTR.error)).toContain('player frame did not answer');
  });
});
