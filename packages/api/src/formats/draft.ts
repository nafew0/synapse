import sharp from 'sharp';
import { logger, tenantStorage } from '@librechat/data-schemas';
import {
  formatSpecSchema,
  FormatCategorySuggestions,
  FORMAT_USED_FOR_MAX,
  FORMAT_WORD_FILE_HINT,
} from 'librechat-data-provider';
import type { TFormatSpec } from 'librechat-data-provider';
import type { KbFormatMethods, IKbFormatAsset } from '@librechat/data-schemas';
import type { ZodError } from 'zod';
import type { DraftMessage, DraftModelOptions } from './model';
import type { DocxListing } from './docx';
import type { KbFileStore } from '~/kb/store';
import { askForJson } from './model';
import { BODY, readDocx, placeOf, describeDocx } from './docx';
import { readPdfFirstPage } from './pdf';
import { dumpWorkbook } from './dump';
import { tagWordFile, coverMarkedSpots } from './template';
import { readWorkbookCells, sheetTemplate } from './sheet';

export const FORMAT_SOURCE_TYPES: Readonly<Record<string, 'xlsx' | 'docx' | 'pdf' | 'image'>> = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/pdf': 'pdf',
  'image/jpeg': 'image',
  'image/png': 'image',
};

export const FORMAT_UNSUPPORTED_MESSAGE =
  'Formats can be made from Word files (.docx), Excel forms (.xlsx), PDFs and pictures of a page (.jpg, .png).';

/** The tagged copy of an uploaded Word file that new documents are filled from. */
export const TEMPLATE_DOCX = 'template.docx';

/** Redrafts after the upload check finds mistakes, before the rest is left to the admin. */
const MAX_REDRAFTS = 2;

const IMAGE_SIDE = 2000;
const BANGLA = /[\u0980-\u09FF]/;
const LOGO_PADDING = 0.006;

const FIELD_RULES = `Fields (object of snake_case English name -> field):
- "label": the form's own wording, in the form's language. "type": text | number | date | choice | person | list.
- "source": where a value may come from, in order, from ["profile", "memory", "kb", "web", "user"]:
  the person's own name ["profile","memory"]; their designation, department, phone ["memory","user"];
  purpose, dates, items, quantities ["user"]; public facts such as a venue's address ["user","web"] with a "hint";
  prices ["user","web"] with "estimate": true; budget codes, approvers, signatories, standard addresses ["kb","user"].
  "profile" and "memory" describe only the person asking for the document; other people named in it (an addressee, a transferred officer, a signatory) come from ["user"] or ["kb","user"].
- "blank": true (and source ["user"]) for reference, memo and requisition numbers: the file always shows them as a placeholder for the person to type in.
- "neverGuess": true (and source ["user"]) for amounts actually spent or claimed.
- "required": true only for what the document is useless without.
- "computed": "words_en" or "words_bn" for an amount written in words (add "of": the number field, unless it spells the table total); "today" never - use "default": "today" on the document's own date field instead.
- Dates: "type": "date", "format" copying the sample ("dd.mm.yyyy", "dd/mm/yyyy").
- "default": a fixed value that the sample shows is always the same (e.g. the institution's own name as the starting place, or the usual copy list as a list of strings).
- "sample": the value the uploaded document shows for the field, copied exactly (a list as a list of strings); leave it out when the document shows none.
- Never make fields for signatures, seals, approvals or "received" stamps.`;

const XLSX_PROMPT = `You turn an institution's Excel form into a reusable fill-in format. Staff will ask an assistant for "a requisition for 2 monitors" and a script will fill a copy of this exact file from your spec, so every cell a person writes in must be mapped, and every value left over from the previous user must be overwritten or cleared.

Answer with one JSON object: {"name", "category", "usedFor", "spec"}.
- "name": short name of the form, in English, e.g. "Purchase requisition".
- "category": one of ${FormatCategorySuggestions.join(', ')} (or one other lowercase word).
- "usedFor": one plain sentence, at most ${FORMAT_USED_FOR_MAX} characters, saying what the form is for and when to use it.
- "spec": {"kind": "xlsx-cells", "sheet", "dropSheets", "fields", "table"?, "clear"}.

Sheets: "sheet" is the single sheet that is the form to reuse; when there are copies or other forms, pick the cleanest complete one. List every other sheet in "dropSheets".

Cells:
- A field writes one cell, its "cell". When a label and a value share a cell ("Name: Md X", "Date: 17/11/2026"), the field's "cell" is that cell and "template" is the whole cell text with the value replaced by "{field_name}"; a template may hold several fields ("Name: {name}\\n\\nPosition: ({designation})"), and the other fields then have no "cell".
- When the label is in one cell and the value in another, the field's "cell" is the value cell.
- Labels such as "One way" / "Two way" with nothing to tick are one field of "type": "choice", "options": {"one_way": "B13", "two_way": "D13"}, "mark": "✔".
- An amount in words cell gets a computed field ("words_en") with a template keeping its wording, e.g. "{amount_words} Taka Only".
- "clear": every other cell holding the previous user's data that no field overwrites. Never clear labels, headings or formulas.

Every field of an Excel form writes plain text or a number into a cell: use "text" for names and designations, never "person".

Item tables (rows of goods, services or trips): "table": {"label", "rows": "first:last" (item rows only, without the header and total rows), "columns": {"B": "description", ...}, "fields": {column field -> field}, "serialColumn"?, "keepFormulas": [columns whose item rows hold formulas], "totalColumn"?: the column a SUM total adds up}.
Cells are given as "A1: value"; merges list ranges; a merged range is written through its first cell.

${FIELD_RULES}

Answer with the JSON object only.`;

const PICTURE_INTRO =
  "This is a picture of one of an institution's official documents (an office order, letter, notice or minutes). Turn its layout into a reusable format, so that an assistant can write new documents of the same kind that look the same. Read the printed text exactly as printed, in its own script.";

const WORD_LAYOUT_INTRO =
  'This is the text of an institution\'s Word file (an office order, letter, notice or minutes), paragraph by paragraph with its alignment, bold and size; the header lines are its letterhead. Turn its layout into a reusable format, so that an assistant can write new documents of the same kind that look the same. Copy the fixed text exactly. There is no picture: set "logoBox" to null, and "logo": "logo.png" only when told the file has a logo.';

const layoutPrompt = (intro: string): string => `${intro}

Answer with one JSON object: {"name", "category", "usedFor", "logoBox", "spec"}.
- "name": short name in English, e.g. "UGC office order". "category": one of ${FormatCategorySuggestions.join(', ')}.
- "usedFor": one plain sentence (at most ${FORMAT_USED_FOR_MAX} characters) saying what this kind of document is for.
- "logoBox": [x0, y0, x1, y1] as fractions of the picture's width and height (0 to 1) around the emblem or logo only, without its caption text; null when there is none.
- "spec": {"kind": "docx-layout", "lang": "bn" or "en", "page": {"size": "A4", "marginsMm": [top, right, bottom, left], "sizePt": body text size, usually 11 to 13; the title is larger than the body}, "letterhead", "blocks", "fields"}.

"letterhead": {"logo": "logo.png" when there is a logo, "logoAlign", "logoWidthMm", "logoCaption": [small printed lines under the logo], "lines": [{"text", "bold", "sizePt"}] for the institution's name, address and website lines, "ruleBelow": true when a line separates the letterhead from the text}.

"blocks", top to bottom, each one of:
- {"kind": "ref_date", "refPrefix": the fixed start of the reference number, "refField", "dateLabel": the printed label (e.g. "তারিখ :"), "dateField", "dateStyle": "bangla_over_gregorian" when a Bangla calendar date sits over an English calendar date, else "single"}. The serial number at the end of the reference changes for every document: it is the field, everything before it is "refPrefix".
- {"kind": "title", "text", "bold", "underline", "sizePt"} for a fixed heading such as "অফিস আদেশ".
- {"kind": "paragraphs", "field", "align": "justify"} for the body text, which changes every time.
- {"kind": "text", "text", "align"} for fixed printed lines such as "কর্তৃপক্ষের অনুমোদনক্রমে,".
- {"kind": "signature", "field", "align", "lines": ["name", "designation", "phone"], "signSpaceMm"} for a printed signature block. Keep the printed name, designation and phone lines; leave out handwritten signatures, initials, seals, stamps and handwritten notes or dates.
- {"kind": "address", "field", "lines": ["name", "designation", "department", "organisation"]} for the addressee block; "name" comes first. A printed "প্রতি," or "To," above it is its own "text" block.
- {"kind": "list", "field", "heading", "headingBold", "headingUnderline", "numbering": "bangla" | "latin" | "none"} for numbered lists such as a copy list.
Repeat a block when the document repeats it (a second reference and date line before the copy list).

Leave out everything handwritten or stamped: signatures, initials, seals, round office stamps, "Received" stamps, handwritten dates and notes, file paths printed in tiny type.

${FIELD_RULES}
- "person" fields hold a name, designation, department, organisation and phone; their source is ["kb","user"] for signatories and ["user","kb"] for addressees.
- The body and the reference serial change every time; a copy list usually keeps its standard recipients: give them as the list field's "default".

Answer with the JSON object only.`;

const IMAGE_PROMPT = layoutPrompt(PICTURE_INTRO);
const WORD_LAYOUT_PROMPT = layoutPrompt(WORD_LAYOUT_INTRO);

const DOCX_PROMPT = `This is an institution's own Word file (a letter, office order, notice, minutes or form) with the previous document's details still in it. The file is kept exactly as it is and a script changes only the spots you name, so every new document looks exactly the same. Name every spot that changes from one document to the next, and nothing else.

Answer with one JSON object: {"name", "category", "usedFor", "spec"}.
- "name": short name in English, e.g. "UGC office order". "category": one of ${FormatCategorySuggestions.join(', ')}.
- "usedFor": one plain sentence (at most ${FORMAT_USED_FOR_MAX} characters) saying what this kind of document is for.
- "spec": {"kind": "docx-fill", "lang": "bn" or "en", "edits", "dropImages", "fields"}.

Each part of the file is listed paragraph by paragraph as P<n> [alignment, style, bold, size, numbered, table cell]: "text": the headers and footers first (each numbered from P0), then the body. When the words of a paragraph do not all look the same, a "runs:" line shows each piece with its look (bold, italic, underline, size, highlight): a value usually has a look of its own, such as a bold name after a plain label. A tag takes the look of the text it replaces, so keep labels out of "find".
An edit in a header or footer gives its "part" ("header1", "footer2"); body edits leave "part" out. Letterhead lines (the institution's name, address, contacts, logo) stay fixed; a date, reference or page line in a header or footer that changes from one document to the next is a field like any other.
"Spots the file itself marks to fill in" lists Word content controls, merge fields and form fields (each must be an edit with "find" copied from it; name the field after the control) and blank lines after a label ("Name: ______"): a blank that the new document writes on is a "text" edit with the blank as "find"; leave a blank meant for a pen, such as a signature line.

"edits", each one of:
- {"mode": "text", "part"?, "paragraph": n, "find", "field"} for a value inside a line: a name, designation, reference serial, date, venue, amount. "find" is the previous value copied character for character from P<n>, without its label ("তারিখ :", "Name:"). Leave "find" out to replace the whole paragraph. For a date written in the Bangla calendar ("২২ অগ্রহায়ণ ১৪৩৩") add "dateStyle": "bangla_calendar"; for a date with the month's name ("০৭ ডিসেম্বর ২০২৬", "7 December 2026") add "dateStyle": "gregorian_long"; otherwise give the field a "format" copying the sample ("dd.mm.yyyy").
- {"mode": "paragraphs", "paragraph": n, "also": [the other paragraphs of the old body], "field"} for body text that is different every time; n is its first paragraph.
- {"mode": "list", "paragraph": n, "also": [the other old items], "field"} for a numbered list such as a copy list or attendees; n is the first item. Numbers typed before items ("১।", "1.") are renumbered by the script.
- {"mode": "remove", "paragraph": n} for a paragraph that belonged only to the previous document.
Keep fixed text fixed: headings, the institution's name, standard phrases such as "কর্তৃপক্ষের অনুমোদনক্রমে,", labels. In a reference number only the serial that changes is the field; its fixed prefix stays. One field may serve several edits: the document's date is one "date" field with "default": "today" for every spot that shows it, in whatever style (Bangla calendar, month name, digits); the reference likewise. A list item numbered as a range ("২-১২।") goes into the list's "default" as {"no": "২-১২", "text": "…"}. A person block (addressee, signatory) gets one "text" field per changing line (addressee_name, addressee_designation, ...).
"dropImages": the numbers of body pictures that are seals, stamps or signature images; keep logos.

${FIELD_RULES}
- A list field's "default" holds the usual items when they are always the same.

Answer with the JSON object only.`;

const REVIEW_PROMPT = `You check a reusable template made from an institution's document. Each {{tag}} is filled with a new value for every new document; everything outside the tags stays exactly as it is in every copy. Look for two kinds of mistake:
1. Text outside the tags that belonged only to the previous document and would be wrong in a new one: names of people, their designations or posts, dates, reference or memo serials, a subject, amounts, an event's place or time, sentences of the old body, old list items.
2. A tag that covers fixed text that is the same in every copy: the institution's name, headings (such as a copy list's heading), labels, standard phrases, or a reference number's fixed office prefix (only its serial at the end changes, e.g. "ইউজিসি/প্রশা/০৩২/০৬/{{serial}}"). Name the paragraph or cell that holds the tag.
The institution's own name, address and contact lines, headings, labels and standard phrases ("কর্তৃপক্ষের অনুমোদনক্রমে,", "Yours faithfully,") are fixed and fine. An empty cell or "(removed)" paragraph is fine.

Answer with one JSON object: {"problems": [{"where": "P12" or "B7", "text": the text in question, "why": a few words}]}, and an empty list when the template is right.`;

interface ReviewAnswer {
  problems?: Array<{ where?: unknown; text?: unknown; why?: unknown }>;
}

type DocxBlock = Extract<TFormatSpec, { kind: 'docx-layout' }>['blocks'][number];

/** A person block shows the person's name first and each line once; a drafted layout can miss or repeat one. */
export const withNameLine = (block: DocxBlock): DocxBlock =>
  block.kind === 'address' || block.kind === 'signature'
    ? { ...block, lines: [...new Set(['name' as const, ...block.lines])] }
    : block;

interface DraftAnswer {
  name?: unknown;
  category?: unknown;
  usedFor?: unknown;
  logoBox?: unknown;
  spec?: unknown;
}

export interface DraftInput {
  tenantId: string;
  formatId: string;
  buffer: Buffer;
  mimeType: string;
  title: string;
}

export interface FormatDrafter {
  draft(input: DraftInput): Promise<void>;
}

export interface FormatDrafterDeps {
  methods: Pick<KbFormatMethods, 'updateKbFormat' | 'getKbFormat'>;
  store: KbFileStore;
  model: DraftModelOptions | null;
  /** Called after a format changes, e.g. to drop a cached catalog. */
  onChange?(tenantId: string): void;
}

const zodMessage = (error: ZodError): string =>
  error.issues
    .slice(0, 12)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/** Normalises a picture to a JPEG the vision model reads well, and keeps its size for cropping. */
async function preparePicture(buffer: Buffer) {
  const image = sharp(buffer, { failOn: 'none' }).rotate();
  const jpeg = await image
    .clone()
    .resize({ width: IMAGE_SIDE, height: IMAGE_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  const { width = 0, height = 0 } = await sharp(jpeg).metadata();
  return { jpeg, width, height };
}

const isBox = (value: unknown): value is [number, number, number, number] =>
  Array.isArray(value) &&
  value.length === 4 &&
  value.every((n) => typeof n === 'number' && n >= 0 && n <= 1) &&
  value[2] > value[0] &&
  value[3] > value[1];

/** Crops the logo from the page; boxes given in pixels or per mille are accepted too. */
async function cropLogo(jpeg: Buffer, width: number, height: number, raw: unknown) {
  let box = raw;
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => typeof n === 'number')) {
    const top = Math.max(...(raw as number[]));
    if (top > 1 && top <= 1000 && top > Math.max(width, height)) {
      box = (raw as number[]).map((n) => n / 1000);
    } else if (top > 1) {
      box = [raw[0] / width, raw[1] / height, raw[2] / width, raw[3] / height];
    }
  }
  if (!isBox(box)) {
    return null;
  }
  const [x0, y0, x1, y1] = box;
  const left = Math.max(0, Math.floor((x0 - LOGO_PADDING) * width));
  const top = Math.max(0, Math.floor((y0 - LOGO_PADDING) * height));
  const right = Math.min(width, Math.ceil((x1 + LOGO_PADDING) * width));
  const bottom = Math.min(height, Math.ceil((y1 + LOGO_PADDING) * height));
  if (right - left < 8 || bottom - top < 8) {
    return null;
  }
  return sharp(jpeg)
    .extract({ left, top, width: right - left, height: bottom - top })
    .png()
    .toBuffer();
}

type WordFillSpec = Extract<TFormatSpec, { kind: 'docx-fill' }>;

/** Edits that point at a part or paragraph that is not there, or at text the paragraph does not hold. */
export function checkWordEdits(spec: TFormatSpec, listing: DocxListing): string[] {
  if (spec.kind !== 'docx-fill') {
    return [];
  }
  const parts = new Map<string, DocxListing['paragraphs']>([
    [BODY, listing.paragraphs],
    ...listing.parts.map((part): [string, DocxListing['paragraphs']] => [
      part.name,
      part.paragraphs,
    ]),
  ]);
  const problems: string[] = [];
  for (const edit of spec.edits) {
    const part = edit.part ?? BODY;
    const paragraphs = parts.get(part);
    if (!paragraphs) {
      problems.push(
        `"part": "${part}" does not exist: the file has ${[...parts.keys()].join(', ')}`,
      );
      continue;
    }
    const count = paragraphs.length;
    const indexes = [edit.paragraph, ...('also' in edit ? edit.also : [])];
    const outside = indexes.filter((index) => index >= count);
    if (outside.length) {
      problems.push(`${placeOf(part, outside[0])} does not exist: ${part} has P0 to P${count - 1}`);
      continue;
    }
    const where = placeOf(part, edit.paragraph);
    if (edit.mode === 'text' && edit.find && !paragraphs[edit.paragraph].text.includes(edit.find)) {
      problems.push(
        `${where} does not contain ${JSON.stringify(edit.find)}; copy "find" exactly from the listing`,
      );
    }
    if (edit.mode !== 'remove' && !spec.fields[edit.field]) {
      problems.push(`edit on ${where} uses field "${edit.field}", which is not in "fields"`);
    }
  }
  const images = spec.dropImages.filter((index) => index >= listing.images.length);
  if (images.length) {
    problems.push(
      `dropImages ${images.join(', ')}: there are only ${listing.images.length} pictures`,
    );
  }
  return problems;
}

export function createFormatDrafter(deps: FormatDrafterDeps): FormatDrafter {
  const { methods, store } = deps;

  type Check = (spec: TFormatSpec) => string[];
  interface Drafted {
    answer: DraftAnswer;
    spec: TFormatSpec;
    reply: string;
  }

  /** Asks again with the problems and high effort; the whole conversation so far goes with it. */
  async function reviseSpec(
    model: string,
    messages: DraftMessage[],
    reply: string,
    problems: string,
    check: Check,
  ): Promise<Drafted> {
    logger.info(`[formats/draft] asking again with high effort: ${problems.slice(0, 500)}`);
    const retry = await askForJson(
      deps.model!,
      model,
      [
        ...messages,
        ...(reply ? [{ role: 'assistant' as const, text: reply }] : []),
        {
          role: 'user',
          text: `The spec has these problems:\n${problems}\nThink it through and answer again with the whole corrected JSON object only.`,
        },
      ],
      'high',
    );
    const answer = (retry.json ?? {}) as DraftAnswer;
    const spec = formatSpecSchema.parse(answer.spec);
    const left = check(spec);
    if (left.length) {
      throw new Error(left.join('; '));
    }
    return { answer, spec, reply: retry.reply };
  }

  /**
   * Asks once without extended thinking; when the answer is not JSON, does not fit the schema or
   * fails `check`, asks again with the problems and high effort.
   */
  async function askForSpec(
    model: string,
    messages: DraftMessage[],
    check: Check = () => [],
  ): Promise<Drafted> {
    let problems: string;
    let reply = '';
    try {
      const first = await askForJson(deps.model!, model, messages);
      reply = first.reply;
      const answer = (first.json ?? {}) as DraftAnswer;
      const parsed = formatSpecSchema.safeParse(answer.spec);
      const checked = parsed.success ? check(parsed.data) : [];
      if (parsed.success && !checked.length) {
        return { answer, spec: parsed.data, reply };
      }
      problems = parsed.success ? checked.join('\n') : zodMessage(parsed.error);
    } catch (error) {
      problems = `The answer could not be read as one JSON object (${(error as Error).message}).`;
    }
    return reviseSpec(model, messages, reply, problems, check);
  }

  /** A second reader's view of the template: what still belongs to the old document. */
  async function reviewTemplate(view: string, fields: TFormatSpec['fields']): Promise<string[]> {
    const labels = Object.entries(fields)
      .map(([name, field]) => `- {{${name}}}: ${field.label}`)
      .join('\n');
    try {
      const { json } = await askForJson(
        deps.model!,
        deps.model!.textModel,
        [
          { role: 'system', text: REVIEW_PROMPT },
          { role: 'user', text: `Tags:\n${labels}\n\n${view}` },
        ],
        'medium',
      );
      return ((json as ReviewAnswer | null)?.problems ?? [])
        .filter((problem) => typeof problem?.text === 'string' && problem.text)
        .slice(0, 20)
        .map((problem) =>
          `${String(problem.where ?? '?')}: ${JSON.stringify(problem.text)} ${typeof problem.why === 'string' ? `(${problem.why})` : ''}`.trim(),
        );
    } catch (error) {
      logger.warn(`[formats/draft] template review failed: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * The upload check: builds the template from the spec, reads it again for mistakes, and when it
   * finds any, has the spec redrafted with high effort, up to `MAX_REDRAFTS` times. What is still wrong after that is
   * kept as the format's checks for the admin.
   */
  async function checked<T extends { view: string; problems: string[] }>(
    model: string,
    messages: DraftMessage[],
    first: Drafted,
    build: (spec: TFormatSpec) => Promise<T>,
    check: Check,
  ): Promise<Drafted & { made: T; checks: string[] }> {
    let drafted = first;
    let made = await build(drafted.spec);
    let problems = [...made.problems, ...(await reviewTemplate(made.view, drafted.spec.fields))];
    logger.info(`[formats/draft] upload check found ${problems.length}: ${problems.join(' | ')}`);
    for (let round = 0; round < MAX_REDRAFTS && problems.length; round++) {
      try {
        drafted = await reviseSpec(
          model,
          messages,
          drafted.reply,
          `The template made from it, checked against the upload, still has these mistakes:\n${problems.join('\n')}\n\nThe template as it came out:\n${made.view}`,
          check,
        );
        made = await build(drafted.spec);
        problems = [...made.problems, ...(await reviewTemplate(made.view, drafted.spec.fields))];
      } catch (error) {
        logger.warn(`[formats/draft] redraft after the check failed: ${(error as Error).message}`);
        break;
      }
    }
    logger.info(
      `[formats/draft] upload check: ${problems.length} left for the admin: ${problems.join(' | ')}`,
    );
    return { ...drafted, made, checks: problems };
  }

  const saveLogo = async (tenantId: string, png: Buffer | null): Promise<IKbFormatAsset[]> => {
    if (!png) {
      return [];
    }
    const fileRef = await store.save({ tenantId, extension: '.png', buffer: png });
    return [{ name: 'logo.png', fileRef }];
  };

  async function draftWorkbook(input: DraftInput) {
    const [listing, cells] = await Promise.all([
      dumpWorkbook(input.buffer),
      readWorkbookCells(input.buffer),
    ]);
    const messages: DraftMessage[] = [
      { role: 'system', text: XLSX_PROMPT },
      { role: 'user', text: `Uploaded as "${input.title}".\n\n${listing}` },
    ];
    const template = (spec: TFormatSpec) =>
      spec.kind === 'xlsx-cells'
        ? sheetTemplate(cells, spec)
        : { view: '', problems: ['"spec.kind" must be "xlsx-cells" for an Excel form'] };
    /* The sheet's own problems are left to the upload check, so a doubt never fails the draft. */
    const check: Check = (spec) =>
      spec.kind === 'xlsx-cells' ? [] : ['"spec.kind" must be "xlsx-cells" for an Excel form'];
    const model = deps.model!.textModel;
    const first = await askForSpec(model, messages, check);
    const result = await checked(model, messages, first, async (spec) => template(spec), check);
    return { ...result, assets: [] as IKbFormatAsset[] };
  }

  /** A page drawn as a picture; `printedText` is the PDF's own text layer when it has one. */
  async function draftPicture(input: DraftInput, picture: Buffer, printedText: string[] = []) {
    const { jpeg, width, height } = await preparePicture(picture);
    const textLayer = printedText.length
      ? `\n\nThe text layer of this PDF, line by line (exact characters; where it reads as garbled Bangla, trust the picture):\n${printedText.join('\n')}`
      : '';
    const result = await askForSpec(deps.model!.visionModel, [
      {
        role: 'user',
        text: `${IMAGE_PROMPT}\n\nUploaded as "${input.title}".${textLayer}`,
        image: { mimeType: 'image/jpeg', base64: jpeg.toString('base64') },
      },
    ]);
    const spec = result.spec;
    let assets: IKbFormatAsset[] = [];
    if (spec.kind === 'docx-layout') {
      spec.blocks = spec.blocks.map(withNameLine);
      const logo = await cropLogo(jpeg, width, height, result.answer.logoBox).catch(() => null);
      assets = await saveLogo(input.tenantId, logo);
      if (assets.length) {
        spec.letterhead.logo = 'logo.png';
      } else {
        delete spec.letterhead.logo;
      }
    }
    return { ...result, spec, assets, checks: [FORMAT_WORD_FILE_HINT] };
  }

  async function draftPdf(input: DraftInput) {
    const page = await readPdfFirstPage(input.buffer);
    /* A PDF's Bangla text layer comes out in glyph order, not reading order: only the picture is reliable. */
    const lines = page.lines.some((line) => BANGLA.test(line)) ? [] : page.lines;
    return draftPicture(input, page.png, lines);
  }

  /**
   * A Word file is kept and filled in place, so new documents look exactly like it. When no
   * in-place format can be drafted, its layout is rebuilt from the text instead.
   */
  async function draftWord(input: DraftInput) {
    const listing = await readDocx(input.buffer);
    const described = describeDocx(listing);
    const model = deps.model!.textModel;
    const messages: DraftMessage[] = [
      { role: 'system', text: DOCX_PROMPT },
      { role: 'user', text: `Uploaded as "${input.title}".\n\n${described}` },
    ];
    const check: Check = (spec) =>
      spec.kind === 'docx-fill'
        ? checkWordEdits(spec, listing)
        : ['"spec.kind" must be "docx-fill" for a Word file'];
    try {
      const first = await askForSpec(model, messages, check);
      const result = await checked(
        model,
        messages,
        first,
        (spec) => tagWordFile(input.buffer, coverMarkedSpots(spec as WordFillSpec, listing.marks)),
        check,
      );
      const fileRef = await store.save({
        tenantId: input.tenantId,
        extension: '.docx',
        buffer: result.made.buffer,
      });
      return {
        ...result,
        spec: coverMarkedSpots(result.spec as WordFillSpec, listing.marks),
        assets: [{ name: TEMPLATE_DOCX, fileRef }],
      };
    } catch (error) {
      logger.warn(
        `[formats/draft] ${input.formatId}: Word file not fillable in place (${(error as Error).message}); rebuilding its layout`,
      );
    }
    const logo = listing.logo
      ? await sharp(listing.logo.buffer)
          .png()
          .toBuffer()
          .catch(() => null)
      : null;
    const result = await askForSpec(deps.model!.textModel, [
      { role: 'system', text: WORD_LAYOUT_PROMPT },
      {
        role: 'user',
        text: `Uploaded as "${input.title}". ${logo ? 'The file has a logo.' : 'The file has no logo.'}\n\n${described}`,
      },
    ]);
    const spec = result.spec;
    let assets: IKbFormatAsset[] = [];
    if (spec.kind === 'docx-layout') {
      spec.blocks = spec.blocks.map(withNameLine);
      assets = await saveLogo(input.tenantId, logo);
      if (assets.length) {
        spec.letterhead.logo = 'logo.png';
      } else {
        delete spec.letterhead.logo;
      }
    }
    return { ...result, spec, assets, checks: [] as string[] };
  }

  const drafters = {
    xlsx: draftWorkbook,
    docx: draftWord,
    pdf: draftPdf,
    image: (input: DraftInput) => draftPicture(input, input.buffer),
  };

  async function draft(input: DraftInput): Promise<void> {
    const { tenantId, formatId } = input;
    await tenantStorage.run({ tenantId }, async () => {
      const kind = FORMAT_SOURCE_TYPES[input.mimeType];
      if (!kind) {
        await methods.updateKbFormat(formatId, {
          status: 'failed',
          error: FORMAT_UNSUPPORTED_MESSAGE,
        });
        return;
      }
      if (!deps.model) {
        await methods.updateKbFormat(formatId, {
          status: 'failed',
          error: 'Drafting is not set up on this server (no model key).',
        });
        return;
      }
      try {
        const previous = await methods.getKbFormat(formatId);
        const { answer, spec, assets, checks } = await drafters[kind](input);
        /* A new draft needs a new approval, even when an earlier version was approved. */
        await methods.updateKbFormat(formatId, {
          kind: spec.kind,
          spec,
          assets,
          checks,
          error: null,
          status: 'draft',
          name:
            previous?.name && previous.name !== input.title
              ? previous.name
              : text(answer.name, 200) || input.title,
          category: previous?.category || text(answer.category, 60).toLowerCase(),
          usedFor: previous?.usedFor || text(answer.usedFor, FORMAT_USED_FOR_MAX),
        });
        await Promise.all(
          (previous?.assets ?? []).map((asset) =>
            store.remove(asset.fileRef).catch(() => undefined),
          ),
        );
        logger.info(`[formats/draft] ${tenantId}/${formatId}: ${spec.kind} drafted`);
      } catch (error) {
        logger.warn(`[formats/draft] ${tenantId}/${formatId} failed: ${(error as Error).message}`);
        await methods.updateKbFormat(formatId, {
          status: 'failed',
          error:
            'The format could not be read from this file. Try a clearer copy, or the original Word or Excel file.',
        });
      }
      deps.onChange?.(tenantId);
    });
  }

  return { draft };
}
