import type {
  CellBounds,
  FileMark,
  FileMarkOf,
  FileVersionMark,
  FileVersionCheck,
  FileVersionChange,
  FileVersionChangeKind,
} from 'librechat-data-provider';
import { parseCellRange } from 'librechat-data-provider';
import type { BookDifferences, Difference, ScopeResult } from './types';
import { contains, isWholeLine, joinCells, rangeName } from './ranges';
import { cellKey } from './sheet';

interface MarkedCells {
  sheet: string;
  bounds: CellBounds;
}

const isCells = (mark: FileMark): mark is FileMarkOf<'cells'> => mark.kind === 'cells';

/** The marks of a message as a version keeps them. */
export function toVersionMarks(marks: FileMark[]): FileVersionMark[] {
  return marks.filter(isCells).map(({ kind, sheet, range, label, note }) => ({
    kind,
    sheet,
    range,
    ...(label && { label }),
    ...(note && { note }),
  }));
}

/** Single changed cells of one kind, in one sheet, inside one mark or outside all. */
interface CellGroup {
  what: FileVersionChangeKind;
  mark: number;
  sheet: string;
  keys: number[];
}

const NO_MARK = -1;

function toChange({ what, label, sheet, bounds }: Difference, mark: number): FileVersionChange {
  const [area] = bounds?.length === 1 ? bounds : [];
  const locator =
    area && sheet && !isWholeLine(area)
      ? { kind: 'cells' as const, sheet, range: rangeName(area) }
      : undefined;
  return {
    what,
    ...(mark !== NO_MARK && { mark: mark + 1 }),
    label: label ?? (area && sheet ? `${sheet}!${rangeName(area)}` : ''),
    outside: mark === NO_MARK,
    ...(locator && { locator }),
  };
}

const isSingleCell = ({ label, sheet, bounds }: Difference): boolean =>
  label == null &&
  sheet != null &&
  bounds?.length === 1 &&
  bounds[0].top === bounds[0].bottom &&
  bounds[0].left === bounds[0].right;

/**
 * Keeps at most `limit` changes. Half of the room goes to changes outside the marks first,
 * because those are the ones the user did not ask for.
 */
function capChanges(
  changes: FileVersionChange[],
  limit: number,
): Pick<ScopeResult, 'changes'> & { more: number; moreOutside: number } {
  const inside = changes.filter(({ outside }) => !outside);
  const outside = changes.filter((change) => change.outside);
  const outsideRoom = Math.max(Math.ceil(limit / 2), limit - inside.length);
  const keptOutside = outside.slice(0, outsideRoom);
  const keptInside = inside.slice(0, limit - keptOutside.length);
  return {
    changes: [...keptInside, ...keptOutside],
    more: changes.length - keptInside.length - keptOutside.length,
    moreOutside: outside.length - keptOutside.length,
  };
}

/** Matches the differences to the marks, joins neighbouring cells and caps the list. */
export function placeDifferences(
  { differences, truncated }: BookDifferences,
  marks: FileVersionMark[],
  limit: number,
): ScopeResult {
  const areas = marks.map((mark): MarkedCells | null => {
    const bounds = mark.kind === 'cells' ? parseCellRange(mark.range) : null;
    return mark.kind === 'cells' && bounds ? { sheet: mark.sheet, bounds } : null;
  });
  const touched = new Set<number>();

  /** The first mark that holds all of a difference; every such mark counts as acted on. */
  const findMark = ({ markedSheet, bounds }: Difference): number => {
    let first = NO_MARK;
    areas.forEach((area, index) => {
      if (!area || area.sheet !== markedSheet) {
        return;
      }
      /** A removed sheet took its marked cells with it. */
      if (!bounds) {
        touched.add(index);
        return;
      }
      if (bounds.every((inner) => contains(area.bounds, inner))) {
        touched.add(index);
        first = first === NO_MARK ? index : first;
      }
    });
    return first;
  };

  const groups = new Map<string, CellGroup>();
  const changes = new Map<string, FileVersionChange>();
  const add = (change: FileVersionChange): void => {
    changes.set(JSON.stringify([change.what, change.mark, change.label]), change);
  };

  for (const difference of differences) {
    const { what, sheet, bounds } = difference;
    const hasPlace = difference.markedSheet != null && (bounds != null || sheet == null);
    const mark = hasPlace ? findMark(difference) : NO_MARK;
    if (!isSingleCell(difference) || !sheet || !bounds) {
      add(toChange(difference, mark));
      continue;
    }
    const id = JSON.stringify([sheet, what, mark]);
    const group = groups.get(id) ?? { what, mark, sheet, keys: [] };
    group.keys.push(cellKey(bounds[0].top, bounds[0].left));
    groups.set(id, group);
  }
  for (const { what, mark, sheet, keys } of groups.values()) {
    for (const area of joinCells(keys)) {
      add(toChange({ what, sheet, bounds: [area] }, mark));
    }
  }

  const { changes: kept, more, moreOutside } = capChanges([...changes.values()], limit);
  const check: FileVersionCheck = {
    status: 'done',
    ...(truncated && { truncated }),
    ...(more && { more }),
    ...(moreOutside && { moreOutside }),
  };
  return {
    marks: marks.map((mark, index) => ({
      ...mark,
      result: touched.has(index) ? ('done' as const) : ('unchanged' as const),
    })),
    changes: kept,
    check,
  };
}
