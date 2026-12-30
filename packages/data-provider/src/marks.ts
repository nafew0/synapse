import { z } from 'zod';

export const MARK_LIMITS = {
  /** Marks on one message. */
  marks: 20,
  /** Different files the marks of one message may point at. */
  files: 1,
  /** Characters of a Word mark's `quote` and `paragraph`. */
  text: 1500,
  /** Characters of the user's comment on one mark. */
  note: 500,
  sheetName: 255,
  /** Characters of a text the app gives a preview page to show. */
  label: 60,
  shapes: 50,
  /** Smallest width or height of an `area` mark, as a fraction of the page. */
  areaSide: 0.02,
} as const;

export const MARK_KINDS = ['cells', 'text', 'shape', 'area'] as const;
export type FileMarkKind = (typeof MARK_KINDS)[number];

const EXCEL_MAX_ROW = 1_048_576;
const EXCEL_MAX_COLUMN = 16_384;
const CELL_RANGE_PATTERN = /^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/;

/** A block of cells, 1-based and inclusive. */
export type CellBounds = { top: number; left: number; bottom: number; right: number };

const columnNumber = (letters: string): number => {
  let column = 0;
  for (let i = 0; i < letters.length; i++) {
    column = column * 26 + letters.charCodeAt(i) - 64;
  }
  return column;
};

/**
 * `B2` or `B2:D9` as numbers, or null when it is not an upper-case A1 range written from its
 * top-left to its bottom-right cell within Excel's sheet size.
 */
export function parseCellRange(range: string): CellBounds | null {
  const match = CELL_RANGE_PATTERN.exec(range);
  if (!match) {
    return null;
  }
  const [, left, top, right = left, bottom = top] = match;
  const bounds: CellBounds = {
    top: Number(top),
    left: columnNumber(left),
    bottom: Number(bottom),
    right: columnNumber(right),
  };
  const ordered = bounds.top <= bounds.bottom && bounds.left <= bounds.right;
  const inside = bounds.bottom <= EXCEL_MAX_ROW && bounds.right <= EXCEL_MAX_COLUMN;
  return ordered && inside ? bounds : null;
}

export const cellRangeSchema = z
  .string()
  .max(21)
  .refine((range) => parseCellRange(range) != null, 'Not a valid cell range');

const REMOVED_CHARACTERS = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const SPACE_RUNS = /[\t-\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;

/**
 * Text of a Word paragraph in the form the preview page, the server and the skill scripts compare:
 * 1. Unicode NFC.
 * 2. Remove zero-width characters (U+200B-U+200D, U+2060, U+FEFF) and soft hyphens (U+00AD).
 * 3. Turn every space, tab, line break (U+0009-U+000D), U+00A0, U+1680, U+2000-U+200A, U+2028,
 *    U+2029, U+202F, U+205F and U+3000 into a space.
 * 4. Collapse runs of spaces to one.
 * 5. Trim.
 */
export function normalizeMarkText(text: string): string {
  return text.normalize('NFC').replace(REMOVED_CHARACTERS, '').replace(SPACE_RUNS, ' ').trim();
}

const position = z.number().int().min(1).max(1_000_000);
const fraction = z.number().min(0).max(1);

const cellsPlace = z.object({
  kind: z.literal('cells'),
  sheet: z.string().min(1).max(MARK_LIMITS.sheetName),
  range: cellRangeSchema,
});

const textPlace = z.object({
  kind: z.literal('text'),
  quote: z.string().min(1).max(MARK_LIMITS.text),
  paragraph: z.string().min(1).max(MARK_LIMITS.text),
  /** Which one, from 1, when several paragraphs have the same text. */
  occurrence: position,
});

const shapePlace = z.object({
  kind: z.literal('shape'),
  /** Position in the deck, from 1; not the number in the slide's part name. */
  slide: position,
  shapeIds: z.array(z.number().int().min(0)).min(1).max(MARK_LIMITS.shapes),
});

const areaPlace = z.object({
  kind: z.literal('area'),
  page: position,
  /** Left, top, width and height as fractions of the page. */
  rect: z.tuple([fraction, fraction, fraction, fraction]),
});

/** Where in a file a mark sits. A preview page sends this; it does not know the file's id. */
export const markPlaceSchema = z.discriminatedUnion('kind', [
  cellsPlace,
  textPlace,
  shapePlace,
  areaPlace,
]);
export type MarkPlace = z.infer<typeof markPlaceSchema>;

/** The part of the real file a mark points at, found by the server. `cells` marks need none. */
export const markTargetSchema = z.object({
  /** Slide part name, such as `ppt/slides/slide7.xml`. */
  part: z.string().max(255).optional(),
  /** Paragraph number in `word/document.xml`, from 1. */
  paragraph: position.optional(),
  /** Pixel size of the picture an `area` mark is on; absent when the file is not a picture. */
  image: z.object({ width: position, height: position }).optional(),
});
export type MarkTarget = z.infer<typeof markTargetSchema>;

const markFields = {
  file_id: z.string().min(1).max(128),
  /** What the user asks for in this part. */
  note: z.string().trim().max(MARK_LIMITS.note).optional(),
  /** Set by the server, such as `Sheet1!B2:D9` or `“within 30 days”`. A value from the client is replaced. */
  label: z.string().max(512).optional(),
  /** Set by the server: the file's name in the sandbox. A value from the client is replaced. */
  filename: z.string().max(1024).optional(),
  /** Set by the server. A value from the client is replaced. */
  target: markTargetSchema.optional(),
};

/** One part of a file the user marked in its preview, with their comment on it. */
export const fileMarkSchema = z.discriminatedUnion('kind', [
  cellsPlace.extend(markFields),
  textPlace.extend(markFields),
  shapePlace.extend(markFields),
  areaPlace.extend(markFields),
]);
export type FileMark = z.infer<typeof fileMarkSchema>;
export type FileMarkOf<K extends FileMarkKind> = Extract<FileMark, { kind: K }>;

/** The marks of one message. */
export const fileMarksSchema = z
  .array(fileMarkSchema)
  .min(1)
  .max(MARK_LIMITS.marks)
  .refine(
    (marks) => new Set(marks.map((mark) => mark.file_id)).size <= MARK_LIMITS.files,
    'Marks must all be in one file',
  );

/** Whether marks alone are enough to send a message that has no text. */
export const hasMarkNotes = (marks?: Pick<FileMark, 'note'>[] | null): boolean =>
  marks?.some((mark) => (mark.note ?? '').trim().length > 0) ?? false;

/** Why the server refused a message's marks; sent as `reason` beside `code: invalid_file_mark`. */
export enum FileMarkRejection {
  DISABLED = 'disabled',
  UNSUPPORTED_AGENT = 'unsupported_agent',
  INVALID = 'invalid',
  TOO_MANY_MARKS = 'too_many_marks',
  TOO_MANY_FILES = 'too_many_files',
  FILE_NOT_FOUND = 'file_not_found',
  FILE_UNREADABLE = 'file_unreadable',
  FILE_TOO_LARGE = 'file_too_large',
  UNSUPPORTED_FILE = 'unsupported_file',
  SHEET_NOT_FOUND = 'sheet_not_found',
  RANGE_NOT_FOUND = 'range_not_found',
  TEXT_NOT_FOUND = 'text_not_found',
  /** Several places have the text, so the server cannot tell which one was marked. */
  TEXT_AMBIGUOUS = 'text_ambiguous',
}

/** On every message between a preview page and the app, so other `postMessage` traffic is ignored. */
export const MARK_MESSAGE_SOURCE = 'lc-mark';
export const MARK_PROTOCOL_VERSION = 1;

/** Why a page cannot offer a comment on what is selected in it. */
export const MARK_REFUSALS = ['several_paragraphs', 'outside_body', 'too_long'] as const;
export type MarkRefusal = (typeof MARK_REFUSALS)[number];

const envelope = {
  source: z.literal(MARK_MESSAGE_SOURCE),
  version: z.literal(MARK_PROTOCOL_VERSION),
};
type MarkEnvelope = {
  source: typeof MARK_MESSAGE_SOURCE;
  version: typeof MARK_PROTOCOL_VERSION;
};

/** Messages a preview page sends to the app. The page is untrusted: parse before use. */
export const markPageMessageSchema = z.discriminatedUnion('type', [
  z.object({
    ...envelope,
    type: z.literal('ready'),
    kinds: z.array(z.enum(MARK_KINDS)).min(1).max(MARK_KINDS.length),
  }),
  z.object({
    ...envelope,
    type: z.literal('selection'),
    mark: markPlaceSchema,
    /** The user asked to comment on the selection; without it, they only selected. */
    commit: z.boolean().optional(),
  }),
  z.object({ ...envelope, type: z.literal('cleared') }),
  z.object({ ...envelope, type: z.literal('refused'), reason: z.enum(MARK_REFUSALS) }),
]);
export type MarkPageMessage = z.infer<typeof markPageMessageSchema>;

/** The page's message, or null for anything else that arrives on `message`. */
export function parseMarkPageMessage(data: unknown): MarkPageMessage | null {
  const parsed = markPageMessageSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/** An outline for a mark waiting to be sent, with the number shown on it. */
export type MarkPin = { number: number; mark: MarkPlace };

/**
 * An outline for a part this version changed. Several items may carry one number; an item
 * without a number is a change no comment asked for.
 */
export type MarkHighlight = { number?: number; mark: MarkPlace };

/** Texts a preview page shows, in the user's language: the page has no translations of its own. */
export const markLabelsSchema = z.object({
  /** On the button beside the selected part. */
  comment: z.string().trim().min(1).max(MARK_LIMITS.label),
});
export type MarkLabels = z.infer<typeof markLabelsSchema>;

/** The labels, trimmed, or undefined when they do not fit; the page then shows an icon alone. */
export function parseMarkLabels(labels: MarkLabels): MarkLabels | undefined {
  const parsed = markLabelsSchema.safeParse(labels);
  return parsed.success ? parsed.data : undefined;
}

/** What an app message says, without the fields that identify the channel. */
export type MarkAppBody =
  | { type: 'mode'; on: boolean; labels?: MarkLabels }
  | { type: 'draft'; mark: MarkPlace | null }
  | { type: 'pins'; items: MarkPin[] }
  | { type: 'highlight'; items: MarkHighlight[] }
  | { type: 'focus'; number: number };

/**
 * Messages the app sends to a preview page. `mode` offers commenting on what is selected; `draft`
 * names the part whose comment box is open, which needs no such offer. `pins` and `highlight` replace the previous list;
 * `focus` scrolls the pin, or else the highlight, with that number into view.
 */
export type MarkAppMessage = MarkEnvelope & MarkAppBody;
