import { JSDOM } from 'jsdom';
import {
  MARK_LIMITS,
  normalizeMarkText,
  MARK_MESSAGE_SOURCE,
  MARK_PROTOCOL_VERSION,
} from 'librechat-data-provider';
import type { MarkAppBody, MarkPageMessage, MarkPlace } from 'librechat-data-provider';
import type { DOMWindow } from 'jsdom';
import { TEXT_MARK_SCRIPT } from './text';
import { _internal } from '../html';

const CSP =
  "default-src 'none'; script-src https://cdn.jsdelivr.net 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; connect-src 'self' https://cdn.jsdelivr.net; base-uri 'none'; form-action 'none'";

const LONG = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');

/**
 * Two pages as docx-preview 0.3.7 builds them (read from its source): `section.docx` holds a
 * `header`, an `article` per section, an `ol` of notes and a `footer`; every run is a `span`, a tab
 * an em space in a span of its own, a line break a `br`, and a note reference a `sup` with its
 * number. The paragraph "Split here" was cut in two by a page break.
 */
const page = (number: number, body: string, notes = '') =>
  `<section class="docx" style="width: 595pt;"><header><p><span>Office of X</span></p></header><article>${body}</article>${notes}<footer><p><span>Page ${number}</span></p></footer></section>`;

const DOCUMENT = `<style>.docx p { margin: 0pt; }</style><div class="docx-wrapper">${page(
  1,
  `<p id="title" class="docx_title"><span>Leave </span><span>policy</span></p>
<p id="days"><span>Reply within</span><span> </span><span><b>30&nbsp;days</b></span><span> of the notice, not 30 days later.</span></p>
<p id="note"><span>See the act</span><span class="docx_footnotereference"><sup>1</sup></span><span> for x</span><span><sup>2</sup></span><span>.</span></p>
<table><tbody><tr><td><p id="cell-1"><span>Approved</span></p></td><td><p id="cell-2"><span>Approved</span></p></td></tr></tbody></table>
<p id="tab"><span>Name</span><span><span>\u2003</span></span><span>Rahim</span><br><span>Dhaka</span></p>
<p id="hyphen"><span>co</span><span><wbr></span><span>operate</span></p>
<p id="box"><span>Before</span><svg><foreignObject><p id="inner"><span>In a box</span></p></foreignObject></svg></p>
<p id="split-1"><span>Split </span></p>`,
  '<ol><li><p id="footnote"><span>Act of 2006.</span></p></li></ol>',
)}${page(
  2,
  `<p id="split-2"><span>here</span></p><p id="blank"></p><p id="repeat"><span>Approved</span></p><p id="long"><span>${LONG}</span></p>`,
)}</div>`;

const MAMMOTH = `<h1 id="m-title">Leave policy</h1><ul><li id="m-item">First<ul><li>Nested</li></ul></li></ul><p id="m-note">See the act<sup><a href="#footnote-1">[1]</a></sup> now</p><ol><li><p id="m-footnote">Act of 2006. <a href="#footnote-ref-1">↑</a></p></li></ol>`;

type Renderer = (container: HTMLElement) => Promise<void>;
const drawDocument: Renderer = async (container) => {
  container.innerHTML = DOCUMENT;
};

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const windows: DOMWindow[] = [];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the whole page with docx-preview stood in for. In jsdom the page is its own parent. */
async function openPage({
  render = drawDocument,
  html,
}: { render?: Renderer | null; html?: string } = {}) {
  const posted: MarkPageMessage[] = [];
  const scrolled: string[] = [];
  /** Where a text or paragraph is, by its text; everything else is on one line at the top. */
  const layout: { rect: (text: string) => Rect | null } = { rect: () => null };
  const source = html ?? (await _internal.wordDocToHtmlViaCdn(Buffer.from('docx'), MAMMOTH));
  const { window } = new JSDOM(source, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse: (view) => {
      if (render) {
        Object.assign(view, {
          docx: { renderAsync: (_: ArrayBuffer, container: HTMLElement) => render(container) },
        });
      }
      view.console.warn = () => undefined;
      view.postMessage = ((message: MarkPageMessage) => {
        posted.push(message);
      }) as typeof view.postMessage;
      const rectOf = (text: string) => {
        const { left, top, width, height } = layout.rect(text) ?? {
          left: 10,
          top: 10,
          width: 100,
          height: 20,
        };
        return new view.DOMRect(left, top, width, height);
      };
      view.Range.prototype.getClientRects = function rects(this: Range) {
        return [rectOf(this.toString())] as unknown as DOMRectList;
      };
      view.HTMLElement.prototype.getBoundingClientRect = function rect(this: HTMLElement) {
        return this.id === 'lc-marks'
          ? new view.DOMRect(0, 0, 0, 0)
          : rectOf(this.textContent ?? '');
      };
      view.HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
        scrolled.push(`${this.className} ${this.getAttribute('data-n')}`);
      };
      Object.defineProperty(view.HTMLElement.prototype, 'clientWidth', { get: () => 600 });
    },
  });
  windows.push(window);
  const { document } = window;
  await wait(0);

  const send = (message: MarkAppBody) =>
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data: { ...message, source: MARK_MESSAGE_SOURCE, version: MARK_PROTOCOL_VERSION },
        source: window as never,
      }),
    );
  const textIn = (id: string, text: string, from = 0) => {
    const root = document.getElementById(id) as HTMLElement;
    const walker = document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.nodeValue ?? '').indexOf(text, from);
      if (at >= 0) {
        return { node, start: at, end: at + text.length };
      }
    }
    throw new Error(`#${id} has no "${text}" in one text node`);
  };
  const changed = async () => {
    document.dispatchEvent(new window.Event('selectionchange'));
    await wait(220);
  };
  /** Selects from the start of `first` to the end of `last`. */
  const select = async (
    first: ReturnType<typeof textIn>,
    last: ReturnType<typeof textIn> = first,
  ) => {
    const range = document.createRange();
    range.setStart(first.node, first.start);
    range.setEnd(last.node, last.end);
    const selection = window.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(range);
    await changed();
  };
  const clear = async () => {
    window.getSelection()?.removeAllRanges();
    await changed();
  };
  const ask = document.querySelector('#lc-comment') as HTMLButtonElement;
  const boxes = (selector: string) =>
    [...document.querySelectorAll<HTMLElement>(`#lc-marks > ${selector}`)].map((box) =>
      box.getAttribute('data-n'),
    );
  const body = () =>
    [...document.querySelectorAll('#lc-render, #lc-fallback')].map((part) => part.textContent);

  return {
    ask,
    body,
    boxes,
    changed,
    clear,
    document,
    layout,
    posted,
    scrolled,
    select,
    send,
    source,
    textIn,
    window,
  };
}

const envelope = { source: 'lc-mark', version: 1 };
const ready = { ...envelope, type: 'ready', kinds: ['text'] };
const cleared = { ...envelope, type: 'cleared' };
const refused = (reason: string) => ({ ...envelope, type: 'refused', reason });
const text = (quote: string, paragraph: string, occurrence = 1): MarkPlace => ({
  kind: 'text',
  quote,
  paragraph,
  occurrence,
});
const commit = (mark: MarkPlace) => ({ ...envelope, type: 'selection', mark, commit: true });
const on: MarkAppBody = { type: 'mode', on: true, labels: { comment: 'মন্তব্য' } };
const DAYS = 'Reply within 30\u00a0days of the notice, not 30 days later.';

afterEach(() => {
  windows.splice(0).forEach((window) => window.close());
});

describe('the mark script in the Word page', () => {
  it('is in the page, which keeps its CSP', async () => {
    const { source } = await openPage();
    expect(source).toContain(`<script>${TEXT_MARK_SCRIPT}</script>`);
    expect(source).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  });

  it('announces itself once the document is drawn and fitted, and again after a new render', async () => {
    let finish = () => {};
    const { posted, document, window } = await openPage({
      render: async (container) => {
        await new Promise<void>((resolve) => (finish = resolve));
        await drawDocument(container);
      },
    });
    expect(posted).toEqual([]);

    finish();
    await wait(0);
    expect(document.querySelectorAll('.lc-page-wrap')).toHaveLength(2);
    expect(posted).toEqual([ready]);

    document.dispatchEvent(new window.Event('lc-rendered'));
    expect(posted).toEqual([ready, ready]);
  });

  it('does nothing while marking is off', async () => {
    const { ask, posted, select, textIn, window, document } = await openPage();
    await select(textIn('title', 'policy'));
    document.body.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(ask.hidden).toBe(true);
    expect(posted).toEqual([ready]);
  });

  describe('selecting', () => {
    it('shows the button for a settled selection and posts only when it is used', async () => {
      const { ask, posted, send, select, textIn } = await openPage();
      send(on);
      await select(textIn('title', 'policy'));

      expect(ask.hidden).toBe(false);
      expect(ask.textContent).toBe('মন্তব্য');
      expect(ask.hasAttribute('aria-disabled')).toBe(false);
      expect(posted).toEqual([ready]);

      ask.click();
      expect(posted.slice(1)).toEqual([commit(text('policy', 'Leave policy'))]);
    });

    it('waits for the mouse to come up', async () => {
      const { ask, send, select, textIn, document, window } = await openPage();
      const mouse = (type: string) =>
        document.body.dispatchEvent(new window.MouseEvent(type, { bubbles: true, buttons: 1 }));
      send(on);
      mouse('mousedown');
      await select(textIn('title', 'policy'));
      expect(ask.hidden).toBe(true);
      mouse('mouseup');
      await wait(5);
      expect(ask.hidden).toBe(false);
    });

    it('commits on Enter, but not on a held Enter or one on a link', async () => {
      const { posted, send, select, textIn, document, window } = await openPage();
      const enter = (target: Element, repeat = false) =>
        target.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, repeat }),
        );
      send(on);
      await select(textIn('title', 'Leave'));
      enter(document.body, true);
      enter(document.body.appendChild(document.createElement('a')));
      expect(posted).toHaveLength(1);
      enter(document.body);
      expect(posted.slice(1)).toEqual([commit(text('Leave', 'Leave policy'))]);
    });

    it('joins runs, trims the ends, and takes a triple click as its own paragraph only', async () => {
      const { ask, posted, send, select, textIn } = await openPage();
      send(on);
      await select(textIn('days', 'within'), { ...textIn('days', ' of the'), end: 1 });
      ask.click();
      await select(textIn('title', 'Leave'), { ...textIn('days', 'Reply'), end: 0 });
      ask.click();
      expect(posted.slice(1)).toEqual([
        commit(text('within 30\u00a0days', DAYS)),
        commit(text('Leave policy', 'Leave policy')),
      ]);
    });

    it('counts equal paragraphs of the body, table cells included', async () => {
      const { ask, posted, send, select, textIn } = await openPage();
      send(on);
      for (const id of ['cell-1', 'cell-2', 'repeat']) {
        await select(textIn(id, 'Approved'));
        ask.click();
      }
      expect(posted.slice(1)).toEqual(
        [1, 2, 3].map((occurrence) => commit(text('Approved', 'Approved', occurrence))),
      );
    });

    it('keeps tabs, line breaks and fixed hyphens, and leaves out note numbers and text boxes', async () => {
      const { ask, posted, send, select, textIn } = await openPage();
      send(on);
      await select(textIn('tab', 'Rahim'), textIn('tab', 'Dhaka'));
      ask.click();
      await select(textIn('note', 'act'), textIn('note', '2'));
      ask.click();
      await select(textIn('box', 'Before'));
      ask.click();
      await select(textIn('hyphen', 'co'), textIn('hyphen', 'operate'));
      ask.click();
      expect(posted.slice(1)).toEqual([
        commit(text('Rahim\nDhaka', 'Name\u2003Rahim\nDhaka')),
        commit(text('act for x2', 'See the act for x2.')),
        commit(text('Before', 'Before')),
        commit(text('co-operate', 'co-operate')),
      ]);
    });

    it('sends the part of a long paragraph around the quote', async () => {
      const { ask, posted, send, select, textIn } = await openPage();
      send(on);
      await select(textIn('long', 'word200'));
      ask.click();
      const { mark } = posted[1] as Extract<MarkPageMessage, { type: 'selection' }>;
      const { paragraph } = mark as Extract<MarkPlace, { kind: 'text' }>;
      expect(paragraph).toHaveLength(MARK_LIMITS.text);
      expect(paragraph).toContain('word200');
      expect(LONG).toContain(paragraph);
    });

    it.each<[string, string, [string, string], [string, string]]>([
      ['several paragraphs', 'several_paragraphs', ['title', 'policy'], ['days', 'Reply']],
      ['two table cells', 'several_paragraphs', ['cell-1', 'Approved'], ['cell-2', 'App']],
      ['a note', 'outside_body', ['footnote', 'Act'], ['footnote', 'Act']],
      ['a text box', 'outside_body', ['inner', 'box'], ['inner', 'box']],
      ['too much text', 'too_long', ['long', 'word0'], ['long', 'word399']],
    ])('refuses %s, saying why when the button is used', async (_, reason, first, last) => {
      const { ask, posted, send, select, textIn } = await openPage();
      send(on);
      await select(textIn(...first), textIn(...last));
      expect(ask.hidden).toBe(false);
      expect(ask.getAttribute('aria-disabled')).toBe('true');
      expect(posted).toEqual([ready]);
      ask.click();
      expect(posted.slice(1)).toEqual([refused(reason)]);
    });

    it.each(['header', 'footer'])('refuses the %s of a page', async (tag) => {
      const { ask, posted, send, select, document } = await openPage();
      send(on);
      const node = document.querySelector(`${tag} span`)?.firstChild as Node;
      await select({ node, start: 0, end: 4 });
      ask.click();
      expect(posted.slice(1)).toEqual([refused('outside_body')]);
    });

    it('says once when a refused selection is replaced or a commented one is gone', async () => {
      const { ask, posted, send, select, clear, textIn } = await openPage();
      send(on);
      await select(textIn('title', 'policy'), textIn('days', 'Reply'));
      ask.click();
      await select(textIn('title', 'policy'));
      await select(textIn('title', 'Leave'));
      expect(posted.slice(2)).toEqual([cleared]);
      ask.click();
      await select(textIn('title', 'policy'));
      await clear();
      await clear();
      expect(posted.slice(4)).toEqual([cleared]);
    });

    it('has no button for spaces alone, after Escape, or once marking is off', async () => {
      const { ask, send, select, changed, textIn, document, window } = await openPage();
      send(on);
      await select(textIn('tab', '\u2003'));
      expect(ask.hidden).toBe(true);

      await select(textIn('title', 'policy'));
      document.body.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await changed();
      expect(ask.hidden).toBe(true);

      await select(textIn('title', 'policy'));
      expect(ask.hidden).toBe(false);
      send({ type: 'mode', on: false });
      expect(ask.hidden).toBe(true);
    });

    it('sits past the end of the selection, flips at the edges and hides out of view', async () => {
      const { ask, layout, send, select, textIn, window } = await openPage();
      Object.defineProperty(ask, 'offsetWidth', { value: 80 });
      Object.defineProperty(ask, 'offsetHeight', { value: 26 });
      const at = (left: number, top: number) => {
        layout.rect = () => ({ left, top, width: 50, height: 20 });
        window.document.dispatchEvent(new window.Event('scroll'));
        return ask.hidden ? null : [ask.style.left, ask.style.top];
      };
      send(on);
      await select(textIn('title', 'policy'));
      expect(at(100, 100)).toEqual(['154px', '124px']);
      expect(at(540, 100)).toEqual(['456px', '124px']);
      expect(at(100, window.innerHeight - 25)).toEqual(['154px', `${window.innerHeight - 55}px`]);
      expect(at(100, -30)).toBeNull();
      expect(ask.closest('.lc-page-wrap')).toBeNull();
    });
  });

  describe('outlines', () => {
    it('pins quotes with their numbers and leaves the document as it was', async () => {
      const { boxes, body, send, document } = await openPage();
      const before = body();
      send({
        type: 'pins',
        items: [
          { number: 1, mark: text('within 30 days', DAYS) },
          { number: 2, mark: text('Approved', ' Approved\u200b', 2) },
          { number: 3, mark: text('Approved', 'Approved', 2) },
          { number: 4, mark: text('gone', 'Not in the document') },
          { number: 5, mark: { kind: 'cells', sheet: 'S', range: 'A1' } },
        ],
      });
      expect(boxes('.lc-mk')).toEqual(['1', '2, 3']);
      expect(body()).toEqual(before);
      expect(document.getElementById('lc-marks')?.textContent).toBe('');

      send({ type: 'pins', items: [] });
      expect(boxes('div')).toEqual([]);
    });

    it('covers exactly the quote, line by line, and follows a resize', async () => {
      const { layout, send, document, window } = await openPage();
      const places: Record<string, Rect> = {
        within: { left: 80, top: 100, width: 40, height: 20 },
        ' ': { left: 120, top: 100, width: 5, height: 20 },
        '30\u00a0days': { left: 10, top: 130, width: 60, height: 22 },
      };
      layout.rect = (part) => places[part] ?? { left: 900, top: 900, width: 1, height: 1 };
      send({ type: 'pins', items: [{ number: 1, mark: text('within 30 days', DAYS) }] });
      const styles = () =>
        [...document.querySelectorAll<HTMLElement>('.lc-mk')].map(({ style }) => [
          style.left,
          style.top,
          style.width,
          style.height,
        ]);
      expect(styles()).toEqual([
        ['80px', '100px', '45px', '20px'],
        ['10px', '130px', '60px', '22px'],
      ]);

      places.within = { left: 160, top: 200, width: 80, height: 40 };
      places[' '] = { left: 240, top: 200, width: 10, height: 40 };
      window.dispatchEvent(new window.Event('resize'));
      expect(styles()[0]).toEqual(['160px', '200px', '90px', '40px']);
    });

    it('finds a quote in the window of a long paragraph', async () => {
      const { boxes, send } = await openPage();
      const start = LONG.indexOf('word200') - 700;
      send({
        type: 'pins',
        items: [{ number: 1, mark: text('word200', LONG.slice(start, start + 1500)) }],
      });
      expect(boxes('.lc-mk')).toEqual(['1']);
    });

    it('dashes the part being commented on, keeps the button off it, and drops it', async () => {
      const { ask, boxes, send, select, textIn } = await openPage();
      send(on);
      await select(textIn('title', 'policy'));
      send({ type: 'draft', mark: text('policy', 'Leave policy') });
      expect(boxes('.lc-dr')).toEqual([null]);
      expect(ask.hidden).toBe(true);
      await select(textIn('title', 'Leave'));
      expect(ask.hidden).toBe(false);
      send({ type: 'draft', mark: null });
      expect(boxes('.lc-dr')).toEqual([]);
    });

    it('pins the one of two equal quotes that was selected', async () => {
      const { layout, send, select, textIn, document } = await openPage();
      const ranges: number[] = [];
      layout.rect = (part) => {
        ranges.push(part.length);
        return null;
      };
      send(on);
      const second = textIn('days', '30 days later');
      await select({ ...second, end: second.start + 7 });
      const mark = text('30 days', DAYS);
      send({ type: 'draft', mark });
      ranges.length = 0;
      send({ type: 'pins', items: [{ number: 1, mark }] });
      expect(document.querySelectorAll('.lc-mk')).toHaveLength(1);
      expect(ranges).toEqual([7, 7]);
      expect(normalizeMarkText('30\u00a0days')).toBe('30 days');
    });

    it('boxes changed paragraphs, both halves of one cut by a page break included', async () => {
      const { boxes, body, send } = await openPage();
      const before = body();
      send({
        type: 'highlight',
        items: [
          { number: 1, mark: text(DAYS, DAYS) },
          { number: 2, mark: text(DAYS, DAYS) },
          { mark: text('Split here', 'Split here') },
        ],
      });
      expect(boxes('.lc-hl')).toEqual(['1, 2', null, null]);
      expect(body()).toEqual(before);
      send({ type: 'highlight', items: [] });
      expect(boxes('.lc-hl')).toEqual([]);
    });

    it('scrolls to a pin before a change with the same number', async () => {
      const { send, scrolled } = await openPage();
      send({ type: 'highlight', items: [{ number: 1, mark: text(DAYS, DAYS) }] });
      send({ type: 'focus', number: 1 });
      send({ type: 'pins', items: [{ number: 1, mark: text('policy', 'Leave policy') }] });
      send({ type: 'focus', number: 1 });
      send({ type: 'focus', number: 9 });
      expect(scrolled).toEqual(['lc-hl 1', 'lc-mk 1']);
    });

    it('draws again after the document is rendered again', async () => {
      const { boxes, send, document, window } = await openPage();
      send({ type: 'pins', items: [{ number: 1, mark: text('policy', 'Leave policy') }] });
      const slot = document.querySelector('#lc-render') as HTMLElement;
      slot.innerHTML = '<section class="docx"><article><p>Other</p></article></section>';
      document.dispatchEvent(new window.Event('lc-rendered'));
      expect(boxes('.lc-mk')).toEqual([]);
      await drawDocument(slot);
      document.dispatchEvent(new window.Event('lc-rendered'));
      expect(boxes('.lc-mk')).toEqual(['1']);
    });
  });

  describe.each([
    ['the simple page shown when docx-preview does not load', null],
    ['the simple page shown when docx-preview fails', () => Promise.reject(new Error('bad file'))],
  ])('%s', (_, render) => {
    it('can be marked too', async () => {
      const { ask, posted, send, select, textIn } = await openPage({ render });
      expect(posted).toEqual([ready]);
      send(on);
      await select(textIn('m-title', 'policy'));
      ask.click();
      await select(textIn('m-item', 'First'));
      ask.click();
      await select(textIn('m-note', 'act'), textIn('m-note', 'now'));
      ask.click();
      await select(textIn('m-footnote', 'Act'));
      ask.click();
      expect(posted.slice(1)).toEqual([
        commit(text('policy', 'Leave policy')),
        commit(text('First', 'First')),
        commit(text('act now', 'See the act now')),
        refused('outside_body'),
      ]);
    });
  });

  it('counts and compares text as the app and the server do', async () => {
    const samples = [
      '  a \t b\n\nc ',
      'a\u00a0b\u2003c\u202fd\u205fe\u3000f\u1680g\u2028h\u2029i\u000bj\u000ck\r\nl',
      'soft\u00adhy\u200bphen\u200c\u200d\u2060\ufeff',
      'a \u200b b',
      'cafe\u0301 e\u0301',
      '\u09aa\u09cd\u09b0\u09a4\u09bf\u09b7\u09cd\u09a0\u09be\u09a8 \u0995\u09c7\u09be\u09a8',
      '\u09af\u09bc \u09df \u09b0\u200d\u09cd\u09af',
      '\u1112\u1161\u11ab\u1100\u1173\u11af',
      '\ud83d\ude00 \u0301x',
      '\u180e\u0085',
      '',
      ' \u00a0 ',
    ];
    const internals = TEXT_MARK_SCRIPT.slice(
      TEXT_MARK_SCRIPT.indexOf('function clean('),
      TEXT_MARK_SCRIPT.indexOf('function isNoteNumber('),
    );
    const { norm, trace } = new Function(`${internals};return {norm:norm,trace:trace}`)() as {
      norm: (raw: string) => string;
      trace: (raw: string) => { text: string; starts: number[]; ends: number[] };
    };
    for (const sample of samples) {
      expect(norm(sample)).toBe(normalizeMarkText(sample));
      expect(trace(sample).text).toBe(normalizeMarkText(sample));
    }
    const { starts, ends } = trace('x  e\u0301y');
    expect([starts, ends]).toEqual([
      [0, 1, 3, 5],
      [1, 2, 5, 6],
    ]);
  });
});
