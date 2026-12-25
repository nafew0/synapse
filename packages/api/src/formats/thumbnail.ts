import path from 'path';
import sharp from 'sharp';
import { logger } from '@librechat/data-schemas';
import { convertOfficeToPdf, probeLibreOfficeBinary } from '~/files/documents/libreoffice';
import { readPdfFirstPage } from './pdf';

/** Width of a format card's picture of its first page, at twice the card's size for sharp screens. */
export const THUMBNAIL_WIDTH = 560;
const CACHE_SIZE = 100;
const OFFICE_EXTENSIONS = new Set(['.docx', '.xlsx']);

const cache = new Map<string, Buffer | null>();

const remember = (key: string, png: Buffer | null): Buffer | null => {
  cache.delete(key);
  cache.set(key, png);
  if (cache.size > CACHE_SIZE) {
    cache.delete(cache.keys().next().value as string);
  }
  return png;
};

const shrink = (image: Buffer): Promise<Buffer> =>
  sharp(image)
    .rotate()
    .resize({ width: THUMBNAIL_WIDTH, withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .png({ compressionLevel: 9 })
    .toBuffer();

async function draw(buffer: Buffer, mimeType: string, extension: string): Promise<Buffer | null> {
  if (mimeType.startsWith('image/')) {
    return shrink(buffer);
  }
  if (mimeType === 'application/pdf') {
    return shrink((await readPdfFirstPage(buffer, THUMBNAIL_WIDTH * 1.5)).png);
  }
  if (OFFICE_EXTENSIONS.has(extension) && (await probeLibreOfficeBinary()).available) {
    const pdf = await convertOfficeToPdf(buffer, extension.slice(1));
    return shrink((await readPdfFirstPage(pdf, THUMBNAIL_WIDTH * 1.5)).png);
  }
  return null;
}

/**
 * A small picture of the first page of an uploaded file: pictures and PDFs always, Word and Excel
 * when LibreOffice is installed. Null when it cannot be drawn here (the console then draws Word and
 * Excel itself). Results are kept in memory per stored file, which never changes once saved.
 */
export async function firstPageThumbnail(input: {
  fileRef: string;
  filename: string;
  mimeType: string;
  read: () => Promise<Buffer>;
}): Promise<Buffer | null> {
  if (cache.has(input.fileRef)) {
    return remember(input.fileRef, cache.get(input.fileRef) ?? null);
  }
  const extension = path.extname(input.filename).toLowerCase();
  try {
    return remember(input.fileRef, await draw(await input.read(), input.mimeType, extension));
  } catch (error) {
    logger.warn(`[formats] no thumbnail for ${input.filename}: ${(error as Error).message}`);
    return remember(input.fileRef, null);
  }
}

/** Forgets every thumbnail; for tests. */
export const forgetThumbnails = (): void => cache.clear();
