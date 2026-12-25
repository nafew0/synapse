import { z } from 'zod';

/** Where a field's value may come from, tried in the order the field lists them. */
export const FormatFieldSources = ['profile', 'memory', 'kb', 'web', 'user'] as const;
export type FormatFieldSource = (typeof FormatFieldSources)[number];

/** Values worked out by the builder scripts, never written by the model. */
export const FormatComputations = [
  'words_en',
  'words_bn',
  'table_total',
  'today',
  'date_bn_over_en',
] as const;
export type FormatComputation = (typeof FormatComputations)[number];

export const FormatFieldTypes = ['text', 'number', 'date', 'choice', 'person', 'list'] as const;
export type FormatFieldType = (typeof FormatFieldTypes)[number];

export const FormatKinds = ['xlsx-cells', 'docx-layout', 'docx-fill'] as const;
export type FormatKind = (typeof FormatKinds)[number];

export const FormatStatuses = ['drafting', 'draft', 'approved', 'failed'] as const;
export type FormatStatus = (typeof FormatStatuses)[number];

/** Suggested categories; an admin may type another. */
export const FormatCategorySuggestions = [
  'letter',
  'office-order',
  'notice',
  'minutes',
  'requisition',
  'claim',
  'application',
  'other',
] as const;

export const FORMAT_USED_FOR_MAX = 300;

/** Shown with every format drafted from a PDF or a picture, whose layout is rebuilt rather than kept. */
export const FORMAT_WORD_FILE_HINT =
  'Upload the Word file if you have one: it keeps the layout exactly. A PDF or picture is rebuilt from its first page, so logos, page footers and later pages can come out differently.';

const cellRef = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/, 'a cell such as B12');
const fieldName = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/, 'snake_case field name');

export const formatFieldSchema = z.object({
  label: z.string().min(1).max(120),
  type: z.enum(FormatFieldTypes).default('text'),
  required: z.boolean().optional(),
  /**
   * Reference numbers, amounts actually claimed, approvals: only the user may give them, so their
   * source is always `user` and the builder leaves a placeholder otherwise.
   */
  neverGuess: z.boolean().optional(),
  /**
   * Reference, memo and requisition numbers: always left as a highlighted placeholder for the
   * person to type in the finished file, even when they gave a number in the chat.
   */
  blank: z.boolean().optional(),
  source: z.array(z.enum(FormatFieldSources)).max(5).default(['user']),
  computed: z.enum(FormatComputations).optional(),
  /** For amounts in words: the number field to spell out (default: the table total). */
  of: fieldName.optional(),
  /** Whole-cell or whole-line text with `{field}` slots, for labels that share a cell with a value. */
  template: z.string().max(400).optional(),
  /** Date layout (`dd/mm/yyyy`, `dd.mm.yyyy`) or `bangla-digits`. */
  format: z.string().max(40).optional(),
  /** A fixed value, `today` for dates, or the usual items of a list (e.g. a standard copy list). */
  default: z.union([z.string().max(400), z.array(z.string().max(300)).max(40)]).optional(),
  placeholder: z.string().max(80).optional(),
  /** What a web search should look for, for `web` sources. */
  hint: z.string().max(200).optional(),
  estimate: z.boolean().optional(),
  /** Choice fields: option key → cell (xlsx) or option text (docx). */
  options: z.record(z.string().max(40), z.string().max(120)).optional(),
  /** Text written into the chosen option's cell. */
  mark: z.string().max(8).optional(),
  /** xlsx: the cell this field writes. */
  cell: cellRef.optional(),
  /** The value the uploaded sample shows, used to check the format and to rebuild the sample. */
  sample: z
    .union([
      z.string().max(4000),
      z.number(),
      z.array(z.union([z.string().max(600), z.number()])).max(60),
      z.record(z.string().max(40), z.string().max(600)),
    ])
    .optional(),
});
export type TFormatField = z.infer<typeof formatFieldSchema>;

const fieldsSchema = z.record(fieldName, formatFieldSchema);

export const xlsxTableSchema = z.object({
  label: z.string().max(120).default('Items'),
  /** First and last item row of the blank form, e.g. "12:17". */
  rows: z.string().regex(/^[1-9][0-9]{0,5}:[1-9][0-9]{0,5}$/),
  /** Column letter → column field name. */
  columns: z.record(z.string().regex(/^[A-Z]{1,3}$/), fieldName),
  fields: fieldsSchema,
  /** Columns whose formulas are kept and copied to every item row. */
  keepFormulas: z.array(z.string().regex(/^[A-Z]{1,3}$/)).default([]),
  /** Column whose values sum to the table total, for `table_total`. */
  totalColumn: z
    .string()
    .regex(/^[A-Z]{1,3}$/)
    .optional(),
  /** Column numbered 1, 2, 3… */
  serialColumn: z
    .string()
    .regex(/^[A-Z]{1,3}$/)
    .optional(),
});

export const xlsxFormatSpecSchema = z.object({
  kind: z.literal('xlsx-cells'),
  sheet: z.string().min(1).max(31),
  /** Other sheets of the upload, removed from every filled copy. */
  dropSheets: z.array(z.string().max(31)).default([]),
  fields: fieldsSchema,
  table: xlsxTableSchema.optional(),
  /** Cells holding the previous user's sample data, emptied before filling. */
  clear: z.array(cellRef).default([]),
});
export type TXlsxFormatSpec = z.infer<typeof xlsxFormatSpecSchema>;

const align = z.enum(['left', 'center', 'right', 'justify']);

/**
 * Sizes and distances read off a page are estimates: one out of range is clamped into it, or
 * replaced by the fallback when the edge would be a poor guess, rather than failing the draft.
 */
const measure = (min: number, max: number, fallback?: number) =>
  z.preprocess((value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || (value >= min && value <= max)) {
      return value;
    }
    return fallback ?? Math.min(max, Math.max(min, value));
  }, z.number().min(min).max(max));

const letterheadLineSchema = z.object({
  text: z.string().min(1).max(200),
  bold: z.boolean().optional(),
  sizePt: measure(6, 36).optional(),
});

export const docxBlockSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ref_date'),
    refPrefix: z.string().max(200).default(''),
    refField: fieldName,
    dateLabel: z.string().max(40).default('Date:'),
    dateField: fieldName,
    dateStyle: z.enum(['single', 'bangla_over_gregorian']).default('single'),
  }),
  z.object({
    kind: z.literal('title'),
    text: z.string().max(200).optional(),
    field: fieldName.optional(),
    bold: z.boolean().default(true),
    underline: z.boolean().default(false),
    sizePt: measure(8, 28).optional(),
  }),
  z.object({ kind: z.literal('paragraphs'), field: fieldName, align: align.default('justify') }),
  z.object({
    kind: z.literal('text'),
    text: z.string().min(1).max(600),
    align: align.default('left'),
    bold: z.boolean().optional(),
    underline: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('signature'),
    field: fieldName,
    align: z.enum(['left', 'right']).default('right'),
    lines: z
      .array(z.enum(['name', 'designation', 'department', 'organisation', 'phone', 'email']))
      .default(['name', 'designation']),
    signSpaceMm: measure(0, 40).default(12),
  }),
  z.object({
    kind: z.literal('address'),
    field: fieldName,
    lines: z
      .array(z.enum(['name', 'designation', 'department', 'organisation', 'phone', 'email']))
      .default(['name', 'designation', 'organisation']),
  }),
  z.object({
    kind: z.literal('list'),
    field: fieldName,
    heading: z.string().max(300).optional(),
    headingBold: z.boolean().default(true),
    headingUnderline: z.boolean().default(false),
    numbering: z.enum(['bangla', 'latin', 'none']).default('latin'),
  }),
  z.object({ kind: z.literal('spacer'), mm: measure(1, 60) }),
]);
export type TDocxBlock = z.infer<typeof docxBlockSchema>;

export const docxFormatSpecSchema = z.object({
  kind: z.literal('docx-layout'),
  lang: z.enum(['en', 'bn']).default('en'),
  page: z
    .object({
      size: z.enum(['A4', 'Letter', 'Legal']).default('A4'),
      marginsMm: z
        .tuple([measure(5, 50), measure(5, 50), measure(5, 50), measure(5, 50)])
        .default([20, 20, 20, 25]),
      sizePt: measure(8, 16, 12).default(12),
    })
    .prefault({}),
  letterhead: z.object({
    /** Asset file name of the logo, cropped at drafting. */
    logo: z.string().max(80).optional(),
    logoAlign: z.enum(['left', 'center', 'right']).default('left'),
    logoWidthMm: measure(5, 60).default(18),
    logoCaption: z.array(z.string().max(120)).max(4).default([]),
    lines: z.array(letterheadLineSchema).max(8).default([]),
    ruleBelow: z.boolean().default(true),
  }),
  blocks: z.array(docxBlockSchema).min(1).max(40),
  fields: fieldsSchema,
});
export type TDocxFormatSpec = z.infer<typeof docxFormatSpecSchema>;

/** Which part of the Word file an edit is in: the body (the default), a header or a footer. */
const docxPart = z
  .string()
  .regex(/^(body|header\d{0,3}|footer\d{0,3})$/)
  .optional();

/**
 * One change to the uploaded Word file. Paragraphs are numbered in document order over every
 * `w:p` of their part (table cells and text boxes included), as `readDocx` lists them.
 */
export const docxEditSchema = z.discriminatedUnion('mode', [
  z.object({
    /** Replaces `find` (the previous document's value) inside the paragraph, or the whole text. */
    mode: z.literal('text'),
    part: docxPart,
    paragraph: z.number().int().min(0),
    find: z.string().max(2000).optional(),
    field: fieldName,
    /** For a date field: which way this spot writes it. */
    dateStyle: z.enum(['field', 'bangla_calendar', 'gregorian_long']).default('field'),
  }),
  z.object({
    /** The body: the value's paragraphs (split on blank lines) take this paragraph's format. */
    mode: z.literal('paragraphs'),
    part: docxPart,
    paragraph: z.number().int().min(0),
    /** Other paragraphs of the previous body, removed. */
    also: z.array(z.number().int().min(0)).max(60).default([]),
    field: fieldName,
  }),
  z.object({
    /** A numbered list (copy list, attendees): one copy of this paragraph per item. */
    mode: z.literal('list'),
    part: docxPart,
    paragraph: z.number().int().min(0),
    also: z.array(z.number().int().min(0)).max(80).default([]),
    field: fieldName,
  }),
  z.object({
    /** A paragraph to delete, such as a handwritten note typed into the sample. */
    mode: z.literal('remove'),
    part: docxPart,
    paragraph: z.number().int().min(0),
  }),
]);
export type TDocxEdit = z.infer<typeof docxEditSchema>;

/** A Word file kept as uploaded and changed in place: the exact layout, letterhead and fonts. */
export const docxFillSpecSchema = z.object({
  kind: z.literal('docx-fill'),
  lang: z.enum(['en', 'bn']).default('en'),
  edits: z.array(docxEditSchema).min(1).max(120),
  /** Pictures in the body to delete (seals, signature images), by their number in the listing. */
  dropImages: z.array(z.number().int().min(0)).max(20).default([]),
  fields: fieldsSchema,
});
export type TDocxFillFormatSpec = z.infer<typeof docxFillSpecSchema>;

export const formatSpecSchema = z.discriminatedUnion('kind', [
  xlsxFormatSpecSchema,
  docxFormatSpecSchema,
  docxFillSpecSchema,
]);
export type TFormatSpec = z.infer<typeof formatSpecSchema>;

/** A format as the admin API returns it. */
export interface TKbFormat {
  id: string;
  documentId: string;
  version: number;
  kind: FormatKind | null;
  status: FormatStatus;
  name: string;
  category: string;
  usedFor: string;
  spec: TFormatSpec | null;
  assets: string[];
  error: string | null;
  /** What the upload check could not settle, for the admin to look at before approving. */
  checks: string[];
  approvedAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface TKbFormatUpdate {
  name?: string;
  category?: string;
  usedFor?: string;
  spec?: TFormatSpec;
}
