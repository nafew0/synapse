import sharp from 'sharp';
import { logger } from '@librechat/data-schemas';
import type { FileMarkOf } from 'librechat-data-provider';
import type { PixelBox, Pixels } from './pixels';
import { blendMargin, growBox, openPicture, readPixels, toPixelBox } from './pixels';
import { fitPictureShape, nearestRatio } from './shape';
import { buildGuide } from './guide';
import { pasteAreas } from './paste';

const WIDTH = 400;
const HEIGHT = 300;

type Rect = FileMarkOf<'area'>['rect'];
type Block = PixelBox & { fill: string };

const area = (rect: Rect, note = 'Make it blue'): FileMarkOf<'area'> => ({
  kind: 'area',
  file_id: 'p1',
  page: 1,
  rect,
  note,
  label: 'Area 1',
  filename: 'scene.png',
  target: { image: { width: WIDTH, height: HEIGHT } },
});

const block = (left: number, top: number, side: number, fill: string): Block => ({
  left,
  top,
  width: side,
  height: side,
  fill,
});

const draw = (blocks: Block[], width = WIDTH, height = HEIGHT, background = '#d8d0c0') =>
  sharp({ create: { width, height, channels: 3, background } }).composite(
    blocks.map(({ left, top, fill, ...size }) => ({
      input: { create: { ...size, channels: 3, background: fill } },
      left,
      top,
    })),
  );

const house = block(100, 90, 60, '#a03020');
const tree = block(260, 60, 80, '#207030');
const scene = () => draw([house, tree]).png().toBuffer();

const HOUSE: Rect = [0.2, 0.2, 0.25, 0.4];

const pixelsOf = (bytes: Buffer) => readPixels(openPicture(bytes));

const isIn = (box: PixelBox, x: number, y: number) =>
  x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;

/** The largest channel difference among the pixels the filter keeps. */
function largestDifference(a: Pixels, b: Pixels, keep: (x: number, y: number) => boolean): number {
  let largest = 0;
  for (let i = 0; i < a.data.length; i++) {
    const pixel = Math.floor(i / a.channels);
    if (keep(pixel % a.width, Math.floor(pixel / a.width))) {
      largest = Math.max(largest, Math.abs(a.data[i] - b.data[i]));
    }
  }
  return largest;
}

const regionOf = (rect: Rect): PixelBox => {
  const size = { width: WIDTH, height: HEIGHT };
  const box = toPixelBox(rect, size);
  return growBox(box, blendMargin(box), size);
};

describe('pasteAreas', () => {
  const paste = (original: Buffer, edited: Buffer, rects: Rect[] = [HOUSE]) =>
    pasteAreas({ original, edited, type: 'image/png', marks: rects.map((rect) => area(rect)) });

  it('changes the marked area and no pixel outside it', async () => {
    const original = await scene();
    const edited = await draw(
      [{ ...house, fill: '#2030a0' }, tree, block(20, 250, 20, '#000000')],
      WIDTH,
      HEIGHT,
      '#dad2c2',
    )
      .png()
      .toBuffer();

    const result = await paste(original, edited);

    expect(result).toMatchObject({ whole: false, type: 'image/png', check: { status: 'done' } });
    expect(result.marks).toEqual([
      { kind: 'area', page: 1, rect: HOUSE, label: 'Area 1', note: 'Make it blue', result: 'done' },
    ]);
    const [before, after, model] = await Promise.all(
      [original, result.bytes, edited].map(pixelsOf),
    );
    const region = regionOf(HOUSE);
    const box = toPixelBox(HOUSE, before);
    expect(largestDifference(before, after, (x, y) => !isIn(region, x, y))).toBe(0);
    expect(largestDifference(model, after, (x, y) => isIn(box, x, y))).toBe(0);
  });

  it('brings a picture of another size to the size of the original', async () => {
    const edited = await sharp(
      await draw([{ ...house, fill: '#2030a0' }, tree])
        .png()
        .toBuffer(),
    )
      .resize(800, 600)
      .png()
      .toBuffer();

    const result = await paste(await scene(), edited);

    expect(result).toMatchObject({ whole: false, marks: [{ result: 'done' }] });
    expect(await sharp(result.bytes).metadata()).toMatchObject({ width: WIDTH, height: HEIGHT });
  });

  it('keeps a JPEG a JPEG, turned the way it is shown', async () => {
    const original = await sharp(await scene())
      .rotate(-90)
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 95 })
      .toBuffer();
    const edited = await draw([{ ...house, fill: '#2030a0' }, tree])
      .png()
      .toBuffer();

    const result = await paste(original, edited);

    expect(result).toMatchObject({ whole: false, type: 'image/jpeg' });
    expect(await sharp(result.bytes).metadata()).toMatchObject({
      format: 'jpeg',
      width: WIDTH,
      height: HEIGHT,
    });
  });

  it('keeps transparency outside the area', async () => {
    const original = await sharp({
      create: { width: WIDTH, height: HEIGHT, channels: 4, background: '#00000000' },
    })
      .composite([
        {
          input: { create: { width: 60, height: 60, channels: 3, background: '#a03020' } },
          left: 100,
          top: 90,
        },
      ])
      .png()
      .toBuffer();
    const edited = await draw([{ ...house, fill: '#2030a0' }], WIDTH, HEIGHT, '#ffffff')
      .png()
      .toBuffer();

    const result = await paste(original, edited);
    const [before, after] = await Promise.all([original, result.bytes].map(pixelsOf));

    expect(result.whole).toBe(false);
    expect(after.channels).toBe(4);
    expect(largestDifference(before, after, (x, y) => !isIn(regionOf(HOUSE), x, y))).toBe(0);
  });

  it('says which of several areas did not change', async () => {
    const edited = await draw([{ ...house, fill: '#2030a0' }, tree])
      .png()
      .toBuffer();

    const result = await paste(await scene(), edited, [HOUSE, [0.62, 0.15, 0.3, 0.4]]);

    expect(result.marks.map((mark) => mark.result)).toEqual(['done', 'unchanged']);
  });

  it.each([
    ['moved', () => draw([block(145, 120, 60, '#2030a0'), block(305, 90, 80, '#207030')])],
    ['another shape', () => draw([house, tree], 300, 300)],
    ['redrawn in other colours', () => draw([house, tree], WIDTH, HEIGHT, '#404040')],
  ])('returns a picture that is %s whole', async (_, picture) => {
    const edited = await picture().png().toBuffer();

    const result = await paste(await scene(), edited);

    expect(result).toMatchObject({ whole: true, type: 'image/png', check: { status: 'done' } });
    expect(result.bytes).toBe(edited);
  });

  it('notices moved text on a white page', async () => {
    const lines = (shift: number) =>
      Array.from({ length: 12 }, (_, index) => ({
        ...block(30 + shift, 15 + shift + index * 24, 3, '#101010'),
        width: 330,
      }));
    const [original, edited] = await Promise.all(
      [0, 9].map((shift) => draw(lines(shift), WIDTH, HEIGHT, '#ffffff').png().toBuffer()),
    );

    expect(await paste(original, edited)).toMatchObject({ whole: true });
  });

  it('notices a zoomed picture of flat colours', async () => {
    const table = { left: 0, top: 204, width: WIDTH, height: 96, fill: '#9c6b3f' };
    const original = await draw([table, house, tree], WIDTH, HEIGHT, '#bfe3f7').png().toBuffer();
    const edited = await sharp(original)
      .extract({ left: 48, top: 36, width: 320, height: 240 })
      .resize(WIDTH, HEIGHT, { fit: 'fill' })
      .png()
      .toBuffer();

    expect(await paste(original, edited)).toMatchObject({ whole: true });
  });

  it('pastes a picture the model encoded again with small losses', async () => {
    const original = await scene();
    const changed = await draw([{ ...house, fill: '#2040c0' }, tree])
      .jpeg({ quality: 80 })
      .toBuffer();

    const result = await paste(original, changed);

    expect(result).toMatchObject({ whole: false, marks: [{ result: 'done' }] });
    const outside = largestDifference(
      await pixelsOf(original),
      await pixelsOf(result.bytes),
      (x, y) => !isIn(regionOf(HOUSE), x, y),
    );
    expect(outside).toBe(0);
  });

  it('pastes when the areas cover the whole picture', async () => {
    const edited = await draw([], WIDTH, HEIGHT, '#404040').png().toBuffer();

    const result = await paste(await scene(), edited, [[0, 0, 1, 1]]);

    expect(result).toMatchObject({ whole: false, marks: [{ result: 'done' }] });
  });

  it("returns the model's bytes with a skipped check when they cannot be read", async () => {
    const warn = jest.spyOn(logger, 'warn').mockReturnValue(logger);
    const edited = Buffer.from('not a picture');

    const result = await paste(await scene(), edited);

    expect(result.bytes).toBe(edited);
    expect(result.check).toEqual({ status: 'skipped', reason: 'failed' });
    expect(result.marks[0]).not.toHaveProperty('result');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('buildGuide', () => {
  it('draws on the guide only, and never inside a region that is pasted back', async () => {
    const rects: Rect[] = [HOUSE, [0.62, 0.15, 0.3, 0.4], [0.46, 0.7, 0.5, 0.3]];
    const { picture, guide } = await buildGuide(
      await scene(),
      rects.map((rect) => area(rect)),
    );
    const [before, sent, drawn] = await Promise.all(
      [await scene(), picture.bytes, guide.bytes].map(pixelsOf),
    );
    const regions = rects.map(regionOf);
    const isPasted = (x: number, y: number) => regions.some((region) => isIn(region, x, y));

    expect([picture.type, guide.type]).toEqual(['image/png', 'image/png']);
    expect(largestDifference(before, sent, () => true)).toBe(0);
    expect(largestDifference(before, drawn, isPasted)).toBe(0);
    regions.forEach((region) => {
      const around = growBox(region, 6, before);
      const ring = (x: number, y: number) => isIn(around, x, y) && !isPasted(x, y);
      expect(largestDifference(before, drawn, ring)).toBeGreaterThan(100);
    });
  });

  it('shrinks a large photo and keeps it a JPEG', async () => {
    const photo = await draw([house], 3000, 1500).jpeg().toBuffer();

    const pictures = await buildGuide(photo, [area([0.4, 0.4, 0.2, 0.2])]);

    const sizes = await Promise.all(
      [pictures.picture, pictures.guide].map(({ bytes }) => sharp(bytes).metadata()),
    );
    sizes.forEach((size) =>
      expect(size).toMatchObject({ format: 'jpeg', width: 2048, height: 1024 }),
    );
  });
});

describe('fitPictureShape', () => {
  const pinned = () => ({
    model: 'any',
    modelKwargs: {
      modalities: ['image'],
      image_config: { resolution: '1K', aspect_ratio: '16:9' },
    },
  });

  it.each([
    [1024, 1024, '1:1'],
    [1376, 768, '16:9'],
    [768, 1024, '3:4'],
    [1000, 1414, '3:4'],
    [2100, 900, '21:9'],
  ])('finds the ratio nearest %i by %i', (width, height, ratio) => {
    expect(nearestRatio({ width, height })).toBe(ratio);
  });

  it('replaces a pinned ratio without changing the shared config', () => {
    const parameters = pinned();

    const fitted = fitPictureShape(parameters, [area(HOUSE)]);

    expect(fitted.modelKwargs).toEqual({
      modalities: ['image'],
      image_config: { resolution: '1K', aspect_ratio: '4:3' },
    });
    expect(parameters).toEqual(pinned());
  });

  it('leaves other requests and endpoints without a pinned ratio alone', () => {
    const free = { model: 'any', modelKwargs: { image_config: { resolution: '1K' } } };
    const parameters = pinned();

    expect(fitPictureShape(parameters, undefined)).toBe(parameters);
    expect(fitPictureShape(free, [area(HOUSE)])).toBe(free);
  });
});
