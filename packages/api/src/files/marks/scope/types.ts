import type {
  CellBounds,
  FileVersionInfo,
  FileVersionCheckSkip,
  FileVersionChangeKind,
} from 'librechat-data-provider';

/** What a finished or skipped check stores on a version. */
export type ScopeResult = Required<Pick<FileVersionInfo, 'marks' | 'changes' | 'check'>>;

/** One difference between the two workbooks, before it is matched to the marks. */
export interface Difference {
  what: FileVersionChangeKind;
  /** Said when there are no cells to name, or when the difference lies outside every mark. */
  label?: string;
  /** The sheet's name in the file before the run, which is the name a mark carries. */
  markedSheet?: string;
  /** The sheet's name in the new file. */
  sheet?: string;
  bounds?: CellBounds[];
}

export interface BookDifferences {
  differences: Difference[];
  /** Some cells were past the limit and were not compared. */
  truncated: boolean;
}

export interface ScopeLimits {
  /** Larger files are not compared. */
  maxBytes: number;
  /** Most cells read from one workbook. */
  maxCells: number;
  /** Most entries in the stored list. */
  maxChanges: number;
  timeoutMs: number;
}

/** Why a comparison was not made. */
export class ScopeSkip extends Error {
  readonly reason: FileVersionCheckSkip;

  constructor(reason: FileVersionCheckSkip, message: string = reason) {
    super(message);
    this.name = 'ScopeSkip';
    this.reason = reason;
  }
}
