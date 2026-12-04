import { fetch } from 'undici';
import { cleanMarkdown } from '~/tools/firecrawl/markdown';

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MIN_CHARS = 200;
const DEFAULT_CACHE_TTL_SEC = 6 * 60 * 60;
const DEFAULT_SHORT_CACHE_TTL_SEC = 60 * 60;
/** Sites whose pages change within hours (news, rates, markets): cached for the short TTL. */
const DEFAULT_SHORT_CACHE_HOSTS = [
  'prothomalo.com',
  'thedailystar.net',
  'bdnews24.com',
  'dhakatribune.com',
  'tbsnews.net',
  'daily-sun.com',
  'newagebd.net',
  'observerbd.com',
  'thefinancialexpress.com.bd',
  'jugantor.com',
  'kalerkantho.com',
  'samakal.com',
  'ittefaq.com.bd',
  'banglanews24.com',
  'jagonews24.com',
  'risingbd.com',
  'bb.org.bd',
  'dsebd.org',
  'cse.com.bd',
  'bmd.gov.bd',
  'bbc.com',
  'bbc.co.uk',
  'reuters.com',
  'apnews.com',
  'aljazeera.com',
  'cnn.com',
  'theguardian.com',
  'nytimes.com',
];
const DEFAULT_HOST_RPM = 10;
const DEFAULT_BLOCK_TTL_SEC = 1800;
const DEFAULT_MAX_IMAGES = 20;
const DEFAULT_USER_AGENT = 'SynapseReader/1.0 (+https://bdren.ai/bot)';
const DEFAULT_REMOVE_SELECTOR = 'header, nav, footer';
const ROBOTS_TIMEOUT_MS = 10000;

export interface WebReaderConfig {
  url: string;
  token: string;
  timeoutMs: number;
  /** Below this many characters of cleaned text, a read counts as empty. */
  minChars: number;
  /** How long a read page is reused, for sites not in `shortCacheHosts`. */
  cacheTtlSec: number;
  shortCacheTtlSec: number;
  /** Sites (and their subdomains) whose pages are cached for `shortCacheTtlSec` only. */
  shortCacheHosts: string[];
  /** Reads per minute from our server to one site before reads go to Firecrawl instead. */
  hostRpm: number;
  /** How long to skip the reader for a site that blocked it. */
  blockTtlSec: number;
  userAgent: string;
  obeyRobots: boolean;
  removeSelector: string;
  maxImages: number;
}

/** Why the reader could not return a page. */
export type ReaderFailure =
  | 'unreachable'
  | 'busy'
  | 'timeout'
  | 'refused'
  | 'captcha'
  | 'blocked'
  | 'not_found'
  | 'http_error'
  | 'empty'
  | 'too_short';

export type ReaderResult =
  | { ok: true; title?: string; url: string; markdown: string }
  | { ok: false; reason: ReaderFailure; status?: number; detail: string };

interface JinaPage {
  title?: string;
  url?: string;
  content?: string;
  warning?: string;
  images?: Record<string, string>;
}

interface JinaResponse {
  code?: number;
  name?: string;
  message?: string;
  readableMessage?: string;
  data?: JinaPage | null;
}

const BLOCKED_STATUSES: ReadonlySet<number> = new Set([401, 403, 429]);
const NOT_FOUND_STATUSES: ReadonlySet<number> = new Set([404, 410]);
const CAPTCHA_PATTERN = /captcha/i;
const TARGET_STATUS_PATTERN = /Target URL returned error (\d{3})/i;

const isUnsetEnv = (value: string | undefined): value is undefined =>
  !value || value.startsWith('${');

const parseHostList = (value: string | undefined, fallback: string[]): string[] =>
  isUnsetEnv(value)
    ? fallback
    : value
        .split(',')
        .map((host) => host.trim().toLowerCase().replace(/^\.+/, ''))
        .filter(Boolean);

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/** Reads the web reader settings; `null` when `WEB_READER_URL` is not set, so reads use Firecrawl. */
export function getWebReaderConfig(env: NodeJS.ProcessEnv = process.env): WebReaderConfig | null {
  if (isUnsetEnv(env.WEB_READER_URL)) {
    return null;
  }
  return {
    url: env.WEB_READER_URL.replace(/\/+$/, ''),
    token: isUnsetEnv(env.WEB_READER_TOKEN) ? '' : env.WEB_READER_TOKEN,
    timeoutMs: parsePositiveInt(env.WEB_READER_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    minChars: parsePositiveInt(env.WEB_READER_MIN_CHARS, DEFAULT_MIN_CHARS),
    cacheTtlSec: parsePositiveInt(env.WEB_READER_CACHE_TTL_SEC, DEFAULT_CACHE_TTL_SEC),
    shortCacheTtlSec: parsePositiveInt(
      env.WEB_READER_SHORT_CACHE_TTL_SEC,
      DEFAULT_SHORT_CACHE_TTL_SEC,
    ),
    shortCacheHosts: parseHostList(env.WEB_READER_SHORT_CACHE_HOSTS, DEFAULT_SHORT_CACHE_HOSTS),
    hostRpm: parsePositiveInt(env.WEB_READER_HOST_RPM, DEFAULT_HOST_RPM),
    blockTtlSec: parsePositiveInt(env.WEB_READER_BLOCK_TTL_SEC, DEFAULT_BLOCK_TTL_SEC),
    userAgent: isUnsetEnv(env.WEB_READER_USER_AGENT)
      ? DEFAULT_USER_AGENT
      : env.WEB_READER_USER_AGENT,
    obeyRobots: env.WEB_READER_OBEY_ROBOTS !== 'false',
    removeSelector: isUnsetEnv(env.WEB_READER_REMOVE_SELECTOR)
      ? DEFAULT_REMOVE_SELECTOR
      : env.WEB_READER_REMOVE_SELECTOR,
    maxImages: parsePositiveInt(env.WEB_READER_MAX_IMAGES, DEFAULT_MAX_IMAGES),
  };
}

/** Seconds to keep a page from `hostname`: short for listed sites and their subdomains. */
export function cacheTtlFor(config: WebReaderConfig, hostname: string): number {
  const host = hostname.toLowerCase();
  const short = config.shortCacheHosts.some(
    (listed) => host === listed || host.endsWith(`.${listed}`),
  );
  return short ? config.shortCacheTtlSec : config.cacheTtlSec;
}

/** The product token sites match in robots.txt, e.g. `SynapseReader` from `SynapseReader/1.0 (...)`. */
export const robotsAgent = (config: WebReaderConfig): string =>
  config.userAgent.split(/[/\s]/)[0] || 'SynapseReader';

const requestHeaders = (config: WebReaderConfig): Record<string, string> => ({
  Accept: 'application/json',
  ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
  'x-user-agent': config.userAgent,
  'x-respond-timing': 'visible-content',
  'x-retain-images': 'all',
  'x-with-images-summary': 'true',
  ...(config.removeSelector ? { 'x-remove-selector': config.removeSelector } : {}),
});

const failure = (reason: ReaderFailure, detail: string, status?: number): ReaderResult => ({
  ok: false,
  reason,
  status,
  detail,
});

const isTimeout = (error: Error): boolean =>
  error.name === 'TimeoutError' || error.name === 'AbortError';

const imageList = (images: Record<string, string> | undefined, max: number): string => {
  const urls = [...new Set(Object.values(images ?? {}))].filter(
    (src) => src.startsWith('http://') || src.startsWith('https://'),
  );
  if (urls.length === 0) {
    return '';
  }
  const lines = urls.slice(0, max).map((src) => `- ${src}`);
  return `\n\nImages on the page:\n${lines.join('\n')}`;
};

const classifyError = (status: number, body: JinaResponse): ReaderResult => {
  const detail = body.readableMessage || body.message || `reader returned ${status}`;
  if (status === 451 || body.name === 'SecurityCompromiseError') {
    return failure('refused', detail, status);
  }
  if (status === 503) {
    return failure('busy', detail, status);
  }
  if (status === 401 && !body.name) {
    return failure('unreachable', 'reader rejected the token', status);
  }
  if (status === 429) {
    return failure('blocked', detail, status);
  }
  return failure('http_error', detail, status);
};

const classifyPage = (config: WebReaderConfig, page: JinaPage, url: string): ReaderResult => {
  const warning = page.warning ?? '';
  const targetStatus = Number(warning.match(TARGET_STATUS_PATTERN)?.[1] ?? 0) || undefined;
  if (CAPTCHA_PATTERN.test(warning)) {
    return failure('captcha', warning, targetStatus);
  }
  if (targetStatus && BLOCKED_STATUSES.has(targetStatus)) {
    return failure('blocked', warning, targetStatus);
  }
  if (targetStatus && NOT_FOUND_STATUSES.has(targetStatus)) {
    return failure('not_found', warning, targetStatus);
  }
  if (targetStatus && targetStatus >= 400) {
    return failure('http_error', warning, targetStatus);
  }
  const text = cleanMarkdown(page.content ?? '').trim();
  if (!text) {
    return failure('empty', 'no text on the page');
  }
  if (text.length < config.minChars) {
    return failure('too_short', `${text.length} characters`);
  }
  return {
    ok: true,
    title: page.title || undefined,
    url: page.url || url,
    markdown: `${text}${imageList(page.images, config.maxImages)}`,
  };
};

async function callReader(
  config: WebReaderConfig,
  target: string,
  extraHeaders: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; body: JinaResponse }> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(`${config.url}/${target}`, {
    headers: { ...requestHeaders(config), ...extraHeaders },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const body = (await response.json().catch(() => ({}))) as JinaResponse;
  return { status: response.status, body };
}

/** Reads one page through the self-hosted Jina Reader and classifies the outcome. */
export async function readWithJina(
  config: WebReaderConfig,
  url: string,
  signal?: AbortSignal,
): Promise<ReaderResult> {
  try {
    const { status, body } = await callReader(config, url, {}, config.timeoutMs, signal);
    if (status !== 200 || !body.data) {
      return classifyError(status, body);
    }
    return classifyPage(config, body.data, url);
  } catch (error) {
    const err = error as Error;
    if (signal?.aborted) {
      throw err;
    }
    return isTimeout(err)
      ? failure('timeout', `no answer in ${config.timeoutMs} ms`)
      : failure('unreachable', err.message);
  }
}

/**
 * Fetches a site's robots.txt through the reader, so the request leaves from the reader's address
 * through its egress proxy. `null` when there is none or it cannot be read, which allows the read.
 */
export async function fetchRobotsTxt(
  config: WebReaderConfig,
  origin: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const { status, body } = await callReader(
      config,
      `${origin}/robots.txt`,
      { 'x-respond-with': 'markdown', 'x-remove-selector': '' },
      ROBOTS_TIMEOUT_MS,
      signal,
    );
    const page = body.data;
    if (status !== 200 || !page || TARGET_STATUS_PATTERN.test(page.warning ?? '')) {
      return null;
    }
    return page.content ?? null;
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return null;
  }
}
