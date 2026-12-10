/**
 * What gets read (product-spec §6.1, architecture.md §3.2).
 *
 * - Headings are read.
 * - Image alt text is never read. `<img>` has no text nodes, and `<svg>`,
 *   `<canvas>` and media elements are skipped whole.
 * - `<figcaption>` is read only with `readFigureCaptions`. Other content in a
 *   `<figure>` follows the normal rules, so a quote inside a figure is read.
 * - `<pre>` is skipped, and so is a `<code>` that fills its whole block. Inline
 *   `<code>` inside a sentence is read, because dropping it would leave holes
 *   such as "Call  to load the page".
 * - Data tables (with `<th>`, `<caption>`, `<thead>` or a table role) are
 *   skipped unless `readTables` is on. Layout tables are read as containers.
 * - Footnote markers (`<sup><a href="#fn1">1</a></sup>`, `doc-noteref`) and
 *   back-links in the notes (`doc-backlink`, `#fnref…`) are never read. The
 *   endnotes section is read unless `readFootnotes` is off.
 * - Hidden elements (`hidden`, `aria-hidden="true"`, `display: none`) are
 *   skipped with everything inside them, and so are scripts, styles, form
 *   controls and ruby annotations (`<rt>`, `<rp>`). Under `visibility: hidden`
 *   only text that is itself invisible is skipped, because a child can set
 *   `visibility: visible`. A closed `<details>` shows only its `<summary>`.
 * - A skipped block-level element still ends the block around it.
 * - An element is block-level when its tag is (`<p>`, `<div>`, `<li>` and so
 *   on) or when its computed `display` is (`block`, `flex`, `grid`,
 *   `list-item`, `table-cell` and so on). So a `<span style="display:block">`
 *   starts a new block, and its text can't run into the next line's.
 */
import type { BlockKind, ReadingOptions, SkipReason } from './types';

/** Skipped without a record: these never hold prose. */
const SILENT_TAGS = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK',
  'SVG', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO',
  'IMG', 'PICTURE', 'MAP', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION',
  'DATALIST', 'RT', 'RP', 'DIALOG',
]);

/**
 * Skipped only when Readability did not run, because then nothing else
 * removes site chrome.
 */
const FALLBACK_SILENT_TAGS = new Set(['NAV', 'ASIDE', 'FOOTER', 'FORM']);
const FALLBACK_SILENT_ROLES = new Set(['navigation', 'complementary', 'contentinfo', 'search']);

/** Elements that start a new block, so their text never joins a neighbour's sentence. */
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'CAPTION', 'CENTER',
  'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE',
  'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP',
  'HR', 'HTML', 'LEGEND', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
  'SUMMARY', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

const FOOTNOTES_SELECTOR =
  '[role="doc-endnotes"], [role="doc-footnotes"], section.footnotes, div.footnotes, ol.footnotes';
const BACKLINK_SELECTOR =
  'a[role="doc-backlink"], a.footnote-backref, a.reversefootnote, a[href^="#fnref"]';
const NOTEREF_SELECTOR = 'a[role="doc-noteref"], a.footnote-ref, sup.footnote-ref';
/** A `<sup>` that only holds a short in-page link, like `[1]` or `*`. */
const MAX_MARKER_CHARS = 4;

export interface RuleContext {
  options: Required<Pick<ReadingOptions, 'readFigureCaptions' | 'readTables' | 'readFootnotes'>>;
  /** True when reading `document.body` without Readability. */
  fallback: boolean;
  view: Window | null;
}

/**
 * Decides what the walker does with an element: `null` reads its children,
 * `'silent'` skips it without a record, and a {@link SkipReason} skips it and
 * records why.
 */
export function ruleFor(el: Element, ctx: RuleContext): SkipReason | 'silent' | null {
  const tag = el.tagName.toUpperCase();
  if (SILENT_TAGS.has(tag)) return 'silent';
  if (ctx.fallback) {
    if (FALLBACK_SILENT_TAGS.has(tag) || FALLBACK_SILENT_ROLES.has(el.getAttribute('role') ?? '')) return 'silent';
  }
  if (isHidden(el, ctx.view)) return 'hidden';
  if (tag === 'PRE' || (tag === 'CODE' && fillsItsBlock(el, ctx.view))) return 'code';
  if (isFootnoteMarker(el, tag)) return 'footnote-marker';
  if (!ctx.options.readFootnotes && el.matches(FOOTNOTES_SELECTOR)) return 'footnotes';
  if (tag === 'TABLE' && !ctx.options.readTables && isDataTable(el)) return 'table';
  if (tag === 'FIGCAPTION' && !ctx.options.readFigureCaptions) return 'caption';
  return null;
}

/** Hidden with everything inside it. */
export function isHidden(el: Element, view: Window | null): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  return view?.getComputedStyle(el).display === 'none';
}

/** The computed `visibility` of `el`. Children inherit it but can override it. */
export function isVisible(el: Element, view: Window | null): boolean {
  const visibility = view?.getComputedStyle(el).visibility;
  return visibility !== 'hidden' && visibility !== 'collapse';
}

/**
 * `display` values whose outer type is inline (`inline-block`,
 * `inline flow-root`, `-webkit-inline-box`) or that make no box of their own.
 * Every other value `getComputedStyle` reports is block-level.
 */
const NON_BLOCK_DISPLAY = /(?:^|[\s-])inline\b|^(?:contents|none|math|ruby)\b/;

/** True when a computed `display` value lays the element out as a block. */
export function isBlockDisplay(display: string | undefined): boolean {
  const value = display?.trim();
  return !!value && !NON_BLOCK_DISPLAY.test(value);
}

/**
 * Block-level by tag, or by computed `display` when there is a view. The walk
 * runs over the live page, so computed styles are there in the browser.
 */
export function isBlockElement(el: Element, view: Window | null = null): boolean {
  if (BLOCK_TAGS.has(el.tagName.toUpperCase())) return true;
  return view != null && isBlockDisplay(view.getComputedStyle(el).display);
}

function isFootnoteMarker(el: Element, tag: string): boolean {
  if (tag === 'A') return el.matches(BACKLINK_SELECTOR) || el.matches(NOTEREF_SELECTOR);
  if (tag !== 'SUP') return false;
  if (el.matches(NOTEREF_SELECTOR)) return true;
  const link = el.querySelector('a[href^="#"]');
  return link != null && (el.textContent ?? '').trim().length <= MAX_MARKER_CHARS;
}

/** A `<code>` that holds all the text of its block is a code block, not inline code. */
function fillsItsBlock(code: Element, view: Window | null): boolean {
  const block = blockElementOf(code.parentElement, view);
  if (!block) return false;
  return (block.textContent ?? '').trim() === (code.textContent ?? '').trim();
}

function isDataTable(table: Element): boolean {
  const role = table.getAttribute('role');
  if (role === 'presentation' || role === 'none') return false;
  if (role === 'table' || role === 'grid' || role === 'treegrid') return true;
  return table.querySelector('th, caption, thead') != null || table.hasAttribute('summary');
}

/** The nearest block-level element at or above `el` (see {@link isBlockElement}). */
export function blockElementOf(el: Element | null, view: Window | null = null): Element | null {
  for (let node = el; node; node = node.parentElement) {
    if (isBlockElement(node, view)) return node;
  }
  return null;
}

export function blockKindOf(el: Element): { kind: BlockKind; level?: number } {
  const tag = el.tagName.toUpperCase();
  const heading = /^H([1-6])$/.exec(tag);
  if (heading) return { kind: 'heading', level: Number(heading[1]) };
  if (el.getAttribute('role') === 'heading') {
    return { kind: 'heading', level: Number(el.getAttribute('aria-level')) || 2 };
  }
  // The nearest enclosing element decides, so <li><p>Item.</p></li> is a list item.
  if (el.closest('figcaption, caption')) return { kind: 'caption' };
  const cell = el.closest('td, th');
  if (cell) {
    const table = cell.closest('table');
    // Layout tables hold ordinary paragraphs.
    if (table && isDataTable(table)) return { kind: 'table-cell' };
  }
  if (el.closest(FOOTNOTES_SELECTOR)) return { kind: 'footnote' };
  if (el.closest('blockquote')) return { kind: 'quote' };
  if (el.closest('li, dt, dd')) return { kind: 'list-item' };
  return { kind: 'paragraph' };
}
