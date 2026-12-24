import type { FileMark } from 'librechat-data-provider';
import { ASPECT_RATIOS } from './limits';
import { getPictureMarks } from './intake';

/** The part of an endpoint's resolved parameters that pins the shape of its pictures. */
export interface PictureParameters {
  modelKwargs?: { image_config?: { aspect_ratio?: string } };
}

const ratioOf = (name: string): number => {
  const [width, height] = name.split(':').map(Number);
  return width / height;
};

export function nearestRatio({ width, height }: { width: number; height: number }): string {
  const distance = (name: string) => Math.abs(Math.log(ratioOf(name) / (width / height)));
  return ASPECT_RATIOS.reduce<string>(
    (best, name) => (distance(name) < distance(best) ? name : best),
    ASPECT_RATIOS[0],
  );
}

/**
 * The parameters with a pinned `aspect_ratio` replaced by the one nearest the marked picture.
 * Copies what it changes, because the values come from the shared endpoint config.
 */
export function fitPictureShape<T extends object>(parameters: T, marks?: FileMark[]): T {
  const { modelKwargs }: PictureParameters = parameters;
  const image = getPictureMarks(marks)[0]?.target?.image;
  if (!image || !modelKwargs?.image_config?.aspect_ratio) {
    return parameters;
  }
  const image_config = { ...modelKwargs.image_config, aspect_ratio: nearestRatio(image) };
  return { ...parameters, modelKwargs: { ...modelKwargs, image_config } };
}
