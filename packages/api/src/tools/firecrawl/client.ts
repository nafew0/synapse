import { fetch } from 'undici';
import { logger } from '@librechat/data-schemas';
import type { ProcessedOrganic, SearchResultData } from 'librechat-data-provider';
import type { RequestInit } from 'undici';
import type { firecrawlSources, firecrawlTimeRanges } from './definitions';
import type { FirecrawlLimits } from './budget';
import { SEARCH_FIRST_TURN, citationCode, domainOf, snippetOf } from '../citations';
import { firecrawlScrapeCredits, firecrawlSearchCredits } from '~/usage/charges';
import { getEnvProxyDispatcher } from '~/utils/proxy';
import { cleanMarkdown } from './markdown';

const DEFAULT_API_URL = 'https://api.firecrawl.dev';
const DEFAULT_MAX_CHARS = 20000;
const DEFAULT_TIMEOUT_MS = 60000;
const DEFAULT_MAX_SEARCHES = 2;
const DEFAULT_MAX_SCRAPES = 5;
const DEFAULT_PDF_MAX_PAGES = 5;
const SNIPPET_MAX_CHARS = 300;

const TIME_RANGE_TBS: Record<FirecrawlTimeRange, string> = {
  day: 'qdr:d',
  week: 'qdr:w',
  month: 'qdr:m',
  year: 'qdr:y',
};

export type FirecrawlTimeRange = (typeof firecrawlTimeRanges)[number];
export type FirecrawlSource = (typeof firecrawlSources)[number];

export interface FirecrawlConfig extends FirecrawlLimits {
  apiKey: string;
  apiUrl: string;
  maxChars: number;
  timeoutMs: number;
  pdfMaxPages: number;
}

export interface FirecrawlSearchInput {
  query: string;
  limit?: number;
  sources?: FirecrawlSource[];
  time_range?: FirecrawlTimeRange;
  include_domains?: string[];
  country?: string;
}

export interface FirecrawlScrapeInput {
  url: string;
}

/** Credits Firecrawl billed for one call that returned a document; never reported for a failed or empty call. */
export type FirecrawlCreditsReporter = (credits: number) => void | Promise<void>;

interface FirecrawlSearchResult {
  url?: string;
  title?: string;
  description?: string;
  snippet?: string;
  date?: string;
}

interface FirecrawlResponse {
  success?: boolean;
  error?: string;
  creditsUsed?: number;
}

interface FirecrawlSearchResponse extends FirecrawlResponse {
  data?: {
    web?: FirecrawlSearchResult[];
    news?: FirecrawlSearchResult[];
  };
}

interface FirecrawlScrapeResponse extends FirecrawlResponse {
  data?: {
    markdown?: string;
    metadata?: {
      numPages?: number;
      title?: string | string[];
      url?: string;
      sourceURL?: string;
      statusCode?: number;
      error?: string | null;
      creditsUsed?: number;
    };
  };
}

const parsePositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const isUnsetEnv = (value: string | undefined): value is undefined =>
  !value || value.startsWith('${');

/** Whether a Firecrawl API key is configured, so the tools can be offered to the model. */
export const isFirecrawlConfigured = (env: NodeJS.ProcessEnv = process.env): boolean =>
  !isUnsetEnv(env.FIRECRAWL_API_KEY);

/** Reads Firecrawl settings from the environment; throws when no API key is configured. */
export function getFirecrawlConfig(env: NodeJS.ProcessEnv = process.env): FirecrawlConfig {
  const apiKey = env.FIRECRAWL_API_KEY;
  if (isUnsetEnv(apiKey)) {
    throw new Error('Missing FIRECRAWL_API_KEY environment variable.');
  }
  const apiUrl = isUnsetEnv(env.FIRECRAWL_API_URL) ? DEFAULT_API_URL : env.FIRECRAWL_API_URL;
  return {
    apiKey,
    apiUrl: apiUrl.replace(/\/+$/, ''),
    maxChars: parsePositiveInt(env.FIRECRAWL_MAX_CHARS, DEFAULT_MAX_CHARS),
    timeoutMs: parsePositiveInt(env.FIRECRAWL_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    maxSearches: parsePositiveInt(env.FIRECRAWL_MAX_SEARCHES, DEFAULT_MAX_SEARCHES),
    maxScrapes: parsePositiveInt(env.FIRECRAWL_MAX_SCRAPES, DEFAULT_MAX_SCRAPES),
    pdfMaxPages: parsePositiveInt(env.FIRECRAWL_PDF_MAX_PAGES, DEFAULT_PDF_MAX_PAGES),
  };
}

const truncate = (text: string, maxChars: number): string =>
  text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;

async function post<T extends FirecrawlResponse>(
  config: FirecrawlConfig,
  path: string,
  body: object,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(config.timeoutMs + 5000);
  const options: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  };
  const dispatcher = getEnvProxyDispatcher();
  if (dispatcher) {
    options.dispatcher = dispatcher;
  }

  const response = await fetch(`${config.apiUrl}${path}`, options);
  const json = (await response.json().catch(() => ({}))) as T;
  if (!response.ok || json.success === false) {
    logger.warn(
      `[Firecrawl] ${path} failed with status ${response.status}: ${json.error ?? response.statusText}`,
    );
    throw new Error(`Web request failed with status ${response.status}`);
  }
  return json;
}

/** The credits Firecrawl itself reports, when it reports a usable figure. */
const providerCredits = (credits?: number): number | undefined =>
  typeof credits === 'number' && Number.isFinite(credits) && credits > 0 ? credits : undefined;

const logCredits = (call: 'search' | 'scrape', target: string, credits?: number): void => {
  logger.info(`[Firecrawl] ${call} credits=${credits ?? 'unknown'} ${target.slice(0, 200)}`);
};

/** A search result for the model, plus the source cards the chat shows for its citation codes. */
export interface SearchResults {
  text: string;
  /** `null` when nothing was found. */
  sources: SearchResultData | null;
}

const formatSearchResult = (result: FirecrawlSearchResult, index: number, turn: number): string => {
  const lines = [
    `${index + 1}. ${result.title || result.url || 'Untitled'}`,
    `URL: ${result.url}`,
    `Cite as: ${citationCode(turn, index)}`,
  ];
  if (result.date) {
    lines.push(`Date: ${result.date}`);
  }
  const snippet = result.description || result.snippet;
  if (snippet) {
    lines.push(truncate(snippet, SNIPPET_MAX_CHARS));
  }
  return lines.join('\n');
};

const sourceCard = (result: FirecrawlSearchResult, index: number): ProcessedOrganic => {
  const link = result.url ?? '';
  return {
    position: index + 1,
    link,
    title: result.title || domainOf(link),
    snippet: snippetOf(result.description || result.snippet || ''),
    attribution: domainOf(link),
    ...(result.date ? { date: result.date } : {}),
  };
};

/**
 * Runs a Firecrawl search and returns the results as compact text for the model, each with a
 * citation code numbered from `turn`, and the source cards those codes open in the chat.
 */
export async function searchFirecrawl(
  config: FirecrawlConfig,
  input: FirecrawlSearchInput,
  signal?: AbortSignal,
  onCredits?: FirecrawlCreditsReporter,
  turn: number = SEARCH_FIRST_TURN,
): Promise<SearchResults> {
  const json = await post<FirecrawlSearchResponse>(
    config,
    '/v2/search',
    {
      query: input.query,
      limit: input.limit ?? 5,
      sources: input.sources?.length ? input.sources : ['web'],
      tbs: input.time_range ? TIME_RANGE_TBS[input.time_range] : undefined,
      includeDomains: input.include_domains?.length ? input.include_domains : undefined,
      country: input.country,
      timeout: config.timeoutMs,
    },
    signal,
  );

  logCredits('search', input.query, json.creditsUsed);
  const results = [...(json.data?.web ?? []), ...(json.data?.news ?? [])].filter((r) => r.url);
  if (results.length === 0) {
    return { text: `No results found for "${input.query}".`, sources: null };
  }
  await onCredits?.(providerCredits(json.creditsUsed) ?? firecrawlSearchCredits(input.limit ?? 5));
  return {
    text: results.map((result, index) => formatSearchResult(result, index, turn)).join('\n\n'),
    sources: {
      turn,
      organic: results.map(sourceCard),
      topStories: [],
      images: [],
      references: [],
    },
  };
}

/** Parses and normalises a URL the model asked to read; only http and https are accepted. */
export const assertHttpUrl = (value: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error(`Invalid URL: ${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Only http and https URLs can be read: ${value}`);
  }
  return parsed.toString();
};

export interface PageText {
  title?: string;
  url: string;
  markdown: string;
}

/** The text a read returns to the model: title, URL, then the markdown cut to `maxChars`. */
export function formatPage({ title, url, markdown }: PageText, maxChars: number): string {
  const header = [title ? `# ${title}` : null, `URL: ${url}`].filter(Boolean).join('\n');
  if (markdown.length <= maxChars) {
    return `${header}\n\n${markdown}`;
  }
  return `${header}\n\n${markdown.slice(0, maxChars).trimEnd()}\n\n[Truncated: showing the first ${maxChars} of ${markdown.length} characters.]`;
}

export interface FirecrawlPage {
  /** What the model sees: the formatted page, or a "No readable content" line. */
  text: string;
  readable: boolean;
}

/** Scrapes one URL with Firecrawl; `readable` is false when it returned no text. */
export async function fetchFirecrawlPage(
  config: FirecrawlConfig,
  url: string,
  signal?: AbortSignal,
  onCredits?: FirecrawlCreditsReporter,
): Promise<FirecrawlPage> {
  const json = await post<FirecrawlScrapeResponse>(
    config,
    '/v2/scrape',
    {
      url,
      formats: ['markdown'],
      onlyMainContent: true,
      blockAds: true,
      timeout: config.timeoutMs,
      parsers: [{ type: 'pdf', maxPages: config.pdfMaxPages }],
    },
    signal,
  );

  const metadata = json.data?.metadata;
  logCredits('scrape', url, json.creditsUsed ?? metadata?.creditsUsed);
  const markdown = cleanMarkdown(json.data?.markdown ?? '').trim();
  const finalUrl = metadata?.url || metadata?.sourceURL || url;
  if (!markdown) {
    const reason = metadata?.error || `status ${metadata?.statusCode ?? 'unknown'}`;
    return { text: `No readable content at ${finalUrl} (${reason}).`, readable: false };
  }

  const pdfPages = Math.min(metadata?.numPages ?? 0, config.pdfMaxPages);
  await onCredits?.(
    providerCredits(json.creditsUsed ?? metadata?.creditsUsed) ?? firecrawlScrapeCredits(pdfPages),
  );

  const title = Array.isArray(metadata?.title) ? metadata?.title[0] : metadata?.title;
  return { text: formatPage({ title, url: finalUrl, markdown }, config.maxChars), readable: true };
}

/** Scrapes one URL with Firecrawl and returns its main content as cleaned markdown, truncated. */
export async function scrapeFirecrawl(
  config: FirecrawlConfig,
  input: FirecrawlScrapeInput,
  signal?: AbortSignal,
  onCredits?: FirecrawlCreditsReporter,
): Promise<string> {
  const page = await fetchFirecrawlPage(config, assertHttpUrl(input.url), signal, onCredits);
  return page.text;
}
