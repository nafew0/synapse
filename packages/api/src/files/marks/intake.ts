import { logger } from '@librechat/data-schemas';
import {
  MARK_LIMITS,
  parseCellRange,
  fileMarksSchema,
  FileMarkRejection,
} from 'librechat-data-provider';
import type { FileMark, FileMarkOf } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import { officeHtmlBucket } from '../documents/html';
import { MAX_TEXT_EXTRACT_BYTES } from '../code/extract';
import { createCellsCheck, readBook } from './cells';

export interface FileMarkDeps {
  userId: string;
  /** The conversation the message is sent in; a new one has no files that could be marked. */
  conversationId?: string | null;
  /** Finds a file by id among the user's own. The query itself must be limited to that user. */
  findFile: (file_id: string, userId: string) => Promise<IMongoFile | null | undefined>;
  readBytes: (file: IMongoFile) => Promise<Buffer>;
}

export type FileMarkResult =
  | { ok: true; marks: FileMark[] }
  | { ok: false; reason: FileMarkRejection; message: string };

const MESSAGES: Record<FileMarkRejection, string> = {
  [FileMarkRejection.DISABLED]: 'Marking parts of a file is turned off.',
  [FileMarkRejection.UNSUPPORTED_AGENT]:
    'This assistant cannot edit files, so it cannot use marked parts.',
  [FileMarkRejection.INVALID]: 'A marked part is not valid. Mark it again.',
  [FileMarkRejection.TOO_MANY_MARKS]: `A message can carry at most ${MARK_LIMITS.marks} marked parts.`,
  [FileMarkRejection.TOO_MANY_FILES]: 'All marked parts of a message must be in the same file.',
  [FileMarkRejection.FILE_NOT_FOUND]: 'The marked file is not in this conversation.',
  [FileMarkRejection.FILE_UNREADABLE]: 'The marked file could not be read.',
  [FileMarkRejection.FILE_TOO_LARGE]: 'The marked file is too large to edit by marking parts.',
  [FileMarkRejection.UNSUPPORTED_FILE]: 'Marking parts is not supported yet for this file type.',
  [FileMarkRejection.SHEET_NOT_FOUND]:
    'A marked sheet is not in the file. It may have changed since you marked it.',
  [FileMarkRejection.RANGE_NOT_FOUND]:
    'Marked cells are not in the sheet. It may have changed since you marked them.',
};

export const rejectMarks = (reason: FileMarkRejection): Extract<FileMarkResult, { ok: false }> => ({
  ok: false,
  reason,
  message: MESSAGES[reason],
});

function invalidReason(raw: unknown): FileMarkRejection {
  if (!Array.isArray(raw)) {
    return FileMarkRejection.INVALID;
  }
  if (raw.length > MARK_LIMITS.marks) {
    return FileMarkRejection.TOO_MANY_MARKS;
  }
  const fileIds = new Set(raw.map((mark: Partial<FileMark> | null) => mark?.file_id));
  return fileIds.size > MARK_LIMITS.files
    ? FileMarkRejection.TOO_MANY_FILES
    : FileMarkRejection.INVALID;
}

/** `B2:B2` as `B2`, so both ways of writing one cell count as the same part. */
function shortRange(range: string): string {
  const bounds = parseCellRange(range);
  const single = bounds?.top === bounds?.bottom && bounds?.left === bounds?.right;
  return single ? range.split(':')[0] : range;
}

/**
 * Joins the notes of marks on the same cells. When the joined note would pass the limit for one
 * note the marks stay apart, so a saved message can always be sent again.
 */
function mergeMarks(marks: FileMarkOf<'cells'>[]): FileMarkOf<'cells'>[] {
  const merged: FileMarkOf<'cells'>[] = [];
  const positions = new Map<string, number>();
  for (const mark of marks) {
    const key = JSON.stringify([mark.sheet, mark.range]);
    const position = positions.get(key);
    const known = position == null ? undefined : merged[position];
    const notes = [known?.note, mark.note].filter(Boolean);
    const note = [...new Set(notes)].join('\n');
    if (position == null || known == null || note.length > MARK_LIMITS.note) {
      positions.set(key, merged.length);
      merged.push(mark);
      continue;
    }
    merged[position] = { ...known, ...(note && { note }) };
  }
  return merged;
}

const toSavedMark = (
  { kind, file_id, sheet, range, note }: FileMarkOf<'cells'>,
  filename: string,
): FileMarkOf<'cells'> => ({
  kind,
  file_id,
  sheet,
  range: shortRange(range),
  ...(note && { note }),
  label: `${sheet}!${shortRange(range)}`,
  filename,
});

async function readMarkedBook(file: IMongoFile, readBytes: FileMarkDeps['readBytes']) {
  try {
    const bytes = await readBytes(file);
    return bytes.length > MAX_TEXT_EXTRACT_BYTES
      ? FileMarkRejection.FILE_TOO_LARGE
      : await readBook(bytes);
  } catch (error) {
    logger.warn(`[getReferencedMarks] Could not read file ${file.file_id}:`, error);
    return FileMarkRejection.FILE_UNREADABLE;
  }
}

/**
 * Checks the marks sent with a message against the user's own file: shape and limits, that the
 * file belongs to the user and to this conversation, and that each marked part exists in it.
 * Accepted marks carry the server's `label` and `filename`, never the client's.
 */
export async function getReferencedMarks(
  raw: unknown,
  { userId, conversationId, findFile, readBytes }: FileMarkDeps,
): Promise<FileMarkResult> {
  const parsed = fileMarksSchema.safeParse(raw);
  if (!parsed.success) {
    return rejectMarks(invalidReason(raw));
  }

  const file = await findFile(parsed.data[0].file_id, userId);
  if (!file || !conversationId || file.conversationId !== conversationId) {
    return rejectMarks(FileMarkRejection.FILE_NOT_FOUND);
  }

  const cells = parsed.data.filter((mark): mark is FileMarkOf<'cells'> => mark.kind === 'cells');
  const isWorkbook = officeHtmlBucket(file.filename, file.type) === 'spreadsheet';
  if (!isWorkbook || cells.length !== parsed.data.length) {
    return rejectMarks(FileMarkRejection.UNSUPPORTED_FILE);
  }
  if (file.bytes > MAX_TEXT_EXTRACT_BYTES) {
    return rejectMarks(FileMarkRejection.FILE_TOO_LARGE);
  }

  const book = await readMarkedBook(file, readBytes);
  if (typeof book === 'string') {
    return rejectMarks(book);
  }

  const check = createCellsCheck(book);
  for (const mark of cells) {
    const reason = check(mark);
    if (reason) {
      return rejectMarks(reason);
    }
  }
  return { ok: true, marks: mergeMarks(cells.map((mark) => toSavedMark(mark, file.filename))) };
}
