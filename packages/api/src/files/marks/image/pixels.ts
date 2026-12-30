import sharp from 'sharp';
import type { FileMarkOf } from 'librechat-data-provider';
import type { Sharp } from 'sharp';
import { BLEND_MARGIN, MAX_PICTURE_PIXELS } from './limits';

/** Decoded pixels, 8 bits a channel: three channels, or four with alpha. */
export interface Pixels {
  data: Buffer;
  width: number;
  height: number;
  channels: 3 | 4;
}

export interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The picture turned the way a browser shows it. */
export const openPicture = (bytes: Buffer): Sharp =>
  sharp(bytes, { limitInputPixels: MAX_PICTURE_PIXELS }).rotate();

export const openPixels = ({ data, width, height, channels }: Pixels): Sharp =>
  sharp(data, { raw: { width, height, channels } });

export async function readPixels(picture: Sharp): Promise<Pixels> {
  const { data, info } = await picture
    .toColourspace('srgb')
    .raw({ depth: 'uchar' })
    .toBuffer({ resolveWithObject: true });
  return {
    data,
    width: info.width,
    height: info.height,
    channels: info.channels === 4 ? 4 : 3,
  };
}

/** The whole pixels an area covers, never fewer than one. */
export function toPixelBox(
  [x, y, w, h]: FileMarkOf<'area'>['rect'],
  { width, height }: { width: number; height: number },
): PixelBox {
  const left = Math.min(width - 1, Math.round(x * width));
  const top = Math.min(height - 1, Math.round(y * height));
  const right = Math.min(width, Math.max(left + 1, Math.round((x + w) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.round((y + h) * height)));
  return { left, top, width: right - left, height: bottom - top };
}

/** Pixels around an area over which the paste fades into the original. */
export function blendMargin({ width, height }: PixelBox): number {
  const { share, min, max } = BLEND_MARGIN;
  return Math.round(Math.min(max, Math.max(min, Math.min(width, height) * share)));
}

/** The box grown on every side, cut at the picture's edges. */
export function growBox(
  box: PixelBox,
  by: number,
  { width, height }: { width: number; height: number },
): PixelBox {
  const left = Math.max(0, box.left - by);
  const top = Math.max(0, box.top - by);
  return {
    left,
    top,
    width: Math.min(width, box.left + box.width + by) - left,
    height: Math.min(height, box.top + box.height + by) - top,
  };
}
