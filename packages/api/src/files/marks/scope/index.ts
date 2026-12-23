import { logger } from '@librechat/data-schemas';
import type { FileVersionMark, FileVersionCheckSkip } from 'librechat-data-provider';
import type { ScopeLimits, ScopeResult } from './types';
import type { Tick } from './xml';
import { createConcurrencyLimiter } from '~/utils/promise';
import { MAX_TEXT_EXTRACT_BYTES } from '../../code/extract';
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

/** One at a time: a comparison holds two unpacked workbooks, and it competes with running chats. */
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

/**
 * Compares an `.xlsx` with what it was before the run and says which changes fall inside the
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
    const found = await scopeLimit(() =>
      compareBooks(before, after, limits.maxCells, createDeadline(limits.timeoutMs)),
    );
    return placeDifferences(found, marks, limits.maxChanges);
  } catch (error) {
    const reason = error instanceof ScopeSkip ? error.reason : 'failed';
    logger.warn(`[checkScope] Not compared (${reason}): ${(error as Error).message}`);
    return skipScope(marks, reason);
  }
}
