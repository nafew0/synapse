import { logger } from '@librechat/data-schemas';
import type { GridBook } from './model';
import { readStyledWorkbook } from './exceljs';
import { readPlainWorkbook } from './sheetjs';
import { renderGrid } from './render';

export type { GridBook } from './model';
export { renderGrid } from './render';

const ODS_MARKER = Buffer.from('application/vnd.oasis.opendocument.spreadsheet');
const ODS_MARKER_WINDOW = 4096;

/** An `.xlsx` (OOXML zip), as opposed to `.xls` (CFB) or `.ods` (OpenDocument zip). */
const isOoxml = (buffer: Buffer): boolean =>
  buffer.length >= 4 &&
  buffer[0] === 0x50 &&
  buffer[1] === 0x4b &&
  !buffer.subarray(0, ODS_MARKER_WINDOW).includes(ODS_MARKER);

/**
 * Reads a workbook into the grid model: `.xlsx` with its styles through ExcelJS, anything else,
 * or an OOXML zip ExcelJS cannot open or finds no sheets in (`.xlsb`), as values only through
 * SheetJS.
 */
export async function readGrid(buffer: Buffer): Promise<GridBook> {
  const XLSX = await import('xlsx');
  if (isOoxml(buffer)) {
    try {
      const styled = await readStyledWorkbook(buffer, XLSX.SSF);
      if (styled.sheets.length > 0) {
        return styled;
      }
    } catch (error) {
      logger.warn(
        `[readGrid] Styled read failed, showing values only: ${(error as Error).message}`,
      );
    }
  }
  return readPlainWorkbook(buffer, XLSX);
}

/**
 * The workbook as a read-only, Excel-like grid page. When the styled page would pass `maxBytes`,
 * the cell looks are dropped so the grid still fits.
 */
export async function workbookGridHtml(buffer: Buffer, maxBytes: number): Promise<string> {
  const book = await readGrid(buffer);
  const html = renderGrid(book);
  if (Buffer.byteLength(html, 'utf-8') <= maxBytes || book.styles.length === 0) {
    return html;
  }
  return renderGrid(book, { styled: false });
}
