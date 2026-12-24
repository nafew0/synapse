import type { FileMarkOf } from 'librechat-data-provider';
import type { PixelBox, Pixels } from './pixels';
import { blendMargin, growBox, openPicture, openPixels, readPixels, toPixelBox } from './pixels';
import { MODEL_EDGE, MODEL_QUALITY } from './limits';

export interface ModelPicture {
  type: 'image/jpeg' | 'image/png';
  bytes: Buffer;
}

export interface GuidePictures {
  /** The picture to change. */
  picture: ModelPicture;
  /** The same picture with the numbered areas drawn on it. */
  guide: ModelPicture;
}

interface Size {
  width: number;
  height: number;
}

const INK = '#e60000';
const PAPER = '#ffffff';

/** Seven-segment strokes on a 1 by 2 grid. Drawn, not typed: a server image may have no fonts. */
const STROKES = ['M0 0H1', 'M1 0V1', 'M1 1V2', 'M0 2H1', 'M0 1V2', 'M0 0V1', 'M0 1H1'];
const DIGITS = [
  '012345',
  '12',
  '01346',
  '01236',
  '1256',
  '02356',
  '023456',
  '012',
  '0123456',
  '012356',
];

const digitPath = (digit: number): string =>
  [...DIGITS[digit]].map((stroke) => STROKES[Number(stroke)]).join('');

const overlaps = (a: PixelBox, b: PixelBox): boolean =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

const isInside = (box: PixelBox, { width, height }: Size): boolean =>
  box.left >= 0 && box.top >= 0 && box.left + box.width <= width && box.top + box.height <= height;

/** A region of the full-size picture on its smaller copy, rounded outwards. */
function scaleBox({ left, top, width, height }: PixelBox, scale: number): PixelBox {
  const x = Math.floor(left * scale);
  const y = Math.floor(top * scale);
  return {
    left: x,
    top: y,
    width: Math.ceil((left + width) * scale) - x,
    height: Math.ceil((top + height) * scale) - y,
  };
}

/**
 * Where a number goes: beside its area, clear of every area, or in the area's own corner when
 * there is no such place.
 */
function placeBadge(region: PixelBox, badge: Size, gap: number, regions: PixelBox[], size: Size) {
  const right = region.left + region.width;
  const bottom = region.top + region.height;
  const above = region.top - gap - badge.height;
  const below = bottom + gap;
  const lefts = [region.left, right - badge.width];
  const tops = [region.top, bottom - badge.height];
  const spots = [
    ...lefts.map((left) => ({ left, top: above })),
    ...lefts.map((left) => ({ left, top: below })),
    ...tops.map((top) => ({ left: region.left - gap - badge.width, top })),
    ...tops.map((top) => ({ left: right + gap, top })),
  ].map((spot) => ({ ...spot, ...badge }));
  const free = spots.find(
    (spot) => isInside(spot, size) && !regions.some((other) => overlaps(spot, other)),
  );
  return free ?? { left: region.left, top: region.top, ...badge };
}

function drawBadge(number: number, { left, top, width, height }: PixelBox): string {
  const unit = height / 4;
  const digits = [...String(number)].map((digit, index) => {
    const x = left + unit + index * unit * 1.8;
    return `<path transform="translate(${x} ${top + unit}) scale(${unit})" d="${digitPath(Number(digit))}"/>`;
  });
  return [
    `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="${INK}"/>`,
    `<g fill="none" stroke="${PAPER}" stroke-width="0.36" stroke-linecap="square">${digits.join('')}</g>`,
  ].join('');
}

/**
 * The outlines and numbers, drawn outside the regions that are later pasted back, so a model that
 * copies them into its picture does not bring them into the result.
 */
function drawGuide(regions: PixelBox[], size: Size): Buffer {
  const { width, height } = size;
  const stroke = Math.max(2, Math.round(Math.max(width, height) / 300));
  const outline = stroke * 2;
  const offset = outline / 2 + 1;
  const frames = regions.map(({ left, top, width: w, height: h }) => {
    const shape = `x="${left - offset}" y="${top - offset}" width="${w + offset * 2}" height="${h + offset * 2}"`;
    return [
      `<rect ${shape} stroke="${PAPER}" stroke-width="${outline}"/>`,
      `<rect ${shape} stroke="${INK}" stroke-width="${stroke}"/>`,
    ].join('');
  });
  const holes = regions.map(
    ({ left, top, width: w, height: h }) =>
      `<rect x="${left}" y="${top}" width="${w}" height="${h}" fill="#000"/>`,
  );
  const unit = Math.max(4, Math.round(Math.max(width, height) / 130));
  const badges = regions.map((region, index) => {
    const number = index + 1;
    const badge = { width: Math.ceil(unit * (number > 9 ? 4.8 : 3)), height: unit * 4 };
    return drawBadge(number, placeBadge(region, badge, outline + 2, regions, size));
  });
  return Buffer.from(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
      `<mask id="outside" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">`,
      `<rect width="${width}" height="${height}" fill="#fff"/>${holes.join('')}</mask>`,
      `<g mask="url(#outside)" fill="none">${frames.join('')}</g>`,
      ...badges,
      '</svg>',
    ].join(''),
  );
}

async function encode(pixels: Pixels, type: ModelPicture['type']): Promise<ModelPicture> {
  const picture = openPixels(pixels);
  const encoded =
    type === 'image/jpeg'
      ? picture.jpeg({ quality: MODEL_QUALITY, chromaSubsampling: '4:4:4' })
      : picture.png();
  return { type, bytes: await encoded.toBuffer() };
}

/** The two pictures the model is sent, both at the same, limited size. */
export async function buildGuide(
  bytes: Buffer,
  marks: FileMarkOf<'area'>[],
): Promise<GuidePictures> {
  const picture = openPicture(bytes);
  const { format, autoOrient } = await picture.metadata();
  const pixels = await readPixels(
    picture.resize(MODEL_EDGE, MODEL_EDGE, { fit: 'inside', withoutEnlargement: true }),
  );
  const type = format !== 'png' && pixels.channels === 3 ? 'image/jpeg' : 'image/png';
  const scale = Math.max(pixels.width / autoOrient.width, pixels.height / autoOrient.height);
  const regions = marks.map(({ rect }) => {
    const box = toPixelBox(rect, autoOrient);
    return scaleBox(growBox(box, blendMargin(box), autoOrient), scale);
  });
  const drawn = await readPixels(
    openPixels(pixels).composite([{ input: drawGuide(regions, pixels) }]),
  );
  const [original, guide] = await Promise.all([encode(pixels, type), encode(drawn, type)]);
  return { picture: original, guide };
}
