/**
 * Attributes the content script sets on `<html>` so tests can see that it ran.
 * Placeholder for M0; the reading session replaces it later.
 */
export const READY_ATTRIBUTE = 'data-lectern-ready';
export const HIGHLIGHTS_ATTRIBUTE = 'data-lectern-highlights';

export interface PageMarker {
  /** False when the script already ran in this page (a repeat toolbar click). */
  firstRun: boolean;
  /** Whether `CSS.highlights` exists in the world the script runs in. */
  highlightsSupported: boolean;
}

export function hasHighlightsApi(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && CSS.highlights != null;
}

export function markPage(
  doc: Document,
  highlightsSupported: boolean = hasHighlightsApi(),
): PageMarker {
  const root = doc.documentElement;
  const firstRun = !root.hasAttribute(READY_ATTRIBUTE);
  root.setAttribute(READY_ATTRIBUTE, 'true');
  root.setAttribute(HIGHLIGHTS_ATTRIBUTE, String(highlightsSupported));
  return { firstRun, highlightsSupported };
}
