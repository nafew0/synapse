import { readFileSync } from 'fs';
import { join } from 'path';
import ExcelJS from 'exceljs';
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
