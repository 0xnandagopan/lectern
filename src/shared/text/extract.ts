/**
 * Extraction (architecture.md §3.1): run Readability on a clone of the live
 * document and map what it keeps back to live text nodes.
 *
 * Readability moves the clone's nodes around but mostly keeps their identity,
 * so a `WeakMap` built before parsing maps each kept clone node to its live
 * twin. Readability does create a few text nodes of its own, for example when
 * it unwraps `javascript:` links. For such a node the pipeline looks at its
 * mapped neighbour sibling: if the live node next to that neighbour has the
 * same text, it reads that live node's text instead. Anything else without a
 * live twin is dropped, because nothing on the page could be highlighted for
 * it, and counted in `ExtractionInfo.droppedTextNodes`.
 *
 * Readability also removes the `<h1>`/`<h2>` that repeats the article title,
 * because it reports the title separately. The title is read, so that heading
 * is put back when it comes before the article body on the live page.
 */
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import type { ExtractionInfo } from './types';

const SHOW_TEXT = 0x4;
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

export interface ReadingScope {
  info: ExtractionInfo;
  /** Live text nodes to read, or `null` to read everything under `root`. */
  retained: Set<Text> | null;
  /** Live elements that contain a retained node. The walker prunes the rest. */
  ancestors: Set<Element> | null;
  /** Where the walk starts. */
  root: Element;
}

export function extractScope(doc: Document, useReadability: boolean): ReadingScope {
  const root = doc.body ?? doc.documentElement;
  const probablyReaderable = safely(() => isProbablyReaderable(doc), false);
  const fallback = (
    fallbackReason: ExtractionInfo['fallbackReason'],
    title: string | null = null,
  ): ReadingScope => ({
    info: { source: 'body', title, probablyReaderable, fallbackReason, droppedTextNodes: 0, droppedChars: 0 },
    retained: null,
    ancestors: null,
    root,
  });

  if (!useReadability) return fallback('disabled');

  const clone = doc.cloneNode(true) as Document;
  const liveFor = mapCloneNodes(doc, clone);

  let article: ReturnType<Readability<Node>['parse']>;
  try {
    article = new Readability<Node>(clone, { serializer: (node) => node }).parse();
  } catch (error) {
    console.warn('Lectern: Readability failed, reading the whole page', error);
    return fallback('readability-error');
  }
  const content = article?.content;
  if (!article || !content) return fallback('no-article');
  const title = article.title?.trim() || null;

  const { retained, droppedTextNodes, droppedChars } = retainLiveText(content, liveFor);
  if (retained.size === 0) return fallback('no-live-text', title);

  if (title) restoreTitleHeading(root, title, retained);

  return {
    info: { source: 'readability', title, probablyReaderable, droppedTextNodes, droppedChars },
    retained,
    ancestors: ancestorsOf(retained),
    root,
  };
}

/**
 * Maps the text under Readability's article element to live text nodes.
 * Exported for tests.
 */
export function retainLiveText(
  content: Node,
  liveFor: WeakMap<Node, Node>,
): { retained: Set<Text>; droppedTextNodes: number; droppedChars: number } {
  const retained = new Set<Text>();
  let droppedTextNodes = 0;
  let droppedChars = 0;
  const walker = (content.ownerDocument ?? (content as Document)).createTreeWalker(content, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const live = liveFor.get(node);
    if (live && live.isConnected) {
      retained.add(live as Text);
      continue;
    }
    const data = (node as Text).data;
    if (!/\S/.test(data)) continue;
    const recovered = liveTwinByNeighbour(node, liveFor);
    if (recovered) {
      for (const text of recovered) retained.add(text);
    } else {
      droppedTextNodes += 1;
      droppedChars += data.trim().length;
    }
  }
  return { retained, droppedTextNodes, droppedChars };
}

/** Walks the live document and its fresh clone in step, pairing nodes. Exported for tests. */
export function mapCloneNodes(live: Document, clone: Document): WeakMap<Node, Node> {
  const map = new WeakMap<Node, Node>();
  const stack: Array<[Node, Node]> = [[live, clone]];
  for (let pair = stack.pop(); pair; pair = stack.pop()) {
    const [liveNode, cloneNode] = pair;
    map.set(cloneNode, liveNode);
    if (cloneNode.nodeType === TEXT_NODE) continue;
    let l = liveNode.firstChild;
    let c = cloneNode.firstChild;
    while (l && c) {
      stack.push([l, c]);
      l = l.nextSibling;
      c = c.nextSibling;
    }
  }
  return map;
}

/**
 * Live text for a clone text node that Readability created in place of an
 * original node, found through a mapped sibling. Returns null when the live
 * node in that position doesn't hold the same text.
 */
function liveTwinByNeighbour(node: Node, liveFor: WeakMap<Node, Node>): Text[] | null {
  const want = (node.textContent ?? '').trim();
  const candidates = [
    liveFor.get(node.previousSibling as Node)?.nextSibling,
    liveFor.get(node.nextSibling as Node)?.previousSibling,
  ];
  for (const candidate of candidates) {
    if (!candidate || !candidate.isConnected || (candidate.textContent ?? '').trim() !== want) continue;
    if (candidate.nodeType === TEXT_NODE) return [candidate as Text];
    if (candidate.nodeType === ELEMENT_NODE) return textNodesUnder(candidate as Element);
  }
  return null;
}

/** Adds the live title heading that Readability dropped as a duplicate of the title. */
function restoreTitleHeading(root: Element, title: string, retained: Set<Text>): void {
  const first = Array.from(retained).find((node) => /\S/.test(node.data));
  if (!first) return;
  const wanted = normalize(title);
  for (const heading of Array.from(root.querySelectorAll('h1, h2'))) {
    // DOCUMENT_POSITION_FOLLOWING: `first` comes after the heading.
    if (!(heading.compareDocumentPosition(first) & 4)) break;
    const text = normalize(heading.textContent ?? '');
    if (!text || !(wanted.includes(text) || text.includes(wanted))) continue;
    const nodes = textNodesUnder(heading);
    if (nodes.some((node) => retained.has(node))) return;
    for (const node of nodes) retained.add(node);
    return;
  }
}

function textNodesUnder(el: Element): Text[] {
  const nodes: Text[] = [];
  const walker = el.ownerDocument.createTreeWalker(el, SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

function ancestorsOf(nodes: Set<Text>): Set<Element> {
  const ancestors = new Set<Element>();
  for (const node of nodes) {
    for (let el = node.parentElement; el && !ancestors.has(el); el = el.parentElement) {
      if (el.nodeType === ELEMENT_NODE) ancestors.add(el);
    }
  }
  return ancestors;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function safely<T>(fn: () => T, fallbackValue: T): T {
  try {
    return fn();
  } catch {
    return fallbackValue;
  }
}
