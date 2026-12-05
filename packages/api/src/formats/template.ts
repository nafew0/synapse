import JSZip from 'jszip';
import type { TFormatSpec } from 'librechat-data-provider';
import { readDocumentXml } from './docx';

type WordSpec = Extract<TFormatSpec, { kind: 'docx-fill' }>;

/** `{{field}}`, or `{{field|bangla_calendar}}` for a date written another way at that spot. */
export const tagOf = (field: string, style?: string): string =>
  style && style !== 'field' ? `{{${field}|${style}}}` : `{{${field}}}`;

/** A number typed before a list item ("১।", "2.", "a)"), as `fill_docx.py` reads it. */
const ITEM_NUMBER = /^(\s*)([০-৯0-9]+(?:\s*-\s*[০-৯0-9]+)?|[a-zA-Z]|[ivxIVX]+)(\s*[.)।:]\s*)/;
const TOKEN = /<(\/?)([A-Za-z][\w.-]*:?[\w.-]*)([^>]*?)(\/?)>|([^<]+)/g;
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

const decode = (raw: string): string =>
  raw.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (named[entity.toLowerCase()]) {
      return named[entity.toLowerCase()];
    }
    const code =
      entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });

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
  paragraph: number;
  /** The sample's text the tag took the place of. */
  sample: string;
}

export interface WordTemplate {
  buffer: Buffer;
  /** One line per paragraph of the upload, in its numbering, as the template has it. */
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

/** Sample values that still show outside a tag: a spot the spec missed. */
function findLeftovers(editor: Editor, spots: TaggedSpot[], header: string[]): string[] {
  const kept = editor.texts
    .map((_, index) => index)
    .filter((index) => !editor.removed.has(index))
    .map((index) => ({
      where: `P${index}`,
      text: editor.text(index).replace(/\{\{[^}]*\}\}/g, ''),
    }));
  const places = [...kept, ...header.map((text) => ({ where: 'the header', text }))];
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

/**
 * Turns the institution's Word file into its template: every spot the spec names holds a
 * `{{field}}` tag instead of the previous document's value, the old body and list keep one tagged
 * paragraph each, and paragraphs and pictures of the previous document only are gone.
 * Everything else, letterhead and styles included, is the uploaded file byte for byte.
 */
export async function tagWordFile(
  buffer: Buffer,
  spec: WordSpec,
  header: string[] = [],
): Promise<WordTemplate> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) {
    throw new Error('Not a Word document: word/document.xml is missing');
  }
  const indexed = indexDocument(xml);
  const editor = new Editor(indexed);
  const spots: TaggedSpot[] = [];
  const count = indexed.paragraphs.length;

  const wholeParagraph = (index: number, tag: string, field: string) => {
    const old = editor.text(index);
    const number = ITEM_NUMBER.exec(old);
    const from = number ? number[0].length : 0;
    spots.push({ field, paragraph: index, sample: old.slice(from) });
    editor.replace(index, from, old.length, tag);
  };

  for (const edit of spec.edits) {
    if (edit.paragraph >= count) {
      continue;
    }
    if (edit.mode === 'remove') {
      editor.remove(edit.paragraph);
      continue;
    }
    if (edit.mode === 'text') {
      const tag = tagOf(edit.field, edit.dateStyle);
      const current = editor.text(edit.paragraph);
      if (!edit.find) {
        spots.push({ field: edit.field, paragraph: edit.paragraph, sample: current });
        editor.replace(edit.paragraph, 0, current.length, tag);
        continue;
      }
      const at = current.indexOf(edit.find);
      if (at >= 0) {
        spots.push({ field: edit.field, paragraph: edit.paragraph, sample: edit.find });
        editor.replace(edit.paragraph, at, at + edit.find.length, tag);
      }
      continue;
    }
    if (edit.mode === 'list') {
      wholeParagraph(edit.paragraph, tagOf(edit.field), edit.field);
    } else {
      const old = editor.text(edit.paragraph);
      spots.push({ field: edit.field, paragraph: edit.paragraph, sample: old });
      editor.replace(edit.paragraph, 0, old.length, tagOf(edit.field));
    }
    for (const index of edit.also) {
      if (index < count && index !== edit.paragraph) {
        const old = editor.text(index);
        const number = edit.mode === 'list' ? ITEM_NUMBER.exec(old) : null;
        spots.push({
          field: edit.field,
          paragraph: index,
          sample: old.slice(number?.[0].length ?? 0),
        });
        editor.remove(index);
      }
    }
  }

  const problems = findLeftovers(editor, spots, header);
  zip.file('word/document.xml', editor.write(xml, spec.dropImages));
  const out = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const view = [
    header.length ? `Header (letterhead, kept as it is):\n${header.join('\n')}` : '',
    `Body paragraphs of the template:\n${indexed.paragraphs.map((_, index) => listingLine(index, editor)).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return { buffer: out, view, spots, problems };
}

/** The body text of a Word file, paragraph by paragraph, e.g. to compare a template with its source. */
export async function wordParagraphs(buffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = (await zip.file('word/document.xml')?.async('string')) ?? '';
  return readDocumentXml(xml).paragraphs.map((paragraph) => paragraph.text);
}
