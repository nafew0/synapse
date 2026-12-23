import { parseCellRange, FileMarkRejection } from 'librechat-data-provider';
import type { CellBounds, FileMarkOf } from 'librechat-data-provider';
import type { GridSheet } from '../documents/grid/model';
import type { GridBook } from '../documents/grid';
import { assertSafeZipSize } from '../documents/zipSafety';
import { withFiller } from '../documents/grid/render';
import { readGrid } from '../documents/grid';

const isZip = (bytes: Buffer): boolean =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;

/** The workbook as the preview shows it: hidden sheets are left out. */
export async function readBook(bytes: Buffer): Promise<GridBook> {
  if (isZip(bytes)) {
    await assertSafeZipSize(bytes, { name: 'spreadsheet' });
  }
  return readGrid(bytes);
}

/** The last row and column the preview offers for selection, its empty filler cells included. */
function shownExtent(sheet: GridSheet): Pick<CellBounds, 'bottom' | 'right'> {
  const { rows, columns } = withFiller(sheet);
  return {
    bottom: rows[rows.length - 1]?.index ?? 0,
    right: columns[columns.length - 1]?.index ?? 0,
  };
}

/**
 * Returns a check that a `cells` mark names a visible sheet and cells the preview of that sheet
 * shows; a mark made before the file changed can fail it. Null means the mark is good.
 */
export function createCellsCheck(
  book: GridBook,
): (mark: FileMarkOf<'cells'>) => FileMarkRejection | null {
  const sheets = new Map(book.sheets.map((sheet) => [sheet.name, sheet]));
  const extents = new Map<string, Pick<CellBounds, 'bottom' | 'right'>>();
  return ({ sheet: name, range }) => {
    const sheet = sheets.get(name);
    if (!sheet) {
      return FileMarkRejection.SHEET_NOT_FOUND;
    }
    const extent = extents.get(name) ?? shownExtent(sheet);
    extents.set(name, extent);
    const bounds = parseCellRange(range);
    const shown = bounds != null && bounds.bottom <= extent.bottom && bounds.right <= extent.right;
    return shown ? null : FileMarkRejection.RANGE_NOT_FOUND;
  };
}
