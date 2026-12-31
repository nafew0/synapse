import type { CellBounds } from 'librechat-data-provider';
import { columnName, decodeAddress } from '../../documents/grid/model';
import { columnOf, rowOf, MAX_COLUMN, MAX_ROW } from './sheet';

export const contains = (outer: CellBounds, inner: CellBounds): boolean =>
  outer.top <= inner.top &&
  outer.left <= inner.left &&
  outer.bottom >= inner.bottom &&
  outer.right >= inner.right;

/** Whole columns or rows have no outline in a preview, only a name. */
export const isWholeLine = ({ top, left, bottom, right }: CellBounds): boolean =>
  (top === 1 && bottom === MAX_ROW) || (left === 1 && right === MAX_COLUMN);

/** `B2:C4`, `B2`, or for whole columns and rows `B:C` and `2:4`. */
export function rangeName({ top, left, bottom, right }: CellBounds): string {
  if (top === 1 && bottom === MAX_ROW) {
    return `${columnName(left)}:${columnName(right)}`;
  }
  if (left === 1 && right === MAX_COLUMN) {
    return `${top}:${bottom}`;
  }
  const first = `${columnName(left)}${top}`;
  const last = `${columnName(right)}${bottom}`;
  return first === last ? first : `${first}:${last}`;
}

/** `B2` or `B2:C4` as numbers; null for anything else, whole columns included. */
export function readRange(range: string): CellBounds | null {
  const [from, to = from] = range.split(':');
  const first = decodeAddress(from);
  const last = decodeAddress(to);
  if (!first || !last) {
    return null;
  }
  return { top: first.row, left: first.column, bottom: last.row, right: last.column };
}

/** Consecutive numbers joined into first-to-last pairs. */
export function joinLines(lines: number[]): Array<[number, number]> {
  const joined: Array<[number, number]> = [];
  for (const line of [...lines].sort((a, b) => a - b)) {
    const last = joined[joined.length - 1];
    if (last && last[1] === line - 1) {
      last[1] = line;
      continue;
    }
    joined.push([line, line]);
  }
  return joined;
}

/** Cells joined into blocks: neighbours along a row first, then equal stretches of rows below. */
export function joinCells(keys: number[]): CellBounds[] {
  const blocks: CellBounds[] = [];
  const growing = new Map<string, CellBounds>();
  let stretch: CellBounds | null = null;

  const settle = (part: CellBounds): void => {
    const id = `${part.left}:${part.right}`;
    const above = growing.get(id);
    if (above && above.bottom === part.top - 1) {
      above.bottom = part.bottom;
      return;
    }
    growing.set(id, part);
    blocks.push(part);
  };

  for (const key of [...keys].sort((a, b) => a - b)) {
    const row = rowOf(key);
    const column = columnOf(key);
    if (stretch && stretch.top === row && stretch.right === column - 1) {
      stretch.right = column;
      continue;
    }
    if (stretch) {
      settle(stretch);
    }
    stretch = { top: row, left: column, bottom: row, right: column };
  }
  if (stretch) {
    settle(stretch);
  }
  return blocks;
}
