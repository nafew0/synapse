import sharp from 'sharp';
import { HARD_MAX_TOOL_RESULT_CHARS } from '@librechat/agents';

/**
 * The images read in one model turn share one {@link HARD_MAX_TOOL_RESULT_CHARS} budget (the
 * patched SDK projects them with twice that, and keeps half for images), and every image past
 * the total is dropped. A quarter each lets a turn read four images, such as a grid and two crops.
 * The configured `maxToolResultChars` caps tool text only, not these images.
 */
const MAX_IMAGE_BASE64_CHARS = Math.floor(HARD_MAX_TOOL_RESULT_CHARS / 4);

/** Vision providers downsample past this edge, so larger renders buy no detail. */
const MAX_IMAGE_EDGE = 1568;

/**
 * Images past this many pixels are never decoded for the model: a few KB of AVIF or PNG can
 * declare 15000×15000, and decoding it took the process past 4 GB.
 */
export const MAX_MODEL_PIXELS = 40_000_000;

const JPEG_STEPS: ReadonlyArray<{ edge: number; quality: number }> = [
  { edge: MAX_IMAGE_EDGE, quality: 80 },
  { edge: 1200, quality: 70 },
  { edge: 1000, quality: 60 },
  { edge: 800, quality: 55 },
];

export interface ModelImage {
  base64: string;
  mimeType: string;
  bytes: number;
}

/**
 * Returns an image small enough for the model to see. The agents SDK drops tool results over
 * {@link HARD_MAX_TOOL_RESULT_CHARS}, so a 435 KB scan (580K base64 chars) reached the model as
 * "[omitted 1 oversized atomic tool-content block: image_url]", and so did three 200% crops read
 * in one turn. Images under the per-image budget and edge pass through untouched; larger ones are
 * re-encoded as JPEG on white, shrinking until they fit. Returns null when even the smallest step
 * is too large. Images over {@link MAX_MODEL_PIXELS} make sharp throw.
 */
export async function fitImageForModel(
  buffer: Buffer,
  mimeType: string,
): Promise<ModelImage | null> {
  const base64 = buffer.toString('base64');
  if (base64.length <= MAX_IMAGE_BASE64_CHARS) {
    const { width = 0, height = 0 } = await sharp(buffer, { limitInputPixels: MAX_MODEL_PIXELS })
      .metadata()
      .catch(() => ({ width: 0, height: 0 }));
    if (width <= MAX_IMAGE_EDGE && height <= MAX_IMAGE_EDGE) {
      return { base64, mimeType, bytes: buffer.length };
    }
  }

  for (const { edge, quality } of JPEG_STEPS) {
    const jpeg = await sharp(buffer, { limitInputPixels: MAX_MODEL_PIXELS })
      .rotate()
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality })
      .toBuffer();
    const encoded = jpeg.toString('base64');
    if (encoded.length <= MAX_IMAGE_BASE64_CHARS) {
      return { base64: encoded, mimeType: 'image/jpeg', bytes: jpeg.length };
    }
  }
  return null;
}

/**
 * Magic-byte sniff for the raster formats we inline. Preferred over the
 * extension so a mislabelled `.png` that is really a JPEG is declared with
 * the MIME the provider will actually validate the bytes against. Returns
 * `undefined` when the header matches none of the supported formats.
 */
export function sniffImageMime(buffer: Buffer): string | undefined {
  if (buffer.length < 4) return undefined;
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    return 'image/gif';
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }
  return undefined;
}

/**
 * Cheap structural check that the image bytes are complete, not just that the
 * header sniffed valid — a truncated/interrupted write can keep a valid magic
 * prefix while the body is missing, which would then fail `saveBase64Image`
 * resizing or the next provider request instead of the intended bash-hint
 * fallback. Only png (fixed 8-byte IEND trailer) and webp (self-describing
 * RIFF size) have a false-positive-free end marker; jpeg/gif can legitimately
 * carry trailing metadata, so those stay at header-level sniffing rather than
 * risk rejecting a valid file.
 */
export function isCompleteImage(buffer: Buffer, mime: string): boolean {
  if (mime === 'image/png') {
    if (buffer.length < 8) return false;
    const iend = buffer.subarray(buffer.length - 8);
    return (
      iend[0] === 0x49 &&
      iend[1] === 0x45 &&
      iend[2] === 0x4e &&
      iend[3] === 0x44 &&
      iend[4] === 0xae &&
      iend[5] === 0x42 &&
      iend[6] === 0x60 &&
      iend[7] === 0x82
    );
  }
  if (mime === 'image/webp') {
    if (buffer.length < 12) return false;
    return buffer.readUInt32LE(4) === buffer.length - 8;
  }
  return true;
}
