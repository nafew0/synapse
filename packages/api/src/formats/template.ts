import JSZip from 'jszip';
import type { TFormatSpec, TFormatField } from 'librechat-data-provider';
import type { DocxMark } from './docx';
import {
  BODY,
  TOKEN,
  ATTR,
  decode,
  placeOf,
  partFile,
  FILL_FIELD,
  readDocumentXml,
  headerFooterParts,
} from './docx';

type WordSpec = Extract<TFormatSpec, { kind: 'docx-fill' }>;

/** `{{field}}`, or `{{field|bangla_calendar}}` for a date written another way at that spot. */
export const tagOf = (field: string, style?: string): string =>
  style && style !== 'field' ? `{{${field}|${style}}}` : `{{${field}}}`;

/** A number typed before a list item ("১।", "2.", "a)"), as `fill_docx.py` reads it. */
const ITEM_NUMBER = /^(\s*)([০-৯0-9]+(?:\s*-\s*[০-৯0-9]+)?|[a-zA-Z]|[ivxIVX]+)(\s*[.)।:]\s*)/;
const MIN_LEFTOVER = 3;
const MAX_LEFTOVER = 120;

interface Segment {
  /** Where `<w:t …>` starts and where its text ends, in the XML. */
  open: number;
  close: number;
  text: string;
}

interface Paragraph {
  start: number;
  end: number;
  selfClosing: boolean;
  cell?: string;
  segments: Segment[];
}

interface Indexed {
  paragraphs: Paragraph[];
  drawings: Array<{ start: number; end: number }>;
}

const encode = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Finds every paragraph, text run and drawing of `word/document.xml` by position, numbering
 * paragraphs the way `readDocumentXml` does, so the drafted edits point at the same ones.
 */
function indexDocument(xml: string): Indexed {
  const paragraphs: Paragraph[] = [];
  const drawings: Indexed['drawings'] = [];
  const open: Paragraph[] = [];
  const tables: Array<{ id: number; row: number; cell: number }> = [];
  let tableCount = 0;
  let segment: { open: number; start: number } | null = null;
  let drawingStart = -1;

  for (const match of xml.matchAll(TOKEN)) {
    const [whole, closing, tag, , selfClosing, text] = match;
    const at = match.index ?? 0;
    if (text !== undefined) {
      continue;
    }
    if (closing) {
      if (tag === 'w:p') {
        const paragraph = open.pop();
        if (paragraph) {
          paragraph.end = at + whole.length;
        }
      } else if (tag === 'w:t' && segment) {
        open[open.length - 1]?.segments.push({
          open: segment.open,
          close: at,
          text: decode(xml.slice(segment.start, at)),
        });
        segment = null;
      } else if (tag === 'w:tbl') {
        tables.pop();
      } else if (tag === 'w:drawing' && drawingStart >= 0) {
        drawings.push({ start: drawingStart, end: at + whole.length });
        drawingStart = -1;
      }
      continue;
    }
    if (tag === 'w:p') {
      const table = tables[tables.length - 1];
      const paragraph: Paragraph = {
        start: at,
        end: at + whole.length,
        selfClosing: !!selfClosing,
        cell: table ? `${table.id}:${table.row}:${table.cell}` : undefined,
        segments: [],
      };
      paragraphs.push(paragraph);
      if (!selfClosing) {
        open.push(paragraph);
      }
    } else if (tag === 'w:t' && !selfClosing) {
      segment = { open: at, start: at + whole.length };
    } else if (tag === 'w:tbl') {
      tables.push({ id: tableCount++, row: -1, cell: -1 });
    } else if (tag === 'w:tr' && tables.length) {
      tables[tables.length - 1].row += 1;
      tables[tables.length - 1].cell = -1;
    } else if (tag === 'w:tc' && tables.length) {
      tables[tables.length - 1].cell += 1;
    } else if (tag === 'w:drawing' && !selfClosing) {
      drawingStart = at;
    }
  }
  return { paragraphs, drawings };
}

export interface TaggedSpot {
  field: string;
  /** "body", "header1"… */
  part: string;
  paragraph: number;
  /** The sample's text the tag took the place of. */
  sample: string;
}

export interface WordTemplate {
  buffer: Buffer;
  /** One line per paragraph of every part, in the upload's numbering, as the template has it. */
  view: string;
  spots: TaggedSpot[];
  /** Mechanical problems: sample values still showing outside a tag. */
  problems: string[];
}

/** Where a paragraph's text changes: its segments' current texts, edited in place. */
class Editor {
  readonly texts: string[][];
  readonly removed = new Set<number>();
  readonly inserted = new Map<number, string>();

  constructor(readonly indexed: Indexed) {
    this.texts = indexed.paragraphs.map((paragraph) => paragraph.segments.map((s) => s.text));
  }

  text(index: number): string {
    return (this.texts[index] ?? []).join('') + (this.inserted.get(index) ?? '');
  }

  /** Writes `replacement` over characters begin:end, in the run that held the first of them. */
  replace(index: number, begin: number, end: number, replacement: string): void {
    const texts = this.texts[index];
    if (!texts.length) {
      this.inserted.set(index, replacement);
      return;
    }
    let position = 0;
    let placed = false;
    for (let i = 0; i < texts.length; i++) {
      const from = position;
      const to = position + texts[i].length;
      position = to;
      const touches = end > begin ? begin < to && end > from : begin >= from && begin <= to;
      if (!touches) {
        continue;
      }
      const cutFrom = Math.max(begin, from) - from;
      const cutTo = Math.min(end, to) - from;
      texts[i] = texts[i].slice(0, cutFrom) + (placed ? '' : replacement) + texts[i].slice(cutTo);
      placed = true;
      if (end <= begin) {
        break;
      }
    }
    if (!placed) {
      texts[texts.length - 1] += replacement;
    }
  }

  remove(index: number): void {
    const paragraph = this.indexed.paragraphs[index];
    const cellmates = paragraph.cell
      ? this.indexed.paragraphs.filter((other) => other.cell === paragraph.cell).length
      : 0;
    if (cellmates === 1) {
      this.texts[index] = this.texts[index].map(() => '');
      return;
    }
    this.removed.add(index);
  }

  /** The XML with every change applied, from the end backwards so positions stay valid. */
  write(xml: string, dropDrawings: number[]): string {
    const { paragraphs, drawings } = this.indexed;
    const gone = [...this.removed].map((index) => paragraphs[index]);
    const inside = (start: number) => gone.some((p) => start > p.start && start < p.end);
    const splices: Array<{ start: number; end: number; text: string }> = gone
      .filter((paragraph) => !inside(paragraph.start))
      .map(({ start, end }) => ({ start, end, text: '' }));
    paragraphs.forEach((paragraph, index) => {
      if (this.removed.has(index) || inside(paragraph.start)) {
        return;
      }
      paragraph.segments.forEach((segment, i) => {
        if (this.texts[index][i] !== segment.text) {
          splices.push({
            start: segment.open,
            end: segment.close,
            text: `<w:t xml:space="preserve">${encode(this.texts[index][i])}`,
          });
        }
      });
      const insert = this.inserted.get(index);
      if (insert === undefined) {
        return;
      }
      const run = `<w:r><w:t xml:space="preserve">${encode(insert)}</w:t></w:r>`;
      if (paragraph.selfClosing) {
        const open = xml.slice(paragraph.start, paragraph.end).replace(/\s*\/>$/, '>');
        splices.push({ start: paragraph.start, end: paragraph.end, text: `${open}${run}</w:p>` });
      } else {
        const at = paragraph.end - '</w:p>'.length;
        splices.push({ start: at, end: at, text: run });
      }
    });
    for (const index of dropDrawings) {
      const drawing = drawings[index];
      if (drawing && !inside(drawing.start)) {
        splices.push({ start: drawing.start, end: drawing.end, text: '' });
      }
    }
    return splices
      .sort((a, b) => b.start - a.start)
      .reduce((out, { start, end, text }) => out.slice(0, start) + text + out.slice(end), xml);
  }
}

const listingLine = (index: number, editor: Editor): string =>
  editor.removed.has(index)
    ? `P${index}: (removed)`
    : `P${index}: ${JSON.stringify(editor.text(index))}`;

interface PartDoc {
  name: string;
  xml: string;
  editor: Editor;
}

/** Sample values that still show outside a tag: a spot the spec missed. */
function findLeftovers(docs: PartDoc[], spots: TaggedSpot[]): string[] {
  const places = docs.flatMap(({ name, editor }) =>
    editor.texts
      .map((_, index) => index)
      .filter((index) => !editor.removed.has(index))
      .map((index) => ({
        where: placeOf(name, index),
        text: editor.text(index).replace(/\{\{[^}]*\}\}/g, ''),
      })),
  );
  const problems = new Set<string>();
  for (const spot of spots) {
    const sample = spot.sample.trim();
    if (
      sample.length < MIN_LEFTOVER ||
      sample.length > MAX_LEFTOVER ||
      (/^[\d০-৯\s.,/-]+$/.test(sample) && sample.length < 6)
    ) {
      continue;
    }
    for (const place of places) {
      if (place.text.includes(sample)) {
        problems.add(
          `${place.where} still shows ${JSON.stringify(sample)}, the sample's value of {{${spot.field}}}, outside a tag`,
        );
      }
    }
  }
  return [...problems];
}

interface Cut {
  start: number;
  end: number;
}

const applyCuts = (xml: string, cuts: Cut[]): string =>
  [...cuts]
    .sort((a, b) => b.start - a.start)
    .reduce((out, { start, end }) => out.slice(0, start) + out.slice(end), xml);

/**
 * Takes the wrappers off content controls, merge fields and text form fields, keeping the text
 * they show. Word refreshes a data-bound control and re-shows a merge field's «name» when fields
 * update, which would undo a filled value; plain runs stay as filled. Galleries (tables of
 * contents, cover pages), checkboxes and other fields, such as page numbers, are left alone.
 */
export function unwrapFillSpots(xml: string): string {
  const cuts: Cut[] = [];
  const controls: Array<{ skip: boolean; cuts: Cut[]; from: number }> = [];
  const fields: Array<{ instr: string; cuts: Cut[] }> = [];
  const simple: Array<{ fill: boolean; open: Cut }> = [];
  let element: { from: number; to: Array<{ cuts: Cut[] }>; end?: () => void } | null = null;
  let inInstr = false;

  const endField = () => {
    const field = fields.pop();
    if (field && FILL_FIELD.test(field.instr)) {
      cuts.push(...field.cuts);
    }
  };

  for (const match of xml.matchAll(TOKEN)) {
    const [whole, closing, tag, attrs = '', selfClosing, text] = match;
    const at = match.index ?? 0;
    const here = { start: at, end: at + whole.length };
    const control = controls[controls.length - 1];
    if (text !== undefined) {
      if (inInstr && fields.length) {
        fields[fields.length - 1].instr += decode(text);
      }
      continue;
    }
    if (closing) {
      if ((tag === 'w:sdtPr' || tag === 'w:sdtEndPr') && control) {
        control.cuts.push({ start: control.from, end: here.end });
      } else if (tag === 'w:sdtContent' && control) {
        control.cuts.push(here);
      } else if (tag === 'w:sdt' && control) {
        controls.pop();
        if (!control.skip) {
          cuts.push(...control.cuts, here);
        }
      } else if ((tag === 'w:fldChar' || tag === 'w:instrText') && element) {
        element.to.forEach((owner) => owner.cuts.push({ start: element!.from, end: here.end }));
        element.end?.();
        element = null;
        inInstr = false;
      } else if (tag === 'w:fldSimple') {
        const field = simple.pop();
        if (field?.fill) {
          cuts.push(field.open, here);
        }
      }
      continue;
    }
    switch (tag) {
      case 'w:sdt':
        if (!selfClosing) {
          controls.push({ skip: false, cuts: [here], from: at });
        }
        break;
      case 'w:sdtPr':
      case 'w:sdtEndPr':
        if (control && selfClosing) {
          control.cuts.push(here);
        } else if (control) {
          control.from = at;
        }
        break;
      case 'w:docPartObj':
      case 'w14:checkbox':
        if (control) {
          control.skip = true;
        }
        break;
      case 'w:sdtContent':
        if (control && !selfClosing) {
          control.cuts.push(here);
        }
        break;
      case 'w:rStyle':
        if (control && !control.skip && ATTR(attrs, 'w:val') === 'PlaceholderText') {
          control.cuts.push(here);
        }
        break;
      case 'w:fldChar': {
        const type = ATTR(attrs, 'w:fldCharType');
        if (type === 'begin') {
          fields.push({ instr: '', cuts: [] });
        }
        const owner = fields[fields.length - 1];
        if (!owner) {
          break;
        }
        const end = type === 'end' ? endField : undefined;
        if (selfClosing) {
          owner.cuts.push(here);
          end?.();
        } else {
          element = { from: at, to: [owner], end };
        }
        break;
      }
      case 'w:instrText':
        if (fields.length && selfClosing) {
          fields[fields.length - 1].cuts.push(here);
        } else if (fields.length) {
          element = { from: at, to: [fields[fields.length - 1]] };
          inInstr = true;
        }
        break;
      case 'w:fldSimple':
        if (!selfClosing) {
          simple.push({ fill: FILL_FIELD.test(decode(ATTR(attrs, 'w:instr') ?? '')), open: here });
        }
        break;
      default:
        break;
    }
  }
  return applyCuts(xml, cuts);
}

const MAX_FIELD_NAME = 48;
const DATE_NAME = /date|তারিখ/i;

const fieldNameOf = (name: string | undefined, used: Set<string>): string => {
  const slug = (name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = (/^[a-z]/.test(slug) ? slug : `field_${slug}`.replace(/_+$/, '')).slice(
    0,
    MAX_FIELD_NAME - 3,
  );
  let candidate = base;
  for (let n = 2; used.has(candidate); n++) {
    candidate = `${base}_${n}`;
  }
  return candidate;
};

type WordEdit = WordSpec['edits'][number];

const covers = (edit: WordEdit, mark: DocxMark): boolean => {
  if ((edit.part ?? BODY) !== mark.part) {
    return false;
  }
  const paragraphs = [edit.paragraph, ...('also' in edit ? edit.also : [])];
  if (!paragraphs.includes(mark.paragraph)) {
    return false;
  }
  if (edit.mode !== 'text' || !edit.find) {
    return true;
  }
  const shown = mark.text.trim();
  return edit.find.includes(shown) || shown.includes(edit.find.trim());
};

/**
 * Adds an edit and a field for every content control, merge field and form field the spec left
 * out, so a spot the file marks as one to fill is never kept with the previous value. Blank lines
 * are left to the drafting model: some are for a pen, such as a signature.
 */
export function coverMarkedSpots(spec: WordSpec, marks: DocxMark[]): WordSpec {
  const used = new Set(Object.keys(spec.fields));
  const added = marks
    .filter((mark) => mark.kind !== 'blank' && mark.text.trim())
    .filter((mark) => !spec.edits.some((edit) => covers(edit, mark)));
  if (!added.length) {
    return spec;
  }
  const fields: Record<string, TFormatField> = { ...spec.fields };
  const edits: WordEdit[] = [...spec.edits];
  const byLabel = new Map<string, string>();
  for (const mark of added) {
    const label = (mark.name ?? mark.text.trim()).slice(0, 120);
    const field = byLabel.get(label) ?? fieldNameOf(mark.name, used);
    if (!byLabel.has(label)) {
      byLabel.set(label, field);
      used.add(field);
      fields[field] = {
        label,
        type: DATE_NAME.test(label) ? 'date' : 'text',
        source: ['user'],
        sample: mark.text.trim().slice(0, 4000),
      };
    }
    edits.push({
      mode: 'text',
      ...(mark.part === BODY ? {} : { part: mark.part }),
      paragraph: mark.paragraph,
      find: mark.text,
      field,
      dateStyle: 'field',
    });
  }
  return { ...spec, edits, fields };
}

/** Applies one edit of the spec to its part. */
function applyEdit(editor: Editor, edit: WordEdit, part: string, spots: TaggedSpot[]): void {
  const count = editor.indexed.paragraphs.length;
  if (edit.paragraph >= count) {
    return;
  }
  const spot = (field: string, paragraph: number, sample: string) =>
    spots.push({ field, part, paragraph, sample });
  if (edit.mode === 'remove') {
    editor.remove(edit.paragraph);
    return;
  }
  if (edit.mode === 'text') {
    const tag = tagOf(edit.field, edit.dateStyle);
    const current = editor.text(edit.paragraph);
    if (!edit.find) {
      spot(edit.field, edit.paragraph, current);
      editor.replace(edit.paragraph, 0, current.length, tag);
      return;
    }
    const at = current.indexOf(edit.find);
    if (at >= 0) {
      spot(edit.field, edit.paragraph, edit.find);
      editor.replace(edit.paragraph, at, at + edit.find.length, tag);
    }
    return;
  }
  const old = editor.text(edit.paragraph);
  const number = edit.mode === 'list' ? ITEM_NUMBER.exec(old) : null;
  const from = number ? number[0].length : 0;
  spot(edit.field, edit.paragraph, old.slice(from));
  editor.replace(edit.paragraph, from, old.length, tagOf(edit.field));
  for (const index of edit.also) {
    if (index < count && index !== edit.paragraph) {
      const text = editor.text(index);
      const itemNumber = edit.mode === 'list' ? ITEM_NUMBER.exec(text) : null;
      spot(edit.field, index, text.slice(itemNumber?.[0].length ?? 0));
      editor.remove(index);
    }
  }
}

const viewOf = (doc: PartDoc): string => {
  const indexes = doc.editor.texts.map((_, index) => index);
  if (doc.name === BODY) {
    return `Body paragraphs of the template:\n${indexes.map((index) => listingLine(index, doc.editor)).join('\n')}`;
  }
  const lines = indexes
    .filter((index) => doc.editor.text(index).trim())
    .map((index) => listingLine(index, doc.editor));
  return lines.length ? `Part "${doc.name}" of the template:\n${lines.join('\n')}` : '';
};

/**
 * Turns the institution's Word file into its template: every spot the spec names, in the body,
 * a header or a footer, holds a `{{field}}` tag instead of the previous document's value, the old
 * body and list keep one tagged paragraph each, and paragraphs and pictures of the previous
 * document only are gone. A tag sits in the run that held the value, so it keeps that run's font,
 * size and bold. Content controls and merge fields become plain text. Everything else, letterhead
 * and styles included, is the uploaded file byte for byte.
 */
export async function tagWordFile(buffer: Buffer, spec: WordSpec): Promise<WordTemplate> {
  const zip = await JSZip.loadAsync(buffer);
  if (!zip.file('word/document.xml')) {
    throw new Error('Not a Word document: word/document.xml is missing');
  }
  const names = [BODY, ...headerFooterParts(zip).map((part) => part.name)];
  const docs: PartDoc[] = await Promise.all(
    names.map(async (name) => {
      const xml = unwrapFillSpots((await zip.file(partFile(name))?.async('string')) ?? '');
      return { name, xml, editor: new Editor(indexDocument(xml)) };
    }),
  );
  const byName = new Map(docs.map((doc) => [doc.name, doc]));
  const spots: TaggedSpot[] = [];
  for (const edit of spec.edits) {
    const part = edit.part ?? BODY;
    const doc = byName.get(part);
    if (doc) {
      applyEdit(doc.editor, edit, part, spots);
    }
  }
  const problems = findLeftovers(docs, spots);
  for (const doc of docs) {
    zip.file(
      partFile(doc.name),
      doc.editor.write(doc.xml, doc.name === BODY ? spec.dropImages : []),
    );
  }
  const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const view = [...docs.slice(1), docs[0]].map(viewOf).filter(Boolean).join('\n\n');
  return { buffer: out, view, spots, problems };
}

/** The body text of a Word file, paragraph by paragraph, e.g. to compare a template with its source. */
export async function wordParagraphs(buffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = (await zip.file('word/document.xml')?.async('string')) ?? '';
  return readDocumentXml(xml).paragraphs.map((paragraph) => paragraph.text);
}
