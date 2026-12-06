import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import { extractEnvVariable } from 'librechat-data-provider';
import type { TDocumentOcrLayoutConfig } from 'librechat-data-provider';
import type { RenderPage } from './structure';
import type { UnstructuredElement } from './types';
import type { DocumentFile } from './tool';
import { createAxiosInstance } from '~/utils/axios';
import { imageRenderer, pdfRenderer } from './structure';

const axios = createAxiosInstance();

const GRID = 1000;
const MAX_TOKENS = 32000;
const ATTEMPTS = 2;
const PICTURE_TYPES: ReadonlySet<string> = new Set(['Image', 'Picture', 'Figure']);

export interface LayoutOptions {
  /** An OpenAI-compatible base URL, such as OpenRouter's. */
  apiUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxPages: number;
}

type Box = [number, number, number, number];

interface UnitBase {
  /** `e<element>.l<line>`, `e<element>.r<row>c<cell>`, or `e<element>` for a table or picture. */
  id: string;
  page: number;
  /** x0, y0, x1, y1 on a 0-1000 grid of the page; null where the reader gave no box. */
  box: Box | null;
}

export interface LineUnit extends UnitBase {
  kind: 'line';
  text: string;
}

export interface CellUnit extends UnitBase {
  kind: 'cell';
  text: string;
  row: number;
  col: number;
  rowspan: number;
  colspan: number;
}

export interface TableUnit extends UnitBase {
  kind: 'table';
  rows: number;
  cols: number;
}

export interface PictureUnit extends UnitBase {
  kind: 'picture';
  caption: string;
}

/** A piece of the read the layout plan cites by id; the sandbox copies its text as read. */
export type LayoutUnit = LineUnit | CellUnit | TableUnit | PictureUnit;

/** The model's layout plan. Its blocks are checked and built in the sandbox by `layout.py`. */
export interface LayoutPlan {
  blocks: Record<string, unknown>[];
  omit?: Record<string, unknown>[];
}

const planSchema: z.ZodType<LayoutPlan> = z
  .object({
    blocks: z.array(z.record(z.string(), z.unknown())).min(1),
    omit: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .passthrough();

export interface LayoutResult {
  units: LayoutUnit[];
  /** Null when the model gave no usable plan; the sandbox then rebuilds by its rules. */
  plan: LayoutPlan | null;
  model: string;
  /** OpenRouter's reported cost of every attempt, failed ones included. */
  costUsd: number;
  attempts: number;
}

interface TableCell {
  text: string;
  rowspan: number;
  colspan: number;
}

interface ChatReply {
  choices?: { message?: { content?: string | null } }[];
  usage?: { cost?: number };
}

const INSTRUCTIONS = `You lay out a scanned document as a Word document. You see the page images (in order) and the units an
OCR reader returned, each with its page: lines, table cells, tables and pictures, each with an id and its block's box on a
0-1000 page grid (a box can cover several lines; the image shows where each line really is).

Return a JSON spec, top to bottom in reading order:
- "text": cite the units in "refs". role "title"/"heading"/"paragraph" join the cited lines into one
  paragraph; role "lines" keeps each cited line on its own line (addresses, designations).
  Set align, size (small, normal, large, title) and bold from how the page looks; "indent" is the
  left indent as a share of the column width (0-0.6).
- "list": one item per numbered or bulleted entry; each item cites the lines of that entry,
  including the marker (১।, ২-১২।, a)).
- "table": when the reader's table (a [table] unit, its cells listed after it) has the rows and
  columns as printed, cite it whole: {"type": "table", "table": "e9", "widths": [...], "header_rows": 1}.
  "widths" are relative column widths as printed, "header_rows" how many top rows are headings. Only
  when the reader's grid is wrong, give "rows" of cells instead, each cell citing its units, with
  rowspan/colspan and header.
- "picture": "kind" one of logo, signature, stamp, handwriting, figure. For a reader picture unit, cite
  it: {"type": "picture", "ref": "e0", "kind": "logo"}. Otherwise give "page" (1 = first image) and
  "box_2d" [ymin, xmin, ymax, xmax] on a 0-1000 grid, drawn tight around the ink. A signature or a
  handwritten note is a picture; do not also cite its read text, put that unit in "omit".
- "row": blocks side by side, as printed (a signature beside an addressee, a memo number beside a
  date). Each column has a relative "width" and its own blocks (no rows inside rows).
- "spacer": a visible vertical gap, in lines. "page_break": the next page of the scan starts.
- A table that continues on the next page is one "table": cite its parts in order, "table": ["e9", "e15"],
  and name a header row the scan repeats in "drop_rows": ["e15.r0"] (rows count from 0).

Answer with one JSON object: {"blocks": [...], "omit": [{"ref": id, "why": reason}]}. Block keys:
type, role, refs, align, size, bold, indent, items [{refs}], table, header_rows, drop_rows, rows
[[{refs, rowspan, colspan, header}]], widths, kind, page, ref, box_2d, lines, columns [{width, blocks}].
Cover every page.

Rules:
- One unit can hold two things printed apart (a memo number and its date on one read line). Split
  it by citing "id<word" for the text before an anchor word and "id>word" for the text from that
  word on; the word must appear in the unit exactly as shown.
- Cite every text unit exactly once, or list it in "omit" with a short reason (handwriting already
  shown as a picture, a stray mark). Never type text yourself: the document copies each unit's text
  exactly as read, so you only decide structure.
- Printed text is always cited as text, even where it sits beside, under or inside a logo, signature or
  stamp: never omit it because a picture covers it. The picture is cut without the printed lines you
  cite, so draw a logo's or signature's box over the mark and let the printed name stay text.
- Cite picture units by "ref" for logos and stamps; give your own box_2d for signatures and
  handwriting the reader did not return as a picture.`;

/** The element's box on the 0-1000 grid. A table joined across pages has one box per page; the first places it. */
function gridBox(element: UnstructuredElement): Box | null {
  const raw = element.metadata?.coordinates as
    | NonNullable<UnstructuredElement['metadata']>['coordinates']
    | NonNullable<NonNullable<UnstructuredElement['metadata']>['coordinates']>[]
    | undefined;
  const coordinates = Array.isArray(raw) ? raw[0] : raw;
  const points = coordinates?.points;
  const width = coordinates?.layout_width;
  const height = coordinates?.layout_height;
  if (!points?.length || !width || !height) {
    return null;
  }
  const xs = points.map((point) => point[0] / width);
  const ys = points.map((point) => point[1] / height);
  return [
    Math.round(Math.min(...xs) * GRID),
    Math.round(Math.min(...ys) * GRID),
    Math.round(Math.max(...xs) * GRID),
    Math.round(Math.max(...ys) * GRID),
  ];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
      if (name[0] !== '#') {
        return ENTITIES[name.toLowerCase()] ?? match;
      }
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    })
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

const span = (attributes: string, name: string): number => {
  const value = Number(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(attributes)?.[1] ?? 1);
  return value >= 1 ? value : 1;
};

const rowWidth = (row: TableCell[]): number => row.reduce((sum, cell) => sum + cell.colspan, 0);

/**
 * A reader sometimes leaves out a row's empty last cell or adds one. In a table without row spans
 * every row takes its first row's width, as the rule-based rebuild does.
 */
function evenRows(rows: TableCell[][]): TableCell[][] {
  if (rows.length === 0 || rows.some((row) => row.some((cell) => cell.rowspan > 1))) {
    return rows;
  }
  const width = rowWidth(rows[0]);
  return rows.map((original) => {
    const row = [...original];
    let last = row[row.length - 1];
    while (rowWidth(row) > width && last?.colspan === 1 && !last.text) {
      row.pop();
      last = row[row.length - 1];
    }
    const missing = Math.max(width - rowWidth(row), 0);
    return [
      ...row,
      ...Array.from({ length: missing }, () => ({ text: '', rowspan: 1, colspan: 1 })),
    ];
  });
}

/** Rows of cells from the reader's table HTML. */
export function tableRows(html: string): TableCell[][] {
  const rows: TableCell[][] = [];
  for (const [, inner] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...inner.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)].map(
      ([, attributes, content]) => ({
        text: plainText(content),
        rowspan: span(attributes, 'rowspan'),
        colspan: span(attributes, 'colspan'),
      }),
    );
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  return evenRows(rows);
}

/**
 * Every line, table cell, table and picture of the read, each with an id the plan cites. Ids count
 * elements in the order they are uploaded to the sandbox, so the plan and the elements file agree.
 */
export function layoutUnits(elements: UnstructuredElement[]): LayoutUnit[] {
  return elements.flatMap((element, index): LayoutUnit[] => {
    const page = element.metadata?.page_number ?? 1;
    const box = gridBox(element);
    const text = element.text ?? '';
    const html = element.metadata?.text_as_html;
    if (PICTURE_TYPES.has(element.type)) {
      return [{ id: `e${index}`, kind: 'picture', page, box, caption: text.trim() }];
    }
    if (element.type === 'Table' && html) {
      const rows = tableRows(html);
      const cells = rows.flatMap((row, r) =>
        row.map(
          (cell, c): CellUnit => ({
            id: `e${index}.r${r}c${c}`,
            kind: 'cell',
            page,
            box,
            text: cell.text,
            row: r,
            col: c,
            rowspan: cell.rowspan,
            colspan: cell.colspan,
          }),
        ),
      );
      const cols = Math.max(0, ...rows.map(rowWidth));
      return [{ id: `e${index}`, kind: 'table', page, box, rows: rows.length, cols }, ...cells];
    }
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map(
        (line, number): LineUnit => ({
          id: `e${index}.l${number}`,
          kind: 'line',
          page,
          box,
          text: line,
        }),
      );
  });
}

const oneLine = (text: string): string => text.replace(/\n/g, ' / ');

/** The units as the model reads them, one per line. */
export function unitListing(units: LayoutUnit[]): string {
  return units
    .map((unit) => {
      const where = unit.box ? ` box=[${unit.box.join(', ')}]` : '';
      switch (unit.kind) {
        case 'picture':
          return `${unit.id} p${unit.page} [picture]${where} caption: ${unit.caption}`;
        case 'table':
          return `${unit.id} p${unit.page} [table ${unit.rows} rows x ${unit.cols} columns]${where}`;
        case 'cell':
          return `${unit.id} p${unit.page} [cell r${unit.row} c${unit.col}]: ${oneLine(unit.text)}`;
        default:
          return `${unit.id} p${unit.page}${where}: ${unit.text}`;
      }
    })
    .join('\n');
}

/** The plan from the model's answer, or null. Some models wrap JSON in a code fence. */
export function parsePlan(content: string): LayoutPlan | null {
  const trimmed = content.trim();
  const json = trimmed.startsWith('```')
    ? trimmed.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '')
    : trimmed;
  try {
    const parsed = planSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function ask(
  images: Buffer[],
  listing: string,
  options: LayoutOptions,
): Promise<{ plan: LayoutPlan | null; cost: number }> {
  const { data } = await axios.post<ChatReply>(
    `${options.apiUrl.replace(/\/$/, '')}/chat/completions`,
    {
      model: options.model,
      temperature: 0,
      max_tokens: MAX_TOKENS,
      messages: [
        { role: 'system', content: INSTRUCTIONS },
        {
          role: 'user',
          content: [
            ...images.map((image) => ({
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${image.toString('base64')}` },
            })),
            { type: 'text', text: `Units:\n${listing}` },
          ],
        },
      ],
      response_format: { type: 'json_object' },
      usage: { include: true },
    },
    { timeout: options.timeoutMs, headers: { Authorization: `Bearer ${options.apiKey}` } },
  );
  return {
    plan: parsePlan(data.choices?.[0]?.message?.content ?? ''),
    cost: data.usage?.cost ?? 0,
  };
}

const pageCount = (elements: UnstructuredElement[]): number =>
  Math.max(1, ...elements.map((element) => element.metadata?.page_number ?? 1));

/**
 * Asks the vision model for the document's layout plan, once more if the first answer is not a
 * usable plan. Never throws: a failed or skipped call gives a null plan, and the sandbox then
 * rebuilds by its rules.
 */
export async function planLayout({
  elements,
  render,
  options,
}: {
  elements: UnstructuredElement[];
  render: RenderPage;
  options: LayoutOptions;
}): Promise<LayoutResult | null> {
  const pages = pageCount(elements);
  if (pages > options.maxPages) {
    logger.info(`[read_document] layout call skipped: ${pages} pages, over ${options.maxPages}`);
    return null;
  }
  const units = layoutUnits(elements);
  let images: Buffer[];
  try {
    images = await Promise.all(Array.from({ length: pages }, (_, page) => render(page + 1)));
  } catch (error) {
    logger.warn('[read_document] layout call: the pages could not be drawn', error);
    return null;
  }
  const listing = unitListing(units);
  let costUsd = 0;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const answer = await ask(images, listing, options);
      costUsd += answer.cost;
      if (answer.plan) {
        return { units, plan: answer.plan, model: options.model, costUsd, attempts: attempt };
      }
      logger.warn(`[read_document] layout call ${attempt} gave no usable plan`);
    } catch (error) {
      logger.warn(`[read_document] layout call ${attempt} failed`, error);
    }
  }
  return { units, plan: null, model: options.model, costUsd, attempts: ATTEMPTS };
}

export const resolveLayoutOptions = (config: TDocumentOcrLayoutConfig): LayoutOptions => ({
  apiUrl: extractEnvVariable(config.apiUrl),
  apiKey: extractEnvVariable(config.apiKey),
  model: config.model,
  timeoutMs: config.timeoutMs,
  maxPages: config.maxPages,
});

const isPdfFile = (file: DocumentFile): boolean =>
  file.type === 'application/pdf' || /\.pdf$/i.test(file.filename);

export type LayoutPlanner = (
  file: DocumentFile,
  buffer: Buffer,
  elements: UnstructuredElement[],
) => Promise<LayoutResult | null>;

/** The read tool's `planLayout`: draws the file's pages and asks for the layout plan. */
export function createLayoutPlanner(options: LayoutOptions): LayoutPlanner {
  return async (file, buffer, elements) => {
    const started = Date.now();
    const render = isPdfFile(file) ? pdfRenderer(buffer) : imageRenderer(buffer);
    const result = await planLayout({ elements, render, options });
    if (result) {
      logger.info(
        `[read_document] layout call: ${options.model}, ${result.costUsd.toFixed(4)} USD, ${((Date.now() - started) / 1000).toFixed(1)} s, attempts ${result.attempts}, ${result.plan ? `${result.plan.blocks.length} blocks` : 'no plan'}`,
      );
    }
    return result;
  };
}
