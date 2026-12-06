import type { GridCell, GridColumn, GridRow, GridSheet } from './model';
import { SHEET_MAX_COLUMNS, SHEET_MAX_ROWS } from './model';

/** A merged block, 1-based and inclusive. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export type CellContent = Omit<GridCell, 'column' | 'rowSpan' | 'colSpan'>;

/** What a reader knows about one sheet; `buildSheet` turns it into the shown grid. */
export interface SheetSource {
  name: string;
  lastRow: number;
  lastColumn: number;
  merges: CellRange[];
  frozenRows: number;
  frozenColumns: number;
  /** Pixels, or null when the column is hidden. */
  columnWidth: (column: number) => number | null;
  /** Pixels, or null when the row is hidden. */
  rowHeight: (row: number) => number | null;
  /** The cell's text and look, or null for an empty cell with the default look. */
  cell: (row: number, column: number) => CellContent | null;
}

/** Cells left for the rest of the workbook; each sheet spends from it. */
export interface CellBudget {
  remaining: number;
}

const EMPTY: CellContent = { text: '', kind: 'empty', style: -1 };

const key = (row: number, column: number) => `${row}:${column}`;

const countVisible = (from: number, to: number, visible: (index: number) => boolean): number => {
  let count = 0;
  for (let index = from; index <= to; index++) {
    count += visible(index) ? 1 : 0;
  }
  return count;
};

/**
 * Lays one sheet out as rows of cells: hidden rows and columns dropped, merges turned into spans,
 * and the sheet cut to the row, column and workbook-wide cell limits.
 */
export function buildSheet(source: SheetSource, budget: CellBudget): GridSheet {
  const lastColumn = Math.min(source.lastColumn, SHEET_MAX_COLUMNS);
  const columns: GridColumn[] = [];
  const columnShown: boolean[] = [];
  for (let index = 1; index <= lastColumn; index++) {
    const width = source.columnWidth(index);
    columnShown[index] = width != null;
    if (width != null) {
      columns.push({ index, width });
    }
  }

  const rowLimit = Math.min(
    SHEET_MAX_ROWS,
    Math.floor(budget.remaining / Math.max(1, columns.length)),
  );
  const lastRow = Math.min(source.lastRow, rowLimit);
  const heights: Array<number | null> = [];
  for (let index = 1; index <= lastRow; index++) {
    heights[index] = source.rowHeight(index);
  }
  const rowShown = (index: number) => heights[index] != null;
  const isColumnShown = (index: number) => columnShown[index] === true;

  const masters = new Map<string, CellRange>();
  const covered = new Set<string>();
  for (const range of source.merges) {
    if (range.top > lastRow || range.left > lastColumn) {
      continue;
    }
    if (!rowShown(range.top) || !isColumnShown(range.left)) {
      continue;
    }
    masters.set(key(range.top, range.left), range);
    for (let row = range.top; row <= Math.min(range.bottom, lastRow); row++) {
      for (let column = range.left; column <= Math.min(range.right, lastColumn); column++) {
        if (row !== range.top || column !== range.left) {
          covered.add(key(row, column));
        }
      }
    }
  }

  const rows: GridRow[] = [];
  for (let index = 1; index <= lastRow; index++) {
    const height = heights[index];
    if (height == null) {
      continue;
    }
    const cells: GridCell[] = [];
    for (const { index: column } of columns) {
      if (covered.has(key(index, column))) {
        continue;
      }
      const content = source.cell(index, column) ?? EMPTY;
      const range = masters.get(key(index, column));
      const rowSpan = range ? countVisible(index, Math.min(range.bottom, lastRow), rowShown) : 1;
      const colSpan = range
        ? countVisible(column, Math.min(range.right, lastColumn), isColumnShown)
        : 1;
      cells.push({
        ...content,
        column,
        ...(rowSpan > 1 ? { rowSpan } : {}),
        ...(colSpan > 1 ? { colSpan } : {}),
      });
    }
    rows.push({ index, height, cells });
  }

  budget.remaining -= lastRow * columns.length;
  return {
    name: source.name,
    columns,
    rows,
    frozenRows: Math.min(source.frozenRows, lastRow),
    frozenColumns: Math.min(source.frozenColumns, lastColumn),
    ...(lastRow < source.lastRow ? { totalRows: source.lastRow } : {}),
  };
}
