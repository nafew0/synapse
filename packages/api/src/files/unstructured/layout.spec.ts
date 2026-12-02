import http from 'http';
import type { AddressInfo } from 'net';
import type { UnstructuredElement } from './types';
import type { LayoutOptions } from './layout';
import {
  batchesOf,
  joinPlans,
  layoutUnits,
  parsePlan,
  planLayout,
  tableRows,
  unitListing,
} from './layout';

const box = (x0: number, y0: number, x1: number, y1: number) => ({
  points: [
    [x0, y0],
    [x0, y1],
    [x1, y1],
    [x1, y0],
  ],
  system: 'PixelSpace',
  layout_width: 1000,
  layout_height: 2000,
});

const order: UnstructuredElement[] = [
  {
    type: 'Image',
    text: 'বাংলাদেশ',
    metadata: { page_number: 1, coordinates: box(100, 100, 200, 200) },
  },
  {
    type: 'NarrativeText',
    text: 'স্মারক নং- ৯১৬৮ তারিখ : ১৬ সেপ্টেম্বর ২০২৬\n\n  অফিস আদেশ ',
    metadata: { page_number: 1, coordinates: box(100, 300, 900, 400) },
  },
  {
    type: 'Table',
    text: 'ক্রমিক বিবরণ',
    metadata: {
      page_number: 2,
      coordinates: box(50, 100, 950, 1000),
      text_as_html:
        '<table><tr><th>ক্রমিক</th><th colspan="2">বিবরণ &amp; টাকা</th></tr><tr><td>০১</td><td>ফি<br/>(প্রতি পত্র)</td></tr></table>',
    },
  },
  { type: 'NarrativeText', text: 'typed page', metadata: { page_number: 3, source: 'parser' } },
];

const plan = {
  blocks: [{ type: 'text', refs: ['e1.l0'] }],
  omit: [],
};

/** `choose` picks the answer for a request from its body; by default answers go in the order asked. */
async function stubModel(
  answers: { status?: number; content: string }[],
  choose?: (body: string) => number,
) {
  const seen: { auth?: string; body: { model: string; messages: { content: unknown }[] } }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString()),
      });
      const raw = Buffer.concat(chunks).toString();
      const index = choose ? choose(raw) : Math.min(seen.length, answers.length) - 1;
      const { status = 200, content } = answers[index];
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { cost: 0.001 } }));
    });
  });
  return new Promise<{ options: LayoutOptions; seen: typeof seen; close: () => void }>(
    (resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo;
        resolve({
          seen,
          close: () => server.close(),
          options: {
            apiUrl: `http://127.0.0.1:${port}/api/v1`,
            apiKey: 'test-key',
            model: 'openai/gpt-6-luna',
            timeoutMs: 5000,
            maxPages: 10,
            pagesPerCall: 5,
          },
        });
      });
    },
  );
}

const drawn: number[] = [];
const render = (page: number) => {
  drawn.push(page);
  return Promise.resolve(Buffer.from(`page ${page}`));
};

beforeEach(() => {
  drawn.length = 0;
});

describe('layoutUnits', () => {
  it('numbers pictures, lines, tables and their cells by element, with 0-1000 boxes', () => {
    const units = layoutUnits(order);
    expect(units.map((unit) => unit.id)).toEqual([
      'e0',
      'e1.l0',
      'e1.l1',
      'e2',
      'e2.r0c0',
      'e2.r0c1',
      'e2.r1c0',
      'e2.r1c1',
      'e2.r1c2',
      'e3.l0',
    ]);
    expect(units[0]).toEqual({
      id: 'e0',
      kind: 'picture',
      page: 1,
      box: [100, 50, 200, 100],
      caption: 'বাংলাদেশ',
    });
    expect(units[2]).toMatchObject({ kind: 'line', text: 'অফিস আদেশ', box: [100, 150, 900, 200] });
    expect(units[3]).toEqual({
      id: 'e2',
      kind: 'table',
      page: 2,
      box: [50, 50, 950, 500],
      rows: 2,
      cols: 3,
    });
    expect(units[5]).toMatchObject({ text: 'বিবরণ & টাকা', colspan: 2, row: 0, col: 1 });
    expect(units[7]).toMatchObject({ text: 'ফি\n(প্রতি পত্র)' });
    expect(units[8]).toMatchObject({ text: '', row: 1, col: 2 });
    expect(units[9]).toMatchObject({ page: 3, box: null, text: 'typed page' });
  });

  it('places a table the reader joined across pages by its first page box', () => {
    const joined = {
      type: 'Table',
      text: 'a',
      metadata: { page_number: 1, coordinates: [box(0, 0, 500, 1000), box(0, 0, 500, 500)] },
    } as unknown as UnstructuredElement;
    expect(layoutUnits([joined])[0]).toMatchObject({ kind: 'line', box: [0, 0, 500, 500] });
  });

  it('lists the units for the model, one per line', () => {
    const listing = unitListing(layoutUnits(order)).split('\n');
    expect(listing[0]).toBe('e0 p1 [picture] box=[100, 50, 200, 100] caption: বাংলাদেশ');
    expect(listing[3]).toBe('e2 p2 [table 2 rows x 3 columns] box=[50, 50, 950, 500]');
    expect(listing[4]).toBe('e2.r0c0 p2 [cell r0 c0]: ক্রমিক');
    expect(listing[9]).toBe('e3.l0 p3: typed page');
  });
});

describe('tableRows', () => {
  it('pads a short row and drops an extra empty cell when no cell spans rows', () => {
    const rows = tableRows(
      '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr><tr><td>d</td><td>e</td><td></td></tr></table>',
    );
    expect(rows.map((row) => row.map((cell) => cell.text))).toEqual([
      ['a', 'b'],
      ['c', ''],
      ['d', 'e'],
    ]);
  });
});

describe('parsePlan', () => {
  it('takes plain or fenced JSON with blocks, and nothing else', () => {
    expect(parsePlan(JSON.stringify(plan))).toEqual(plan);
    expect(parsePlan('```json\n' + JSON.stringify(plan) + '\n```')).toEqual(plan);
    expect(parsePlan('{"blocks": []}')).toBeNull();
    expect(parsePlan('{"text": "hello"}')).toBeNull();
    expect(parsePlan('not json')).toBeNull();
  });
});

describe('planLayout', () => {
  it('sends every page image and the units, and returns the plan with its cost', async () => {
    const stub = await stubModel([{ content: JSON.stringify(plan) }]);
    try {
      const result = await planLayout({ elements: order, render, options: stub.options });
      expect(result).toMatchObject({ plan, model: 'openai/gpt-6-luna', attempts: 1, calls: 1 });
      expect(result?.costUsd).toBeCloseTo(0.001);
      expect(drawn).toEqual([1, 2, 3]);
      const [{ auth, body }] = stub.seen;
      expect(auth).toBe('Bearer test-key');
      expect(body.model).toBe('openai/gpt-6-luna');
      const content = body.messages[1].content as { type: string; text?: string }[];
      expect(content.filter((part) => part.type === 'image_url')).toHaveLength(3);
      expect(content[content.length - 1]?.text).toContain('e2.r1c1 p2 [cell r1 c1]: ফি');
      expect(content[content.length - 1]?.text).not.toContain('These images are pages');
    } finally {
      stub.close();
    }
  });

  it('asks once more after an answer that is not a plan, and charges both', async () => {
    const stub = await stubModel([{ content: '{"blocks": [' }, { content: JSON.stringify(plan) }]);
    try {
      const result = await planLayout({ elements: order, render, options: stub.options });
      expect(result).toMatchObject({ plan, attempts: 2 });
      expect(result?.costUsd).toBeCloseTo(0.002);
    } finally {
      stub.close();
    }
  });

  it('gives no plan after two failures, keeping the units and the cost', async () => {
    const stub = await stubModel([{ status: 500, content: '' }, { content: 'no json' }]);
    try {
      const result = await planLayout({ elements: order, render, options: stub.options });
      expect(result).toMatchObject({ plan: null, attempts: 2 });
      expect(result?.units).toHaveLength(10);
      expect(stub.seen).toHaveLength(2);
    } finally {
      stub.close();
    }
  });

  it('makes no call for a document longer than the page limit or pages that cannot be drawn', async () => {
    const stub = await stubModel([{ content: JSON.stringify(plan) }]);
    try {
      const options = { ...stub.options, maxPages: 2 };
      expect(await planLayout({ elements: order, render, options })).toBeNull();
      const broken = () => Promise.reject(new Error('cannot draw'));
      expect(
        await planLayout({ elements: order, render: broken, options: stub.options }),
      ).toBeNull();
      expect(stub.seen).toHaveLength(0);
    } finally {
      stub.close();
    }
  });

  it('plans a long document in batches of pages, each call seeing only its pages and units', async () => {
    const second = { blocks: [{ type: 'text', refs: ['e3.l0'] }], omit: [{ ref: 'e2', why: 'x' }] };
    const stub = await stubModel([
      { content: JSON.stringify(plan) },
      { content: JSON.stringify(second) },
    ]);
    try {
      const options = { ...stub.options, pagesPerCall: 2 };
      const result = await planLayout({ elements: order, render, options });
      expect(result).toMatchObject({ calls: 2, attempts: 1 });
      expect(result?.costUsd).toBeCloseTo(0.002);
      expect(result?.plan?.blocks).toEqual([
        ...plan.blocks,
        { type: 'page_break' },
        ...second.blocks,
      ]);
      expect(result?.plan?.omit).toEqual(second.omit);
      expect(stub.seen).toHaveLength(2);
      const texts = stub.seen.map(({ body }) => {
        const content = body.messages[1].content as { type: string; text?: string }[];
        return {
          images: content.filter((part) => part.type === 'image_url').length,
          text: content[content.length - 1]?.text ?? '',
        };
      });
      expect(texts[0].images + texts[1].images).toBe(3);
      const [early, late] = texts[0].text.includes('pages 1 to 2') ? texts : [texts[1], texts[0]];
      expect(early.text).toContain('e2.r0c0 p2');
      expect(early.text).not.toContain('e3.l0');
      expect(late.text).toContain('pages 3 to 3 of a 3-page document');
      expect(late.text).toContain('"continues": true');
      expect(late.text).toContain('e3.l0 p3');
      expect(late.text).not.toContain('e0 p1');
    } finally {
      stub.close();
    }
  });

  it('leaves the whole document to the rules when one batch gives no plan', async () => {
    const stub = await stubModel(
      [{ content: JSON.stringify(plan) }, { content: 'no json' }],
      (body) => (body.includes('pages 3 to 3') ? 1 : 0),
    );
    try {
      const options = { ...stub.options, pagesPerCall: 2 };
      const result = await planLayout({ elements: order, render, options });
      expect(result).toMatchObject({ plan: null, calls: 2 });
    } finally {
      stub.close();
    }
  });
});

describe('joinPlans', () => {
  it('joins a table the next batch continues and drops the page break between them', () => {
    const joined = joinPlans([
      {
        blocks: [
          { type: 'text', refs: ['e0.l0'] },
          { type: 'table', table: 'e1', header_rows: 1 },
        ],
      },
      {
        blocks: [
          { type: 'page_break' },
          { type: 'table', table: ['e5'], continues: true, drop_rows: ['e5.r0'] },
          { type: 'text', refs: ['e6.l0'] },
        ],
      },
    ]);
    expect(joined.blocks).toEqual([
      { type: 'text', refs: ['e0.l0'] },
      { type: 'table', table: ['e1', 'e5'], header_rows: 1, drop_rows: ['e5.r0'] },
      { type: 'text', refs: ['e6.l0'] },
    ]);
  });

  it('starts the next batch on a new page when its first block does not continue a table', () => {
    const joined = joinPlans([
      { blocks: [{ type: 'table', table: 'e1' }] },
      { blocks: [{ type: 'table', table: 'e5' }] },
    ]);
    expect(joined.blocks).toEqual([
      { type: 'table', table: 'e1' },
      { type: 'page_break' },
      { type: 'table', table: 'e5' },
    ]);
  });

  it('joins across the page break a batch ends with, and keeps the heading rows of a table with nothing to join', () => {
    const joined = joinPlans([
      { blocks: [{ type: 'table', table: 'e1' }, { type: 'page_break' }] },
      { blocks: [{ type: 'table', table: 'e5', continues: true, drop_rows: ['e5.r0'] }] },
    ]);
    expect(joined.blocks).toEqual([{ type: 'table', table: ['e1', 'e5'], drop_rows: ['e5.r0'] }]);
    const alone = joinPlans([
      { blocks: [{ type: 'text', refs: ['e0.l0'] }] },
      { blocks: [{ type: 'table', table: 'e5', continues: true, drop_rows: ['e5.r0'] }] },
    ]);
    expect(alone.blocks).toEqual([
      { type: 'text', refs: ['e0.l0'] },
      { type: 'page_break' },
      { type: 'table', table: 'e5' },
    ]);
  });
});

describe('batchesOf', () => {
  it('cuts pages into runs, stretching a run over a table the reader joined across pages', () => {
    expect(batchesOf(7, 3)).toEqual([
      { first: 1, last: 3 },
      { first: 4, last: 6 },
      { first: 7, last: 7 },
    ]);
    expect(
      batchesOf(8, 2, [
        { first: 1, last: 4 },
        { first: 4, last: 5 },
        { first: 7, last: 7 },
      ]),
    ).toEqual([
      { first: 1, last: 5 },
      { first: 6, last: 7 },
      { first: 8, last: 8 },
    ]);
  });
});
