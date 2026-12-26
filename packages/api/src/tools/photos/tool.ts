import sharp from 'sharp';
import { logger } from '@librechat/data-schemas';
import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { IMongoFile } from '@librechat/data-schemas';
import type { FirecrawlBudgetScope } from '~/tools/firecrawl/budget';
import type { PhotoVerdict, PhotoWish, ShownPhoto } from './judge';
import type { PhotoCandidate, PhotoSource } from './sources';
import type { WebReaderConfig } from '~/tools/reader/reader';
import type { ImageSaver } from '~/tools/reader/images';
import type { PhotoSettings } from './settings';
import { SAVED_FILES_ARTIFACT_KEY } from '~/files/authoring/definitions';
import { sourcesFor, plainLine } from './sources';
import { findPhotosDefinition, MAX_PHOTOS_PER_CALL } from './definitions';
import { fetchImage, getImageMaxBytes } from '~/tools/reader/images';
import { getWebReaderConfig } from '~/tools/reader/reader';
import { reserveCall } from '~/tools/firecrawl/budget';
import { MAX_MODEL_PIXELS } from '~/agents/vision';
import { getPhotoSettings } from './settings';
import { judgePhotos } from './judge';

const PREVIEW_EDGE = 512;
const SLIDE_EDGE = 1920;
const WISHES_AT_ONCE = 3;
/** Photo sites refuse a burst of downloads from one address. */
const DOWNLOADS_AT_ONCE = 4;
/** Marks the credit written into each photo's own metadata; the pptx skill's photos.js reads it. */
export const PHOTO_MARK = 'synapse-photo:';

export interface FindPhotosInput {
  photos?: Array<{ subject?: string; search?: string; real?: boolean }>;
}

export interface FindPhotosArtifact {
  [SAVED_FILES_ARTIFACT_KEY]: IMongoFile[];
}

/** What a slide needs to show the photo and credit it. */
export interface PhotoCredit {
  subject: string;
  alt: string;
  focus: [number, number];
  width: number;
  height: number;
  title: string;
  creator: string;
  source: string;
  via: string;
  url: string;
  license: string;
  licenseUrl: string;
}

export interface FindPhotosToolOptions {
  settings?: PhotoSettings;
  reader?: WebReaderConfig | null;
  saveImage?: ImageSaver;
  budgetScope?: FirecrawlBudgetScope;
}

interface Found {
  buffer: Buffer;
  credit: PhotoCredit;
}

interface Outcome {
  line: string;
  saved?: IMongoFile;
}

/** Runs at most `most` jobs at once; the others wait their turn. */
const queued = (most: number) => {
  const waiting: Array<() => void> = [];
  let running = 0;
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= most) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running += 1;
    }
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        running -= 1;
      }
    }
  };
};

const slug = (subject: string): string =>
  subject
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '') || 'slide';

/** JSON in plain ASCII, since an EXIF description holds nothing else reliably. */
const asciiJson = (value: PhotoCredit): string =>
  JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** The photo at slide size, upright, with only its credit as metadata: the original's may hold a location. */
export async function preparePhoto(
  original: Buffer,
  credit: Omit<PhotoCredit, 'width' | 'height'>,
): Promise<Found> {
  const { data, info } = await sharp(original, { limitInputPixels: MAX_MODEL_PIXELS })
    .rotate()
    .resize({ width: SLIDE_EDGE, height: SLIDE_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 85 })
    .toBuffer({ resolveWithObject: true });
  const full = { ...credit, width: info.width, height: info.height };
  const buffer = await sharp(data)
    .withExif({ IFD0: { ImageDescription: `${PHOTO_MARK}${asciiJson(full)}` } })
    .jpeg({ quality: 88 })
    .toBuffer();
  return { buffer, credit: full };
}

/** The search without its last word, for a site that wants every word to match; null for two words or fewer. */
const broaderSearch = (search: string): string | null => {
  const words = search.split(' ');
  return words.length > 2 ? words.slice(0, -1).join(' ') : null;
};

const wishesOf = ({ photos }: FindPhotosInput): PhotoWish[] =>
  (Array.isArray(photos) ? photos : []).flatMap((entry) => {
    const subject = plainLine(entry?.subject, 200);
    return subject
      ? [{ subject, search: plainLine(entry?.search, 80) || subject, real: entry?.real === true }]
      : [];
  });

/** Creates `find_photos`; the sources, the checking model and the limits come from the environment. */
export function createFindPhotosTool({
  settings = getPhotoSettings(),
  reader = getWebReaderConfig(),
  saveImage,
  budgetScope = {},
}: FindPhotosToolOptions = {}): DynamicStructuredTool {
  const sources = sourcesFor(settings);
  const inTurn = queued(DOWNLOADS_AT_ONCE);

  const download = async (url: string, signal?: AbortSignal): Promise<Buffer | null> => {
    if (!reader) {
      return null;
    }
    const fetched = await inTurn(() =>
      fetchImage(reader, url, { maxBytes: getImageMaxBytes(), signal }),
    );
    if (!fetched.ok) {
      logger.info(`[Photos] download outcome=${fetched.reason} detail=${fetched.detail}`);
    }
    return fetched.ok ? fetched.buffer : null;
  };

  const show = async (
    candidate: PhotoCandidate,
    signal?: AbortSignal,
  ): Promise<ShownPhoto | null> => {
    const image = await download(candidate.previewUrl, signal);
    if (!image) {
      return null;
    }
    const small = await sharp(image, { limitInputPixels: MAX_MODEL_PIXELS })
      .rotate()
      .resize({ width: PREVIEW_EDGE, height: PREVIEW_EDGE, fit: 'inside' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 75 })
      .toBuffer()
      .catch(() => null);
    return small ? { candidate, preview: small.toString('base64') } : null;
  };

  /** The photo one source offers for a wish, once the model has looked at what it found. */
  const from = async (
    source: PhotoSource,
    wish: PhotoWish,
    used: Set<string>,
    signal?: AbortSignal,
  ): Promise<Found | null> => {
    const found = await source.search(wish.search, signal);
    const broader = found.length === 0 ? broaderSearch(wish.search) : null;
    const candidates = (broader ? await source.search(broader, signal) : found).filter(
      ({ id }) => !used.has(id),
    );
    const shown = (
      await Promise.all(candidates.map((candidate) => show(candidate, signal).catch(() => null)))
    ).filter((photo): photo is ShownPhoto => photo !== null);
    if (!settings.judge || shown.length === 0) {
      logger.info(`[Photos] source=${source.name} found=${candidates.length} shown=0`);
      return null;
    }
    const verdict: PhotoVerdict = await judgePhotos(settings.judge, wish, shown, signal);
    logger.info(
      `[Photos] source=${source.name} found=${candidates.length} shown=${shown.length} picked=${verdict.picked?.candidate.id ?? 'none'} cost=${verdict.costUsd} (platform, not charged) why=${plainLine(verdict.why)}`,
    );
    const chosen = verdict.picked?.candidate;
    /** Checked again: another slide of this call may have taken it while the model looked. */
    if (!chosen || used.has(chosen.id)) {
      return null;
    }
    used.add(chosen.id);
    const original = await download(chosen.imageUrl, signal);
    if (!original) {
      return null;
    }
    return preparePhoto(original, {
      subject: wish.subject,
      alt: plainLine(verdict.alt, 200) || wish.subject,
      focus: verdict.focus,
      title: chosen.title,
      creator: chosen.creator,
      source: chosen.source,
      via: chosen.via,
      url: chosen.pageUrl,
      license: chosen.license,
      licenseUrl: chosen.licenseUrl,
    });
  };

  const find = async (
    wish: PhotoWish,
    save: ImageSaver,
    used: Set<string>,
    signal?: AbortSignal,
  ): Promise<Outcome> => {
    const named = JSON.stringify(wish.subject);
    for (const source of sources(wish.real)) {
      const found = await from(source, wish, used, signal).catch((error: Error) => {
        if (signal?.aborted) {
          throw error;
        }
        logger.warn(`[Photos] source=${source.name} failed: ${error.message}`);
        return null;
      });
      if (!found) {
        continue;
      }
      const saved = await save({
        buffer: found.buffer,
        mimeType: 'image/jpeg',
        filename: `photo-${slug(wish.subject)}.jpg`,
        width: found.credit.width,
        height: found.credit.height,
      });
      return {
        saved,
        line: `- ${named}: /mnt/data/${saved.filename}. It shows: ${found.credit.alt}`,
      };
    }
    return { line: `- ${named}: no suitable photo. The slide keeps its drawing or plain layout.` };
  };

  return tool(
    async (
      input: FindPhotosInput,
      runConfig?: { signal?: AbortSignal },
    ): Promise<[string, FindPhotosArtifact | undefined]> => {
      const wishes = wishesOf(input);
      if (wishes.length === 0) {
        return ['Give each photo a "subject" in English.', undefined];
      }
      if (!reader || !saveImage) {
        return ['Photos cannot be saved here. Build the deck without them.', undefined];
      }
      const used = new Set<string>();
      const outcomes: Outcome[] = new Array(wishes.length);
      const waiting = wishes.map((wish, i) => ({ wish, i }));
      const work = async (): Promise<void> => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const { wish, i } = next;
          const refusal =
            i >= MAX_PHOTOS_PER_CALL
              ? `only ${MAX_PHOTOS_PER_CALL} photos are looked for per call.`
              : reserveCall(budgetScope, 'photo', settings.maxPerTurn);
          outcomes[i] = refusal
            ? { line: `- ${JSON.stringify(wish.subject)}: not looked for; ${refusal}` }
            : await find(wish, saveImage, used, runConfig?.signal).catch((error: Error) => {
                if (runConfig?.signal?.aborted) {
                  throw error;
                }
                logger.warn(`[Photos] save failed: ${error.message}`);
                return { line: `- ${JSON.stringify(wish.subject)}: the photo could not be saved.` };
              });
        }
      };
      await Promise.all(Array.from({ length: WISHES_AT_ONCE }, work));
      const savedFiles = outcomes.flatMap(({ saved }) => (saved ? [saved] : []));
      const note = savedFiles.length
        ? '\nFrom your next step, compose.js puts each photo on the slide whose "subject" in outline.json is the same, crops it and prints its credit. Write no credit or image block yourself.'
        : '';
      return [
        `Photos:\n${outcomes.map(({ line }) => line).join('\n')}${note}`,
        savedFiles.length ? { [SAVED_FILES_ARTIFACT_KEY]: savedFiles } : undefined,
      ];
    },
    { ...findPhotosDefinition, responseFormat: 'content_and_artifact' },
  ) as DynamicStructuredTool;
}
