/**
 * TextMap (architecture.md §3.2): one flat string of what gets read, with
 * exact offsets back to live text nodes.
 *
 * `text` is the raw text of the live nodes, so
 * `rangeFor(a, b).toString() === text.slice(a, b)` whenever `[a, b)` stays
 * inside one block. Between blocks the map inserts `"\n\n"`, and for a `<br>`
 * it inserts `"\n"`. Those separator characters belong to no node, so a range
 * that spans them skips them.
 *
 * `spokenText` has the same length and offsets as `text`, but every whitespace
 * character from the page (source line breaks, tabs, no-break spaces) is a
 * plain space. Segmentation runs on it, because `Intl.Segmenter` ends a
 * sentence at every line break, and synthesis chunks are cut from it.
 */
import type { ReadingScope } from './extract';
import {
  blockElementOf,
  blockKindOf,
  isBlockElement,
  isHidden,
  isVisible,
  ruleFor,
  type RuleContext,
} from './rules';
import type { Block, ReadingOptions, SkippedContent, TextSegment } from './types';

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const BLOCK_SEPARATOR = '\n\n';
const LINE_SEPARATOR = '\n';

export class TextMap {
  private readonly segmentByNode = new Map<Text, number>();

  constructor(
    readonly text: string,
    readonly spokenText: string,
    readonly segments: readonly TextSegment[],
    readonly blocks: readonly Block[],
    readonly skipped: readonly SkippedContent[],
    private readonly doc: Document,
  ) {
    segments.forEach((segment, index) => this.segmentByNode.set(segment.node, index));
  }

  /**
   * A live `Range` over `[start, end)`. It can span any number of text nodes.
   * Ends that fall inside a separator move to the nearest text: the start
   * forward, the end back.
   */
  rangeFor(start: number, end: number): Range {
    const range = this.doc.createRange();
    if (this.segments.length === 0) return range;
    const from = clamp(start, 0, this.text.length);
    const to = clamp(end, from, this.text.length);
    const a = this.locate(from, 'start');
    range.setStart(a.node, a.offset);
    if (to === from) {
      range.collapse(true);
      return range;
    }
    const b = this.locate(to, 'end');
    if (b.segment < a.segment || (b.segment === a.segment && b.offset < a.offset)) {
      range.collapse(true);
    } else {
      range.setEnd(b.node, b.offset);
    }
    return range;
  }

  /**
   * The offset in `text` for a DOM boundary point, e.g. from
   * `caretPositionFromPoint`. A point outside the read text maps to the next
   * text that is read. Returns `null` past the end.
   */
  offsetAt(node: Node, offset: number): number | null {
    if (node.nodeType === TEXT_NODE) {
      const index = this.segmentByNode.get(node as Text);
      if (index !== undefined) {
        const segment = this.segments[index]!;
        const inNode = clamp(offset, segment.nodeOffset, segment.nodeOffset + segment.length);
        return segment.textOffset + inNode - segment.nodeOffset;
      }
    }
    // Find the first segment that ends at or after the point.
    const point = this.doc.createRange();
    point.setStart(node, offset);
    const lo = firstIndex(this.segments, (s) => point.comparePoint(s.node, s.nodeOffset + s.length) >= 0);
    // A point in another node can't fall strictly inside a segment, so it
    // maps to the start of the next one.
    const segment = this.segments[lo];
    return segment ? segment.textOffset : null;
  }

  /** The block that contains `offset`, or the next one when it falls in a separator. */
  blockIndexAt(offset: number): number {
    return Math.min(firstIndex(this.blocks, (block) => block.end > offset), this.blocks.length - 1);
  }

  /**
   * The DOM point for a text offset. A start binds to the segment it opens and
   * an end to the segment it closes, so a range never picks up skipped content
   * (a footnote marker, a separator) at either edge.
   */
  private locate(offset: number, edge: 'start' | 'end'): { node: Text; offset: number; segment: number } {
    const last = this.segments.length - 1;
    const index =
      edge === 'start'
        ? Math.min(firstIndex(this.segments, (s) => s.textOffset + s.length > offset), last)
        : Math.max(firstIndex(this.segments, (s) => s.textOffset >= offset) - 1, 0);
    const segment = this.segments[index]!;
    const inSegment = clamp(offset - segment.textOffset, 0, segment.length);
    return { node: segment.node, offset: segment.nodeOffset + inSegment, segment: index };
  }
}

/** Index of the first item that passes `test` (which must be monotonic), or `items.length`. */
function firstIndex<T>(items: readonly T[], test: (item: T) => boolean): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (test(items[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** Walks the reading scope in document order and builds the TextMap. */
export function buildTextMap(
  doc: Document,
  scope: ReadingScope,
  options: RuleContext['options'] & { lang?: string },
): TextMap {
  const ctx: RuleContext = { options, fallback: scope.retained === null, view: doc.defaultView };
  const docLang = doc.documentElement.getAttribute('lang') || 'en';
  const text: string[] = [];
  const spoken: string[] = [];
  const segments: TextSegment[] = [];
  const blocks: Block[] = [];
  const skipped: SkippedContent[] = [];
  const blockCache = new Map<Element, Element | null>();
  let length = 0;
  let blockElement: Element | null = null;
  let current: Block | null = null;
  let pendingLineBreak = false;

  const append = (raw: string, speech: string) => {
    text.push(raw);
    spoken.push(speech);
    length += raw.length;
  };

  const closeBlock = () => {
    if (!current) return;
    // Trim trailing whitespace so the block ends on its last character.
    let trailing = 0;
    for (let i = text.length - 1; i >= 0; i -= 1) {
      const part = text[i]!;
      const trimmed = part.trimEnd();
      trailing += part.length - trimmed.length;
      if (trimmed) break;
    }
    current.end = Math.max(current.start, length - trailing);
    current = null;
  };

  const blockOf = (parent: Element): Element | null => {
    if (!blockCache.has(parent)) blockCache.set(parent, blockElementOf(parent, ctx.view));
    return blockCache.get(parent)!;
  };

  const handleText = (node: Text) => {
    if (scope.retained && !scope.retained.has(node)) return;
    const data = node.data;
    const parent = node.parentElement;
    if (!data || !parent) return;
    const block = blockOf(parent);
    let start = 0;
    if (block !== blockElement || !current) {
      start = data.search(/\S/);
      if (start < 0) return;
      closeBlock();
      if (length > 0) append(BLOCK_SEPARATOR, BLOCK_SEPARATOR);
      blockElement = block;
      const element = block ?? parent;
      const { kind, level } = blockKindOf(element);
      const lang = options.lang || element.closest('[lang]')?.getAttribute('lang') || docLang;
      current = { index: blocks.length, kind, level, lang, start: length, end: length, element };
      blocks.push(current);
      pendingLineBreak = false;
    } else if (pendingLineBreak) {
      if (!/\S/.test(data)) return;
      append(LINE_SEPARATOR, LINE_SEPARATOR);
      pendingLineBreak = false;
    }
    const piece = data.slice(start);
    segments.push({ node, nodeOffset: start, textOffset: length, length: piece.length });
    append(piece, piece.replace(/\s/g, ' '));
  };

  /**
   * A block-level element that is left out still separates the text around
   * it: in `<div>Before<pre>code</pre>After</div>` the two words must not join.
   */
  const leaveOut = (el: Element) => {
    if (isBlockElement(el, ctx.view)) closeBlock();
  };

  /**
   * `visible` is the inherited `visibility` of `parent`. A `visibility: hidden`
   * element can have visible children, so the walker skips its own text but
   * still visits its children.
   */
  const visit = (parent: Element, visible: boolean) => {
    const closedDetails = parent.tagName.toUpperCase() === 'DETAILS' && !parent.hasAttribute('open');
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === TEXT_NODE) {
        if (visible && !closedDetails) handleText(child as Text);
        continue;
      }
      if (child.nodeType !== ELEMENT_NODE) continue;
      const el = child as Element;
      const tag = el.tagName.toUpperCase();
      // A closed <details> shows only its <summary>.
      if (closedDetails && tag !== 'SUMMARY') {
        if (scope.ancestors?.has(el) ?? true) skipped.push({ reason: 'collapsed', element: el });
        leaveOut(el);
        continue;
      }
      if (tag === 'BR') {
        if (current) pendingLineBreak = true;
        continue;
      }
      if (scope.ancestors && !scope.ancestors.has(el)) {
        leaveOut(el);
        continue;
      }
      const rule = ruleFor(el, ctx);
      if (rule) {
        if (rule !== 'silent') skipped.push({ reason: rule, element: el });
        leaveOut(el);
        continue;
      }
      const childVisible = isVisible(el, ctx.view);
      if (visible && !childVisible) skipped.push({ reason: 'hidden', element: el });
      visit(el, childVisible);
      // The end of a block-level element ends its block, even when the text
      // after it belongs to the same parent block.
      if (isBlockElement(el, ctx.view)) closeBlock();
    }
  };

  // The hidden rules apply to the root and everything above it too.
  for (let el: Element | null = scope.root; el; el = el.parentElement) {
    if (isHidden(el, ctx.view)) {
      skipped.push({ reason: 'hidden', element: el });
      return new TextMap('', '', [], [], skipped, doc);
    }
  }
  visit(scope.root, isVisible(scope.root, ctx.view));
  closeBlock();
  return new TextMap(text.join(''), spoken.join(''), segments, blocks, skipped, doc);
}
