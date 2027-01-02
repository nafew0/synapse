import manifest from './models.json';

type ModelFile = keyof typeof manifest.files;
export type Progress = (loaded: number, total: number) => void;

const CACHE_PREFIX = 'speech-models-';
const CACHE_NAME = `${CACHE_PREFIX}${manifest.version}`;
/** Everything except the WebAssembly file, of which a browser needs only one of the two. */
const MODELS: ModelFile[] = ['vad', 'detector', 'bn', 'en'];
const TOTAL_BYTES =
  MODELS.reduce((total, key) => total + manifest.files[key].bytes, 0) +
  manifest.files.relaxed.bytes;

export const DOWNLOAD_MB = Math.round(TOTAL_BYTES / 1_000_000);

export const modelsUrl = (): string =>
  new URL(`assets/speech/${manifest.version}/`, document.baseURI).href;

const fileUrl = (base: string, key: ModelFile) => base + manifest.files[key].name;

/** Whether the models are already on this device, so a take can start without a download. */
export async function hasModels(base: string): Promise<boolean> {
  try {
    const cache = await caches.open(CACHE_NAME);
    const found = await Promise.all(MODELS.map((key) => cache.match(fileUrl(base, key))));
    return found.every((response) => response != null);
  } catch {
    return false;
  }
}

/** Reads a download as it arrives, and refuses anything that is not the whole file. */
async function readAll(
  response: Response,
  expected: number,
  onBytes: (bytes: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(expected);
  let length = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part?.value; part = await reader?.read()) {
    if (length + part.value.length > expected) {
      break;
    }
    bytes.set(part.value, length);
    length += part.value.length;
    onBytes(part.value.length);
  }
  if (!response.ok || length !== expected) {
    throw new Error(`Speech model download failed: ${response.url} (${response.status})`);
  }
  return bytes;
}

async function getFile(
  base: string,
  key: ModelFile,
  onBytes: (bytes: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const { bytes: expected } = manifest.files[key];
  const url = fileUrl(base, key);
  /** A private window or a full disk can refuse the cache; the models then last for this visit. */
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  const kept = await cache?.match(url);
  if (kept) {
    return readAll(kept, expected, onBytes);
  }
  const bytes = await readAll(await fetch(url), expected, onBytes);
  await cache?.put(url, new Response(bytes)).catch(() => undefined);
  return bytes;
}

async function unzip(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The build with relaxed SIMD is faster, but not every browser can compile it. */
async function getModule(base: string, onBytes: (bytes: number) => void) {
  try {
    return await WebAssembly.compile(await getFile(base, 'relaxed', onBytes));
  } catch {
    return WebAssembly.compile(await getFile(base, 'simd', () => undefined));
  }
}

async function dropOldModels(): Promise<void> {
  const names = await caches.keys();
  const old = names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME);
  await Promise.all(old.map((name) => caches.delete(name)));
}

export async function getModels(base: string, onProgress: Progress) {
  let loaded = 0;
  const onBytes = (bytes: number) => {
    loaded += bytes;
    onProgress(Math.min(loaded, TOTAL_BYTES), TOTAL_BYTES);
  };
  const [module, ...models] = await Promise.all([
    getModule(base, onBytes),
    ...MODELS.map(async (key) => unzip(await getFile(base, key, onBytes))),
  ]);
  void dropOldModels().catch(() => undefined);
  const [vad, detector, bn, en] = models;
  return { module, vad, detector, bn, en };
}
