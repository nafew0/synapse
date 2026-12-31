import { formatSpecSchema, FormatFieldSources } from 'librechat-data-provider';
import type { FormatFieldSource, TFormatField, TFormatSpec } from 'librechat-data-provider';
import type { DocxParagraph } from './docx';
import { tagWordFile, wordParagraphs } from './template';
import { checkWordEdits } from './draft';
import { readDocx } from './docx';

type WordFillSpec = Extract<TFormatSpec, { kind: 'docx-fill' }>;
type SheetSpec = Extract<TFormatSpec, { kind: 'xlsx-cells' }>;

/** A change to a format's fields the admin asked for that cannot be made; the message is for them. */
export class FieldChangeError extends Error {}

/** What the admin says about a field: its label, where its value comes from, and how it is filled. */
export interface FieldDetails {
  label: string;
  source?: FormatFieldSource[];
  /** Left as a highlighted placeholder to type in the finished file. */
  blank?: boolean;
}

/**
 * Text the admin selected in the template preview. `paragraph` is that paragraph's whole text as
 * the template has it (tags included), `occurrence` which of the identical paragraphs it is, and
 * `offset` where the selection starts in it.
 */
export interface WordSelection {
  text: string;
  paragraph: string;
  occurrence: number;
  offset: number;
}

const TAG = /\{\{.*?\}\}|\{%.*?%\}/g;
const CELL = /^[A-Z]{1,3}[1-9][0-9]{0,5}$/;
const LABEL_MAX = 120;
const TEXT_MAX = 300;

/** A snake_case name from the label, unique among the format's fields; Bangla labels get `field_N`. */
export function fieldNameFor(label: string, taken: Set<string>): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 40);
  const base = slug || 'field';
  if (!taken.has(base) && slug) {
    return base;
  }
  let n = 2;
  while (taken.has(`${base}_${n}`)) {
    n += 1;
  }
  return `${base}_${n}`;
}

/** The field as the spec stores it: a blank is only ever typed in by the person. */
export function fieldFrom(details: FieldDetails, extra: Partial<TFormatField> = {}): TFormatField {
  const label = details.label.trim();
  if (!label) {
    throw new FieldChangeError('Give the field a label');
  }
  if (label.length > LABEL_MAX) {
    throw new FieldChangeError(`Keep the label to ${LABEL_MAX} characters`);
  }
  const sources = (details.source ?? ['user']).filter((source) =>
    (FormatFieldSources as readonly string[]).includes(source),
  );
  return {
    ...extra,
    label,
    type: extra.type ?? 'text',
    source: details.blank || sources.length === 0 ? ['user'] : sources,
    ...(details.blank ? { blank: true } : {}),
  };
}

/** Parses the changed spec the same way an admin edit is parsed, so a bad change never saves. */
function valid(spec: TFormatSpec): TFormatSpec {
  const parsed = formatSpecSchema.safeParse(spec);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new FieldChangeError(
      `That change would break the template: ${issue.path.join('.')}: ${issue.message}`,
    );
  }
  return parsed.data;
}

/**
 * Body paragraphs the template no longer has: what `tagWordFile` removes. A paragraph alone in its
 * table cell is emptied, not removed, so the cell keeps its place.
 */
function removedParagraphs(spec: WordFillSpec, paragraphs: DocxParagraph[]): Set<number> {
  const cells = new Map<string, number>();
  for (const paragraph of paragraphs) {
    if (paragraph.cell) {
      cells.set(paragraph.cell, (cells.get(paragraph.cell) ?? 0) + 1);
    }
  }
  const removed = new Set<number>();
  const remove = (index: number) => {
    const cell = paragraphs[index]?.cell;
    if (!cell || (cells.get(cell) ?? 0) > 1) {
      removed.add(index);
    }
  };
  for (const edit of spec.edits) {
    if (edit.part) {
      continue;
    }
    if (edit.mode === 'remove') {
      remove(edit.paragraph);
    } else if (edit.mode === 'paragraphs' || edit.mode === 'list') {
      edit.also.filter((index) => index !== edit.paragraph).forEach(remove);
    }
  }
  return removed;
}

/** Where the selection sits in the uploaded file: the paragraph number the spec's edits use. */
async function locate(
  original: Buffer,
  template: Buffer,
  spec: WordFillSpec,
  selection: WordSelection,
): Promise<number> {
  const text = selection.text;
  if (!text.trim() || text.length > TEXT_MAX || /[\r\n]/.test(text)) {
    throw new FieldChangeError(`Select some text within one line, at most ${TEXT_MAX} characters`);
  }
  const lines = await wordParagraphs(template);
  const matches = lines.flatMap((line, index) => (line === selection.paragraph ? [index] : []));
  const at = matches[selection.occurrence];
  if (at === undefined) {
    throw new FieldChangeError(
      'The template has changed since you opened it. Open the preview again.',
    );
  }
  const line = lines[at];
  const { offset } = selection;
  if (line.slice(offset, offset + text.length) !== text) {
    throw new FieldChangeError(
      'The template has changed since you opened it. Open the preview again.',
    );
  }
  for (const tag of line.matchAll(TAG)) {
    const start = tag.index ?? 0;
    if (offset < start + tag[0].length && offset + text.length > start) {
      throw new FieldChangeError('Part of that text is already a field');
    }
  }
  if (line.indexOf(text) !== offset) {
    throw new FieldChangeError(
      'That text also appears earlier in the same paragraph. Select a longer piece so it is the only one.',
    );
  }
  const listing = await readDocx(original);
  const removed = removedParagraphs(spec, listing.paragraphs);
  const kept = listing.paragraphs
    .map((paragraph) => paragraph.index)
    .filter((index) => !removed.has(index));
  if (kept.length !== lines.length) {
    throw new FieldChangeError(
      'This Word file cannot take new fields here. Draft it again instead.',
    );
  }
  return kept[at];
}

/**
 * Adds a field over text the admin selected in a Word template. The edit goes last, so it finds
 * its text in the paragraph as the template already has it, and the template is tagged again
 * from the uploaded file.
 */
export async function addWordField(input: {
  original: Buffer;
  template: Buffer;
  spec: WordFillSpec;
  selection: WordSelection;
  details: FieldDetails;
}): Promise<{ spec: TFormatSpec; buffer: Buffer; field: string }> {
  const { original, spec, selection } = input;
  const paragraph = await locate(original, input.template, spec, selection);
  const field = fieldNameFor(input.details.label, new Set(Object.keys(spec.fields)));
  const next = valid({
    ...spec,
    edits: [
      ...spec.edits,
      { mode: 'text', paragraph, find: selection.text, field, dateStyle: 'field' },
    ],
    fields: { ...spec.fields, [field]: fieldFrom(input.details, { sample: selection.text }) },
  }) as WordFillSpec;
  const problems = checkWordEdits(next, await readDocx(original));
  if (problems.length) {
    throw new FieldChangeError(
      'That text cannot be found in the uploaded file. Select a different piece.',
    );
  }
  const made = await tagWordFile(original, next);
  if (!made.spots.some((spot) => spot.field === field)) {
    throw new FieldChangeError(
      'That text cannot be found in the uploaded file. Select a different piece.',
    );
  }
  return { spec: next, buffer: made.buffer, field };
}

/** Adds a field that writes one cell of an Excel form. */
export function addSheetField(
  spec: SheetSpec,
  cell: string,
  details: FieldDetails,
): {
  spec: TFormatSpec;
  field: string;
} {
  if (!CELL.test(cell)) {
    throw new FieldChangeError('Pick one cell of the form');
  }
  if (Object.values(spec.fields).some((field) => field.cell === cell)) {
    throw new FieldChangeError(`${cell} is already a field`);
  }
  const rows = spec.table?.rows.split(':').map(Number);
  const row = Number(cell.replace(/^[A-Z]+/, ''));
  const column = cell.replace(/[0-9]+$/, '');
  if (rows && row >= rows[0] && row <= rows[1] && spec.table?.columns[column]) {
    throw new FieldChangeError(
      `${cell} is in the item table, which Synapse already fills row by row`,
    );
  }
  const field = fieldNameFor(details.label, new Set(Object.keys(spec.fields)));
  const next = valid({
    ...spec,
    fields: { ...spec.fields, [field]: fieldFrom(details, { cell }) },
    clear: spec.clear.filter((cleared) => cleared !== cell),
  });
  return { spec: next, field };
}

/** Changes a field's label, source or blank flag; its place in the file stays. */
export function updateField(spec: TFormatSpec, name: string, details: FieldDetails): TFormatSpec {
  if (spec.kind === 'docx-layout') {
    throw new FieldChangeError('Fields of a rebuilt layout cannot be changed here');
  }
  const current = spec.fields[name];
  if (!current) {
    throw new FieldChangeError('That field is not in this template');
  }
  const { blank: _blank, ...rest } = current;
  const changed = fieldFrom(
    {
      label: details.label ?? current.label,
      source: details.source ?? current.source,
      blank: details.blank ?? current.blank,
    },
    rest,
  );
  return valid({ ...spec, fields: { ...spec.fields, [name]: changed } });
}

/**
 * Takes a field out: its spots go back to the uploaded file's own text, which then stays fixed.
 * A Word format needs at least one field left.
 */
export function removeField(spec: TFormatSpec, name: string): TFormatSpec {
  if (spec.kind === 'docx-layout') {
    throw new FieldChangeError('Fields of a rebuilt layout cannot be changed here');
  }
  if (!spec.fields[name]) {
    throw new FieldChangeError('That field is not in this template');
  }
  const fields = Object.fromEntries(Object.entries(spec.fields).filter(([key]) => key !== name));
  if (spec.kind === 'xlsx-cells') {
    return valid({ ...spec, fields });
  }
  const edits = spec.edits.filter((edit) => edit.mode === 'remove' || edit.field !== name);
  if (!edits.some((edit) => edit.mode !== 'remove')) {
    throw new FieldChangeError('A template needs at least one field');
  }
  return valid({ ...spec, edits, fields });
}

/** Tags the uploaded Word file again after a field was changed or removed. */
export async function retagWordFile(original: Buffer, spec: TFormatSpec): Promise<Buffer> {
  if (spec.kind !== 'docx-fill') {
    throw new FieldChangeError('Only a Word template has a template file');
  }
  return (await tagWordFile(original, spec)).buffer;
}
