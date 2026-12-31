import sharp from 'sharp';
import JSZip from 'jszip';
import { join } from 'path';
import ExcelJS from 'exceljs';
import { readFileSync } from 'fs';
import { MARK_LIMITS, FileMarkRejection } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { FileMark } from 'librechat-data-provider';
import type { FileMarkDeps } from './intake';
import { getReferencedMarks } from './intake';

const sample = readFileSync(join(__dirname, '../documents/sample.xlsx'));
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const file = (fields: Partial<IMongoFile> = {}) =>
  ({
    file_id: 'f1',
    conversationId: 'c1',
    filename: 'plan.xlsx',
    type: XLSX_MIME,
    bytes: sample.length,
    ...fields,
  }) as IMongoFile;

const deps = (fields: Partial<FileMarkDeps> = {}): FileMarkDeps => ({
  userId: 'u1',
  conversationId: 'c1',
  findFile: async (file_id, userId) => (file_id === 'f1' && userId === 'u1' ? file() : null),
  isInConversation: async () => false,
  readBytes: async () => sample,
  ...fields,
});

const mark = (fields: Partial<Extract<FileMark, { kind: 'cells' }>> = {}): FileMark => ({
  kind: 'cells',
  file_id: 'f1',
  sheet: 'Sheet One',
  range: 'A1:B1',
  ...fields,
});

const check = (marks: unknown, fields?: Partial<FileMarkDeps>) =>
  getReferencedMarks(marks, deps(fields));

const rejected = (reason: FileMarkRejection) => ({
  ok: false,
  reason,
  message: expect.stringMatching(/\w+\.$/),
});

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const LONG = Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ');
const PARAGRAPHS = [
  'Agreement',
  'Payment is due within 30 days.',
  'Signed',
  'সময়সীমা ৩০ দিন।',
  'Signed',
  LONG,
  'Clause one: pay on time.',
  'Clause two: pay on time.',
];

const documentOf = (paragraphs: string[]): Promise<Buffer> =>
  new JSZip()
    .file(
      'word/document.xml',
      `<w:document><w:body>${paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
    )
    .generateAsync({ type: 'nodebuffer' });

describe('getReferencedMarks for a picture', () => {
  const pictureOf = (width = 200, height = 100) =>
    sharp({ create: { width, height, channels: 3, background: '#88aa55' } });
  const pictureFile = (fields: Partial<IMongoFile> = {}) =>
    file({ filename: 'scene.png', type: 'image/png', conversationId: undefined, ...fields });
  const picture = (fields: Partial<FileMarkDeps> = {}): Partial<FileMarkDeps> => ({
    findFile: async (file_id, userId) =>
      file_id === 'f1' && userId === 'u1' ? pictureFile() : null,
    isInConversation: async (file_id, userId, conversationId) =>
      file_id === 'f1' && userId === 'u1' && conversationId === 'c1',
    readBytes: () => pictureOf().png().toBuffer(),
    ...fields,
  });
  const area = (fields: Partial<Extract<FileMark, { kind: 'area' }>> = {}): FileMark => ({
    kind: 'area',
    file_id: 'f1',
    page: 1,
    rect: [0.1, 0.2, 0.3, 0.4],
    ...fields,
  });

  it('labels the areas, joins equal ones and hands over the bytes', async () => {
    const marks = [
      area({ note: 'Bluer', label: 'forged', filename: '../x', target: { part: 'forged' } }),
      area({ rect: [0.5, 0.5, 0.5005, 0.5], note: 'Add a bird' }),
      area({ note: 'And larger' }),
    ];
    const target = { image: { width: 200, height: 100 } };

    expect(await check(marks, picture())).toEqual({
      ok: true,
      marks: [
        { ...area({ note: 'Bluer\nAnd larger' }), label: 'Area 1', filename: 'scene.png', target },
        {
          ...area({ rect: [0.5, 0.5, 0.5, 0.5], note: 'Add a bird' }),
          label: 'Area 2',
          filename: 'scene.png',
          target,
        },
      ],
      picture: { file: pictureFile(), bytes: await pictureOf().png().toBuffer() },
    });
  });

  it('gives the size the browser shows for a turned photo', async () => {
    const readBytes = () => pictureOf().withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const findFile = async () => pictureFile({ type: 'image/jpeg' });

    const result = await check([area()], picture({ readBytes, findFile }));

    expect(result.ok && result.marks[0].target?.image).toEqual({ width: 100, height: 200 });
  });

  it.each([
    ['past the right edge', area({ rect: [0.8, 0.2, 0.3, 0.4] })],
    ['past the bottom edge', area({ rect: [0.1, 0.9, 0.3, 0.2] })],
    ['narrower than the limit', area({ rect: [0.1, 0.2, 0.01, 0.4] })],
    ['lower than the limit', area({ rect: [0.1, 0.2, 0.3, 0.01] })],
    ['on a second page', area({ page: 2 })],
  ])('refuses an area %s', async (_, mark) => {
    expect(await check([mark], picture())).toEqual(rejected(FileMarkRejection.INVALID));
  });

  it('refuses a picture no message of the conversation carries, without reading it', async () => {
    const readBytes = jest.fn();
    const deps = picture({ isInConversation: async () => false, readBytes });

    expect(await check([area()], deps)).toEqual(rejected(FileMarkRejection.FILE_NOT_FOUND));
    expect(readBytes).not.toHaveBeenCalled();
  });

  it('takes only areas on a picture, and no areas on an Office file', async () => {
    const unsupported = rejected(FileMarkRejection.UNSUPPORTED_FILE);

    expect(await check([mark()], picture())).toEqual(unsupported);
    expect(await check([area(), mark()], picture())).toEqual(unsupported);
    expect(await check([area()])).toEqual(unsupported);
  });

  it('refuses a file that is not the picture it says it is', async () => {
    const gif = () => pictureOf().gif().toBuffer();
    const cut = async () => (await pictureOf().jpeg().toBuffer()).subarray(0, 300);
    const read = (readBytes: FileMarkDeps['readBytes']) => check([area()], picture({ readBytes }));

    expect(await read(gif)).toEqual(rejected(FileMarkRejection.UNSUPPORTED_FILE));
    expect(await read(cut)).toEqual(rejected(FileMarkRejection.FILE_UNREADABLE));
    expect(await read(async () => Buffer.from('no'))).toEqual(
      rejected(FileMarkRejection.FILE_UNREADABLE),
    );
  });

  it('refuses pictures that are too large', async () => {
    const tooLarge = rejected(FileMarkRejection.FILE_TOO_LARGE);
    const findFile = async () => pictureFile({ bytes: 21 * 1024 * 1024 });
    const readBytes = () => pictureOf(5100, 5000).png().toBuffer();

    expect(await check([area()], picture({ findFile }))).toEqual(tooLarge);
    expect(await check([area()], picture({ readBytes }))).toEqual(tooLarge);
  });
});

describe('getReferencedMarks for a Word document', () => {
  const wordFile = (fields: Partial<IMongoFile> = {}) =>
    file({ filename: 'contract.docx', type: DOCX_MIME, ...fields });
  const word = (fields: Partial<FileMarkDeps> = {}): Partial<FileMarkDeps> => ({
    findFile: async (file_id, userId) => (file_id === 'f1' && userId === 'u1' ? wordFile() : null),
    readBytes: () => documentOf(PARAGRAPHS),
    ...fields,
  });
  const text = (
    paragraph: string,
    fields: Partial<Extract<FileMark, { kind: 'text' }>> = {},
  ): FileMark => ({
    kind: 'text',
    file_id: 'f1',
    quote: paragraph,
    paragraph,
    occurrence: 1,
    ...fields,
  });
  const paragraphOf = async (mark: FileMark) => {
    const result = await check([mark], word());
    return result.ok ? result.marks[0].target?.paragraph : result.reason;
  };

  it('finds the paragraph and names the mark itself', async () => {
    const mark = text('Payment is\u2003due within\u00a030 days.', {
      quote: ' within\u00a030 days',
      note: ' Make it 45 ',
      label: 'forged',
      filename: '../../etc/passwd',
      target: { part: 'forged', paragraph: 99 },
    });

    expect(await check([mark], word())).toEqual({
      ok: true,
      marks: [
        {
          kind: 'text',
          file_id: 'f1',
          quote: 'within 30 days',
          paragraph: 'Payment is due within 30 days.',
          occurrence: 1,
          note: 'Make it 45',
          label: '“within 30 days”',
          filename: 'contract.docx',
          target: { part: 'word/document.xml', paragraph: 2 },
        },
      ],
    });
  });

  it('tells equal paragraphs apart, and reads Bangla in either spelling', async () => {
    expect(await paragraphOf(text('Signed', { occurrence: 2 }))).toBe(5);
    expect(await paragraphOf(text('Signed', { occurrence: 3 }))).toBe('text_not_found');
    expect(await paragraphOf(text('সম\u09dfসীমা ৩০ দিন।', { quote: '৩০ দিন' }))).toBe(4);
    expect(await paragraphOf(text('সম\u09af\u09bcসীমা ৩০ দিন।', { quote: '৩০ দিন' }))).toBe(4);
  });

  it('accepts part of a paragraph when only one has it', async () => {
    const window = LONG.slice(500, 1900);
    expect(await paragraphOf(text(window, { quote: 'word120' }))).toBe(6);
    expect(await paragraphOf(text('due within 30 days.'))).toBe(2);
    expect(await paragraphOf(text('pay on time.'))).toBe('text_ambiguous');
  });

  it('rejects text that is not there', async () => {
    expect(await check([text('Gone')], word())).toEqual(rejected(FileMarkRejection.TEXT_NOT_FOUND));
    expect(await paragraphOf(text('Agreement', { quote: 'Payment' }))).toBe('text_not_found');
    expect(await check([text('pay on time.')], word())).toEqual(
      rejected(FileMarkRejection.TEXT_AMBIGUOUS),
    );
  });

  it('rejects marks of the wrong kind for the file', async () => {
    const unsupported = rejected(FileMarkRejection.UNSUPPORTED_FILE);
    expect(await check([mark()], word())).toEqual(unsupported);
    expect(await check([text('Signed')])).toEqual(unsupported);
    expect(await check([text('Signed'), mark()], word())).toEqual(unsupported);
    const legacy = { findFile: async () => wordFile({ filename: 'old.doc' }) };
    expect(await check([text('Signed')], word(legacy))).toEqual(unsupported);
  });

  it("rejects another user's document and never reads it", async () => {
    const readBytes = jest.fn(async () => sample);
    expect(await check([text('Signed')], word({ userId: 'u2', readBytes }))).toEqual(
      rejected(FileMarkRejection.FILE_NOT_FOUND),
    );
    expect(readBytes).not.toHaveBeenCalled();
  });

  it('rejects a document that cannot be read', async () => {
    const damaged = { readBytes: async () => Buffer.from('not a document') };
    expect(await check([text('Signed')], word(damaged))).toEqual(
      rejected(FileMarkRejection.FILE_UNREADABLE),
    );
  });

  it('merges marks on the same words only, and accepts its own result again', async () => {
    const pay = 'Payment is due within 30 days.';
    const result = await check(
      [
        text(pay, { quote: '30 days', note: 'Make it 45' }),
        text(pay, { quote: 'Payment', note: 'Say fee' }),
        text(pay, { quote: '30\u00a0days', note: 'Bold' }),
        text('Signed', { occurrence: 2, note: 'Date it' }),
        text('Signed', { note: 'Name it' }),
      ],
      word(),
    );

    expect(result).toMatchObject({
      ok: true,
      marks: [
        { quote: '30 days', note: 'Make it 45\nBold' },
        { quote: 'Payment', note: 'Say fee' },
        { note: 'Date it', target: { paragraph: 5 } },
        { note: 'Name it', target: { paragraph: 3 } },
      ],
    });
    expect(result.ok && (await check(result.marks, word()))).toEqual(result);
  });
});

describe('getReferencedMarks', () => {
  it('accepts a real range and names it itself', async () => {
    const result = await getReferencedMarks(
      [
        {
          ...mark({ note: ' Make bold ' }),
          label: 'forged',
          filename: '../../etc/passwd',
          target: { part: 'forged' },
        },
      ],
      deps(),
    );

    expect(result).toEqual({
      ok: true,
      marks: [
        {
          kind: 'cells',
          file_id: 'f1',
          sheet: 'Sheet One',
          range: 'A1:B1',
          note: 'Make bold',
          label: 'Sheet One!A1:B1',
          filename: 'plan.xlsx',
        },
      ],
    });
  });

  it('accepts empty cells the preview shows after the data', async () => {
    expect(await getReferencedMarks([mark({ range: 'Z100' })], deps())).toMatchObject({ ok: true });
  });

  it('rejects a sheet that is not in the file', async () => {
    expect(await check([mark({ sheet: 'Budget' })])).toEqual(
      rejected(FileMarkRejection.SHEET_NOT_FOUND),
    );
  });

  it('rejects a hidden sheet', async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Shown').getCell('A1').value = 1;
    book.addWorksheet('Secret', { state: 'hidden' }).getCell('A1').value = 2;
    const bytes = Buffer.from(await book.xlsx.writeBuffer());

    expect(
      await check([mark({ sheet: 'Shown', range: 'A1' }), mark({ sheet: 'Secret', range: 'A1' })], {
        readBytes: async () => bytes,
      }),
    ).toEqual(rejected(FileMarkRejection.SHEET_NOT_FOUND));
  });

  it('rejects cells past what the sheet shows, and ranges that are not ranges', async () => {
    expect(await check([mark({ range: 'A1:B5000' })])).toEqual(
      rejected(FileMarkRejection.RANGE_NOT_FOUND),
    );
    expect(await check([mark({ range: 'ZZ1' })])).toEqual(
      rejected(FileMarkRejection.RANGE_NOT_FOUND),
    );
    expect(await check([mark({ range: 'B0' })])).toEqual(rejected(FileMarkRejection.INVALID));
  });

  it('rejects too many marks and marks in two files', async () => {
    const many = Array.from({ length: MARK_LIMITS.marks + 1 }, () => mark());
    expect(await check(many)).toEqual(rejected(FileMarkRejection.TOO_MANY_MARKS));
    expect(await check([mark(), mark({ file_id: 'f2' })])).toEqual(
      rejected(FileMarkRejection.TOO_MANY_FILES),
    );
  });

  it.each([['text'], [{}], [[null]], [[{ kind: 'cells' }]]])('rejects %j', async (raw) => {
    expect(await check(raw)).toEqual(rejected(FileMarkRejection.INVALID));
  });

  it("rejects another user's file and never reads it", async () => {
    const readBytes = jest.fn(async () => sample);
    expect(await check([mark()], { userId: 'u2', readBytes })).toEqual(
      rejected(FileMarkRejection.FILE_NOT_FOUND),
    );
    expect(readBytes).not.toHaveBeenCalled();
  });

  it('rejects a file from another conversation, or from none', async () => {
    const other = { findFile: async () => file({ conversationId: 'c2' }) };
    const none = { findFile: async () => file({ conversationId: undefined }) };
    expect(await check([mark()], other)).toEqual(rejected(FileMarkRejection.FILE_NOT_FOUND));
    expect(await check([mark()], none)).toEqual(rejected(FileMarkRejection.FILE_NOT_FOUND));
    expect(
      await check([mark()], {
        ...none,
        conversationId: undefined,
      }),
    ).toEqual(rejected(FileMarkRejection.FILE_NOT_FOUND));
  });

  it('says which files and marks are not supported yet', async () => {
    const shape: FileMark = { kind: 'shape', file_id: 'f1', slide: 1, shapeIds: [2] };
    expect(await check([shape])).toEqual(rejected(FileMarkRejection.UNSUPPORTED_FILE));
    expect(
      await check([mark()], {
        findFile: async () => file({ filename: 'deck.pptx' }),
      }),
    ).toEqual(rejected(FileMarkRejection.UNSUPPORTED_FILE));
  });

  it('rejects a file that is too large or cannot be read', async () => {
    expect(
      await check([mark()], {
        findFile: async () => file({ bytes: 50 * 1024 * 1024 }),
      }),
    ).toEqual(rejected(FileMarkRejection.FILE_TOO_LARGE));
    expect(
      await check([mark()], {
        readBytes: async () => {
          throw new Error('ENOENT');
        },
      }),
    ).toEqual(rejected(FileMarkRejection.FILE_UNREADABLE));
  });

  it('merges marks on the same cells and keeps both notes', async () => {
    const result = await getReferencedMarks(
      [
        mark({ range: 'A1', note: 'Bold' }),
        mark({ range: 'B1', note: 'Red' }),
        mark({ range: 'A1:A1', note: 'Centre' }),
        mark({ range: 'A1' }),
      ],
      deps(),
    );

    expect(result).toMatchObject({
      ok: true,
      marks: [
        { range: 'A1', note: 'Bold\nCentre' },
        { range: 'B1', note: 'Red' },
      ],
    });
  });

  it('keeps marks apart when their joined note would be too long to send again', async () => {
    const notes = ['a', 'b'].map((letter) => letter.repeat(MARK_LIMITS.note - 1));
    const result = await getReferencedMarks(
      notes.map((note) => mark({ note })),
      deps(),
    );

    expect(result).toMatchObject({ ok: true, marks: notes.map((note) => ({ note })) });
    if (result.ok) {
      expect(await getReferencedMarks(result.marks, deps())).toEqual(result);
    }
  });
});
