import { logger } from '@librechat/data-schemas';
import type { FileVersionMark, FileVersionCheckSkip } from 'librechat-data-provider';
import type { ScopeLimits, ScopeResult } from './types';
import type { Tick } from './xml';
import { createConcurrencyLimiter } from '~/utils/promise';
import { MAX_TEXT_EXTRACT_BYTES } from '../../code/extract';
import { placeWordDifferences } from '../word/place';
import { compareWords } from '../word/compare';
import { placeDifferences } from './place';
import { compareBooks } from './compare';
import { ScopeSkip } from './types';

export { toVersionMarks } from './place';

export const SCOPE_LIMITS: ScopeLimits = {
  maxBytes: MAX_TEXT_EXTRACT_BYTES,
  maxCells: 500_000,
  maxChanges: 50,
  timeoutMs: 12_000,
};

/** One at a time: a comparison holds two unpacked files, and it competes with running chats. */
const scopeLimit = createConcurrencyLimiter(1);

export interface ScopeParams {
  /** The file before the run; null when it could not be read back. */
  before: Buffer | null;
  after: Buffer;
  marks: FileVersionMark[];
  limits?: Partial<ScopeLimits>;
}

/** The result of a check that did not run; it says nothing about the file. */
export const skipScope = (marks: FileVersionMark[], reason: FileVersionCheckSkip): ScopeResult => ({
  marks,
  changes: [],
  check: { status: 'skipped', reason },
});

function createDeadline(timeoutMs: number): Tick {
  const deadline = Date.now() + timeoutMs;
  return () => {
    if (Date.now() > deadline) {
      throw new ScopeSkip('timeout');
    }
  };
}

interface CompareParams {
  before: Buffer;
  after: Buffer;
  marks: FileVersionMark[];
  limits: ScopeLimits;
}

/** The comparison for the kind of file the marks are in: cells mean a workbook, text a document. */
async function compareFiles(params: CompareParams): Promise<ScopeResult> {
  const { before, after, marks, limits } = params;
  const tick = createDeadline(limits.timeoutMs);
  if (marks.every(({ kind }) => kind === 'cells')) {
    const found = await compareBooks(before, after, limits.maxCells, tick);
    return placeDifferences(found, marks, limits.maxChanges);
  }
  if (marks.every(({ kind }) => kind === 'text')) {
    return placeWordDifferences(await compareWords(before, after, tick), marks, limits.maxChanges);
  }
  throw new ScopeSkip('unsupported', 'No comparison for these marks');
}

/**
 * Compares an `.xlsx` or `.docx` with what it was before the run and says which changes fall inside the
 * user's marks and which do not. Reads only, and never throws: a check that cannot be made is
 * `skipped` with a reason, never an empty list of changes that looks like a clean result.
 */
export async function checkScope({
  before,
  after,
  marks,
  limits: overrides,
}: ScopeParams): Promise<ScopeResult> {
  const limits = { ...SCOPE_LIMITS, ...overrides };
  if (!before) {
    return skipScope(marks, 'no_previous');
  }
  if (before.length > limits.maxBytes || after.length > limits.maxBytes) {
    return skipScope(marks, 'too_large');
  }
  try {
    return await scopeLimit(() => compareFiles({ before, after, marks, limits }));
  } catch (error) {
    const reason = error instanceof ScopeSkip ? error.reason : 'failed';
    logger.warn(`[checkScope] Not compared (${reason}): ${(error as Error).message}`);
    return skipScope(marks, reason);
  }
}
