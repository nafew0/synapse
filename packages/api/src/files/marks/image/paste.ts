import { logger } from '@librechat/data-schemas';
import type { FileMarkOf, FileVersionMark, FileVersionCheck } from 'librechat-data-provider';
import type { PixelBox, Pixels } from './pixels';
import {
  INSIDE_EDGE,
  INSIDE_LEVEL,
  INSIDE_SHARE,
  ANALYSIS_BLUR,
  ANALYSIS_EDGE,
  RESULT_QUALITY,
  ANALYSIS_MARGIN,
  OUTSIDE_CHANGED,
  MIN_OUTSIDE_SHARE,
  OUTSIDE_DIFFERENCE,
  MAX_ASPECT_DIFFERENCE,
} from './limits';
import { blendMargin, growBox, openPicture, openPixels, readPixels, toPixelBox } from './pixels';

export interface PasteParams {
  /** The picture the user marked. */
  original: Buffer;
  /** The picture the model returned. */
  edited: Buffer;
  /** The media type the model's picture came with. */
  type: string;
  marks: FileMarkOf<'area'>[];
}

export interface PasteResult {
  bytes: Buffer;
  type: string;
  /** The model's picture is delivered as it came, so parts outside the areas may differ too. */
  whole: boolean;
  /** Each with its result; without one when the check was skipped. */
  marks: FileVersionMark[];
  check: FileVersionCheck;
}

const toVersionMark = ({ kind, page, rect, label, note }: FileMarkOf<'area'>): FileVersionMark => ({
  kind,
  page,
  rect,
  ...(label && { label }),
  ...(note && { note }),
});

const isReframed = (a: Pixels, b: { width: number; height: number }): boolean =>
  Math.abs((b.width / b.height) * (a.height / a.width) - 1) > MAX_ASPECT_DIFFERENCE;

const toAnalysis = (pixels: Pixels) =>
  openPixels(pixels)
    .flatten({ background: '#ffffff' })
    .resize(ANALYSIS_EDGE, ANALYSIS_EDGE, { fit: 'inside', withoutEnlargement: true })
    .blur(ANALYSIS_BLUR)
    .greyscale()
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });

/** Whether the parts outside the areas differ so much that pasting would leave visible seams. */
async function isRedrawn(original: Pixels, edited: Pixels, boxes: PixelBox[]): Promise<boolean> {
  const [{ data: before, info }, { data: after }] = await Promise.all([
    toAnalysis(original),
    toAnalysis(edited),
  ]);
  const { width } = info;
  const scale = width / original.width;
  const skipped = boxes.map((box) => {
    const { left, top, width: w, height: h } = growBox(box, blendMargin(box), original);
    return {
      left: left * scale - ANALYSIS_MARGIN,
      top: top * scale - ANALYSIS_MARGIN,
      right: (left + w) * scale + ANALYSIS_MARGIN,
      bottom: (top + h) * scale + ANALYSIS_MARGIN,
    };
  });
  const outside: number[] = [];
  let difference = 0;
  let changed = 0;
  let sum = 0;
  for (let i = 0; i < before.length; i++) {
    const x = i % width;
    const y = Math.floor(i / width);
    if (skipped.some((b) => x >= b.left && x < b.right && y >= b.top && y < b.bottom)) {
      continue;
    }
    outside.push(before[i]);
    sum += before[i];
    const gap = Math.abs(before[i] - after[i]);
    difference += gap;
    changed += gap >= OUTSIDE_CHANGED.level ? 1 : 0;
  }
  if (outside.length < before.length * MIN_OUTSIDE_SHARE) {
    return false;
  }
  if (changed > outside.length * OUTSIDE_CHANGED.share) {
    return true;
  }
  const mean = sum / outside.length;
  const deviation = outside.reduce((total, level) => total + Math.abs(level - mean), 0);
  const { contrast, min, max } = OUTSIDE_DIFFERENCE;
  const limit = Math.min(max, Math.max(min, (contrast * deviation) / outside.length));
  return difference / outside.length > limit;
}

/** Copies the source into the box, fading back to the target over the margin around it. */
function pasteBox(target: Pixels, source: Pixels, box: PixelBox): void {
  const margin = blendMargin(box);
  const region = growBox(box, margin, target);
  const { channels, width } = target;
  const right = box.left + box.width - 1;
  const bottom = box.top + box.height - 1;
  for (let y = region.top; y < region.top + region.height; y++) {
    const dy = Math.max(box.top - y, y - bottom, 0);
    for (let x = region.left; x < region.left + region.width; x++) {
      const dx = Math.max(box.left - x, x - right, 0);
      const near = Math.max(0, 1 - Math.hypot(dx, dy) / (margin + 1));
      const weight = near * near * (3 - 2 * near);
      const start = (y * width + x) * channels;
      for (let i = start; i < start + channels; i++) {
        target.data[i] = Math.round(target.data[i] * (1 - weight) + source.data[i] * weight);
      }
    }
  }
}

async function isChanged(before: Pixels, after: Pixels, box: PixelBox): Promise<boolean> {
  const [a, b] = await Promise.all(
    [before, after].map((pixels) =>
      openPixels(pixels)
        .extract(box)
        .resize(INSIDE_EDGE, INSIDE_EDGE, { fit: 'inside', withoutEnlargement: true })
        .raw()
        .toBuffer(),
    ),
  );
  const { channels } = before;
  let changed = 0;
  for (let i = 0; i < a.length; i += channels) {
    let largest = 0;
    for (let c = i; c < i + channels; c++) {
      largest = Math.max(largest, Math.abs(a[c] - b[c]));
    }
    changed += largest >= INSIDE_LEVEL ? 1 : 0;
  }
  return changed >= (a.length / channels) * INSIDE_SHARE;
}

async function pasteChecked({ original, edited, type, marks }: PasteParams): Promise<PasteResult> {
  const source = openPicture(original);
  const [{ format }, { autoOrient }, before] = await Promise.all([
    source.metadata(),
    openPicture(edited).metadata(),
    readPixels(source),
  ]);
  const { width, height, channels } = before;
  const resized = openPicture(edited).resize(width, height, { fit: 'fill' });
  const after = await readPixels(
    channels === 4 ? resized.ensureAlpha() : resized.flatten({ background: '#ffffff' }),
  );
  const boxes = marks.map(({ rect }) => toPixelBox(rect, before));
  const whole = isReframed(before, autoOrient) || (await isRedrawn(before, after, boxes));

  const result: Pixels = whole ? after : { ...before, data: Buffer.from(before.data) };
  if (!whole) {
    boxes.forEach((box) => pasteBox(result, after, box));
  }
  const changes = await Promise.all(boxes.map((box) => isChanged(before, result, box)));
  const checked = {
    whole,
    marks: marks.map((mark, index) => ({
      ...toVersionMark(mark),
      result: changes[index] ? ('done' as const) : ('unchanged' as const),
    })),
    check: { status: 'done' as const },
  };
  if (whole) {
    return { ...checked, bytes: edited, type };
  }
  const isPhoto = format === 'jpeg';
  const picture = isPhoto
    ? openPixels(result).jpeg({ quality: RESULT_QUALITY, chromaSubsampling: '4:4:4' })
    : openPixels(result).png();
  return {
    ...checked,
    bytes: await picture.toBuffer(),
    type: isPhoto ? 'image/jpeg' : 'image/png',
  };
}

/**
 * Puts only the marked areas of the model's picture onto the original, so nothing outside them
 * can change. A picture the model re-framed or redrew comes back whole. Never rejects: when the
 * work fails, the model's picture comes back with a skipped check.
 */
export async function pasteAreas(params: PasteParams): Promise<PasteResult> {
  try {
    return await pasteChecked(params);
  } catch (error) {
    logger.warn("[pasteAreas] Could not check the model's picture:", error);
    return {
      bytes: params.edited,
      type: params.type,
      whole: true,
      marks: params.marks.map(toVersionMark),
      check: { status: 'skipped', reason: 'failed' },
    };
  }
}
