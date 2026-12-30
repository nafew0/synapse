import { MAX_URLS_PER_CALL } from './definitions';

/** A researched presentation or report reads six to ten pages. */
const DEFAULT_MAX_READS = 10;
const DEFAULT_PARALLEL = 3;
const DEFAULT_MAX_CHARS = 20000;

/** How `webpage_reader` reads: its per-turn limit, its share of the reader, and its fallback. */
export interface WebpageReaderSettings {
  /** Pages read per chat turn, counted per page, cached ones included. */
  maxReads: number;
  /** Pages of one call sent to the reader at once. */
  parallel: number;
  /** Characters of text kept per page. */
  maxChars: number;
  /** Whether pages the reader can't read go to Firecrawl, when a key is set. */
  fallback: boolean;
}

const isUnsetEnv = (value: string | undefined): value is undefined =>
  !value || value.startsWith('${');

const positiveInt = (value: string | undefined): number | undefined => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

/**
 * Reads the settings; each falls back to its former `FIRECRAWL_*` name. `FIRECRAWL_MAX_SCRAPES`
 * limits paid scrapes, so it counts only where every page is one: with no self-hosted reader.
 */
export function getWebpageReaderSettings(
  env: NodeJS.ProcessEnv = process.env,
): WebpageReaderSettings {
  const parallel = positiveInt(env.WEB_READER_PARALLEL) ?? DEFAULT_PARALLEL;
  const paidReads = isUnsetEnv(env.WEB_READER_URL)
    ? positiveInt(env.FIRECRAWL_MAX_SCRAPES)
    : undefined;
  return {
    maxReads: positiveInt(env.WEB_READER_MAX_READS) ?? paidReads ?? DEFAULT_MAX_READS,
    parallel: Math.min(parallel, MAX_URLS_PER_CALL),
    maxChars:
      positiveInt(env.WEB_READER_MAX_CHARS) ??
      positiveInt(env.FIRECRAWL_MAX_CHARS) ??
      DEFAULT_MAX_CHARS,
    fallback: env.WEB_READER_FALLBACK !== 'false',
  };
}

/** Whether Firecrawl is available as the fallback: a key is set and the fallback is not switched off. */
export const hasFirecrawlFallback = (env: NodeJS.ProcessEnv = process.env): boolean =>
  !isUnsetEnv(env.FIRECRAWL_API_KEY) && env.WEB_READER_FALLBACK !== 'false';

/** Whether `webpage_reader` can read anything: the reader is set, or the Firecrawl fallback is. */
export const isWebpageReaderConfigured = (env: NodeJS.ProcessEnv = process.env): boolean =>
  !isUnsetEnv(env.WEB_READER_URL) || hasFirecrawlFallback(env);
