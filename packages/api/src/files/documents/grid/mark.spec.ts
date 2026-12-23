import fs from 'fs';
import path from 'path';
import { JSDOM } from 'jsdom';
import ExcelJS from 'exceljs';
import { MARK_MESSAGE_SOURCE, MARK_PROTOCOL_VERSION } from 'librechat-data-provider';
import type { MarkAppBody, MarkPageMessage, MarkPlace } from 'librechat-data-provider';
import type { Workbook } from 'exceljs';
import { workbookGridHtml } from './index';

const MAX_BYTES = 3_500_000;
const cells = (sheet: string, range: string): MarkPlace => ({ kind: 'cells', sheet, range });

async function workbook(build: (book: Workbook) => void): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  build(book);
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Two sheets; on the first, column C and row 3 are hidden, A1:B1 is merged, and panes are frozen. */
const planBook = () =>
  workbook((book) => {
    const plan = book.addWorksheet('Plan & cost', {
      views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }],
    });
    plan.mergeCells('A1:B1');
    plan.getCell('A1').value = 'Title';
    for (let row = 2; row <= 6; row++) {
      plan.getRow(row).values = [`a${row}`, `b${row}`, `c${row}`, `d${row}`];
    }
    plan.getColumn(3).hidden = true;
    plan.getRow(3).hidden = true;
    book.addWorksheet('Notes').getCell('B2').value = 'second';
  });

/** Runs the page's own script. In jsdom the page is its own parent, as when it is opened alone. */
async function openPage(buffer: Buffer) {
  const html = await workbookGridHtml(buffer, MAX_BYTES);
  const posted: MarkPageMessage[] = [];
  const scrolled: string[] = [];
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse: (page) => {
      page.postMessage = ((message: MarkPageMessage) => {
        posted.push(message);
      }) as typeof page.postMessage;
      page.HTMLElement.prototype.scrollIntoView = function scrollIntoView(this: HTMLElement) {
        scrolled.push(this.textContent ?? '');
      };
    },
  });
  const { document } = window;

  const raw = (data: object | string | null, source: typeof window | null = window) =>
    window.dispatchEvent(new window.MessageEvent('message', { data, source: source as never }));
  const send = (message: MarkAppBody) =>
    raw({ ...message, source: MARK_MESSAGE_SOURCE, version: MARK_PROTOCOL_VERSION });
  const cell = (text: string) => {
    const found = [...document.querySelectorAll('td')].find((td) => td.textContent === text);
    if (!found) {
      throw new Error(`No cell shows "${text}"`);
    }
    return found;
  };
  const click = (text: string, shiftKey = false) =>
    cell(text).dispatchEvent(new window.MouseEvent('click', { bubbles: true, shiftKey }));
  const mouse = (type: 'mousedown' | 'mouseover' | 'mouseup', text: string, buttons = 1) =>
    cell(text).dispatchEvent(new window.MouseEvent(type, { bubbles: true, buttons }));
  const key = (type: 'keydown' | 'keyup', name: string, shiftKey = false, repeat = false) =>
    document.dispatchEvent(
      new window.KeyboardEvent(type, { key: name, bubbles: true, shiftKey, repeat }),
    );
  const press = (name: string) => {
    key('keydown', name);
    key('keyup', name);
  };
  const ask = document.querySelector('#lc-comment') as HTMLButtonElement;
  const classed = (selector: string) =>
    [...document.querySelectorAll(selector)].map((element) => element.textContent);

  return {
    ask,
    html,
    window,
    document,
    posted,
    scrolled,
    raw,
    send,
    cell,
    click,
    mouse,
    key,
    press,
    classed,
  };
}

const envelope = { source: 'lc-mark', version: 1 };
const ready = { ...envelope, type: 'ready', kinds: ['cells'] };
const selection = (sheet: string, range: string, commit = false) => ({
  ...envelope,
  type: 'selection',
  mark: { kind: 'cells', sheet, range },
  ...(commit && { commit }),
});

describe('the mark script in the grid page', () => {
  it('announces itself and leaves the CSP as it was', async () => {
    const sample = fs.readFileSync(path.join(__dirname, '..', 'sample.xlsx'));
    const { html, posted, send, document, window } = await openPage(sample);

    expect(posted).toEqual([ready]);
    expect(html).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"`,
    );
    expect(html.match(/<script>/g)).toHaveLength(1);

    send({ type: 'mode', on: true });
    document
      .querySelector('td')
      ?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, shiftKey: false }));
    const sheet = document.querySelector('nav label')?.textContent ?? '';
    expect(posted[1]).toEqual(selection(sheet, 'A1'));
  });

  it('selects as before and reports nothing while marking is off', async () => {
    const { ask, posted, click, press, cell, document } = await openPage(await planBook());

    click('a4');
    press('ArrowRight');

    expect(posted).toEqual([ready]);
    expect(ask.hidden).toBe(true);
    expect(cell('b4').classList.contains('sel')).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#lc-name')?.value).toBe('B4');
  });

  it('reports a cell, then a range written from its top-left, with real row and column names', async () => {
    const { posted, send, click } = await openPage(await planBook());
    send({ type: 'mode', on: true });

    click('d5');
    click('b2', true);

    expect(posted.slice(1)).toEqual([
      selection('Plan & cost', 'D5'),
      selection('Plan & cost', 'B2:D5'),
    ]);
  });

  it('reports what is already selected when marking is turned on, and stops when it is off', async () => {
    const { posted, send, click } = await openPage(await planBook());

    click('d4');
    send({ type: 'mode', on: true });
    send({ type: 'mode', on: false });
    click('d5');

    expect(posted.slice(1)).toEqual([selection('Plan & cost', 'D4')]);
  });

  it('reports a keyboard range once Shift is up, and commits it on Enter', async () => {
    const { posted, send, key, press } = await openPage(await planBook());
    send({ type: 'mode', on: true });

    press('ArrowDown');
    press('ArrowDown');
    key('keydown', 'ArrowDown', true);
    key('keyup', 'ArrowDown', true);
    expect(posted).toHaveLength(3);
    key('keyup', 'Shift');
    press('Enter');

    expect(posted.slice(1)).toEqual([
      selection('Plan & cost', 'A1'),
      selection('Plan & cost', 'A2'),
      selection('Plan & cost', 'A2:A4'),
      selection('Plan & cost', 'A2:A4', true),
    ]);
  });

  it('clears the selection when another sheet is opened', async () => {
    const { posted, send, click, document } = await openPage(await planBook());
    send({ type: 'mode', on: true });
    click('a2');

    document.querySelector<HTMLElement>('label[for=lc-t1]')?.click();
    click('second');

    expect(posted.slice(2)).toEqual([{ ...envelope, type: 'cleared' }, selection('Notes', 'B2')]);
  });

  describe('the Comment button', () => {
    const on: MarkAppBody = { type: 'mode', on: true, labels: { comment: 'মন্তব্য' } };

    it('appears for a settled selection and asks for a comment box only when used', async () => {
      const { ask, posted, send, click } = await openPage(await planBook());
      send(on);
      expect(ask.hidden).toBe(true);

      click('d5');
      expect(ask.hidden).toBe(false);
      click('b2', true);
      expect(posted.slice(1)).toEqual([
        selection('Plan & cost', 'D5'),
        selection('Plan & cost', 'B2:D5'),
      ]);

      ask.click();
      expect(posted.slice(3)).toEqual([selection('Plan & cost', 'B2:D5', true)]);
    });

    it('waits for the mouse to come up after a drag across cells', async () => {
      const { ask, posted, send, mouse, classed } = await openPage(await planBook());
      send(on);

      mouse('mousedown', 'd5');
      mouse('mouseover', 'b4');
      mouse('mouseover', 'b2');
      expect(ask.hidden).toBe(true);
      expect(posted).toEqual([ready]);

      mouse('mouseup', 'b2', 0);
      mouse('mouseover', 'a6', 0);
      expect(ask.hidden).toBe(false);
      expect(posted.slice(1)).toEqual([selection('Plan & cost', 'B2:D5')]);
      expect(classed('td.in')).toEqual(['b2', 'd2', 'b4', 'd4', 'b5', 'd5']);
    });

    it('ends a drag whose mouse-up was missed, and leaves other mouse buttons alone', async () => {
      const { posted, send, mouse, cell, window } = await openPage(await planBook());
      send(on);
      cell('a5').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 2 }));
      expect(cell('a5').classList.contains('sel')).toBe(false);

      mouse('mousedown', 'a2');
      mouse('mouseover', 'b4');
      mouse('mouseover', 'd6', 0);
      expect(posted.slice(1)).toEqual([selection('Plan & cost', 'A2:B4')]);
    });

    it('counts a real click once, after its mouse-down and mouse-up', async () => {
      const { posted, send, mouse, cell, window } = await openPage(await planBook());
      send(on);
      mouse('mousedown', 'a4');
      mouse('mouseup', 'a4', 0);
      cell('a4').dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
      expect(posted.slice(1)).toEqual([selection('Plan & cost', 'A4')]);
    });

    it('hides while the arrows move, and once the selection is cleared or the sheet changes', async () => {
      const { ask, posted, send, click, key, press, document } = await openPage(await planBook());
      send(on);
      click('a4');
      key('keydown', 'ArrowDown');
      expect(ask.hidden).toBe(true);
      key('keyup', 'ArrowDown');
      expect(ask.hidden).toBe(false);

      press('Escape');
      expect(ask.hidden).toBe(true);
      expect(posted[posted.length - 1]).toEqual({ ...envelope, type: 'cleared' });

      click('a4');
      document.querySelector<HTMLElement>('label[for=lc-t1]')?.click();
      expect(ask.hidden).toBe(true);
      click('second');
      expect(ask.hidden).toBe(false);
      expect(ask.closest('section')?.id).toBe('lc-p1');
    });

    it('stays away from the part whose comment box is open', async () => {
      const { ask, send, click } = await openPage(await planBook());
      send(on);
      click('a4');
      send({ type: 'draft', mark: cells('Plan & cost', 'A4') });
      expect(ask.hidden).toBe(true);
      click('a5');
      expect(ask.hidden).toBe(false);
      click('a4');
      expect(ask.hidden).toBe(true);
      send({ type: 'draft', mark: null });
      expect(ask.hidden).toBe(false);
    });

    it('leaves with marking', async () => {
      const { ask, posted, send, click } = await openPage(await planBook());
      send(on);
      click('a4');
      send({ type: 'mode', on: false });
      expect(ask.hidden).toBe(true);
      click('a5');
      expect(ask.hidden).toBe(true);
      expect(posted).toHaveLength(2);
    });

    it('shows the label from the app, cut to length, and is an icon with a name before that', async () => {
      const { ask, send, raw } = await openPage(await planBook());
      expect(ask.textContent).toBe('');
      expect(ask.getAttribute('aria-label')).toBe('Comment');

      raw({ ...envelope, type: 'mode', on: true, labels: { comment: { bad: true } } });
      expect(ask.getAttribute('aria-label')).toBe('Comment');

      send(on);
      expect(ask.textContent).toBe('মন্তব্য');
      expect(ask.hasAttribute('aria-label')).toBe(false);

      send({ type: 'mode', on: true, labels: { comment: `<b>${'x'.repeat(100)}` } });
      expect(ask.textContent).toBe(`<b>${'x'.repeat(57)}`);
      expect(ask.querySelector('b')).toBeNull();
    });

    it('leaves Enter and Space on the button to the button, and ignores a held Enter', async () => {
      const { ask, posted, send, click, key, window } = await openPage(await planBook());
      send(on);
      click('a4');
      const enter = new window.KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      ask.dispatchEvent(enter);
      key('keydown', 'Enter', false, true);
      expect(enter.defaultPrevented).toBe(false);
      expect(posted).toHaveLength(2);
    });

    it('sits past the bottom right corner, and flips where there is no room', async () => {
      const { ask, window, send, click } = await openPage(await planBook());
      const size = (name: string, value: (element: HTMLElement) => number) =>
        Object.defineProperty(window.HTMLElement.prototype, name, {
          configurable: true,
          get(this: HTMLElement) {
            return value(this);
          },
        });
      size('clientWidth', () => 400);
      size('clientHeight', () => 200);
      size('offsetWidth', (element) => (element === ask ? 80 : 40));
      size('offsetHeight', (element) => (element === ask ? 26 : 20));
      let shift = 0;
      window.HTMLElement.prototype.getBoundingClientRect = function rect(this: HTMLElement) {
        const [column, row] = /^[a-d]\d$/.test(this.textContent ?? '')
          ? [(this.textContent as string).charCodeAt(0) - 97, Number(this.textContent?.[1])]
          : [0, 0];
        const isCell = this.tagName === 'TD';
        const left = isCell ? 40 + column * 100 : 0;
        const top = isCell ? row * 30 - shift : 0;
        return new window.DOMRect(left, top, isCell ? 100 : 400, isCell ? 30 : 200);
      };
      const at = () => [ask.style.left, ask.style.top];
      send(on);

      click('b2');
      expect(at()).toEqual(['244px', '94px']);
      click('d2');
      expect(at()).toEqual(['256px', '94px']);
      click('b6');
      expect(at()).toEqual(['244px', '150px']);

      shift = 200;
      window.document.querySelector('.sc')?.dispatchEvent(new window.Event('scroll'));
      expect(ask.hidden).toBe(true);
      shift = 100;
      window.document.querySelector('.sc')?.dispatchEvent(new window.Event('scroll'));
      expect(ask.hidden).toBe(false);
      expect(at()).toEqual(['244px', '114px']);
    });
  });

  it('ignores messages from elsewhere and messages that are not its own', async () => {
    const { posted, raw, click } = await openPage(await planBook());
    const on = { ...envelope, type: 'mode', on: true };

    raw(on, null);
    raw({ ...on, source: 'other' });
    raw({ ...on, version: 2 });
    raw('mode');
    raw(null);
    click('a2');

    expect(posted).toEqual([ready]);
  });

  it('outlines waiting comments with their numbers, around hidden and merged cells', async () => {
    const { send, cell, classed, document } = await openPage(await planBook());

    send({
      type: 'pins',
      items: [
        { number: 1, mark: cells('Plan & cost', 'B2:D4') },
        { number: 2, mark: cells('Plan & cost', 'A1:B1') },
        { number: 3, mark: cells('Notes', 'B2') },
        { number: 4, mark: cells('Gone', 'A1') },
      ],
    });

    expect(classed('td.mk')).toEqual(['Title', 'b2', 'd2', 'b4', 'd4', 'second']);
    expect(cell('b2').className).toContain('mk mk-t mk-l');
    expect(cell('b2').getAttribute('data-mk')).toBe('1');
    expect(cell('d4').className).toContain('mk mk-b mk-r');
    expect(cell('Title').className).toContain('mk mk-t mk-b mk-l mk-r');
    expect(cell('Title').getAttribute('data-mk')).toBe('2');
    expect(classed('nav label.mk')).toEqual(['Plan & cost', 'Notes']);

    send({ type: 'pins', items: [] });
    expect(document.querySelectorAll('.mk,.mk-t,.mk-b,.mk-l,.mk-r,[data-mk]')).toHaveLength(0);
  });

  it('boxes every changed cell, numbered when a comment asked for it', async () => {
    const { send, cell, classed } = await openPage(await planBook());

    send({ type: 'pins', items: [{ number: 1, mark: cells('Plan & cost', 'B2') }] });
    send({
      type: 'highlight',
      items: [
        { number: 1, mark: cells('Plan & cost', 'B2:B4') },
        { number: 2, mark: cells('Plan & cost', 'B2') },
        { mark: cells('Plan & cost', 'D5') },
      ],
    });

    expect(classed('td.hl')).toEqual(['b2', 'b4', 'd5']);
    expect(cell('b2').getAttribute('data-hl')).toBe('1, 2');
    expect(cell('b2').getAttribute('data-mk')).toBe('1');
    expect(cell('d5').hasAttribute('data-hl')).toBe(false);

    send({ type: 'highlight', items: [] });
    expect(classed('.hl')).toEqual([]);
    expect(classed('td.mk')).toEqual(['b2']);
  });

  it('opens the sheet of a pin and scrolls to it', async () => {
    const { send, scrolled, document } = await openPage(await planBook());
    send({ type: 'pins', items: [{ number: 7, mark: cells('Notes', 'B2') }] });

    send({ type: 'focus', number: 7 });
    send({ type: 'focus', number: 8 });

    expect(document.querySelector<HTMLInputElement>('#lc-t1')?.checked).toBe(true);
    expect(scrolled).toEqual(['second']);
  });
});
