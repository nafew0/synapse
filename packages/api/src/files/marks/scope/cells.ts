import type { CellBounds, FileVersionChangeKind } from 'librechat-data-provider';
import type { SheetCell, SheetContent, SheetRow } from './sheet';
import type { BookStyles, Edge, Look } from './styles';
import type { XmlNode } from './xml';
import { cellKey, columnOf, rowOf, MAX_COLUMN, MAX_ROW } from './sheet';
import { contains, joinLines, readRange } from './ranges';
import { NO_LOOK } from './styles';

export interface SheetSide {
  content: SheetContent;
  styles: BookStyles;
}

export type CellChangeKind = Extract<FileVersionChangeKind, 'value' | 'formula' | 'look'>;

export interface AreaChange {
  what: FileVersionChangeKind;
  bounds: CellBounds;
}

/** Excel's own sizes for a sheet that names none. */
const DEFAULT_WIDTH = 8.43;
const DEFAULT_HEIGHT = 15;
/** A save moves sizes by less than this; LibreOffice, for one, keeps rows in 0.75 pt steps. */
const WIDTH_TOLERANCE = 0.75;
const HEIGHT_TOLERANCE = 1;
/** A longer outline of a merged area is not walked cell by cell. */
const MAX_OUTLINE = 5_000;

const lookAt = ({ content, styles }: SheetSide, key: number, cell?: SheetCell): Look => {
  const style =
    cell?.style ??
    content.rows.get(rowOf(key))?.style ??
    content.columns.get(columnOf(key))?.style ??
    0;
  return styles.looks[style] ?? NO_LOOK;
};

/** Merged areas both files have, as a test for one cell. */
function sharedMerges(before: SheetSide, after: SheetSide): CellBounds[] {
  const known = new Set(before.content.merges);
  return after.content.merges.flatMap((range) => {
    const bounds = known.has(range) ? readRange(range) : null;
    return bounds ? [bounds] : [];
  });
}

const cellBounds = (key: number): CellBounds => {
  const row = rowOf(key);
  const column = columnOf(key);
  return { top: row, left: column, bottom: row, right: column };
};

/** Every cell that differs, with the most telling difference; cached formula results do not count. */
export function compareCells(before: SheetSide, after: SheetSide): Map<number, CellChangeKind> {
  const changed = new Map<number, CellChangeKind>();
  const merges = sharedMerges(before, after);
  const lastRow = Math.min(before.content.lastRow, after.content.lastRow);

  /**
   * Only the first cell of a merged area shows, and its outline is compared apart, because
   * programs differ in which of the covered cells they store the look of.
   */
  const looksChanged = (key: number, old?: SheetCell, now?: SheetCell): boolean => {
    const was = lookAt(before, key, old);
    const is = lookAt(after, key, now);
    const runsDiffer = (old?.runs ?? '') !== (now?.runs ?? '');
    if (was.key === is.key && !runsDiffer) {
      return false;
    }
    const cell = cellBounds(key);
    const merge = merges.find((bounds) => contains(bounds, cell));
    if (!merge) {
      return true;
    }
    const isFirst = merge.top === cell.top && merge.left === cell.left;
    return isFirst && (was.base !== is.base || runsDiffer);
  };

  const compare = (key: number, old?: SheetCell, now?: SheetCell): void => {
    if (rowOf(key) > lastRow) {
      return;
    }
    const formula = now?.formula ?? '';
    if ((old?.formula ?? '') !== formula) {
      changed.set(key, 'formula');
      return;
    }
    if (!formula && (old?.value ?? '') !== (now?.value ?? '')) {
      changed.set(key, 'value');
      return;
    }
    if (looksChanged(key, old, now)) {
      changed.set(key, 'look');
    }
  };

  for (const [key, cell] of after.content.cells) {
    compare(key, before.content.cells.get(key), cell);
  }
  for (const [key, cell] of before.content.cells) {
    if (!after.content.cells.has(key)) {
      compare(key, cell);
    }
  }
  return changed;
}

function outlineOf(side: SheetSide, { top, left, bottom, right }: CellBounds): string {
  const edge = (row: number, column: number, name: Edge): string => {
    const key = cellKey(row, column);
    return lookAt(side, key, side.content.cells.get(key)).edges[name];
  };
  const edges: string[] = [];
  for (let column = left; column <= right; column++) {
    edges.push(edge(top, column, 'top'), edge(bottom, column, 'bottom'));
  }
  for (let row = top; row <= bottom; row++) {
    edges.push(edge(row, left, 'left'), edge(row, right, 'right'));
  }
  return edges.join('|');
}

/** Merged areas added, removed, or drawn with another border. */
export function compareMerges(before: SheetSide, after: SheetSide): AreaChange[] {
  const old = new Set(before.content.merges);
  const now = new Set(after.content.merges);
  const lastRow = Math.min(before.content.lastRow, after.content.lastRow);
  const changes: AreaChange[] = [];
  for (const range of new Set([...old, ...now])) {
    const bounds = readRange(range);
    if (!bounds) {
      continue;
    }
    if (old.has(range) !== now.has(range)) {
      changes.push({ what: 'merge', bounds });
      continue;
    }
    const length = bounds.bottom - bounds.top + bounds.right - bounds.left;
    const isRead = bounds.bottom <= lastRow && length <= MAX_OUTLINE;
    if (isRead && outlineOf(before, bounds) !== outlineOf(after, bounds)) {
      changes.push({ what: 'look', bounds });
    }
  }
  return changes;
}

const sheetFormat = ({ settings }: SheetContent): XmlNode | undefined =>
  settings.find(({ name }) => name === 'sheetFormatPr');

const defaultSize = (content: SheetContent, name: string, fallback: number): number =>
  Number(sheetFormat(content)?.attrs.get(name)) || fallback;

const wholeColumns = ([left, right]: [number, number]): CellBounds => ({
  top: 1,
  left,
  bottom: MAX_ROW,
  right,
});
const wholeRows = ([top, bottom]: [number, number]): CellBounds => ({
  top,
  left: 1,
  bottom,
  right: MAX_COLUMN,
});

export function compareColumns(before: SheetSide, after: SheetSide): AreaChange[] {
  const sized: number[] = [];
  const styled: number[] = [];
  const oldDefault = defaultSize(before.content, 'defaultColWidth', DEFAULT_WIDTH);
  const newDefault = defaultSize(after.content, 'defaultColWidth', DEFAULT_WIDTH);
  const old = before.content.columns;
  const now = after.content.columns;
  for (const index of new Set([...old.keys(), ...now.keys()])) {
    const was = old.get(index);
    const is = now.get(index);
    const width = Math.abs((was?.width ?? oldDefault) - (is?.width ?? newDefault));
    const hidden = was?.hidden ?? false;
    if (hidden !== (is?.hidden ?? false) || (!hidden && width > WIDTH_TOLERANCE)) {
      sized.push(index);
    }
    const oldLook = before.styles.looks[was?.style ?? 0] ?? NO_LOOK;
    const newLook = after.styles.looks[is?.style ?? 0] ?? NO_LOOK;
    if (oldLook.key !== newLook.key) {
      styled.push(index);
    }
  }
  return [
    ...joinLines(sized).map((range) => ({ what: 'size' as const, bounds: wholeColumns(range) })),
    ...joinLines(styled).map((range) => ({ what: 'look' as const, bounds: wholeColumns(range) })),
  ];
}

/** A height nobody set is measured anew by each program, so it only counts against a set one. */
function heightChanged(
  was: SheetRow | undefined,
  is: SheetRow | undefined,
  oldDefault: number,
  newDefault: number,
): boolean {
  if (!was?.isFixed && !is?.isFixed) {
    return false;
  }
  return Math.abs((was?.height ?? oldDefault) - (is?.height ?? newDefault)) > HEIGHT_TOLERANCE;
}

export function compareRows(before: SheetSide, after: SheetSide): AreaChange[] {
  const sized: number[] = [];
  const styled: number[] = [];
  const oldDefault = defaultSize(before.content, 'defaultRowHeight', DEFAULT_HEIGHT);
  const newDefault = defaultSize(after.content, 'defaultRowHeight', DEFAULT_HEIGHT);
  const old = before.content.rows;
  const now = after.content.rows;
  for (const index of new Set([...old.keys(), ...now.keys()])) {
    const was = old.get(index);
    const is = now.get(index);
    const hidden = was?.hidden ?? false;
    const resized = !hidden && heightChanged(was, is, oldDefault, newDefault);
    if (hidden !== (is?.hidden ?? false) || resized) {
      sized.push(index);
    }
    if (was?.style == null && is?.style == null) {
      continue;
    }
    const oldLook = before.styles.looks[was?.style ?? 0] ?? NO_LOOK;
    const newLook = after.styles.looks[is?.style ?? 0] ?? NO_LOOK;
    if (oldLook.key !== newLook.key) {
      styled.push(index);
    }
  }
  return [
    ...joinLines(sized).map((range) => ({ what: 'size' as const, bounds: wholeRows(range) })),
    ...joinLines(styled).map((range) => ({ what: 'look' as const, bounds: wholeRows(range) })),
  ];
}
