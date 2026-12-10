import { describe, expect, it } from 'vitest';
import { buildReadingModel, type ReadingOptions } from '@/shared/text';
import { isBlockDisplay } from '@/shared/text/rules';
import { loadBody, squash } from './helpers';

/** Rule tests read the body directly: Readability needs a full article. */
function read(html: string, options: ReadingOptions = {}) {
  loadBody(html);
  return buildReadingModel(document, { useReadability: false, ...options });
}

describe('TextMap offsets', () => {
  it('round-trips every in-block span through rangeFor', () => {
    const { textMap } = read(
      '<h1>Title <em>with</em> emphasis</h1>' +
        '<p>One <b>bold</b> and <a href="#">a <i>nested</i> link</a>.\n   Next line.</p>' +
        '<ul><li>First item</li><li>Second <code>item()</code></li></ul>',
    );
    for (const block of textMap.blocks) {
      for (let a = block.start; a <= block.end; a += 1) {
        for (let b = a; b <= block.end; b += 1) {
          expect(textMap.rangeFor(a, b).toString()).toBe(textMap.text.slice(a, b));
        }
      }
    }
  });

  it('builds ranges that span several text nodes', () => {
    const { textMap } = read('<p>Alpha <strong>beta <em>gamma</em></strong> delta.</p>');
    const start = textMap.text.indexOf('beta');
    const end = textMap.text.indexOf('delta') + 'delta'.length;
    const range = textMap.rangeFor(start, end);

    expect(range.toString()).toBe('beta gamma delta');
    expect((range.startContainer as Text).data).toBe('beta ');
    expect((range.endContainer as Text).data).toBe(' delta.');
  });

  it('separates blocks with a blank line and <br> with a newline', () => {
    const { textMap } = read('<h2>Head</h2><p>Para one<br>line two</p><p>Para two</p>');

    expect(textMap.text).toBe('Head\n\nPara one\nline two\n\nPara two');
    expect(textMap.blocks.map((b) => [b.kind, textMap.text.slice(b.start, b.end)])).toEqual([
      ['heading', 'Head'],
      ['paragraph', 'Para one\nline two'],
      ['paragraph', 'Para two'],
    ]);
    // A range across the separator still covers both blocks' nodes.
    expect(textMap.rangeFor(0, textMap.text.length).toString()).toBe('HeadPara oneline twoPara two');
  });

  it('keeps spokenText the same length, with page whitespace as plain spaces', () => {
    const { textMap } = read('<p>Line\n\tbreak&nbsp;here.</p><p>Next.</p>');

    expect(textMap.text).toBe('Line\n\tbreak here.\n\nNext.');
    expect(textMap.spokenText).toBe('Line  break here.\n\nNext.');
  });

  it('moves range ends out of separators and skipped inline content', () => {
    const { textMap } = read('<p>See this<sup><a href="#fn1">1</a></sup> now.</p><p>Second.</p>');

    expect(textMap.text).toBe('See this now.\n\nSecond.');
    const end = textMap.text.indexOf(' now');
    expect(textMap.rangeFor(0, end).toString()).toBe('See this');
    expect(textMap.rangeFor(end, end + 4).toString()).toBe(' now');
    // Starting inside the separator snaps forward, ending inside it snaps back.
    expect(textMap.rangeFor(14, 21).toString()).toBe('Second');
    // Skipped inline content inside the span is part of the live range.
    expect(textMap.rangeFor(4, 14).toString()).toBe('this1 now.');
    expect(textMap.rangeFor(13, 15).collapsed).toBe(true);
  });

  it('maps DOM points back to offsets with offsetAt', () => {
    const { textMap } = read('<p>Hello <b>bold</b> world.</p><pre>code</pre><p>After.</p>');
    const bold = document.querySelector('b')!.firstChild!;
    const pre = document.querySelector('pre')!;
    const lastP = document.querySelectorAll('p')[1]!;

    expect(textMap.offsetAt(bold, 2)).toBe(textMap.text.indexOf('bold') + 2);
    // A point inside skipped content maps to the next text that is read.
    expect(textMap.offsetAt(pre.firstChild!, 1)).toBe(textMap.text.indexOf('After'));
    expect(textMap.offsetAt(pre, 0)).toBe(textMap.text.indexOf('After'));
    expect(textMap.offsetAt(lastP, 1)).toBeNull();
    expect(textMap.offsetAt(document.body, 0)).toBe(0);

    for (let offset = 0; offset < textMap.text.length; offset += 1) {
      const range = textMap.rangeFor(offset, offset + 1);
      if (textMap.text[offset] === '\n') continue;
      expect(textMap.offsetAt(range.startContainer, range.startOffset)).toBe(offset);
    }
  });

  it('reports the block at an offset', () => {
    const { textMap } = read('<p>One.</p><p>Two.</p>');

    expect(textMap.blockIndexAt(0)).toBe(0);
    expect(textMap.blockIndexAt(4)).toBe(1);
    expect(textMap.blockIndexAt(6)).toBe(1);
  });
});

describe('what gets read', () => {
  it('reads headings and never reads alt text', () => {
    const { textMap } = read('<h2>Section</h2><p>Text <img alt="ALT TEXT" src="data:,"> more.</p>');

    expect(squash(textMap.text)).toBe('Section Text more.');
    expect(textMap.blocks[0]).toMatchObject({ kind: 'heading', level: 2 });
  });

  it('reads figure captions only when the option is on', () => {
    const html = '<p>Body.</p><figure><img alt="x" src="data:,"><figcaption>The caption.</figcaption></figure>';

    const off = read(html);
    expect(off.textMap.text).toBe('Body.');
    expect(off.textMap.skipped.map((s) => s.reason)).toEqual(['caption']);

    const on = read(html, { readFigureCaptions: true });
    expect(on.textMap.text).toBe('Body.\n\nThe caption.');
    expect(on.textMap.blocks[1]!.kind).toBe('caption');
  });

  it('skips code blocks but reads inline code', () => {
    const { textMap } = read(
      '<p>Call <code>fetch()</code> first.</p><pre><code>let x = 1;</code></pre><p><code>block()</code></p>',
    );

    expect(textMap.text).toBe('Call fetch() first.');
    expect(textMap.skipped.map((s) => s.reason)).toEqual(['code', 'code']);
  });

  it('skips hidden, aria-hidden, script and style content', () => {
    const { textMap } = read(
      '<style>.gone{display:none}</style>' +
        '<p>Shown <span hidden>attr</span><span aria-hidden="true">aria</span>' +
        '<span style="display:none">inline</span><span class="gone">css</span>' +
        '<span style="visibility:hidden">invisible</span>text.</p><script>var s = 1;</script>',
    );

    expect(textMap.text).toBe('Shown text.');
    expect(textMap.skipped.map((s) => s.reason)).toEqual(['hidden', 'hidden', 'hidden', 'hidden', 'hidden']);
  });

  it('skips data tables unless asked, and always reads layout tables', () => {
    const html =
      '<p>Intro.</p><table><tr><th>Name</th></tr><tr><td>Ada</td></tr></table>' +
      '<table><tr><td>Layout cell.</td></tr></table>';

    expect(read(html).textMap.text).toBe('Intro.\n\nLayout cell.');
    expect(read(html, { readTables: true }).textMap.text).toBe('Intro.\n\nName\n\nAda\n\nLayout cell.');
  });

  it('never reads footnote markers or back-links, and reads notes unless turned off', () => {
    const html =
      '<p>Claim<sup id="r1"><a href="#n1">1</a></sup> stands.</p>' +
      '<section class="footnotes" role="doc-endnotes"><ol><li id="n1">Source. <a href="#r1" role="doc-backlink">↩</a></li></ol></section>';

    const on = read(html);
    expect(squash(on.textMap.text)).toBe('Claim stands. Source.');
    expect(on.textMap.blocks[1]!.kind).toBe('footnote');

    const off = read(html, { readFootnotes: false });
    expect(off.textMap.text).toBe('Claim stands.');
    expect(off.textMap.skipped.map((s) => s.reason)).toEqual(['footnote-marker', 'footnotes']);
  });

  it('reads ruby base text without the annotation', () => {
    const { textMap } = read('<p><ruby>漢字<rt>かんじ</rt></ruby>を読む。</p>');

    expect(textMap.text).toBe('漢字を読む。');
  });

  it('tags quotes and list items', () => {
    const { textMap } = read('<blockquote><p>Quoted.</p></blockquote><ol><li>Item.</li></ol>');

    expect(textMap.blocks.map((b) => b.kind)).toEqual(['quote', 'list-item']);
  });

  it('drops nav, aside and footer when reading the body without Readability', () => {
    const { textMap, extraction } = read('<nav>Menu</nav><p>Body.</p><aside>Side</aside><footer>Foot</footer>');

    expect(extraction).toMatchObject({ source: 'body', fallbackReason: 'disabled' });
    expect(textMap.text).toBe('Body.');
  });

  it('uses the nearest lang attribute for each block', () => {
    const { textMap } = read('<p>English.</p><p lang="ja">日本語。</p>');

    expect(textMap.blocks.map((b) => b.lang)).toEqual(['en', 'ja']);
  });

  it('keeps a block boundary where a skipped block was', () => {
    const { textMap, sentences } = read(
      '<div>Before<pre>code</pre>After</div><div>One<table><tr><th>x</th></tr></table>Two</div>',
    );

    expect(textMap.text).toBe('Before\n\nAfter\n\nOne\n\nTwo');
    expect(sentences.map((s) => s.text)).toEqual(['Before', 'After', 'One', 'Two']);
  });

  it('gives nested paragraphs the kind of their list item, caption or data cell', () => {
    const { textMap } = read(
      '<ul><li><p>Item.</p></li></ul>' +
        '<table><tr><th>H</th></tr><tr><td><p>Cell.</p></td></tr></table>' +
        '<figure><figcaption><p>Caption.</p></figcaption></figure>' +
        '<table><tr><td><p>Layout.</p></td></tr></table>',
      { readTables: true, readFigureCaptions: true },
    );

    expect(textMap.blocks.map((b) => [textMap.text.slice(b.start, b.end), b.kind])).toEqual([
      ['Item.', 'list-item'],
      ['H', 'table-cell'],
      ['Cell.', 'table-cell'],
      ['Caption.', 'caption'],
      ['Layout.', 'paragraph'],
    ]);
  });

  it('reads nothing when the root or an ancestor is hidden', () => {
    loadBody('<p>Hidden text.</p>');
    document.body.setAttribute('aria-hidden', 'true');
    try {
      const { textMap, sentences } = buildReadingModel(document, { useReadability: false });

      expect(textMap.text).toBe('');
      expect(sentences).toEqual([]);
      expect(textMap.skipped.map((s) => [s.reason, s.element.tagName])).toEqual([['hidden', 'BODY']]);
    } finally {
      document.body.removeAttribute('aria-hidden');
    }
  });

  it('reads only the summary of a closed <details>', () => {
    const html = '<details><summary>Question?</summary><p>Answer.</p></details><p>After.</p>';

    const closed = read(html);
    expect(closed.textMap.text).toBe('Question?\n\nAfter.');
    expect(closed.textMap.skipped.map((s) => s.reason)).toEqual(['collapsed']);

    const open = read(html.replace('<details>', '<details open>'));
    expect(open.textMap.text).toBe('Question?\n\nAnswer.\n\nAfter.');
  });

  it('reads visible children of a visibility: hidden element', () => {
    const { textMap } = read(
      '<div style="visibility:hidden">Gone.<p style="visibility:visible">Read me.</p><p>Also gone.</p></div>',
    );

    expect(textMap.text).toBe('Read me.');
    expect(textMap.skipped.map((s) => s.reason)).toEqual(['hidden']);
  });
});

// Issue #6: block boundaries come from computed `display`, not only the tag.
describe('elements made block-level by CSS', () => {
  it('classifies computed display values', () => {
    for (const value of ['block', 'flex', 'grid', 'list-item', 'table', 'table-cell', 'flow-root', 'block flow', '-webkit-box']) {
      expect(isBlockDisplay(value), value).toBe(true);
    }
    for (const value of ['inline', 'inline-block', 'inline-flex', 'inline flow-root', '-webkit-inline-box', 'contents', 'none', 'ruby', 'ruby-text', '', undefined]) {
      expect(isBlockDisplay(value), String(value)).toBe(false);
    }
  });

  it('separates spans that CSS turns into blocks', () => {
    loadBody(
      '<article><h1>T</h1><div><span style="display:block">One</span><span style="display:block">Two</span></div></article>',
    );
    const { textMap, words } = buildReadingModel(document, { useReadability: false });

    expect(textMap.text).toBe('T\n\nOne\n\nTwo');
    expect(words.map((w) => w.text)).toEqual(['T', 'One', 'Two']);
  });

  it('reads display values from stylesheets, including flex, grid, list-item and table parts', () => {
    const { textMap } = read(
      '<style>.b { display: block } .f { display: flex } .g { display: grid } ' +
        '.li { display: list-item } .tc { display: table-cell } .fr { display: flow-root }</style>' +
        '<div><span class="b">A</span><span class="f">B</span><a class="g" href="#">C</a>' +
        '<span class="li">D</span><span class="tc">E</span><span class="fr">F</span></div>',
    );

    expect(textMap.text).toBe('A\n\nB\n\nC\n\nD\n\nE\n\nF');
  });

  it('keeps inline-level display values in the sentence', () => {
    const { textMap, sentences } = read(
      '<p>One <span style="display:inline-block">two</span> <b style="display:inline-flex">three</b> ' +
        '<span style="display:contents">four</span>.</p>',
    );

    expect(textMap.text).toBe('One two three four.');
    expect(sentences).toHaveLength(1);
  });

  it('starts a new block after a CSS block inside a paragraph, with exact ranges', () => {
    const { textMap } = read('<p>Before <span style="display:block">middle</span> after.</p>');

    expect(textMap.blocks.map((b) => textMap.text.slice(b.start, b.end))).toEqual(['Before', 'middle', 'after.']);
    for (const block of textMap.blocks) {
      expect(textMap.rangeFor(block.start, block.end).toString()).toBe(textMap.text.slice(block.start, block.end));
    }
  });
});
