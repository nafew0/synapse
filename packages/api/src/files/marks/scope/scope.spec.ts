import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { getChangeHighlights } from 'librechat-data-provider';
import type { FileVersionChange, FileVersionMark } from 'librechat-data-provider';
import type { ScopeLimits } from './types';
import { checkScope } from './index';

const SAMPLE = fs.readFileSync(path.join(__dirname, '../../documents/sample.xlsx'));
const STYLES = 'xl/styles.xml';
const STRINGS = 'xl/sharedStrings.xml';
const SHEET_1 = 'xl/worksheets/sheet1.xml';

type Edit = (book: ExcelJS.Workbook) => void;
type PartEdit = [name: string, edit: (xml: string) => string];

async function save(book: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Budget with a formula, a number format, a merge, hidden parts and data validation. */
async function budget(edit?: Edit): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Budget');
  sheet.addRow(['Item', 'Cost', 'Note']);
  for (let row = 2; row <= 9; row++) {
    sheet.addRow([`Item ${row}`, row * 10, 'ok']);
    sheet.getCell(row, 2).numFmt = '#,##0.00;[Red](#,##0.00)';
  }
  sheet.getCell('B10').value = { formula: 'SUM(B2:B9)', result: 440 };
  sheet.getCell('A1').font = { bold: true, color: { argb: 'FF112233' } };
  sheet.getCell('A1').border = { bottom: { style: 'thin', color: { argb: 'FF000000' } } };
  sheet.mergeCells('A12:C12');
  sheet.getCell('A12').value = 'Total in words';
  sheet.getCell('C9').dataValidation = { type: 'list', formulae: ['"ok,late"'] };
  sheet.getRow(7).hidden = true;
  sheet.getColumn(5).width = 20;
  const hidden = book.addWorksheet('Rates', { state: 'hidden' });
  hidden.addRow(['VAT', 0.15]);
  book.addWorksheet('Notes').addRow(['free text']);
  edit?.(book);
  return save(book);
}

const onBudget =
  (edit: (sheet: ExcelJS.Worksheet) => void): Edit =>
  (book) =>
    edit(book.getWorksheet('Budget') as ExcelJS.Worksheet);

async function editParts(bytes: Buffer, edits: PartEdit[]): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes);
  for (const [name, edit] of edits) {
    const old = await zip.file(name)!.async('string');
    const now = edit(old);
    expect(now).not.toBe(old);
    zip.file(name, now);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

const mark = (range: string, sheet = 'Budget', note = 'change it'): FileVersionMark => ({
  kind: 'cells',
  sheet,
  range,
  note,
  label: `${sheet}!${range}`,
});

const check = (
  before: Buffer | null,
  after: Buffer,
  marks: FileVersionMark[] = [mark('B2:B4')],
  limits?: Partial<ScopeLimits>,
) => checkScope({ before, after, marks, limits });

const summary = (changes: FileVersionChange[]) =>
  changes.map(({ what, label, mark: number }) => [what, label, number ?? 'outside']);

const CLEAN = { status: 'done' };

describe('checkScope', () => {
  it('reports an edit inside the mark and nothing else', async () => {
    const after = await budget(
      onBudget((sheet) => {
        sheet.getCell('B2').value = 99;
        sheet.getCell('B3').value = 98;
        sheet.getCell('B10').value = { formula: 'SUM(B2:B9)', result: 587 };
      }),
    );
    const result = await check(await budget(), after);
    expect(result).toEqual({
      marks: [{ ...mark('B2:B4'), result: 'done' }],
      changes: [
        {
          what: 'value',
          mark: 1,
          label: 'Budget!B2:B3',
          outside: false,
          locator: { kind: 'cells', sheet: 'Budget', range: 'B2:B3' },
        },
      ],
      check: CLEAN,
    });
    expect(getChangeHighlights(result)).toEqual([
      { number: 1, mark: { kind: 'cells', sheet: 'Budget', range: 'B2:B3' } },
    ]);
  });

  it('reports values, formulas and looks changed outside the mark', async () => {
    const after = await budget(
      onBudget((sheet) => {
        sheet.getCell('B2').value = 99;
        sheet.getCell('A5').value = 'Renamed';
        sheet.getCell('B10').value = { formula: 'SUM(B2:B8)', result: 1 };
        sheet.getCell('C3').fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFFFF00' },
        };
        sheet.getCell('B6').numFmt = '0%';
      }),
    );
    const { changes } = await check(await budget(), after);
    expect(summary(changes)).toEqual([
      ['value', 'Budget!B2', 1],
      ['look', 'Budget!C3', 'outside'],
      ['look', 'Budget!B6', 'outside'],
      ['value', 'Budget!A5', 'outside'],
      ['formula', 'Budget!B10', 'outside'],
    ]);
    expect(getChangeHighlights({ changes }).filter(({ number }) => number == null)).toHaveLength(4);
  });

  it('takes a moved formula result for no change', async () => {
    const after = await budget(
      onBudget((sheet) => {
        sheet.getCell('B10').value = { formula: 'SUM(B2:B9)', result: 1234 };
      }),
    );
    const { changes, marks } = await check(await budget(), after);
    expect(changes).toEqual([]);
    expect(marks[0].result).toBe('unchanged');
  });

  it('takes renumbered strings and styles and respelled formats for no change', async () => {
    const before = await budget();
    const after = await editParts(before, [
      [STRINGS, (xml) => xml.replace(/<si>/, '<si><t>added by the save</t></si><si>')],
      [
        STYLES,
        (xml) =>
          xml
            .replace(
              /<cellXfs count="\d+"><xf [\s\S]*?(?:\/>|<\/xf>)/,
              '$&<xf numFmtId="0" fontId="0" fillId="1" borderId="0"/>',
            )
            .replace(/<fonts count="\d+"[^>]*>/, '$&<font><b/><sz val="30"/></font>')
            .replace(/<fills count="\d+">/, '$&<fill><patternFill patternType="gray125"/></fill>')
            .replace(/fontId="(\d+)"/g, (_, id) => `fontId="${Number(id) + 1}"`)
            .replace(/fillId="(\d+)"/g, (_, id) => `fillId="${Number(id) + 1}"`)
            .replace(/formatCode="[^"]*"/, 'formatCode="#,##0.00;[RED]\\(#,##0.00\\)"')
            .replace(/rgb="FF112233"/g, 'rgb="00112233"'),
      ],
      ...['sheet1', 'sheet2', 'sheet3'].map(
        (name): PartEdit => [
          `xl/worksheets/${name}.xml`,
          (xml) =>
            xml
              .replace(
                /(<c [^>]*?)s="(\d+)"/g,
                (_, start, id) => `${start}s="${Number(id) && Number(id) + 1}"`,
              )
              .replace(/<c (?![^>]*s=")/g, '<c s="0" ')
              .replace(/t="s"><v>(\d+)</g, (_, id) => `t="s"><v>${Number(id) + 1}<`)
              .replace(/<v>0\.15<\/v>/, '<v>0.150</v>')
              .replace(/<sheetView /g, '<sheetView tabSelected="1" zoomScale="80" ')
              .replace(/<row /g, '<row spans="1:9" '),
        ],
      ),
    ]);
    expect(await check(before, after)).toEqual({
      marks: [{ ...mark('B2:B4'), result: 'unchanged' }],
      changes: [],
      check: CLEAN,
    });
  });

  it('takes a file ExcelJS opened and saved again for no change', async () => {
    const saveAgain = async (bytes: Buffer): Promise<Buffer> => {
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(new Uint8Array(bytes).buffer);
      return save(book);
    };
    /** Its first save of a loaded file adds page numbering that a new file does not have. */
    const before = await saveAgain(await budget());
    const { changes, check: state } = await check(before, await saveAgain(before));
    expect(changes).toEqual([]);
    expect(state).toEqual(CLEAN);
  });

  it('reads shared formulas as the formula of each cell', async () => {
    const formulas = (cells: string) => (xml: string) =>
      xml.replace('</sheetData>', `<row r="2">${cells}</row></sheetData>`);
    const before = await editParts(SAMPLE, [
      [
        SHEET_1,
        formulas(
          '<c r="A2"><f t="shared" ref="A2:C2" si="0">A$1&amp;"A1"&amp;SUM(B:B)</f></c><c r="B2"><f t="shared" si="0"/></c><c r="C2"><f t="shared" si="0"/></c>',
        ),
      ],
    ]);
    const after = await editParts(SAMPLE, [
      [
        SHEET_1,
        formulas(
          '<c r="A2"><f>A$1&amp;"A1"&amp;SUM(B:B)</f></c><c r="B2"><f>B$1&amp;"A1"&amp;SUM(C:C)</f></c><c r="C2"><f>C$1&amp;"A1"&amp;SUM(E:E)</f></c>',
        ),
      ],
    ]);
    const { changes } = await check(before, after, [mark('A1', 'Sheet One')]);
    expect(summary(changes)).toEqual([['formula', 'Sheet One!C2', 'outside']]);
  });

  it('reports a change on a hidden sheet and in a hidden row', async () => {
    const after = await budget((book) => {
      book.getWorksheet('Rates')!.getCell('B1').value = 0.2;
      book.getWorksheet('Budget')!.getCell('B7').value = 1;
    });
    const { changes } = await check(await budget(), after);
    expect(summary(changes)).toEqual([
      ['value', 'Budget!B7', 'outside'],
      ['value', 'Rates!B1', 'outside'],
    ]);
  });

  it('reports rows and columns that were hidden, shown or resized', async () => {
    const after = await budget(
      onBudget((sheet) => {
        sheet.getRow(7).hidden = false;
        sheet.getColumn(5).width = 40;
      }),
    );
    const { changes } = await check(await budget(), after);
    expect(summary(changes)).toEqual([
      ['size', 'Budget!E:E', 'outside'],
      ['size', 'Budget!7:7', 'outside'],
    ]);
    expect(getChangeHighlights({ changes })).toEqual([]);
  });

  it('reports sheets added, removed, renamed and moved', async () => {
    const before = await budget();
    const added = await check(before, await budget((book) => void book.addWorksheet('Extra')));
    expect(summary(added.changes)).toEqual([['sheet', 'sheet “Extra” added', 'outside']]);

    const renamed = await budget((book) => {
      book.getWorksheet('Budget')!.name = 'Plan';
    });
    const { changes, marks } = await check(before, renamed);
    expect(summary(changes)).toEqual([['sheet', 'sheet “Budget” renamed to “Plan”', 'outside']]);
    expect(marks[0].result).toBe('unchanged');

    const removed = await check(before, await budget((book) => book.removeWorksheet('Budget')));
    expect(summary(removed.changes)).toEqual([['sheet', 'sheet “Budget” removed', 'outside']]);
    expect(removed.marks[0].result).toBe('done');

    const moved = await editParts(before, [
      ['xl/workbook.xml', (xml) => xml.replace(/(<sheet [^>]*\/>)(<sheet [^>]*\/>)/, '$2$1')],
    ]);
    expect(summary((await check(before, moved)).changes)).toEqual([
      ['sheet', 'the order of the sheets', 'outside'],
    ]);
  });

  it('follows a renamed sheet: marks keep the old name, places get the new one', async () => {
    const after = await budget((book) => {
      const sheet = book.getWorksheet('Budget')!;
      sheet.name = 'Plan';
      sheet.getCell('B2').value = 5;
    });
    const { changes } = await check(await budget(), after);
    expect(changes[0]).toMatchObject({
      mark: 1,
      label: 'Plan!B2',
      locator: { sheet: 'Plan', range: 'B2' },
    });
  });

  it('reports merged cells, inside or outside the mark', async () => {
    const after = await budget(
      onBudget((sheet) => {
        sheet.unMergeCells('A12:C12');
        sheet.mergeCells('B2:B3');
      }),
    );
    const { changes } = await check(await budget(), after);
    expect(summary(changes)).toEqual(
      expect.arrayContaining([
        ['merge', 'Budget!B2:B3', 1],
        ['merge', 'Budget!A12:C12', 'outside'],
      ]),
    );
  });

  it('reports settings by name, and as asked for when they sit inside the mark', async () => {
    const after = await budget(
      onBudget((sheet) => {
        sheet.getCell('C9').dataValidation = { type: 'list', formulae: ['"yes,no"'] };
        sheet.getCell('B2').dataValidation = {
          type: 'whole',
          operator: 'greaterThan',
          formulae: [0],
        };
        sheet.autoFilter = 'A1:C1';
        sheet.pageSetup.orientation = 'landscape';
        sheet.views = [{ state: 'frozen', ySplit: 1 }];
      }),
    );
    const { changes } = await check(await budget(), after);
    const labels = summary(changes);
    expect(labels).toContainEqual(['setting', 'data validation on Budget', 1]);
    expect(labels).toContainEqual(['setting', 'data validation on Budget', 'outside']);
    expect(labels).toContainEqual(['setting', 'filter on Budget', 'outside']);
    expect(labels).toContainEqual(['setting', 'page setup on Budget', 'outside']);
    expect(labels).toContainEqual(['setting', 'frozen panes or gridlines on Budget', 'outside']);
  });

  it('reports a picture that was replaced and one that was lost', async () => {
    const pixel = (color: string) => Buffer.from(`not really a png, but bytes: ${color}`);
    const withPicture = (color: string) =>
      budget((book) => {
        const id = book.addImage({
          buffer: new Uint8Array(pixel(color)).buffer as ExcelJS.Buffer,
          extension: 'png',
        });
        book.getWorksheet('Budget')!.addImage(id, 'E2:F6');
      });
    const before = await withPicture('red');
    const expected = [['object', 'a picture on Budget', 'outside']];
    expect((await check(before, await withPicture('red'))).changes).toEqual([]);
    expect(summary((await check(before, await withPicture('blue'))).changes)).toEqual(expected);
    expect(summary((await check(before, await budget())).changes)).toEqual(expected);
  });

  it('names other parts of the file that differ', async () => {
    const zip = await JSZip.loadAsync(await budget());
    zip.file('customXml/item1.xml', '<a/>');
    const before = await zip.generateAsync({ type: 'nodebuffer' });
    expect(summary((await check(before, await budget())).changes)).toEqual([
      ['object', 'customXml/item1.xml', 'outside'],
    ]);
  });

  it('says which of several marks was left untouched', async () => {
    const after = await budget(onBudget((sheet) => void (sheet.getCell('A3').value = 'New')));
    const { marks, changes } = await check(await budget(), after, [
      mark('B2:B4'),
      mark('A2:A4'),
      mark('A3'),
    ]);
    expect(marks.map(({ result }) => result)).toEqual(['unchanged', 'done', 'done']);
    expect(summary(changes)).toEqual([['value', 'Budget!A3', 2]]);
  });

  it('caps the list, keeps outside changes in it and counts the rest', async () => {
    const scatter = (value: string) =>
      budget(
        onBudget((sheet) => {
          for (let row = 20; row < 220; row += 2) {
            sheet.getCell(row, 1).value = value;
            sheet.getCell(row, 8).value = value;
          }
        }),
      );
    const result = await check(await scatter('a'), await scatter('b'), [mark('A20:A220')]);
    expect(result.changes).toHaveLength(50);
    expect(result.changes.filter(({ outside }) => outside)).toHaveLength(25);
    expect(result.check).toEqual({ status: 'done', more: 150, moreOutside: 75 });
  });

  it('says so when a sheet was too large to compare whole', async () => {
    const after = await budget(onBudget((sheet) => void (sheet.getCell('B2').value = 1)));
    const result = await check(await budget(), after, undefined, { maxCells: 9 });
    expect(result.check).toEqual({ status: 'done', truncated: true });
    expect(summary(result.changes)).toEqual([['value', 'Budget!B2', 1]]);
  });

  it.each([
    ['no_previous', null, SAMPLE, {}],
    ['too_large', SAMPLE, SAMPLE, { maxBytes: 10 }],
    ['unreadable', SAMPLE, Buffer.from('a,b\n1,2'), {}],
    ['unreadable', SAMPLE, SAMPLE.subarray(0, 900), {}],
    ['timeout', SAMPLE, SAMPLE, { timeoutMs: -1 }],
  ])('is skipped, not clean: %s', async (reason, before, after, limits) => {
    const marks = [mark('A1', 'Sheet One')];
    expect(await check(before, after, marks, limits)).toEqual({
      marks,
      changes: [],
      check: { status: 'skipped', reason },
    });
  });
});
