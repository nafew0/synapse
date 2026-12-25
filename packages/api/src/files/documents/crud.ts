import * as fs from 'fs';
import yauzl from 'yauzl';
import {
  megabyte,
  FileSources,
  excelMimeTypes,
  defaultAutoPreparation,
} from 'librechat-data-provider';
import type { FilePageScan, SpreadsheetParsing } from 'librechat-data-provider';
import type { MistralOCRUploadResult } from '~/types';
import type { TurnCaller } from '~/agents/scope';
import { spreadsheetToText } from './spreadsheet';
import { summarizeScan } from '../scan/classify';
import { assertSafeZipSize } from './zipSafety';
import { readPdfPages } from '../scan/read';
import { contentToText } from './odt';
import { pptxToText } from './pptx';
import { docxToText } from './docx';

type ParsedDocument = {
  text: string;
  /** Pages the parser walked; only PDFs report one, and it decides whether a file reads as a scan. */
  pages?: number;
  /** Which pages need OCR; PDFs only. */
  scan?: FilePageScan;
};

type FileParseFn = (file: Express.Multer.File, minCharsPerPage: number) => Promise<ParsedDocument>;

/** Parser output plus the page count the OCR threshold needs. */
export interface DocumentParseResult extends MistralOCRUploadResult {
  pages?: number;
  scan?: FilePageScan;
}

/** No usable text. A fully scanned PDF lands here, and its page verdicts must still reach the caller. */
export class EmptyDocumentError extends Error {
  scan?: FilePageScan;

  constructor(scan?: FilePageScan) {
    super('No text found in document');
    this.name = 'EmptyDocumentError';
    this.scan = scan;
  }
}

const DOCUMENT_PARSER_MAX_FILE_SIZE = 30 * megabyte;
const ODT_MAX_DECOMPRESSED_SIZE = 50 * megabyte;

/**
 * Parses an uploaded document and extracts its text content and metadata.
 * Handled types must stay in sync with `documentParserMimeTypes` from data-provider.
 *
 * @throws {Error} if `file.mimetype` is not handled, file exceeds size limit, or no text is found.
 */
export async function parseDocument({
  file,
  req,
  ocrMinCharsPerPage = defaultAutoPreparation.ocrMinCharsPerPage,
}: {
  file: Express.Multer.File;
  req?: Pick<TurnCaller, 'config'>;
  ocrMinCharsPerPage?: number;
}): Promise<DocumentParseResult> {
  const parseFn = getParserForMimeType(file.mimetype, req?.config?.spreadsheetParsing);
  if (!parseFn) {
    throw new Error(`Unsupported file type in document parser: ${file.mimetype}`);
  }

  const fileSize = file.size ?? (file.path != null ? (await fs.promises.stat(file.path)).size : 0);
  if (fileSize > DOCUMENT_PARSER_MAX_FILE_SIZE) {
    const limitMB = DOCUMENT_PARSER_MAX_FILE_SIZE / megabyte;
    const sizeMB = Math.ceil(fileSize / megabyte);
    throw new Error(
      `File "${file.originalname}" exceeds the ${limitMB}MB document parser limit (${sizeMB}MB).`,
    );
  }

  const { text, pages, scan } = await parseFn(file, ocrMinCharsPerPage);

  if (!text?.trim()) {
    throw new EmptyDocumentError(scan);
  }

  return {
    filename: file.originalname,
    bytes: Buffer.byteLength(text, 'utf8'),
    filepath: FileSources.document_parser,
    text,
    images: [],
    pages,
    scan,
  };
}

/** Maps a MIME type to its document parser function, or `undefined` if unsupported. */
function getParserForMimeType(
  mimetype: string,
  configured?: Partial<SpreadsheetParsing>,
): FileParseFn | undefined {
  if (mimetype === 'application/pdf') {
    return pdfToText;
  }
  if (mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return wordDocToText;
  }
  if (
    excelMimeTypes.test(mimetype) ||
    mimetype === 'application/vnd.oasis.opendocument.spreadsheet'
  ) {
    return async (file) => ({ text: await spreadsheetToText(file, configured) });
  }
  if (mimetype === 'application/vnd.oasis.opendocument.text') {
    return odtToText;
  }
  if (mimetype === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
    return slidesToText;
  }
  return undefined;
}

/** Parses PDF, returns the text inside and a verdict on each page. */
async function pdfToText(
  file: Express.Multer.File,
  minCharsPerPage: number,
): Promise<ParsedDocument> {
  const data = new Uint8Array(await fs.promises.readFile(file.path));
  const { texts, kinds } = await readPdfPages(data, minCharsPerPage);
  return {
    text: texts.map((text) => `${text}\n`).join(''),
    pages: kinds.length,
    scan: summarizeScan(kinds),
  };
}

/** Parses Word document, returns text inside, with each table as CSV rows. */
async function wordDocToText(file: Express.Multer.File): Promise<ParsedDocument> {
  const buffer = await fs.promises.readFile(file.path);
  /* Reject zip-bomb DOCX before mammoth's internal extractor runs.
   * mammoth has no decompressed-size cap of its own; without this, a
   * sub-1MB compressed bomb (~200x ratio) would block the event loop
   * and spike RSS to ~1GB. See SEC review on PR #12934. */
  await assertSafeZipSize(buffer, { name: file.originalname ?? 'docx' });
  return { text: await docxToText(buffer) };
}

/** Parses OpenDocument Text (.odt), returns text inside, with each table as CSV rows. */
async function odtToText(file: Express.Multer.File): Promise<ParsedDocument> {
  return { text: contentToText(await extractOdtContentXml(file.path)) };
}

/** Parses PowerPoint presentation, returns the text on each slide. */
async function slidesToText(file: Express.Multer.File): Promise<ParsedDocument> {
  const buffer = await fs.promises.readFile(file.path);
  await assertSafeZipSize(buffer, { name: file.originalname ?? 'pptx' });
  return { text: await pptxToText(buffer) };
}

/**
 * Streams content.xml out of an ODT ZIP archive using yauzl, counting real
 * decompressed bytes and aborting mid-inflate if the cap is exceeded.
 * Unlike JSZip metadata checks, this cannot be bypassed by falsifying
 * the ZIP central directory's uncompressedSize fields.
 *
 * The zipfile is closed on all exit paths (success, size cap, missing entry,
 * error) to prevent file descriptor leaks.
 */
function extractOdtContentXml(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        return reject(err);
      }
      if (!zipfile) {
        return reject(new Error('Failed to open ODT file'));
      }

      let settled = false;
      const finish = (error: Error | null, result?: string) => {
        if (settled) {
          return;
        }
        settled = true;
        zipfile.close();
        if (error) {
          reject(error);
        } else {
          resolve(result as string);
        }
      };

      let found = false;
      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== 'content.xml') {
          zipfile.readEntry();
          return;
        }
        found = true;
        zipfile.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr) {
            return finish(streamErr);
          }
          if (!readStream) {
            return finish(new Error('Failed to open content.xml stream'));
          }

          let totalBytes = 0;
          const chunks: Buffer[] = [];

          readStream.on('data', (chunk: Buffer) => {
            totalBytes += chunk.byteLength;
            if (totalBytes > ODT_MAX_DECOMPRESSED_SIZE) {
              readStream.destroy(
                new Error(
                  `ODT content.xml exceeds the ${ODT_MAX_DECOMPRESSED_SIZE / megabyte}MB decompressed limit`,
                ),
              );
              return;
            }
            chunks.push(chunk);
          });

          readStream.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
          readStream.on('error', (readErr: Error) => finish(readErr));
        });
      });

      zipfile.on('end', () => {
        if (!found) {
          finish(new Error('ODT file is missing content.xml'));
        }
      });

      zipfile.on('error', (zipErr: Error) => finish(zipErr));
    });
  });
}
