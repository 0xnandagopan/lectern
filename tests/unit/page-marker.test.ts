import { beforeEach, describe, expect, it } from 'vitest';
import {
  HIGHLIGHTS_ATTRIBUTE,
  READY_ATTRIBUTE,
  markPage,
} from '@/shared/page-marker';

describe('markPage', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute(READY_ATTRIBUTE);
    document.documentElement.removeAttribute(HIGHLIGHTS_ATTRIBUTE);
  });

  it('marks <html> and records Highlight API support', () => {
    const marker = markPage(document, true);

    expect(marker).toEqual({ firstRun: true, highlightsSupported: true });
    expect(document.documentElement.getAttribute(READY_ATTRIBUTE)).toBe('true');
    expect(document.documentElement.getAttribute(HIGHLIGHTS_ATTRIBUTE)).toBe('true');
  });

  it('reports a repeat run on an already marked page', () => {
    markPage(document, false);

    expect(markPage(document, false).firstRun).toBe(false);
    expect(document.documentElement.getAttribute(HIGHLIGHTS_ATTRIBUTE)).toBe('false');
  });
});
