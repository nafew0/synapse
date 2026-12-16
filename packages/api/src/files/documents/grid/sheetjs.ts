import type { CellObject, WorkBook, WorkSheet } from 'xlsx';
import type { CellContent, CellRange, SheetSource } from './sheet';
import type { GridBook, GridCellKind } from './model';
import { BOOK_MAX_CELLS, pointsToPixels, widthToPixels } from './model';
import { trimSheetRange } from '../sheet';
import { buildSheet } from './sheet';

type SheetJs = typeof import('xlsx');

const DEFAULT_WIDTH = widthToPixels(8.43);
const DEFAULT_HEIGHT = 20;

const KIND: Record<string, GridCellKind> = {
  n: 'number',
  d: 'number',
  b: 'bool',
  e: 'error',
  s: 'text',
  z: 'empty',
};

function content(cell: CellObject | undefined): CellContent | null {
  if (!cell) {
    return null;
  }
  const stale = Boolean(cell.f) && cell.v === undefined;
  const text = cell.w ?? (cell.v == null ? '' : String(cell.v));
  return {
    text: stale ? '' : text,
    kind: stale || text === '' ? 'empty' : (KIND[cell.t] ?? 'text'),
    style: -1,
    ...(cell.f ? { formula: cell.f } : {}),
    ...(stale ? { stale } : {}),
  };
}

function sheetSource(XLSX: SheetJs, name: string, ws: WorkSheet): SheetSource {
  trimSheetRange(ws, XLSX.utils);
  const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
  const merges: CellRange[] = (ws['!merges'] ?? []).map((merge) => ({
    top: merge.s.r + 1,
    left: merge.s.c + 1,
    bottom: merge.e.r + 1,
    right: merge.e.c + 1,
  }));
  const columns = ws['!cols'] ?? [];
  const rows = ws['!rows'] ?? [];
  return {
    name,
    lastRow: range ? range.e.r + 1 : 0,
    lastColumn: range ? range.e.c + 1 : 0,
    merges,
    frozenRows: 0,
    frozenColumns: 0,
    columnWidth: (index) => {
      const info = columns[index - 1];
      if (info?.hidden) {
        return null;
      }
      if (info?.wpx) {
        return Math.round(info.wpx);
      }
      return info?.wch ? widthToPixels(info.wch) : DEFAULT_WIDTH;
    },
    rowHeight: (index) => {
      const info = rows[index - 1];
      if (info?.hidden) {
        return null;
      }
      if (info?.hpx) {
        return Math.round(info.hpx);
      }
      return info?.hpt ? pointsToPixels(info.hpt) : DEFAULT_HEIGHT;
    },
    cell: (row, column) =>
      content(ws[XLSX.utils.encode_cell({ r: row - 1, c: column - 1 })] as CellObject | undefined),
  };
}

const isHidden = (book: WorkBook, index: number): boolean =>
  Boolean(book.Workbook?.Sheets?.[index]?.Hidden);

/**
 * Reads any workbook SheetJS opens (`.xls`, `.ods`, or an `.xlsx` ExcelJS cannot) as values
 * only: the same grid frame, without fills, fonts or borders.
 */
export function readPlainWorkbook(buffer: Buffer, XLSX: SheetJs): GridBook {
  const book = XLSX.read(buffer, { type: 'buffer', cellStyles: true });
  const budget = { remaining: BOOK_MAX_CELLS };
  const sheets = book.SheetNames.flatMap((name, index) =>
    isHidden(book, index) ? [] : [buildSheet(sheetSource(XLSX, name, book.Sheets[name]), budget)],
  );
  return { sheets, styles: [] };
}
