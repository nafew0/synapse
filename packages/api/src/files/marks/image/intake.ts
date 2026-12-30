import sharp from 'sharp';
import { MARK_LIMITS, FileMarkRejection } from 'librechat-data-provider';
import type { FileMark, FileMarkOf } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import { MAX_PICTURE_PIXELS, RECT_TOLERANCE } from './limits';
import { openPicture } from './pixels';

/** A marked picture's record and bytes, read once and kept for the whole request. */
export interface MarkedPicture {
  file: IMongoFile;
  bytes: Buffer;
}

export const isAreaMark = (mark: FileMark): mark is FileMarkOf<'area'> => mark.kind === 'area';

/** The marks of a message whose file is a picture; empty for any other file. */
export const getPictureMarks = (marks?: FileMark[] | null): FileMarkOf<'area'>[] =>
  (marks ?? []).filter(isAreaMark).filter((mark) => mark.target?.image != null);

const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const PICTURE_FORMATS = new Set<string | undefined>(['png', 'jpeg', 'webp']);

export const isMarkablePicture = (type?: string | null): boolean => PICTURE_TYPES.has(type ?? '');

/** The rectangle cut at the picture's edges, or null when it is outside them or too small. */
function fitRect([left, top, width, height]: FileMarkOf<'area'>['rect']):
  | FileMarkOf<'area'>['rect']
  | null {
  const limit = 1 + RECT_TOLERANCE;
  const isInside = left + width <= limit && top + height <= limit;
  if (!isInside || width < MARK_LIMITS.areaSide || height < MARK_LIMITS.areaSide) {
    return null;
  }
  return [left, top, Math.min(width, 1 - left), Math.min(height, 1 - top)];
}

/**
 * Checks `area` marks against the picture they are on. Throws when the picture cannot be decoded.
 * The marks are labelled by `labelAreas`, once equal areas have been joined.
 */
export async function checkAreas(
  marks: FileMarkOf<'area'>[],
  { file, bytes }: MarkedPicture,
): Promise<FileMarkOf<'area'>[] | FileMarkRejection> {
  const {
    format,
    pages = 1,
    autoOrient,
  } = await sharp(bytes, {
    limitInputPixels: false,
  }).metadata();
  if (!PICTURE_FORMATS.has(format) || pages > 1) {
    return FileMarkRejection.UNSUPPORTED_FILE;
  }
  const { width, height } = autoOrient;
  if (width * height > MAX_PICTURE_PIXELS) {
    return FileMarkRejection.FILE_TOO_LARGE;
  }
  await openPicture(bytes).resize(8, 8, { fit: 'fill' }).toBuffer();

  const saved: FileMarkOf<'area'>[] = [];
  for (const { kind, file_id, page, rect, note } of marks) {
    const fitted = fitRect(rect);
    if (page !== 1 || !fitted) {
      return FileMarkRejection.INVALID;
    }
    saved.push({
      kind,
      file_id,
      page,
      rect: fitted,
      ...(note && { note }),
      filename: file.filename,
      target: { image: { width, height } },
    });
  }
  return saved;
}

/** Names the areas by the number the guide picture shows on them. */
export const labelAreas = (marks: FileMarkOf<'area'>[]): FileMarkOf<'area'>[] =>
  marks.map((mark, index) => ({ ...mark, label: `Area ${index + 1}` }));
