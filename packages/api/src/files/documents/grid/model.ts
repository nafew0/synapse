/** Most rows shown per sheet; the rest is reported in a banner. */
export const SHEET_MAX_ROWS = 5_000;
/** Most columns shown per sheet. */
export const SHEET_MAX_COLUMNS = 200;
/** Most cells across the whole workbook, so a wide, long book cannot exhaust memory. */
export const BOOK_MAX_CELLS = 250_000;

export type GridCellKind = 'number' | 'text' | 'bool' | 'error' | 'empty';

export interface GridCell {
  /** 1-based column number in the sheet. */
  column: number;
  text: string;
  kind: GridCellKind;
  /** Index into `GridBook.styles`, or -1 for the default look. */
  style: number;
  rowSpan?: number;
  colSpan?: number;
  /** The formula, without its leading `=`. */
  formula?: string;
  /** A formula the file holds no saved result for. */
  stale?: boolean;
}

export interface GridRow {
  /** 1-based row number in the sheet. */
  index: number;
  /** Pixels. */
  height: number;
  cells: GridCell[];
}

export interface GridColumn {
  /** 1-based column number in the sheet. */
  index: number;
  /** Pixels. */
  width: number;
}

export interface GridSheet {
  name: string;
  columns: GridColumn[];
  rows: GridRow[];
  /** Rows 1..frozenRows stay in place while scrolling. */
  frozenRows: number;
  /** Columns 1..frozenColumns stay in place while scrolling. */
  frozenColumns: number;
  /** Row count before the sheet was cut to fit the limits; absent when nothing was cut. */
  totalRows?: number;
}

export interface GridBook {
  sheets: GridSheet[];
  /** CSS declarations, one per distinct cell look; cells point here by index. */
  styles: string[];
}

/** Collects distinct CSS declaration strings and hands out a stable index for each. */
export function createStyleTable(): { id: (css: string) => number; list: () => string[] } {
  const ids = new Map<string, number>();
  return {
    id: (css) => {
      if (!css) {
        return -1;
      }
      const known = ids.get(css);
      if (known != null) {
        return known;
      }
      ids.set(css, ids.size);
      return ids.size - 1;
    },
    list: () => [...ids.keys()],
  };
}

/** "A", "B", … "Z", "AA" for a 1-based column number. */
export function columnName(column: number): string {
  let name = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/** "AB12" → { row: 12, column: 28 }. */
export function decodeAddress(address: string): { row: number; column: number } | null {
  const match = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(address.trim());
  if (!match) {
    return null;
  }
  let column = 0;
  for (const letter of match[1].toUpperCase()) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  return { row: Number(match[2]), column };
}

/** Excel character widths to pixels, as Excel does at 100% zoom with Calibri 11. */
export const widthToPixels = (characters: number): number => Math.round(characters * 7 + 5);

/** Points to pixels. */
export const pointsToPixels = (points: number): number => Math.round((points * 4) / 3);
