import sharp from 'sharp';
import { Types } from 'mongoose';
import { fetch } from 'undici';
import { randomUUID } from 'crypto';
import { logger } from '@librechat/data-schemas';
import { FileContext } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { FileAuthoringContext } from '~/files/authoring/deps';
import type { WebReaderConfig } from './reader';
import {
  sniffImageMime,
  isCompleteImage,
  fitImageForModel,
  MAX_MODEL_PIXELS,
} from '~/agents/vision';
import { cleanFileName, withExtension } from '~/files/authoring/name';
import { isDeferredCodeFile } from '~/files/code/deferred';
import { MAX_IMAGES_PER_CALL } from './definitions';
import { isPrivateTarget } from './address';

/** Images one turn may download, across calls. */
export const MAX_IMAGES_PER_TURN = 8;
const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 30000;
const MODEL_EDGE = 1568;
const MODEL_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

export type ImageFailure =
  | 'invalid'
  | 'refused'
  | 'not_found'
  | 'too_large'
  | 'not_image'
  | 'busy'
  | 'timeout'
  | 'unreachable';

export type ImageFetch =
  | { ok: true; buffer: Buffer; mimeType: string; url: string }
  | { ok: false; reason: ImageFailure; detail: string };

/** What the save step needs from the request: the user, the conversation and the storage. */
export type ImageSaveContext = Pick<
  FileAuthoringContext,
  'userId' | 'tenantId' | 'conversationId' | 'storeBuffer' | 'createFile' | 'getRetention'
> & {
  /**
   * Lower-cased names already used in this conversation and request. A saved image takes a free
   * one, since the sandbox mounts one file per name and keeps the newest of each name later.
   */
  takenNames?: () => Promise<Set<string>>;
};

export interface ImageToSave {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  width?: number;
  height?: number;
}

/** Stores one downloaded image as a chat file and returns its record, ready to attach. */
export type ImageSaver = (image: ImageToSave) => Promise<IMongoFile>;

export interface DownloadedImages {
  /** One line per image for the model. */
  text: string;
  /** The images the model sees, as `image_url` parts. */
  content: Array<{ type: 'image_url'; image_url: { url: string } }>;
  /** The stored originals, attached to the reply. */
  savedFiles: IMongoFile[];
}

export interface DownloadImagesOptions {
  reader: WebReaderConfig | null;
  save?: ImageSaver;
  /** The page each image comes from; sent as Referer, since many sites refuse hotlinked images. */
  refererFor?: (imageUrl: string) => string | undefined;
  /** Names already given in this turn, so two images never share one (the chat shows one per name). */
  usedNames?: Set<string>;
  /** Reserves one image against the turn's limit: the refusal message, or `null` to go ahead. */
  reserve: () => string | null;
  maxBytes?: number;
  /** The saver also sends each image to the code sandbox, so the result names its path there. */
  sandboxPaths?: boolean;
}

export const getImageMaxBytes = (env: NodeJS.ProcessEnv = process.env): number => {
  const parsed = Number.parseInt(env.WEB_READER_IMAGE_MAX_BYTES ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_IMAGE_BYTES;
};

const isAvif = (buffer: Buffer): boolean =>
  buffer.length >= 12 &&
  buffer.toString('latin1', 4, 8) === 'ftyp' &&
  /^avi[fs]$/.test(buffer.toString('latin1', 8, 12));

/** The image type from the bytes themselves; the server's Content-Type is never trusted. */
const sniff = (buffer: Buffer): string | undefined =>
  sniffImageMime(buffer) ?? (isAvif(buffer) ? 'image/avif' : undefined);

const STATUS_FAILURES: Readonly<Record<number, ImageFailure>> = {
  400: 'invalid',
  404: 'not_found',
  413: 'too_large',
  415: 'not_image',
  451: 'refused',
  503: 'busy',
  504: 'timeout',
};

const fail = (reason: ImageFailure, detail: string): ImageFetch => ({ ok: false, reason, detail });

/** Fetches one image through the reader's `/image` route, which fetches it through egress. */
export async function fetchImage(
  reader: WebReaderConfig,
  url: string,
  options: { referer?: string; maxBytes: number; signal?: AbortSignal },
): Promise<ImageFetch> {
  const query = new URLSearchParams({ url });
  if (options.referer) {
    query.set('referer', options.referer);
  }
  const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${reader.url}/image?${query}`, {
      headers: reader.token ? { Authorization: `Bearer ${reader.token}` } : {},
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    const timedOut = (error as Error).name === 'TimeoutError' || timeout.aborted;
    return timedOut
      ? fail('timeout', 'no answer in time')
      : fail('unreachable', (error as Error).message);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    const reason = STATUS_FAILURES[response.status] ?? 'unreachable';
    const detail =
      response.status === 401
        ? 'the reader rejected the token'
        : (body.error ?? `HTTP ${response.status}`);
    return fail(reason, detail);
  }
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > options.maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return fail('too_large', `larger than ${options.maxBytes} bytes`);
  }
  let buffer: Buffer;
  try {
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    return timeout.aborted
      ? fail('timeout', 'no answer in time')
      : fail('unreachable', (error as Error).message);
  }
  if (buffer.length > options.maxBytes) {
    return fail('too_large', `larger than ${options.maxBytes} bytes`);
  }
  const mimeType = sniff(buffer);
  if (!mimeType || !isCompleteImage(buffer, mimeType)) {
    return fail('not_image', 'not a complete PNG, JPEG, GIF, WebP or AVIF image');
  }
  const finalUrl = response.headers.get('x-image-url');
  return { ok: true, buffer, mimeType, url: finalUrl ? decodeURI(finalUrl) : url };
}

/** A download name from the image's address, with the extension its bytes call for. */
export function imageFileName(url: string, mimeType: string, fallbackIndex: number): string {
  const ext = EXTENSIONS[mimeType] ?? 'img';
  let base = '';
  try {
    base = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
  } catch {
    base = '';
  }
  const cleaned = cleanFileName(base);
  return withExtension(cleaned || `image-${fallbackIndex + 1}`, ext);
}

/** Builds the save step for one request, on the same storage and retention as other chat files. */
export function createImageSaver(context: ImageSaveContext): ImageSaver {
  return async ({ buffer, mimeType, filename: wanted, width, height }) => {
    const filename = context.takenNames ? uniqueName(wanted, await context.takenNames()) : wanted;
    const file_id = randomUUID();
    const stored = await context.storeBuffer({ fileName: `${file_id}__${filename}`, buffer });
    const record: Partial<IMongoFile> = {
      ...stored,
      ...(await context.getRetention()),
      file_id,
      user: new Types.ObjectId(context.userId),
      ...(context.tenantId ? { tenantId: context.tenantId } : {}),
      conversationId: context.conversationId,
      object: 'file',
      filename,
      type: mimeType,
      bytes: buffer.length,
      ...(width && height ? { width, height } : {}),
      context: FileContext.image_generation,
      usage: 0,
    };
    const created = await context.createFile(record, true);
    if (!created) {
      throw new Error(`File record for "${filename}" was not created`);
    }
    return created;
  };
}

const FAILURE_TEXT: Readonly<Record<ImageFailure, string>> = {
  invalid: 'it is not a full http(s) address',
  refused: 'the address is not a public site',
  not_found: 'the site says it does not exist',
  too_large: 'it is too large',
  not_image: 'it is not an image',
  busy: 'too many downloads are running; try again shortly',
  timeout: 'the site did not answer in time',
  unreachable: 'the site could not be reached',
};

/** Formats python-pptx and docx take as they are; others are converted first. */
const DOCUMENT_MIMES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif']);

/** Where code finds the image, from the next step on (a code call in the same step runs before it). */
function sandboxNote(saved: IMongoFile): string {
  if (!isDeferredCodeFile(saved)) {
    return '';
  }
  const path = `/mnt/data/${saved.filename}`;
  const convert = DOCUMENT_MIMES.has(saved.type)
    ? ''
    : ' Decks and Word files take PNG, JPEG or GIF: convert it into /mnt/data/qa/ first.';
  return ` For code (decks, Word files), from your next step it is at ${path}.${convert}`;
}

const kilobytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** `name.png`, then `name-2.png`, `name-3.png`: the chat shows one file per name in a reply. */
export function uniqueName(filename: string, used: Set<string>): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  let name = filename;
  for (let n = 2; used.has(name.toLowerCase()); n++) {
    name = `${stem}-${n}${ext}`;
  }
  used.add(name.toLowerCase());
  return name;
}

const decodable = (width?: number, height?: number): boolean =>
  !!width && !!height && width * height <= MAX_MODEL_PIXELS;

/** The copy the model sees: AVIF is converted, since vision providers take PNG, JPEG, GIF and WebP. */
async function forModel(buffer: Buffer, mimeType: string) {
  if (MODEL_MIMES.has(mimeType)) {
    return fitImageForModel(buffer, mimeType);
  }
  const png = await sharp(buffer, { limitInputPixels: MAX_MODEL_PIXELS })
    .resize({ width: MODEL_EDGE, height: MODEL_EDGE, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
  return fitImageForModel(png, 'image/png');
}

/**
 * The file the user gets: the original, except AVIF, which the chat cannot show, saved as WebP
 * at the same size.
 */
async function forUser(buffer: Buffer, mimeType: string, decodes: boolean) {
  if (mimeType !== 'image/avif' || !decodes) {
    return { buffer, mimeType };
  }
  const webp = await sharp(buffer, { limitInputPixels: MAX_MODEL_PIXELS })
    .webp({ quality: 90 })
    .toBuffer();
  return { buffer: webp, mimeType: 'image/webp' };
}

interface ImageOutcome {
  line: string;
  part?: DownloadedImages['content'][number];
  saved?: IMongoFile;
}

async function downloadOne(
  url: string,
  index: number,
  options: DownloadImagesOptions & { reader: WebReaderConfig; save: ImageSaver },
  signal?: AbortSignal,
): Promise<ImageOutcome> {
  const target = (() => {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  })();
  if (!target || (target.protocol !== 'http:' && target.protocol !== 'https:')) {
    return { line: `- ${url}: not downloaded, ${FAILURE_TEXT.invalid}.` };
  }
  if (isPrivateTarget(target)) {
    return { line: `- ${url}: not downloaded, ${FAILURE_TEXT.refused}.` };
  }
  const fetched = await fetchImage(options.reader, target.toString(), {
    referer: options.refererFor?.(target.toString()),
    maxBytes: options.maxBytes ?? getImageMaxBytes(),
    signal,
  });
  if (!fetched.ok) {
    const log = fetched.reason === 'unreachable' ? logger.warn : logger.info;
    log(
      `[WebReader] image host=${target.hostname} outcome=${fetched.reason} detail=${fetched.detail}`,
    );
    return { line: `- ${url}: not downloaded, ${FAILURE_TEXT[fetched.reason]}.` };
  }
  const meta = await sharp(fetched.buffer)
    .metadata()
    .catch(() => null);
  const decodes = decodable(meta?.width, meta?.height);
  const file = await forUser(fetched.buffer, fetched.mimeType, decodes);
  const filename = uniqueName(
    imageFileName(fetched.url, file.mimeType, index),
    options.usedNames ?? new Set(),
  );
  const saved = await options.save({
    buffer: file.buffer,
    mimeType: file.mimeType,
    filename,
    width: meta?.width,
    height: meta?.height,
  });
  const size = meta?.width && meta?.height ? `${meta.width}×${meta.height}, ` : '';
  const described = `${saved.filename} (${size}${kilobytes(file.buffer.length)})`;
  const view = decodes ? await forModel(fetched.buffer, fetched.mimeType).catch(() => null) : null;
  logger.info(
    `[WebReader] image host=${target.hostname} outcome=ok bytes=${fetched.buffer.length} shown=${view ? 1 : 0}`,
  );
  const forCode = options.sandboxPaths ? sandboxNote(saved) : '';
  if (!view) {
    return { line: `- ${url}: saved as ${described}; too large to show you.${forCode}`, saved };
  }
  return {
    line: `- ${url}: saved as ${described}; you can see it below.${forCode}`,
    saved,
    part: { type: 'image_url', image_url: { url: `data:${view.mimeType};base64,${view.base64}` } },
  };
}

/**
 * Downloads up to {@link MAX_IMAGES_PER_CALL} images, one at a time, through the reader. Each is
 * stored unchanged as a chat file for the user, and a copy sized for the model is returned for it
 * to look at. A failed image leaves the others intact.
 */
export async function downloadImages(
  options: DownloadImagesOptions,
  urls: string[],
  signal?: AbortSignal,
): Promise<DownloadedImages> {
  const requested = [...new Set(urls.map((url) => url.trim()).filter(Boolean))];
  const { reader, save } = options;
  if (!reader || !save) {
    return {
      text: 'Images: downloading images is not available here.',
      content: [],
      savedFiles: [],
    };
  }
  const lines: string[] = [];
  const content: DownloadedImages['content'] = [];
  const savedFiles: IMongoFile[] = [];
  let refusal: string | null = null;
  for (const [index, url] of requested.entries()) {
    if (index >= MAX_IMAGES_PER_CALL) {
      lines.push(
        `- ${url}: not downloaded; only ${MAX_IMAGES_PER_CALL} images are downloaded per call.`,
      );
      continue;
    }
    refusal = refusal ?? options.reserve();
    if (refusal) {
      lines.push(`- ${url}: not downloaded; ${refusal}`);
      continue;
    }
    const outcome = await downloadOne(url, index, { ...options, reader, save }, signal).catch(
      (error: Error) => {
        if (signal?.aborted) {
          throw error;
        }
        logger.warn(`[WebReader] image save failed: ${error.message}`);
        return { line: `- ${url}: not downloaded, it could not be saved.` } as ImageOutcome;
      },
    );
    lines.push(outcome.line);
    if (outcome.part) {
      content.push(outcome.part);
    }
    if (outcome.saved) {
      savedFiles.push(outcome.saved);
    }
  }
  const heading =
    savedFiles.length > 0
      ? 'Images (saved in the chat; the user can open and download them):'
      : 'Images:';
  return { text: [heading, ...lines].join('\n'), content, savedFiles };
}
