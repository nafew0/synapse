import { megabyte } from 'librechat-data-provider';

/** Largest picture file that can be marked. */
export const MAX_PICTURE_BYTES = 20 * megabyte;

/** Most pixels of a picture that is decoded; a small file can declare a huge canvas. */
export const MAX_PICTURE_PIXELS = 25_000_000;

/** How far a rectangle's far side may pass the picture's edge before it is refused, not clamped. */
export const RECT_TOLERANCE = 0.001;

/** Longest edge, in pixels, of the two pictures the model is sent. */
export const MODEL_EDGE = 2048;

/** JPEG quality of the pictures the model is sent. */
export const MODEL_QUALITY = 90;

/** Width of the soft edge around a pasted area: a share of the area's shorter side, within limits. */
export const BLEND_MARGIN = { share: 0.08, min: 4, max: 40 } as const;

/** Relative difference in aspect ratio above which the model's picture counts as re-framed. */
export const MAX_ASPECT_DIFFERENCE = 0.07;

/** Longest edge of the small copies on which the parts outside the areas are compared. */
export const ANALYSIS_EDGE = 256;

/** Blur, as a sigma in pixels, of those small copies, so grain and sharpening do not count. */
export const ANALYSIS_BLUR = 1;

/** Pixels left out around each area in that comparison, on top of its blend margin. */
export const ANALYSIS_MARGIN = 2;

/** Share of the picture that must lie outside the areas for that comparison to say anything. */
export const MIN_OUTSIDE_SHARE = 0.02;

/**
 * Mean difference outside the areas (0-255 grey levels) above which the model's picture counts as
 * redrawn. The limit is `contrast` times the original's own mean deviation outside the areas, kept
 * between `min` and `max`: a shifted page of text on white differs little on average.
 */
export const OUTSIDE_DIFFERENCE = { contrast: 0.3, min: 4, max: 12 } as const;

/**
 * Share of the pixels outside the areas that differ by `level` grey levels or more, above which
 * the model's picture counts as redrawn. Catches a re-framed picture of flat colours, which
 * differs strongly along its edges but little on average.
 */
export const OUTSIDE_CHANGED = { level: 24, share: 0.02 } as const;

/** Longest edge of the small copies on which the inside of an area is compared. */
export const INSIDE_EDGE = 64;

/** Difference in any colour channel (0-255) at which a pixel inside an area counts as changed. */
export const INSIDE_LEVEL = 24;

/** Share of an area's pixels that must have changed for its comment to count as done. */
export const INSIDE_SHARE = 0.01;

/** JPEG quality of the finished picture. */
export const RESULT_QUALITY = 95;

/** Aspect ratios image endpoints accept by name. */
export const ASPECT_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
] as const;
