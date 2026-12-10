import { createHash } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { tool } from '@librechat/agents/langchain/tools';
import { defaultAutoPreparation, extractEnvVariable } from 'librechat-data-provider';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { TDocumentOcrConfig } from 'librechat-data-provider';
import type { UnstructuredClientOptions, UnstructuredElement } from './types';
import type { LayoutPlanner, LayoutResult } from './layout';
import type { UnstructuredClient } from './client';
import { READ_DOCUMENT_TOOL_NAME, documentReadToolDefinition } from './definitions';
import { elementsToMarkdown, mergePages } from './merge';
import { readPdfPages } from '../scan/read';
import { subsetPdf } from './pages';

/** Most characters returned to the model; the full text is in the sandbox file. */
export const MAX_RETURN_CHARS: number = 60_000;

const IMAGE_TYPES = /^image\/(jpeg|png|tiff|bmp|heic)$/;

export interface DocumentFile {
  file_id: string;
  filename: string;
  type: string;
  updatedAt?: Date | string;
  /** Set when the upload already put the file in the sandbox. */
  metadata?: { codeEnvRef?: object | null } | null;
}

/**
 * Whether the rebuild needs the source copied in. An image never has a copy until a call needs it,
 * and a scanned PDF sent to the model as a document skips the sandbox at upload.
 */
const needsSourceCopy = (file: DocumentFile): boolean =>
  IMAGE_TYPES.test(file.type) || file.metadata?.codeEnvRef == null;

/** Where the rebuild finds the source: the copy just made, the one from upload, or unknown. */
function sourcePath(file: DocumentFile, copied: SandboxFileRef | null): string {
  if (copied) {
    return `/mnt/data/${copied.name}`;
  }
  return file.metadata?.codeEnvRef != null ? `/mnt/data/${file.filename}` : '<source file>';
}

export interface SandboxFileRef {
  id: string;
  name: string;
  storage_session_id: string;
  kind: 'user';
  resource_id?: string;
}

/** A finished read, kept so that later requests on the same file are not charged again. */
export interface DocumentReading {
  elements: UnstructuredElement[];
  pagesRead: number[];
  pagesSkipped: number[];
  /** Pages the service returned something for. Only these are charged. */
  pagesCharged: number;
  /** The allowance did not cover the read, so nothing was sent. Never cached. */
  refused?: boolean;
  /** The vision model's layout plan and the units it cites, when the layout call ran. */
  layout?: LayoutResult;
}

export interface DocumentCharge {
  file: DocumentFile;
  pages: number;
  /** Hash of the file's bytes: a retry of the same read charges once. */
  contentHash: string;
  /** What the vision model's calls on this read cost; charged on top of the pages. */
  visionCostUsd: number;
}

export interface DocumentReadDeps {
  client: UnstructuredClient;
  maxPages: number;
  /** Files the current user may use in this conversation. Must never return another user's file. */
  listFiles: () => Promise<DocumentFile[]>;
  readBytes: (file: DocumentFile) => Promise<Buffer | null>;
  getCached: (key: string) => Promise<DocumentReading | undefined>;
  setCached: (key: string, reading: DocumentReading) => Promise<void>;
  /** Whether the allowance covers this many pages. Absent means pages are not metered. */
  checkAllowance?: (pages: number) => Promise<boolean>;
  recordCharge: (charge: DocumentCharge) => Promise<void>;
  uploadToSandbox: (name: string, content: string) => Promise<SandboxFileRef>;
  /**
   * Puts an image's own bytes in the sandbox for the rebuild to crop from. Images are not copied
   * at upload, since most questions about one never need the sandbox. Null when it fails.
   */
  copySource?: (file: DocumentFile, bytes: Buffer) => Promise<SandboxFileRef | null>;
  /** Plans the Word layout of a fresh read. Absent when the layout call is not configured. */
  planLayout?: LayoutPlanner;
  /** Adds structure roles to a fresh read's lines. Absent when the structure call is not configured. */
  labelStructure?: (
    file: DocumentFile,
    buffer: Buffer,
    elements: UnstructuredElement[],
  ) => Promise<UnstructuredElement[]>;
}

type ToolOutput = [string, { session_id: string; files: SandboxFileRef[] } | undefined];

/** Whether this assistant, for this institution, may send documents out. Denies unless both agree. */
export function isDocumentOcrAllowed({
  config,
  ocrAccess,
  agentId,
}: {
  config?: Partial<TDocumentOcrConfig>;
  ocrAccess?: boolean;
  agentId?: string;
}): boolean {
  if (!config?.apiUrl || !config.apiKey || !agentId || ocrAccess !== true) {
    return false;
  }
  return config.agents?.includes(agentId) === true;
}

/** Pages the service returned elements for, counted before they are merged with parser text. */
const countPagesReturned = (elements: UnstructuredElement[]): number =>
  new Set(elements.map((element) => element.metadata?.page_number ?? 1)).size;

export const resolveDocumentOcrClientOptions = (
  config: TDocumentOcrConfig,
): UnstructuredClientOptions => ({
  apiUrl: extractEnvVariable(config.apiUrl),
  apiKey: extractEnvVariable(config.apiKey),
  profile: config.profile,
  concurrency: config.concurrency,
});

interface ClassifiedFile {
  file_id?: string;
  filename?: string;
  type?: string;
  metadata?: { preparation?: { scan?: { ocrPages?: number[]; garbledPages?: number[] } } } | null;
}

/** An image is visible to the model, so reading it with OCR is only for rebuilding it or copying it out. */
const IMAGE_NOTE =
  'These attached images reach you as pictures, without their names. Call read_document on one only when the user wants its page turned into a document (Word, PDF, Excel) or its text copied out in full. To answer, solve, explain or translate what it shows, read the picture yourself:';

/**
 * Tells the assistant which attached files need OCR: PDF pages the upload's classifier flagged,
 * and images, which are not classified. Without this it cannot know a PDF is a scan, and searches
 * it first; nor the name of an image, which it then retypes by eye (both seen in real runs).
 */
export function buildDocumentReadContext(files: ClassifiedFile[]): string | undefined {
  const seen = new Set<string | undefined>();
  const lines: string[] = [];
  const images: string[] = [];
  const digital: string[] = [];
  for (const file of files) {
    if (seen.has(file.file_id)) {
      continue;
    }
    if (file.type && IMAGE_TYPES.test(file.type)) {
      seen.add(file.file_id);
      images.push(`- "${file.filename}"`);
      continue;
    }
    const scan = file.metadata?.preparation?.scan;
    const pages = scan?.ocrPages;
    if (!pages?.length) {
      continue;
    }
    seen.add(file.file_id);
    lines.push(`- "${file.filename}": pages ${describeRange(pages)}`);
    if (scan?.garbledPages?.length === pages.length) {
      digital.push(`"${file.filename}"`);
    }
  }
  const sections: string[] = [];
  if (lines.length > 0) {
    sections.push(
      `These attached files are scanned or have damaged text on these pages, so file_search and pdftotext cannot read them:\n${lines.join('\n')}\nWhen the user wants anything done with one of them, call read_document on it first, before file_search or any skill.`,
    );
  }
  if (images.length > 0) {
    sections.push(`${IMAGE_NOTE}\n${images.join('\n')}`);
  }
  if (sections.length === 0) {
    return undefined;
  }
  const reading = sections.join('\n');
  if (digital.length === 0) {
    return reading;
  }
  return `${reading}\nException: ${digital.join(', ')} are digital PDFs, not scans. To turn one into Word, use the pdf-to-docx skill without read_document: it repairs the text for free and keeps the original pictures. If its gate fails on the text, do not ask the user: call read_document and follow its note.`;
}

/** Sandbox names are ASCII and short: a long Bangla file name once broke every sandbox run. */
const sandboxBase = (file: DocumentFile): string => `document-${file.file_id.slice(0, 8)}`;

/** A PDF whose text was extracted at upload is recorded as text/plain; its stored bytes are the PDF. */
const isPdf = (file: DocumentFile): boolean =>
  file.type === 'application/pdf' || /\.pdf$/i.test(file.filename);

const describeRange = (pages: number[]): string => pages.join(', ');

async function readDocument(
  file: DocumentFile,
  buffer: Buffer,
  deps: Pick<DocumentReadDeps, 'client' | 'maxPages' | 'checkAllowance'>,
): Promise<DocumentReading> {
  if (IMAGE_TYPES.test(file.type)) {
    if (deps.checkAllowance && !(await deps.checkAllowance(1))) {
      return { elements: [], pagesRead: [], pagesSkipped: [1], pagesCharged: 0, refused: true };
    }
    const ocrElements = await deps.client.partition({
      buffer,
      filename: file.filename,
      type: file.type,
    });
    return {
      elements: mergePages({ ocrElements, ocrPages: [1], texts: [] }),
      pagesRead: [1],
      pagesSkipped: [],
      pagesCharged: countPagesReturned(ocrElements),
    };
  }

  const { texts, kinds, lines, sizes } = await readPdfPages(
    new Uint8Array(buffer),
    defaultAutoPreparation.ocrMinCharsPerPage,
  );
  const needed = kinds.flatMap((kind, index) => (kind === 'text' ? [] : [index + 1]));
  const pagesRead = needed.slice(0, deps.maxPages);
  const pagesSkipped = needed.slice(deps.maxPages);
  if (
    pagesRead.length > 0 &&
    deps.checkAllowance &&
    !(await deps.checkAllowance(pagesRead.length))
  ) {
    const usable = texts.map((text, index) => (needed.includes(index + 1) ? '' : text));
    return {
      elements: mergePages({ ocrElements: [], ocrPages: [], texts: usable, lines, sizes }),
      pagesRead: [],
      pagesSkipped: needed,
      pagesCharged: 0,
      refused: true,
    };
  }
  const ocrElements =
    pagesRead.length > 0
      ? await deps.client.partition({
          buffer: await subsetPdf(buffer, pagesRead),
          filename: `${sandboxBase(file)}.pdf`,
          type: 'application/pdf',
        })
      : [];
  /* A skipped page's parser text is damaged or empty, so it is left out rather than passed on. */
  const usable = texts.map((text, index) => (pagesSkipped.includes(index + 1) ? '' : text));
  return {
    elements: mergePages({ ocrElements, ocrPages: pagesRead, texts: usable, lines, sizes }),
    pagesRead,
    pagesSkipped,
    pagesCharged: countPagesReturned(ocrElements),
  };
}

/** Roles are an aid to the rebuild, so a failed structure call keeps the read as it is. */
async function withStructure(
  deps: Pick<DocumentReadDeps, 'labelStructure'>,
  file: DocumentFile,
  buffer: Buffer,
  reading: DocumentReading,
): Promise<DocumentReading> {
  if (!deps.labelStructure || reading.elements.length === 0) {
    return reading;
  }
  try {
    return { ...reading, elements: await deps.labelStructure(file, buffer, reading.elements) };
  } catch (error) {
    logger.error('[read_document] the structure call failed', error);
    return reading;
  }
}

/**
 * The layout plan is made only for scanned pages the reader read; a failed call keeps the read, and
 * the sandbox then rebuilds by its rules.
 */
async function withLayout(
  deps: Pick<DocumentReadDeps, 'planLayout'>,
  file: DocumentFile,
  buffer: Buffer,
  reading: DocumentReading,
): Promise<DocumentReading> {
  if (!deps.planLayout || reading.pagesRead.length === 0 || reading.elements.length === 0) {
    return reading;
  }
  try {
    const layout = await deps.planLayout(file, buffer, reading.elements);
    return layout ? { ...reading, layout } : reading;
  } catch (error) {
    logger.error('[read_document] the layout call failed', error);
    return reading;
  }
}

/** The read already succeeded and was cached, so a failed record must not fail the turn. */
async function chargeForReading(
  deps: Pick<DocumentReadDeps, 'recordCharge'>,
  file: DocumentFile,
  reading: DocumentReading,
  contentHash: string,
): Promise<void> {
  const visionCostUsd = reading.layout?.costUsd ?? 0;
  if (reading.pagesCharged === 0 && visionCostUsd === 0) {
    return;
  }
  try {
    await deps.recordCharge({
      file,
      pages: reading.pagesCharged,
      contentHash,
      visionCostUsd,
    });
  } catch (error) {
    logger.error('[read_document] could not record the charge', error);
  }
}

/**
 * Creates the Office Assistant's document reader. A failure comes back as a message saying what to
 * do instead, so the assistant falls back to its sandbox recipe rather than failing the turn.
 */
export function createDocumentReadTool(deps: DocumentReadDeps): DynamicStructuredTool {
  const run = async (
    { filename }: { filename: string },
    config?: { toolCall?: { session_id?: string } },
  ): Promise<ToolOutput> => {
    const fallback =
      'Follow your sandbox recipe for scans instead, and tell the user the page text may need checking.';
    try {
      const files = await deps.listFiles();
      const wanted = filename.trim().toLowerCase();
      const file = files.find((candidate) => candidate.filename.toLowerCase() === wanted);
      if (!file) {
        const names = files.map((candidate) => `"${candidate.filename}"`).join(', ') || 'none';
        return [`No file named "${filename}" in this conversation. Files: ${names}.`, undefined];
      }
      if (!isPdf(file) && !IMAGE_TYPES.test(file.type)) {
        return [
          `"${file.filename}" is not a PDF or an image, so this tool cannot read it.`,
          undefined,
        ];
      }
      const buffer = await deps.readBytes(file);
      if (!buffer) {
        return [`The stored copy of "${file.filename}" could not be read. ${fallback}`, undefined];
      }

      const key = createHash('sha256').update(buffer).digest('hex');
      const cached = await deps.getCached(key);
      let reading = cached ?? (await readDocument(file, buffer, deps));
      if (!cached && !reading.refused) {
        reading = await withStructure(deps, file, buffer, reading);
        reading = await withLayout(deps, file, buffer, reading);
        await deps.setCached(key, reading);
        await chargeForReading(deps, file, reading, key);
      }

      const markdown = elementsToMarkdown(reading.elements);
      const base = sandboxBase(file);
      const plan = reading.layout?.plan ? reading.layout : null;
      const [elementsRef, markdownRef, sourceRef, layoutRef] = await Promise.all([
        deps.uploadToSandbox(`${base}.elements.json`, JSON.stringify(reading.elements)),
        deps.uploadToSandbox(`${base}.md`, markdown),
        deps.copySource && needsSourceCopy(file)
          ? deps.copySource(file, buffer)
          : Promise.resolve(null),
        plan
          ? deps.uploadToSandbox(
              `${base}.layout.json`,
              JSON.stringify({ units: plan.units, plan: plan.plan }),
            )
          : Promise.resolve(null),
      ]);
      const source = sourcePath(file, sourceRef);

      const notes = [
        `Read "${file.filename}". Saved as ${[elementsRef, markdownRef, layoutRef]
          .filter((ref): ref is SandboxFileRef => ref !== null)
          .map((ref) => `/mnt/data/${ref.name}`)
          .join(
            ', ',
          )} for this request only; on a later request call read_document again, which is free.`,
        layoutRef
          ? `The page layout was planned from the scan (${layoutRef.name}). For Word, load the docx skill and run this command, not scan_to_docx.py: cd /mnt/data && python3 /mnt/data/skills/docx/scripts/layout.py build ${layoutRef.name} ${elementsRef.name} ${source} /mnt/data/<name>.docx with the final file name. Never edit ${layoutRef.name}. Only if the run ends in "check: FAILED" or an error, run python3 /mnt/data/skills/docx/scripts/scan_to_docx.py ${elementsRef.name} ${source} /mnt/data/<name>.docx instead, with the same file name.`
          : `For Word, load the docx skill and run: cd /mnt/data && python3 /mnt/data/skills/docx/scripts/scan_to_docx.py ${elementsRef.name} ${source} /mnt/data/<name>.docx with the final file name.`,
        'Do not copy or rename the .docx afterwards, because every file in /mnt/data is delivered. "Doc" and "Word" both mean this .docx: never convert it to .doc, which drops the embedded Bangla font.',
      ];
      if (reading.refused) {
        notes.push(
          `Pages ${describeRange(reading.pagesSkipped)} were NOT read: there is not enough allowance left to read scanned pages. Tell the user.`,
        );
      } else if (reading.pagesSkipped.length > 0) {
        notes.push(
          `Pages ${describeRange(reading.pagesSkipped)} were NOT read: only ${deps.maxPages} pages are read per document. Tell the user.`,
        );
      }
      if (markdown.length > MAX_RETURN_CHARS) {
        notes.push(`Text cut at ${MAX_RETURN_CHARS} characters; the rest is in the .md file.`);
      }
      return [
        `${notes.join('\n')}\n\n${markdown.slice(0, MAX_RETURN_CHARS)}`,
        {
          session_id: config?.toolCall?.session_id || elementsRef.storage_session_id,
          files: [elementsRef, markdownRef, sourceRef, layoutRef].filter(
            (ref): ref is SandboxFileRef => ref !== null,
          ),
        },
      ];
    } catch (error) {
      logger.error('[read_document] failed', error);
      return [`Could not read "${filename}" with this tool. ${fallback}`, undefined];
    }
  };
  return tool(
    run as never,
    {
      name: READ_DOCUMENT_TOOL_NAME,
      description: documentReadToolDefinition.description,
      schema: documentReadToolDefinition.schema,
      responseFormat: 'content_and_artifact',
    } as never,
  ) as unknown as DynamicStructuredTool;
}
