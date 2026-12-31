import { columnName, decodeAddress } from '../../documents/grid/model';

const MAX_ROW = 1_048_576;
const MAX_COLUMN = 16_384;

/** A string, a quoted sheet name, `A:C`, `1:3` or `A1`, whichever comes first. */
const TOKEN =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\w.$[])(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\w.(![])|(?<![\w.$:[])(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\w.(![])|(?<![\w.$[])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\w.(![])/gi;

const shiftRow = (lock: string, row: string, by: number): string =>
  lock ? `$${row}` : String(wrap(Number(row) + by, MAX_ROW));

const shiftColumn = (lock: string, letters: string, by: number): string => {
  const column = decodeAddress(`${letters}1`)?.column ?? 0;
  return `${lock}${lock ? letters.toUpperCase() : columnName(wrap(column + by, MAX_COLUMN))}`;
};

/** Excel wraps a reference that runs off the edge of the sheet. */
function wrap(value: number, size: number): number {
  return ((((value - 1) % size) + size) % size) + 1;
}

/**
 * The formula as it reads when filled `rows` down and `columns` right. Excel stores a filled block
 * once, as a shared formula; other writers store every cell's own formula.
 */
export function moveFormula(formula: string, rows: number, columns: number): string {
  if (rows === 0 && columns === 0) {
    return formula;
  }
  return formula.replace(TOKEN, (token, ...groups: Array<string | undefined>) => {
    const [lockA, fromA, lockB, toB, lockC, fromC, lockD, toD, lockE, letters, lockF, row] = groups;
    if (fromA && toB) {
      return `${shiftColumn(lockA ?? '', fromA, columns)}:${shiftColumn(lockB ?? '', toB, columns)}`;
    }
    if (fromC && toD) {
      return `${shiftRow(lockC ?? '', fromC, rows)}:${shiftRow(lockD ?? '', toD, rows)}`;
    }
    if (letters && row) {
      return `${shiftColumn(lockE ?? '', letters, columns)}${shiftRow(lockF ?? '', row, rows)}`;
    }
    return token;
  });
}
