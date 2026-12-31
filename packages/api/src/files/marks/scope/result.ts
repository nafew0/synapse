import type { FileVersionMark, FileVersionCheck, FileVersionChange } from 'librechat-data-provider';
import type { ScopeResult } from './types';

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

export interface FoundChanges {
  changes: FileVersionChange[];
  marks: FileVersionMark[];
  /** Positions of the marks that something changed in. */
  touched: ReadonlySet<number>;
  truncated: boolean;
  /** Most changes to keep. */
  limit: number;
}

/** The result of a finished check: the capped list and what became of each mark. */
export function settleChanges({
  changes,
  marks,
  touched,
  truncated,
  limit,
}: FoundChanges): ScopeResult {
  const { changes: kept, more, moreOutside } = capChanges(changes, limit);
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
