import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import type { Workbook } from 'exceljs';
import { normalizeWorkbook, readStyledWorkbook, styleCss } from './exceljs';
import { BOOK_MAX_CELLS, SHEET_MAX_ROWS, columnName, decodeAddress } from './model';
import { applyTint, readThemePalette, resolveColor } from './colors';
import { createFormatter } from './format';
import { readGrid, workbookGridHtml } from './index';
import { buildSheet } from './sheet';
import { renderGrid, withFiller } from './render';

type Ssf = Parameters<typeof createFormatter>[0];

let ssf: Ssf;

beforeAll(async () => {
  ssf = (await import('xlsx')).SSF;
});

async function workbookBuffer(build: (book: Workbook) => void): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  build(book);
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Rewrites every relationship target to the absolute `/xl/…` form openpyxl writes. */
async function asOpenpyxlTargets(buffer: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/[^/]+\/_rels\/.*\.rels$/.test(n))) {
    const xml = await zip.file(name)!.async('string');
    zip.file(name, xml.replace(/Target="\.\.\/([^"]+)"/g, 'Target="/xl/$1"'));
  }
  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
}

describe('grid model helpers', () => {
  it('names columns the way Excel does', () => {
    expect([1, 26, 27, 52, 703].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'AAA']);
  });

  it('decodes cell addresses, with or without $', () => {
    expect(decodeAddress('$AB$12')).toEqual({ row: 12, column: 28 });
    expect(decodeAddress('not a cell')).toBeNull();
  });
});

describe('colours', () => {
  it('lightens and darkens with Excel tints', () => {
    expect(applyTint('4472C4', 0)).toBe('4472C4');
    expect(applyTint('4472C4', 0.8)).toBe('DAE3F3');
    expect(applyTint('000000', 0.5)).toBe('808080');
    expect(applyTint('FFFFFF', -0.5)).toBe('808080');
  });

  it("reads the workbook's theme in Excel's index order (light 1 first)", () => {
    const xml =
      '<a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="111111"/></a:dk1><a:lt1><a:srgbClr val="FEFEFE"/></a:lt1><a:accent1><a:srgbClr val="123456"/></a:accent1></a:clrScheme>';
    const palette = readThemePalette(xml);
    expect(palette[0]).toBe('FEFEFE');
    expect(palette[1]).toBe('111111');
    expect(palette[4]).toBe('123456');
    expect(palette[5]).toBe('ED7D31');
  });

  it('resolves ARGB, theme and indexed colours, and ignores junk', () => {
    const palette = readThemePalette(undefined);
    expect(resolveColor({ argb: 'FF1F4E78' }, palette)).toBe('#1F4E78');
    expect(resolveColor({ theme: 4, tint: 0.8 }, palette)).toBe('#DAE3F3');
    expect(resolveColor({ indexed: 2 }, palette)).toBe('#FF0000');
    expect(resolveColor({ argb: 'red;}body{x' }, palette)).toBeNull();
    expect(resolveColor(undefined, palette)).toBeNull();
  });
});

describe('number formats', () => {
  it('formats like Excel, and falls back instead of throwing on formats SheetJS rejects', () => {
    const format = createFormatter(ssf, false);
    expect(format('#,##0', 1234567)).toBe('1,234,567');
    expect(format('0.00%', 0.4567)).toBe('45.67%');
    expect(format(undefined, 3.5)).toBe('3.5');
    expect(format('৳#,##0', 87700)).toBe('৳87,700');
    expect(format('#,##0.0#', 1942.5)).toBe('1,942.5');
  });
});

describe('styleCss', () => {
  const palette = readThemePalette(undefined);

  it('turns a cell look into checked CSS', () => {
    const css = styleCss(
      {
        font: {
          name: 'Arial',
          size: 14,
          bold: true,
          italic: true,
          color: { argb: 'FFFFFFFF' },
        } as never,
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } },
        border: {
          top: { style: 'thin', color: { argb: 'FF999999' } },
          bottom: { style: 'double' },
        },
        alignment: { horizontal: 'centerContinuous', vertical: 'middle', wrapText: true } as never,
      },
      palette,
    );
    expect(css).toContain('font-family:"Arial",var(--cell-font)');
    expect(css).toContain('font-size:14pt');
    expect(css).toContain('font-weight:700');
    expect(css).toContain('background:#1F4E78');
    expect(css).toContain('border-top:1px solid #999999');
    expect(css).toContain('border-bottom:3px double #000');
    expect(css).toContain('text-align:center');
    expect(css).toContain('vertical-align:middle');
    expect(css).toContain('white-space:pre-wrap');
  });

  it('drops a font name that could break out of the CSS', () => {
    expect(styleCss({ font: { name: 'x"}body{display:none' } as never }, palette)).toBe('');
  });
});

describe('normalizeWorkbook', () => {
  it('opens an openpyxl-style workbook whose part targets are absolute', async () => {
    const original = await workbookBuffer((book) => {
      const ws = book.addWorksheet('Staff');
      ws.addTable({
        name: 'StaffTable',
        ref: 'A1',
        headerRow: true,
        columns: [{ name: 'Name' }, { name: 'Grade' }],
        rows: [
          ['Akter', 'A'],
          ['Karim', 'B'],
        ],
      });
      ws.getCell('D1').note = 'Checked by finance';
    });
    const openpyxlStyle = await asOpenpyxlTargets(original);
    await expect(
      new ExcelJS.Workbook().xlsx.load(new Uint8Array(openpyxlStyle).buffer),
    ).rejects.toThrow();

    const book = await readStyledWorkbook(openpyxlStyle, ssf);

    expect(book.sheets[0].rows[1].cells.map((cell) => cell.text)).toEqual(['Akter', 'A']);
    const zip = await JSZip.loadAsync((await normalizeWorkbook(openpyxlStyle)).bytes);
    expect(Object.keys(zip.files).some((name) => name.includes('comments'))).toBe(false);
  });
});

describe('readGrid and renderGrid', () => {
  it('keeps the workbook layout: widths, merges, hidden rows and columns, frozen panes', async () => {
    const buffer = await workbookBuffer((book) => {
      const ws = book.addWorksheet('Budget', {
        views: [{ state: 'frozen', ySplit: 2, xSplit: 1 }],
      });
      ws.mergeCells('A1:C1');
      ws.getCell('A1').value = 'FY2026 Budget';
      ws.getRow(2).values = ['Item', 'Hidden', 'Amount'];
      ws.getRow(3).values = ['Paper', 'x', 14500];
      ws.getRow(4).values = ['Secret', 'x', 1];
      ws.getRow(4).hidden = true;
      ws.getColumn(2).hidden = true;
      ws.getColumn(1).width = 20;
      ws.getCell('C3').numFmt = '#,##0';
    });

    const book = await readGrid(buffer);
    const sheet = book.sheets[0];

    expect(sheet.columns).toEqual([
      { index: 1, width: 145 },
      { index: 3, width: 64 },
    ]);
    expect(sheet.rows.map((row) => row.index)).toEqual([1, 2, 3]);
    expect(sheet.rows[0].cells).toEqual([
      expect.objectContaining({ text: 'FY2026 Budget', colSpan: 2 }),
    ]);
    expect(sheet.rows[2].cells.map((cell) => cell.text)).toEqual(['Paper', '14,500']);
    expect(sheet.frozenRows).toBe(2);
    expect(sheet.frozenColumns).toBe(1);

    const html = renderGrid(book);
    expect(html).toContain('<table data-cols="1,3,4,5,');
    expect(html).toContain('<th>A</th><th>C</th>');
    expect(html).toContain('colspan="2"');
    expect(html).toContain('#lc-p0 .z1>td{position:sticky;top:20px');
    expect(html).toContain('#lc-p0 .k0{position:sticky;left:40px');
    expect(html).not.toContain('Secret');
  });

  it('shows formula results, and a greyed formula where the file saved no result', async () => {
    const buffer = await workbookBuffer((book) => {
      const ws = book.addWorksheet('Sums');
      ws.getCell('A1').value = 2;
      ws.getCell('A2').value = 3;
      ws.getCell('A3').value = { formula: 'SUM(A1:A2)', result: 5 } as never;
      ws.getCell('A4').value = { formula: 'A1*A2' } as never;
    });

    const cells = (await readGrid(buffer)).sheets[0].rows.map((row) => row.cells[0]);

    expect(cells[2]).toEqual(expect.objectContaining({ text: '5', formula: 'SUM(A1:A2)' }));
    expect(cells[3]).toEqual(expect.objectContaining({ stale: true, formula: 'A1*A2' }));
    const html = renderGrid(await readGrid(buffer));
    expect(html).toContain('<td class="n" data-f="=SUM(A1:A2)">5</td>');
    expect(html).toContain('<td class="f" data-f="=A1*A2">=A1*A2</td>');
  });

  it('treats cell text and sheet names as text, never markup', async () => {
    const buffer = await workbookBuffer((book) => {
      const ws = book.addWorksheet('<img src=x onerror=alert(1)>');
      ws.getCell('A1').value = '<script>alert(1)</script>';
      ws.getCell('A2').value = { formula: '"</td><script>x</script>"', result: 'ok' } as never;
    });

    const html = renderGrid(await readGrid(buffer));

    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
    expect(html.match(/<script>/g)).toHaveLength(1);
  });

  it('skips hidden sheets and gives every visible sheet a tab', async () => {
    const buffer = await workbookBuffer((book) => {
      book.addWorksheet('One').getCell('A1').value = 1;
      book.addWorksheet('Secret', { state: 'hidden' }).getCell('A1').value = 2;
      book.addWorksheet('Two').getCell('A1').value = 3;
    });

    const html = renderGrid(await readGrid(buffer));

    expect(html).toContain('<label for="lc-t0">One</label><label for="lc-t1">Two</label>');
    expect(html).not.toContain('Secret');
  });

  it('cuts a sheet past the row limit and says so', async () => {
    const buffer = await workbookBuffer((book) => {
      const ws = book.addWorksheet('Long');
      for (let row = 1; row <= SHEET_MAX_ROWS + 10; row++) {
        ws.getCell(row, 1).value = row;
      }
    });

    const book = await readGrid(buffer);
    const html = renderGrid(book);

    expect(book.sheets[0].rows).toHaveLength(SHEET_MAX_ROWS);
    expect(book.sheets[0].totalRows).toBe(SHEET_MAX_ROWS + 10);
    expect(html).toContain('Showing the first 5,000 of 5,010 rows.');
  });

  it('drops cell looks, not the grid, when the styled page is over the size limit', async () => {
    const buffer = await workbookBuffer((book) => {
      const ws = book.addWorksheet('Styled');
      ws.getCell('A1').value = 'Heading';
      ws.getCell('A1').font = { bold: true };
    });

    const styled = await workbookGridHtml(buffer, 10_000_000);
    const plain = await workbookGridHtml(buffer, 100);

    expect(styled).toContain('.s0{font-weight:700}');
    expect(plain).not.toContain('.s0{');
    expect(plain).toContain('Heading');
  });

  it('falls back to values only for a file ExcelJS cannot read', async () => {
    const original = await workbookBuffer((book) => {
      book.addWorksheet('Plain').getCell('A1').value = 'kept';
    });
    const zip = await JSZip.loadAsync(original);
    zip.file('xl/styles.xml', '<styleSheet><<<');
    const brokenStyles = Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
    await expect(
      new ExcelJS.Workbook().xlsx.load(new Uint8Array(brokenStyles).buffer),
    ).rejects.toThrow();

    const book = await readGrid(brokenStyles);

    expect(book.styles).toEqual([]);
    expect(book.sheets[0].rows[0].cells[0].text).toBe('kept');
  });

  it('rejects a file no reader can open, so the caller shows no preview', async () => {
    await expect(readGrid(Buffer.from('PK\u0003\u0004 not a workbook'))).rejects.toThrow();
  });
});

describe('withFiller', () => {
  const sheet = (rows: number, columns: number, totalRows?: number) => ({
    name: 'Data',
    columns: Array.from({ length: columns }, (_, i) => ({ index: i + 1, width: 100 })),
    rows: Array.from({ length: rows }, (_, i) => ({
      index: i + 1,
      height: 20,
      cells: Array.from({ length: columns }, (_, c) => ({
        column: c + 1,
        text: 'x',
        kind: 'text' as const,
        style: -1,
      })),
    })),
    frozenRows: 0,
    frozenColumns: 0,
    ...(totalRows ? { totalRows } : {}),
  });

  it('runs a small sheet on to column Z and row 100, as an empty Excel sheet does', () => {
    const filled = withFiller(sheet(23, 6));

    expect(filled.columns[filled.columns.length - 1].index).toBeGreaterThanOrEqual(26);
    expect(filled.columns.reduce((sum, c) => sum + c.width, 0)).toBeGreaterThanOrEqual(1920);
    expect(filled.rows).toHaveLength(100);
    expect(filled.rows[99].index).toBe(100);
    expect(filled.rows[0].cells).toHaveLength(filled.columns.length);
    expect(filled.rows[0].cells[6]).toEqual({ column: 7, text: '', kind: 'empty', style: -1 });
  });

  it('adds a margin of empty rows after a long sheet, and none after a cut one', () => {
    expect(withFiller(sheet(300, 30)).rows).toHaveLength(320);
    expect(withFiller(sheet(300, 30, 9000)).rows).toHaveLength(300);
  });

  it('draws an empty sheet as an empty grid', async () => {
    const buffer = await workbookBuffer((book) => {
      book.addWorksheet('Blank');
    });

    const html = renderGrid(await readGrid(buffer));

    expect(html).toContain('<th>Z</th>');
    expect(html).toContain('<th>100</th>');
  });
});

describe('buildSheet', () => {
  it('spends a workbook-wide cell budget across sheets', () => {
    const budget = { remaining: 30 };
    const source = {
      name: 'Wide',
      lastRow: 100,
      lastColumn: 10,
      merges: [],
      frozenRows: 0,
      frozenColumns: 0,
      columnWidth: () => 64,
      rowHeight: () => 20,
      cell: () => null,
    };

    const first = buildSheet(source, budget);
    const second = buildSheet(source, budget);

    expect(first.rows).toHaveLength(3);
    expect(first.totalRows).toBe(100);
    expect(second.rows).toHaveLength(0);
    expect(BOOK_MAX_CELLS).toBeGreaterThan(SHEET_MAX_ROWS);
  });
});
