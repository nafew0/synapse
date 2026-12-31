import { logger } from '@librechat/data-schemas';
import {
  MARK_LIMITS,
  parseCellRange,
  fileMarksSchema,
  normalizeMarkText,
  FileMarkRejection,
} from 'librechat-data-provider';
import type { FileMark, FileMarkOf, FileMarkKind } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { OfficeHtmlBucket } from '../documents/html';
import type { MarkedPicture } from './image/intake';
import { checkAreas, isAreaMark, isMarkablePicture, labelAreas } from './image/intake';
import { findParagraph, quoteLabel, readParagraphs } from './word/text';
import { MAX_TEXT_EXTRACT_BYTES } from '../code/extract';
import { officeHtmlBucket } from '../documents/html';
import { createCellsCheck, readBook } from './cells';
import { MAX_PICTURE_BYTES } from './image/limits';
import { DOCUMENT_PART } from './word/open';

export interface FileMarkDeps {
  userId: string;
  /** The conversation the message is sent in; a new one has no files that could be marked. */
  conversationId?: string | null;
  /** Finds a file by id among the user's own. The query itself must be limited to that user. */
  findFile: (file_id: string, userId: string) => Promise<IMongoFile | null | undefined>;
  /**
   * Whether a message of the user's conversation carries the file. Asked for pictures only: their
   * records do not always name the conversation they are in.
   */
  isInConversation: (file_id: string, userId: string, conversationId: string) => Promise<boolean>;
  readBytes: (file: IMongoFile) => Promise<Buffer>;
}

export type FileMarkResult =
  | { ok: true; marks: FileMark[]; picture?: MarkedPicture }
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
  [FileMarkRejection.UNSUPPORTED_FILE]:
    'This part of the file cannot be marked, or its file type is not supported yet.',
  [FileMarkRejection.SHEET_NOT_FOUND]:
    'A marked sheet is not in the file. It may have changed since you marked it.',
  [FileMarkRejection.RANGE_NOT_FOUND]:
    'Marked cells are not in the sheet. It may have changed since you marked them.',
  [FileMarkRejection.TEXT_NOT_FOUND]:
    'Marked text is not in the document. It may have changed since you marked it. Select the text again.',
  [FileMarkRejection.TEXT_AMBIGUOUS]:
    'Marked text appears in more than one place, so it is not clear which one you mean. Select more of its paragraph, or another part of it.',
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
 * Joins the notes of marks on the same part. When the joined note would pass the limit for one
 * note the marks stay apart, so a saved message can always be sent again.
 */
function mergeMarks<T extends FileMark>(marks: T[], partOf: (mark: T) => string): T[] {
  const merged: T[] = [];
  const positions = new Map<string, number>();
  for (const mark of marks) {
    const key = partOf(mark);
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

const toSavedCells = (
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

const toSavedText = (
  { kind, file_id, quote, paragraph, occurrence, note }: FileMarkOf<'text'>,
  filename: string,
  number: number,
): FileMarkOf<'text'> => ({
  kind,
  file_id,
  quote: normalizeMarkText(quote),
  paragraph: normalizeMarkText(paragraph),
  occurrence,
  ...(note && { note }),
  label: quoteLabel(quote),
  filename,
  target: { part: DOCUMENT_PART, paragraph: number },
});

/** The checked marks, or why they are refused. */
type CheckedMarks = FileMark[] | FileMarkRejection;

async function checkCells(
  marks: FileMarkOf<'cells'>[],
  bytes: Buffer,
  filename: string,
): Promise<CheckedMarks> {
  const check = createCellsCheck(await readBook(bytes));
  for (const mark of marks) {
    const reason = check(mark);
    if (reason) {
      return reason;
    }
  }
  const saved = marks.map((mark) => toSavedCells(mark, filename));
  return mergeMarks(saved, ({ sheet, range }) => JSON.stringify([sheet, range]));
}

async function checkText(
  marks: FileMarkOf<'text'>[],
  bytes: Buffer,
  filename: string,
): Promise<CheckedMarks> {
  const read = await readParagraphs(bytes);
  if (!read.ok) {
    return read.reason === 'too_large'
      ? FileMarkRejection.FILE_TOO_LARGE
      : FileMarkRejection.FILE_UNREADABLE;
  }
  const saved: FileMarkOf<'text'>[] = [];
  for (const mark of marks) {
    const found = findParagraph(read.texts, mark);
    if ('reason' in found) {
      return found.reason;
    }
    saved.push(toSavedText(mark, filename, found.number));
  }
  return mergeMarks(saved, ({ quote, target }) => JSON.stringify([target?.paragraph, quote]));
}

/** The kind of mark each kind of file takes; other files take none yet. */
const KINDS: Partial<Record<OfficeHtmlBucket, FileMarkKind>> = {
  spreadsheet: 'cells',
  docx: 'text',
};

const isKind =
  <K extends FileMarkKind>(kind: K) =>
  (mark: FileMark): mark is FileMarkOf<K> =>
    mark.kind === kind;

async function checkMarks(
  marks: FileMark[],
  file: IMongoFile,
  readBytes: FileMarkDeps['readBytes'],
): Promise<CheckedMarks> {
  try {
    const bytes = await readBytes(file);
    if (bytes.length > MAX_TEXT_EXTRACT_BYTES) {
      return FileMarkRejection.FILE_TOO_LARGE;
    }
    return marks[0].kind === 'text'
      ? await checkText(marks.filter(isKind('text')), bytes, file.filename)
      : await checkCells(marks.filter(isKind('cells')), bytes, file.filename);
  } catch (error) {
    logger.warn(`[getReferencedMarks] Could not read file ${file.file_id}:`, error);
    return FileMarkRejection.FILE_UNREADABLE;
  }
}

async function checkPicture(
  marks: FileMark[],
  file: IMongoFile,
  readBytes: FileMarkDeps['readBytes'],
): Promise<FileMarkResult> {
  const areas = marks.filter(isAreaMark);
  if (areas.length < marks.length) {
    return rejectMarks(FileMarkRejection.UNSUPPORTED_FILE);
  }
  if (file.bytes > MAX_PICTURE_BYTES) {
    return rejectMarks(FileMarkRejection.FILE_TOO_LARGE);
  }
  try {
    const picture = { file, bytes: await readBytes(file) };
    if (picture.bytes.length > MAX_PICTURE_BYTES) {
      return rejectMarks(FileMarkRejection.FILE_TOO_LARGE);
    }
    const checked = await checkAreas(areas, picture);
    if (typeof checked === 'string') {
      return rejectMarks(checked);
    }
    const merged = mergeMarks(checked, ({ rect }) => JSON.stringify(rect));
    return { ok: true, marks: labelAreas(merged), picture };
  } catch (error) {
    logger.warn(`[getReferencedMarks] Could not read picture ${file.file_id}:`, error);
    return rejectMarks(FileMarkRejection.FILE_UNREADABLE);
  }
}

/**
 * Checks the marks sent with a message against the user's own file: shape and limits, that the
 * file belongs to the user and to this conversation, and that each marked part exists in it.
 * Accepted marks carry the server's `label`, `filename` and `target`, never the client's.
 */
export async function getReferencedMarks(
  raw: unknown,
  { userId, conversationId, findFile, isInConversation, readBytes }: FileMarkDeps,
): Promise<FileMarkResult> {
  const parsed = fileMarksSchema.safeParse(raw);
  if (!parsed.success) {
    return rejectMarks(invalidReason(raw));
  }

  const file = await findFile(parsed.data[0].file_id, userId);
  if (!file || !conversationId) {
    return rejectMarks(FileMarkRejection.FILE_NOT_FOUND);
  }
  const isPicture = isMarkablePicture(file.type);
  const isPresent = isPicture
    ? await isInConversation(file.file_id, userId, conversationId)
    : file.conversationId === conversationId;
  if (!isPresent) {
    return rejectMarks(FileMarkRejection.FILE_NOT_FOUND);
  }
  if (isPicture) {
    return checkPicture(parsed.data, file, readBytes);
  }

  const bucket = officeHtmlBucket(file.filename, file.type);
  const kind = bucket ? KINDS[bucket] : undefined;
  if (!kind || parsed.data.some((mark) => mark.kind !== kind)) {
    return rejectMarks(FileMarkRejection.UNSUPPORTED_FILE);
  }
  if (file.bytes > MAX_TEXT_EXTRACT_BYTES) {
    return rejectMarks(FileMarkRejection.FILE_TOO_LARGE);
  }

  const marks = await checkMarks(parsed.data, file, readBytes);
  return typeof marks === 'string' ? rejectMarks(marks) : { ok: true, marks };
}
