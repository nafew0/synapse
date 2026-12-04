import { createHash } from 'crypto';
import { logger } from '@librechat/data-schemas';
import type { FirecrawlConfig, FirecrawlCreditsReporter } from '~/tools/firecrawl/client';
import type { ReaderFailure, ReaderResult, WebReaderConfig } from './reader';
import type { WebReaderStore } from './store';
import { assertHttpUrl, fetchFirecrawlPage, formatPage } from '~/tools/firecrawl/client';
import { cacheTtlFor, fetchRobotsTxt, readWithJina, robotsAgent } from './reader';
import { isAllowedByRobots } from './robots';
import { isPrivateTarget } from './address';

const CACHE_PREFIX = 'webreader:v1:page:';
const BLOCKED_PREFIX = 'webreader:v1:blocked:';
const RATE_PREFIX = 'webreader:v1:rate:';
const ROBOTS_PREFIX = 'webreader:v1:robots:';
const ROBOTS_TTL_SEC = 24 * 60 * 60;
const RATE_WINDOW_SEC = 60;
const NO_ROBOTS = '';
const TRACKING_PARAM = /^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i;
const BLOCKING_FAILURES: ReadonlySet<ReaderFailure> = new Set(['blocked', 'captcha']);

export type ReadSource = 'cache' | 'jina' | 'firecrawl' | 'none';
export type ReadOutcome = 'ok' | 'fallback' | 'refused' | 'robots' | 'not_found' | 'failed';

export interface ReadWebPageDeps {
  /** The fallback for pages the reader can't read; `null` when there is no key or it is switched off. */
  firecrawl: FirecrawlConfig | null;
  /** `null` turns the self-hosted reader off: every read goes to Firecrawl, uncached. */
  reader: WebReaderConfig | null;
  store: WebReaderStore;
  /** Characters of page text kept for the model. */
  maxChars: number;
  onCredits?: FirecrawlCreditsReporter;
  /** Checked only before a Firecrawl call: a refusal message when the allowance can't cover it. */
  refusal?: () => Promise<string | undefined>;
  now?: () => number;
}

export interface PageInput {
  url: string;
}

/** What one read gave the model, and how it went. */
export interface PageRead {
  text: string;
  source: ReadSource;
  outcome: ReadOutcome;
}

interface ReadLog {
  source: ReadSource;
  outcome: ReadOutcome;
  host: string;
  startedAt: number;
  chars?: number;
  reason?: string;
  status?: number;
}

/** One line per read. Logs the host only: full URLs can carry search terms or personal details. */
function logRead(entry: ReadLog, now: () => number): void {
  const fields = [
    `source=${entry.source}`,
    `outcome=${entry.outcome}`,
    `host=${entry.host}`,
    `ms=${now() - entry.startedAt}`,
    entry.chars !== undefined ? `chars=${entry.chars}` : null,
    entry.reason ? `reason=${entry.reason}` : null,
    entry.status ? `status=${entry.status}` : null,
  ].filter(Boolean);
  const line = `[WebReader] read ${fields.join(' ')}`;
  if (entry.outcome === 'failed') {
    logger.warn(line);
    return;
  }
  logger.info(line);
}

/** Logs the read and returns what the model gets. */
function finish(entry: ReadLog, text: string, now: () => number): PageRead {
  logRead(entry, now);
  return { text, source: entry.source, outcome: entry.outcome };
}

/** Lower-cased host, no fragment, no tracking parameters, remaining parameters sorted. */
export function normalizeUrl(url: URL): string {
  const copy = new URL(url.toString());
  copy.hash = '';
  const params = [...copy.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAM.test(key))
    .sort(([a], [b]) => a.localeCompare(b));
  copy.search = new URLSearchParams(params).toString();
  return copy.toString();
}

const pageKey = (normalized: string): string =>
  `${CACHE_PREFIX}${createHash('sha256').update(normalized).digest('hex')}`;

async function safely<T>(action: () => Promise<T>, fallback: T, what: string): Promise<T> {
  try {
    return await action();
  } catch (error) {
    logger.warn(`[WebReader] ${what} skipped: ${(error as Error).message}`);
    return fallback;
  }
}

async function robotsAllow(
  deps: ReadWebPageDeps,
  reader: WebReaderConfig,
  url: URL,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!reader.obeyRobots) {
    return true;
  }
  const key = `${ROBOTS_PREFIX}${url.origin}`;
  let robotsTxt = await safely(() => deps.store.get(key), null, 'robots cache read');
  if (robotsTxt === null) {
    robotsTxt = (await fetchRobotsTxt(reader, url.origin, signal)) ?? NO_ROBOTS;
    const stored = robotsTxt;
    await safely(
      () => deps.store.set(key, stored, ROBOTS_TTL_SEC),
      undefined,
      'robots cache write',
    );
  }
  return isAllowedByRobots(robotsTxt, url, robotsAgent(reader));
}

/** Whether the reader should be skipped for this host: it blocked us recently, or we're over its rate. */
async function skipReader(
  deps: ReadWebPageDeps,
  reader: WebReaderConfig,
  host: string,
): Promise<'blocked' | 'rate_limited' | null> {
  const blocked = await safely(
    () => deps.store.get(`${BLOCKED_PREFIX}${host}`),
    null,
    'block check',
  );
  if (blocked) {
    return 'blocked';
  }
  const count = await safely(
    () => deps.store.incr(`${RATE_PREFIX}${host}`, RATE_WINDOW_SEC),
    0,
    'rate count',
  );
  return count > reader.hostRpm ? 'rate_limited' : null;
}

async function readWithFirecrawl(
  deps: ReadWebPageDeps,
  url: string,
  signal: AbortSignal | undefined,
  log: ReadLog,
  cacheKey: string | null,
  now: () => number,
): Promise<PageRead> {
  if (!deps.firecrawl) {
    const entry: ReadLog = {
      ...log,
      source: 'none',
      outcome: 'failed',
      reason: log.reason ?? 'no_fallback',
    };
    return finish(entry, `The page at ${url} can't be read.`, now);
  }
  const refusal = await deps.refusal?.();
  if (refusal) {
    const entry: ReadLog = {
      ...log,
      source: 'none',
      outcome: 'failed',
      reason: log.reason ?? 'allowance',
    };
    return finish(entry, refusal, now);
  }
  const config = { ...deps.firecrawl, maxChars: deps.maxChars };
  const page = await fetchFirecrawlPage(config, url, signal, deps.onCredits).catch(
    (error: Error) => {
      logRead(
        { ...log, source: 'firecrawl', outcome: 'failed', reason: log.reason ?? 'error' },
        now,
      );
      throw error;
    },
  );
  const readOutcome: ReadOutcome = log.reason ? 'fallback' : 'ok';
  const entry: ReadLog = {
    ...log,
    source: 'firecrawl',
    outcome: page.readable ? readOutcome : 'failed',
    chars: page.text.length,
  };
  if (page.readable && cacheKey && deps.reader) {
    const ttl = cacheTtlFor(deps.reader, log.host);
    await safely(() => deps.store.set(cacheKey, page.text, ttl), undefined, 'cache write');
  }
  return finish(entry, page.text, now);
}

const outcomeMessage = (result: Extract<ReaderResult, { ok: false }>, url: string): string =>
  result.reason === 'not_found'
    ? `The page at ${url} does not exist (HTTP ${result.status ?? 404}).`
    : `The page at ${url} can't be read (${result.detail}).`;

/**
 * Reads one page for the model: cache, then the self-hosted reader, then Firecrawl when the
 * reader can't (blocked site, check page, scanned PDF, outage). Private addresses and pages
 * robots.txt disallows are refused without trying Firecrawl.
 */
export async function readPage(
  deps: ReadWebPageDeps,
  input: PageInput,
  signal?: AbortSignal,
): Promise<PageRead> {
  const now = deps.now ?? Date.now;
  const url = new URL(assertHttpUrl(input.url));
  const log: ReadLog = { source: 'none', outcome: 'ok', host: url.hostname, startedAt: now() };

  if (isPrivateTarget(url)) {
    return finish(
      { ...log, outcome: 'refused', reason: 'private_address' },
      `The address ${url.hostname} is private and can't be read.`,
      now,
    );
  }

  const { reader } = deps;
  if (!reader) {
    return readWithFirecrawl(deps, url.toString(), signal, log, null, now);
  }

  const cacheKey = pageKey(normalizeUrl(url));
  const cached = await safely(() => deps.store.get(cacheKey), null, 'cache read');
  if (cached) {
    return finish({ ...log, source: 'cache', chars: cached.length }, cached, now);
  }

  if (!(await robotsAllow(deps, reader, url, signal))) {
    return finish(
      { ...log, outcome: 'robots', reason: 'disallowed' },
      `The site ${url.hostname} does not allow automated reading of this page (robots.txt).`,
      now,
    );
  }

  /** Without a fallback the reader is the only way to the page, so it is always tried. */
  const skipped = deps.firecrawl ? await skipReader(deps, reader, url.hostname) : null;
  if (skipped) {
    return readWithFirecrawl(
      deps,
      url.toString(),
      signal,
      { ...log, reason: skipped },
      cacheKey,
      now,
    );
  }

  const result = await readWithJina(reader, url.toString(), signal);
  if (result.ok) {
    const text = formatPage(result, deps.maxChars);
    await safely(
      () => deps.store.set(cacheKey, text, cacheTtlFor(reader, url.hostname)),
      undefined,
      'cache write',
    );
    return finish({ ...log, source: 'jina', chars: text.length }, text, now);
  }

  if (result.reason === 'refused' || result.reason === 'not_found') {
    return finish(
      {
        ...log,
        source: 'jina',
        outcome: result.reason === 'refused' ? 'refused' : 'not_found',
        reason: result.reason,
        status: result.status,
      },
      outcomeMessage(result, url.toString()),
      now,
    );
  }

  if (deps.firecrawl && BLOCKING_FAILURES.has(result.reason)) {
    await safely(
      () => deps.store.set(`${BLOCKED_PREFIX}${url.hostname}`, result.reason, reader.blockTtlSec),
      undefined,
      'block mark',
    );
  }
  if (result.reason === 'unreachable') {
    logger.error(`[WebReader] reader unreachable: ${result.detail}`);
  }
  return readWithFirecrawl(
    deps,
    url.toString(),
    signal,
    { ...log, reason: result.reason, status: result.status },
    cacheKey,
    now,
  );
}

/** Reads one page and returns only the text the model sees. */
export async function readWebPage(
  deps: ReadWebPageDeps,
  input: PageInput,
  signal?: AbortSignal,
): Promise<string> {
  return (await readPage(deps, input, signal)).text;
}
