import sharp from 'sharp';
import { setTimeout as pause } from 'timers/promises';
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
import { isWikimedia, plainLine, sourcesFor } from './sources';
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
/** With fewer photos than this to choose from, the search is widened, at most twice. */
const ENOUGH = 5;
const SEARCHES = 3;
const MOST_SHOWN = 8;
/** Photo sites refuse a burst of downloads from one address. */
const DOWNLOADS_AT_ONCE = 4;
/** Marks the credit written into each photo's own metadata; the pptx skill's photos.js reads it. */
export const PHOTO_MARK = 'synapse-photo:';

export interface FindPhotosInput {
  topic?: string;
  photos?: Array<{ subject?: string; slide?: string; search?: string; real?: boolean }>;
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

/** Downloads tried for a photo and how many of them the web reader could not fetch. A photo that is too large or of the wrong type is not a failure. */
interface DownloadTally {
  tried: number;
  failed: number;
  /** A photo was chosen, but its full size could not be downloaded. */
  lost?: boolean;
}

interface Outcome {
  line: string;
  saved?: IMongoFile;
  tally?: DownloadTally;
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

/** Said when photos exist but cannot be fetched, so that the user is not told that none suited. */
const OUTAGE =
  'Photo downloads are failing on this server, which is not a poor match. Do not search again. Build the deck, and tell the user in one sentence that photos could not be downloaded just now and that they can ask for them again later.';

/** Wikimedia asks for a second between downloads from one address, so all chats on this server share one queue. */
const WIKIMEDIA_GAP_MS = 1000;
const RETRY_MS = 2000;
const wikimediaQueue = queued(1);
let wikimediaFreeAt = 0;

const fromWikimedia = <T>(job: () => Promise<T>): Promise<T> =>
  wikimediaQueue(async () => {
    await pause(Math.max(wikimediaFreeAt - Date.now(), 0));
    try {
      return await job();
    } finally {
      wikimediaFreeAt = Date.now() + WIKIMEDIA_GAP_MS;
    }
  });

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
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const full = { ...credit, width, height };
  const buffer = await sharp(data, { raw: { width, height, channels } })
    .withExif({ IFD0: { ImageDescription: `${PHOTO_MARK}${asciiJson(full)}` } })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { buffer, credit: full };
}

/**
 * The search with one word fewer, for a site that wants every word to match; null for two words or
 * fewer. Names of places, written with a capital, are kept longest.
 */
const broaderSearch = (search: string): string | null => {
  const words = search.split(' ');
  if (words.length <= 2) {
    return null;
  }
  const plain = words.map((word, i) => i > 0 && !/^\p{Lu}/u.test(word)).lastIndexOf(true);
  return words.filter((_, i) => i !== (plain < 0 ? words.length - 1 : plain)).join(' ');
};

/** What a source has for a search, closest matches first, widened while there is little to choose from. */
const searchWidely = async (
  source: PhotoSource,
  search: string,
  used: Set<string>,
  signal?: AbortSignal,
): Promise<PhotoCandidate[]> => {
  const found = new Map<string, PhotoCandidate>();
  let words: string | null = search;
  for (let i = 0; words && i < SEARCHES && found.size < ENOUGH; i++) {
    const more = await source.search(words, signal).catch((error: Error) => {
      if (found.size === 0 || signal?.aborted) {
        throw error;
      }
      return null;
    });
    if (!more) {
      break;
    }
    for (const candidate of more) {
      if (!used.has(candidate.id) && !found.has(candidate.id)) {
        found.set(candidate.id, candidate);
      }
    }
    words = broaderSearch(words);
  }
  return [...found.values()].slice(0, MOST_SHOWN);
};

const wishesOf = ({ topic, photos }: FindPhotosInput): PhotoWish[] => {
  const about = plainLine(topic, 200);
  return (Array.isArray(photos) ? photos : []).flatMap((entry) => {
    const subject = plainLine(entry?.subject, 200);
    return subject
      ? [
          {
            subject,
            search: plainLine(entry?.search, 80) || subject,
            real: entry?.real === true,
            topic: about,
            slide: plainLine(entry?.slide, 200),
          },
        ]
      : [];
  });
};

/** Creates `find_photos`; the sources, the checking model and the limits come from the environment. */
export function createFindPhotosTool({
  settings = getPhotoSettings(),
  reader = getWebReaderConfig(),
  saveImage,
  budgetScope = {},
}: FindPhotosToolOptions = {}): DynamicStructuredTool {
  const sources = sourcesFor(settings);
  const inTurn = queued(DOWNLOADS_AT_ONCE);

  const download = async (
    url: string,
    tally: DownloadTally,
    signal?: AbortSignal,
  ): Promise<Buffer | null> => {
    if (!reader) {
      return null;
    }
    tally.tried += 1;
    const fetched = await (isWikimedia(url) ? fromWikimedia : inTurn)(() =>
      fetchImage(reader, url, { maxBytes: getImageMaxBytes(), signal }),
    );
    if (!fetched.ok) {
      tally.failed += fetched.reason === 'unreachable' ? 1 : 0;
      logger.info(`[Photos] download outcome=${fetched.reason} detail=${fetched.detail}`);
      return null;
    }
    return fetched.buffer;
  };

  const show = async (
    candidate: PhotoCandidate,
    tally: DownloadTally,
    signal?: AbortSignal,
  ): Promise<ShownPhoto | null> => {
    const image = await download(candidate.previewUrl, tally, signal);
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
    tally: DownloadTally,
    signal?: AbortSignal,
  ): Promise<Found | null> => {
    const candidates = await searchWidely(source, wish.search, used, signal);
    const shown = (
      await Promise.all(
        candidates.map((candidate) => show(candidate, tally, signal).catch(() => null)),
      )
    ).filter((photo): photo is ShownPhoto => photo !== null);
    if (!settings.judge || shown.length === 0) {
      logger.info(`[Photos] source=${source.name} found=${candidates.length} shown=0`);
      return null;
    }
    const judge = async (left: ShownPhoto[]): Promise<PhotoVerdict | null> => {
      if (!settings.judge || left.length === 0) {
        return null;
      }
      const verdict = await judgePhotos(settings.judge, wish, left, signal);
      logger.info(
        `[Photos] source=${source.name} found=${candidates.length} shown=${left.length} picked=${verdict.picked?.candidate.id ?? 'none'} tokens=${verdict.inputTokens}+${verdict.outputTokens} (platform, not charged) why=${plainLine(verdict.why)}`,
      );
      /** Another slide of this call may have taken the photo while the model looked. */
      return verdict.picked && used.has(verdict.picked.candidate.id)
        ? judge(left.filter(({ candidate }) => !used.has(candidate.id)))
        : verdict;
    };
    const verdict = await judge(shown);
    const chosen = verdict?.picked?.candidate;
    if (!verdict || !chosen) {
      return null;
    }
    used.add(chosen.id);
    const original =
      (await download(chosen.imageUrl, tally, signal)) ??
      (await pause(RETRY_MS, undefined, { signal }).then(() =>
        download(chosen.imageUrl, tally, signal),
      ));
    if (!original) {
      tally.lost = true;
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
    const tally: DownloadTally = { tried: 0, failed: 0 };
    for (const source of sources(wish.real)) {
      const found = await from(source, wish, used, tally, signal).catch((error: Error) => {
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
        tally,
        line: `- ${named}: /mnt/data/${saved.filename}. It shows: ${found.credit.alt}`,
      };
    }
    const unreachable = tally.lost || (tally.tried > 0 && tally.failed === tally.tried);
    const why = unreachable
      ? 'photos were found, but could not be downloaded'
      : 'no suitable photo';
    return { tally, line: `- ${named}: ${why}. The slide keeps its drawing or plain layout.` };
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
      const tried = outcomes.reduce((total, { tally }) => total + (tally?.tried ?? 0), 0);
      const failed = outcomes.reduce((total, { tally }) => total + (tally?.failed ?? 0), 0);
      const outage = tried > 0 && failed === tried;
      if (outage) {
        logger.error(`[Photos] all ${tried} downloads through the web reader failed`);
      }
      return [
        `Photos:\n${outcomes.map(({ line }) => line).join('\n')}${note}${outage ? `\n${OUTAGE}` : ''}`,
        savedFiles.length ? { [SAVED_FILES_ARTIFACT_KEY]: savedFiles } : undefined,
      ];
    },
    { ...findPhotosDefinition, responseFormat: 'content_and_artifact' },
  ) as DynamicStructuredTool;
}
