import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { getChangeHighlights } from 'librechat-data-provider';
import type { FileVersionChange, FileVersionMark } from 'librechat-data-provider';
import type { ScopeLimits } from '../scope/types';
import { checkScope } from '../scope';

const SAMPLE = fs.readFileSync(path.join(__dirname, '../../documents/sample.docx'));
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const NAMESPACES = [
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
  `xmlns:r="${OFFICE}"`,
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"',
].join(' ');

type Parts = Record<string, string | Buffer>;

const run = (text: string, properties = ''): string =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string, properties = ''): string =>
  `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${content.startsWith('<') || !content ? content : run(content)}</w:p>`;
const cell = (content: string, properties = ''): string =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${properties}</w:tcPr>${p(content)}</w:tc>`;
const row = (...cells: string[]): string => `<w:tr>${cells.join('')}</w:tr>`;
const table = (...rows: string[]): string =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows.join('')}</w:tbl>`;
const picture = (id: string, number = 1): string =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="900" cy="900"/><wp:docPr id="${number}" name="Picture ${number}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

const SECTION =
  '<w:sectPr><w:headerReference w:type="default" r:id="rId5"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>';

const STYLES = `<w:styles ${NAMESPACES}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Nikosh"/><w:sz w:val="22"/><w:szCs w:val="28"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/></w:style></w:styles>`;

const NUMBERING = `<w:numbering ${NAMESPACES}><w:abstractNum w:abstractNumId="0"><w:nsid w:val="1A2B"/><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

const TARGETS: Array<[id: string, type: string, target: string]> = [
  ['rId1', 'styles', 'styles.xml'],
  ['rId2', 'numbering', 'numbering.xml'],
  ['rId3', 'footnotes', 'footnotes.xml'],
  ['rId4', 'settings', 'settings.xml'],
  ['rId5', 'header', 'header1.xml'],
  ['rId6', 'image', 'media/image1.png'],
];

const relations = (targets = TARGETS): string =>
  `<Relationships xmlns="${PACKAGE}/relationships">${targets
    .map(([id, type, to]) => `<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${to}"/>`)
    .join('')}</Relationships>`;

const body = (content: string, section = SECTION): string =>
  `<w:document ${NAMESPACES}><w:body>${content}${section}</w:body></w:document>`;

const BASE: Parts = {
  '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types"/>`,
  '_rels/.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/_rels/document.xml.rels': relations(),
  'word/styles.xml': STYLES,
  'word/numbering.xml': NUMBERING,
  'word/settings.xml': `<w:settings ${NAMESPACES}><w:rsids><w:rsid w:val="00AA"/></w:rsids></w:settings>`,
  'word/header1.xml': `<w:hdr ${NAMESPACES}>${p(`${run('Acme ')}${run('Ltd')}`)}</w:hdr>`,
  'word/footnotes.xml': `<w:footnotes ${NAMESPACES}><w:footnote w:id="1">${p('As agreed')}</w:footnote></w:footnotes>`,
  'word/media/image1.png': Buffer.from('red pixels'),
  'docProps/core.xml': '<core>1</core>',
};

async function save(parts: Parts): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries({ ...BASE, ...parts })) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

const NOTE_REFERENCE = '<w:r><w:footnoteReference w:id="1"/></w:r>';
const PIECES = {
  title: p('Agreement', '<w:pStyle w:val="Heading1"/>'),
  pay: p(`${run('Payment is due ')}${run('within 30 days', '<w:b/>')}${run(' of the invoice.')}`),
  gap: p(''),
  first: p('Deliver the goods', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
  second: p('Pay the price', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'),
  prices: table(row(cell('Item'), cell('Price')), row(cell('Paper'), cell('120'))),
  law: p(`${run('Bangladesh law applies.')}${NOTE_REFERENCE}`),
  bangla: p('পণ্য সরবরাহের সময়সীমা ৩০ দিন।'),
  logo: p(picture('rId6')),
  signed: p('Signed'),
  signedToo: p('Signed'),
};
type Pieces = typeof PIECES;

/** The contract with some of its parts replaced. */
const contract = (changed: Partial<Pieces> = {}, parts: Parts = {}): Promise<Buffer> =>
  save({ 'word/document.xml': body(Object.values({ ...PIECES, ...changed }).join('')), ...parts });

const TEXTS = {
  pay: 'Payment is due within 30 days of the invoice.',
  law: 'Bangladesh law applies.',
  bangla: 'পণ্য সরবরাহের সময়সীমা ৩০ দিন।',
};

const mark = (paragraph: string, quote = paragraph, occurrence = 1): FileVersionMark => ({
  kind: 'text',
  quote,
  paragraph,
  occurrence,
  note: 'change it',
  label: `“${quote}”`,
});
const PAY = mark(TEXTS.pay, 'within 30 days');

const check = (
  before: Buffer | null,
  after: Buffer,
  marks: FileVersionMark[] = [PAY],
  limits?: Partial<ScopeLimits>,
) => checkScope({ before, after, marks, limits });

const summary = (changes: FileVersionChange[]) =>
  changes.map(({ what, label, mark: number }) => [what, label, number ?? 'outside']);

const summaryOf = async (after: Buffer | Promise<Buffer>, marks?: FileVersionMark[]) =>
  summary((await check(await contract(), await after, marks)).changes);

const CLEAN = { status: 'done' };
const swap = (piece: string, from: string, to: string): string => {
  expect(piece).toContain(from);
  return piece.replace(from, to);
};

describe('checkScope for a Word document', () => {
  it('reports new wording in the marked paragraph and nothing else', async () => {
    const after = await contract({ pay: swap(PIECES.pay, '30 days', '45 days') });
    const result = await check(await contract(), after);
    const paragraph = 'Payment is due within 45 days of the invoice.';
    const locator = { kind: 'text', quote: paragraph, paragraph, occurrence: 1 };

    expect(result).toEqual({
      marks: [{ ...PAY, result: 'done' }],
      changes: [
        {
          what: 'text',
          mark: 1,
          label: '“Payment is due within 45 days of the…”',
          outside: false,
          locator,
        },
      ],
      check: CLEAN,
    });
    expect(getChangeHighlights(result)).toEqual([{ number: 1, mark: locator }]);
  });

  it('reports wording changed in another paragraph, in Bangla and in a table too', async () => {
    const after = contract({
      bangla: swap(PIECES.bangla, '৩০', '৪৫'),
      prices: swap(PIECES.prices, '120', '130'),
      signedToo: p('Signed by both'),
    });
    expect(await summaryOf(after)).toEqual([
      ['text', '“130”', 'outside'],
      ['text', '“পণ্য সরবরাহের সময়সীমা ৪৫ দিন।”', 'outside'],
      ['text', '“Signed by both”', 'outside'],
    ]);
  });

  it('knows which of two equal paragraphs was marked, and counts them in the new file', async () => {
    const after = await contract({ signedToo: p('Signed', '<w:jc w:val="right"/>') });
    const second = await check(await contract(), after, [mark('Signed', 'Signed', 2)]);
    expect(second.changes).toMatchObject([
      { what: 'look', mark: 1, locator: { paragraph: 'Signed', occurrence: 2 } },
    ]);
    expect(await summaryOf(after, [mark('Signed')])).toEqual([['look', '“Signed”', 'outside']]);
  });

  it('takes content added next to the mark for asked, and elsewhere for not', async () => {
    const added = p('Late fees are 2% a month.');
    const label = '“Late fees are 2% a month.”';
    expect(await summaryOf(contract({ pay: PIECES.pay + added + p('Per item.') }))).toEqual([
      ['added', label, 1],
      ['added', '“Per item.”', 1],
    ]);
    expect(await summaryOf(contract({ pay: added + PIECES.pay }))).toEqual([['added', label, 1]]);
    expect(await summaryOf(contract({ gap: PIECES.gap + added }))).toEqual([['added', label, 1]]);
    expect(await summaryOf(contract({ pay: PIECES.pay + PIECES.prices }))).toEqual([
      ['added', 'table 1', 1],
    ]);
    expect(await summaryOf(contract({ law: PIECES.law + added }))).toEqual([
      ['added', label, 'outside'],
    ]);
  });

  it('reports a paragraph that was removed, without a place in the new file', async () => {
    const before = await contract();
    const other = await check(before, await contract({ law: '' }));
    expect(other.changes).toEqual([
      { what: 'removed', label: '“Bangladesh law applies.”', outside: true },
    ]);
    expect(other.marks[0].result).toBe('unchanged');

    const marked = await check(before, await contract({ pay: '' }));
    expect(summary(marked.changes)).toEqual([
      ['removed', '“Payment is due within 30 days of the…”', 1],
    ]);
    expect(marked.marks[0].result).toBe('done');
  });

  it('pairs a rewritten paragraph with its old self when others moved around it', async () => {
    const after = contract({
      pay: p('Notice comes first.') + swap(PIECES.pay, 'of the invoice', 'of delivery'),
      law: '',
    });
    expect(await summaryOf(after)).toEqual([
      ['added', '“Notice comes first.”', 1],
      ['text', '“Payment is due within 30 days of…”', 1],
      ['removed', '“Bangladesh law applies.”', 'outside'],
    ]);
  });

  it('reports formatting alone', async () => {
    const after = contract({
      pay: swap(PIECES.pay, '<w:b/>', '<w:b/><w:i/>'),
      title: swap(PIECES.title, '</w:pPr>', '<w:jc w:val="center"/></w:pPr>'),
      bangla: p(run('পণ্য সরবরাহের সময়সীমা ৩০ দিন।', '<w:szCs w:val="40"/>')),
      second: p('Pay the price'),
    });
    expect(await summaryOf(after)).toEqual([
      ['look', '“Payment is due within 30 days of the…”', 1],
      ['look', '“Agreement”', 'outside'],
      ['look', '“Pay the price”', 'outside'],
      ['look', '“পণ্য সরবরাহের সময়সীমা ৩০ দিন।”', 'outside'],
    ]);
  });

  describe('a save that changes nothing a reader sees', () => {
    const SILENT = {
      marks: [{ ...PAY, result: 'unchanged' }],
      changes: [],
      check: CLEAN,
    };

    it('is silent about revision numbers, split runs, order and spelling', async () => {
      const pay = `<w:p w:rsidR="00BB" w14:paraId="7A" w:rsidRDefault="00CC"><w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="start"/><w:spacing w:after="0"/></w:pPr><w:proofErr w:type="spellStart"/>${run('Pay')}${run('ment is due')}${run(' ')}${run('within 3', '<w:b w:val="true"/>')}<w:bookmarkStart w:id="4" w:name="x"/>${run('0 days', '<w:b w:val="1"/><w:u w:val="none"/><w:color w:val="auto"/>')}${run(' of the invoice.', '<w:b w:val="0"/><w:sz w:val="22"/><w:lang w:val="en-GB"/>')}</w:p>`;
      const title = p(
        `${run('Agree', '<w:sz w:val="32"/><w:b/>')}${run('ment')}`,
        '<w:spacing w:before="240"/><w:pStyle w:val="Heading1"/>',
      );
      const list = '<w:numPr><w:numId w:val="2"/></w:numPr>';
      const renamed = TARGETS.map(([id, type, target]): (typeof TARGETS)[number] => [
        `${id}9`,
        type,
        target === 'media/image1.png' ? 'media/image7.png' : target,
      ]);
      const after = await contract(
        {
          pay,
          title,
          second: p('Pay the price', list),
          logo: p(picture('rId69', 12)),
          law: swap(PIECES.law, 'w:id="1"', 'w:id="3"'),
        },
        {
          'word/_rels/document.xml.rels': relations(renamed),
          'word/media/image7.png': BASE['word/media/image1.png'],
          'word/header1.xml': `<w:hdr ${NAMESPACES}>${p('Acme Ltd')}</w:hdr>`,
          'word/footnotes.xml': `<w:footnotes ${NAMESPACES}><w:footnote w:type="separator" w:id="0">${p('')}</w:footnote><w:footnote w:id="3">${p(`${run('As ')}${run('agreed')}`)}</w:footnote></w:footnotes>`,
          'word/numbering.xml': NUMBERING.replace('1A2B', '9F9F').replace(
            '</w:numbering>',
            '<w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
          ),
          'word/settings.xml': `<w:settings ${NAMESPACES}><w:zoom w:percent="80"/><w:rsids><w:rsid w:val="00BB"/></w:rsids></w:settings>`,
          'word/styles.xml': STYLES.replace(
            '<w:b/><w:sz w:val="32"/>',
            '<w:sz w:val="32"/><w:b w:val="on"/>',
          ),
          'word/webSettings.xml': '<w:webSettings/>',
          'word/fontTable.xml': '<w:fonts/>',
          'docProps/core.xml': '<core>2</core>',
        },
      );
      const zip = await JSZip.loadAsync(after);
      const xml = await zip.file('word/document.xml')!.async('string');
      zip.file(
        'word/document.xml',
        xml.replace(
          SECTION,
          SECTION.replace('rId5', 'rId59').replace(
            'w:w="11906"',
            'w:orient="portrait" w:w="11906"',
          ),
        ),
      );
      const saved = await zip.generateAsync({ type: 'nodebuffer' });
      expect(await check(await contract(), saved)).toEqual(SILENT);
    });

    it('is silent about the same bytes and about an empty header nobody sees', async () => {
      expect(await check(await contract(), await contract())).toEqual(SILENT);
      const without = SECTION.replace(/<w:headerReference[^>]*>/, '');
      const [before, after] = await Promise.all([
        save({ 'word/document.xml': body(PIECES.pay, without) }),
        save({
          'word/document.xml': body(PIECES.pay),
          'word/header1.xml': `<w:hdr ${NAMESPACES}>${p('')}</w:hdr>`,
        }),
      ]);
      expect((await check(before, after)).changes).toEqual([]);
    });
  });

  it('reports headers, footnotes and page setup as outside', async () => {
    const landscape = SECTION.replace(
      'w:w="11906" w:h="16838"',
      'w:w="16838" w:h="11906" w:orient="landscape"',
    ).replace('w:top="1440"', 'w:top="720"');
    const after = await save({
      'word/document.xml': body(Object.values(PIECES).join(''), landscape),
      'word/header1.xml': `<w:hdr ${NAMESPACES}>${p('Acme Group')}</w:hdr>`,
      'word/footnotes.xml': `<w:footnotes ${NAMESPACES}><w:footnote w:id="1">${p('As disputed')}</w:footnote></w:footnotes>`,
      'word/settings.xml': `<w:settings ${NAMESPACES}><w:trackRevisions/></w:settings>`,
    });
    const marks = [mark(TEXTS.law)];
    const found = await summaryOf(after, marks);
    expect(found).toHaveLength(5);
    expect(found).toEqual(
      expect.arrayContaining([
        ['object', 'a footnote', 'outside'],
        ['object', 'the header', 'outside'],
        ['setting', 'the page size or orientation', 'outside'],
        ['setting', 'the page margins', 'outside'],
        ['setting', 'change tracking', 'outside'],
      ]),
    );
  });

  it('reports a changed style and a changed list once, not for each paragraph', async () => {
    const after = contract(
      {},
      {
        'word/styles.xml': swap(STYLES, '<w:sz w:val="32"/>', '<w:sz w:val="40"/>'),
        'word/numbering.xml': swap(NUMBERING, 'decimal', 'bullet'),
      },
    );
    expect(await summaryOf(after)).toEqual([
      ['look', 'the list numbering or bullets', 'outside'],
      ['look', 'the style “heading 1”', 'outside'],
    ]);
  });

  it('reports pictures added, replaced and removed', async () => {
    const label = 'a picture';
    const logo = [['object', label, 'outside']];
    const blue = { 'word/media/image1.png': Buffer.from('blue pixels') };
    expect(await summaryOf(contract({}, blue))).toEqual(logo);
    expect(await summaryOf(contract({ logo: '' }))).toEqual([['removed', label, 'outside']]);
    expect(await summaryOf(contract({ law: PIECES.law + p(picture('rId6', 2)) }))).toEqual([
      ['added', label, 'outside'],
    ]);
    const inMark = contract({ pay: swap(PIECES.pay, '</w:p>', `${picture('rId6', 2)}</w:p>`) });
    expect(await summaryOf(inMark)).toEqual([['object', label, 1]]);
  });

  it('says which of several marks was left untouched', async () => {
    const after = await contract({ law: swap(PIECES.law, 'Bangladesh', 'English') });
    const { marks, changes } = await check(await contract(), after, [
      PAY,
      mark(TEXTS.law, 'Bangladesh law'),
      mark(TEXTS.law, 'applies'),
    ]);
    expect(marks.map(({ result }) => result)).toEqual(['unchanged', 'done', 'done']);
    expect(summary(changes)).toEqual([['text', '“English law applies.”', 2]]);
  });

  it('credits a paragraph added between two marks to the one before it', async () => {
    const after = await contract({ first: PIECES.first + p('Unload them') });
    const { marks } = await check(await contract(), after, [
      mark('Pay the price'),
      mark('Deliver the goods'),
    ]);
    expect(marks.map(({ result }) => result)).toEqual(['unchanged', 'done']);
  });

  it('follows a marked table cell: its text, its shading, its row', async () => {
    const before = await contract();
    const marks = [mark('120')];
    const prices = (...rows: string[]) => contract({ prices: table(...rows) });
    const head = row(cell('Item'), cell('Price'));
    const paper = row(cell('Paper'), cell('120'));
    const shade = '<w:shd w:val="clear" w:fill="FFFF00"/>';
    const results = async (after: Promise<Buffer>) =>
      summary((await check(before, await after, marks)).changes);

    expect(await results(prices(head, row(cell('Paper'), cell('150'))))).toEqual([
      ['text', '“150”', 1],
    ]);
    expect(await results(prices(head, row(cell('Paper'), cell('120', shade))))).toEqual([
      ['look', 'a cell of table 1', 1],
    ]);
    expect(await results(prices(head, paper, row(cell('Ink'), cell('90'))))).toEqual([
      ['added', 'a row of table 1: “Ink 90”', 1],
    ]);
    expect(await results(prices(row(cell('Ink'), cell('90')), head, paper))).toEqual([
      ['added', 'a row of table 1: “Ink 90”', 'outside'],
    ]);

    const removed = await check(before, await prices(head), marks);
    expect(summary(removed.changes)).toEqual([
      ['removed', 'a row of table 1: “Paper 120”', 'outside'],
    ]);
    expect(removed.marks[0].result).toBe('done');
  });

  it('reports a column once and a removed table once', async () => {
    const wider = table(
      row(cell('Item'), cell('Unit'), cell('Price')),
      row(cell('Paper'), cell('ream'), cell('120')),
    );
    expect(await summaryOf(contract({ prices: wider }))).toEqual([
      ['added', 'cells of table 1', 'outside'],
    ]);
    expect(await summaryOf(contract({ prices: '' }))).toEqual([['removed', 'table 1', 'outside']]);
  });

  it('reports tracked changes that were accepted', async () => {
    const tracked = (inside: string) =>
      p(`${run('Pay ')}<w:ins w:id="1" w:author="A">${run('now')}</w:ins>${inside}`);
    const deleted = '<w:del w:id="2" w:author="A"><w:r><w:delText>later</w:delText></w:r></w:del>';
    const [before, after] = await Promise.all([
      contract({ law: tracked(deleted) }),
      contract({ law: p(`${run('Pay ')}${run('now')}`) }),
    ]);
    expect(summary((await check(before, after)).changes)).toEqual([
      ['setting', 'tracked changes in “Pay now”', 'outside'],
    ]);
  });

  it('caps the list, keeps outside changes in it and counts the rest', async () => {
    const many = (text: string) =>
      save({
        'word/document.xml': body(
          PIECES.pay + Array.from({ length: 120 }, (_, i) => p(`Clause ${i} ${text}`)).join(''),
        ),
      });
    const marks = Array.from({ length: 20 }, (_, i) => mark(`Clause ${i} stays`));
    const result = await check(await many('stays'), await many('goes'), marks);
    expect(result.changes).toHaveLength(50);
    expect(result.changes.filter(({ outside }) => outside)).toHaveLength(30);
    expect(result.check).toEqual({ status: 'done', more: 70, moreOutside: 70 });
  });

  it('aligns a long document with many equal paragraphs', async () => {
    const clauses = Array.from({ length: 3000 }, (_, i) => p(i % 3 ? 'Agreed' : `Clause ${i}`));
    const long = (paragraphs: string[]) =>
      save({ 'word/document.xml': body(PIECES.pay + paragraphs.join('')) });
    const changed = [...clauses];
    changed.splice(2700, 1, p('Clause 2700 as amended'));
    changed.splice(1500, 1);
    changed.splice(30, 0, p('New clause'));
    const result = await check(await long(clauses), await long(changed));
    expect(result.check).toEqual(CLEAN);
    expect(summary(result.changes)).toEqual([
      ['added', '“New clause”', 'outside'],
      ['removed', '“Clause 1500”', 'outside'],
      ['text', '“Clause 2700 as amended”', 'outside'],
    ]);
  });

  it.each([
    ['no_previous', null, SAMPLE, {}],
    ['too_large', SAMPLE, SAMPLE, { maxBytes: 10 }],
    ['unreadable', SAMPLE, Buffer.from('{\\rtf1 text}'), {}],
    ['unreadable', SAMPLE, SAMPLE.subarray(0, 900), {}],
    ['timeout', SAMPLE, SAMPLE, { timeoutMs: -1 }],
    ['failed', SAMPLE, SAMPLE, {}],
  ])('is skipped, not clean: %s', async (reason, before, after, limits) => {
    const marks = [mark('Not in this file')];
    expect(await check(before, after, marks, limits)).toEqual({
      marks,
      changes: [],
      check: { status: 'skipped', reason },
    });
  });

  it('is skipped for marks of two kinds', async () => {
    const cells: FileVersionMark = { kind: 'cells', sheet: 'S', range: 'A1' };
    expect((await check(SAMPLE, SAMPLE, [PAY, cells])).check).toEqual({
      status: 'skipped',
      reason: 'unsupported',
    });
  });
});
