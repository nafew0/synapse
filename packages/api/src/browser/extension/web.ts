import { randomUUID } from 'crypto';
import { logger } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { WebpageReaderToolOptions } from '~/tools/reader/tool';
import type { FirecrawlToolOptions } from '~/tools/firecrawl/tool';
import type { FirecrawlLedger } from '~/tools/firecrawl/ledger';
import type { ServiceMeter } from '~/bdren/meter';
import type { ExtensionRequest } from './auth';
import { FIRECRAWL_SEARCH_TOOL_NAME } from '~/tools/firecrawl/definitions';
import { WEBPAGE_READER_TOOL_NAME } from '~/tools/reader/definitions';
import { isWebpageReaderConfigured } from '~/tools/reader/settings';
import { createWebpageReaderTool } from '~/tools/reader/tool';
import { createFirecrawlTool } from '~/tools/firecrawl/tool';
import { resolveServicePricing } from '~/usage/charges';
import { getFirecrawlConfig } from '~/tools/firecrawl/client';

/** Pages one read asks for, as `webpage_reader` reads at most. */
const MAX_URLS = 5;
const MAX_QUERY = 400;
const MAX_RESULTS = 10;
const TIME_RANGES = new Set(['day', 'week', 'month', 'year']);
const SOURCES = new Set(['web', 'news']);

type Handler = (req: ExtensionRequest, res: Response) => Promise<void>;

export interface ExtensionWebHandlers {
  search: Handler;
  read: Handler;
}

interface SearchBody {
  query?: unknown;
  limit?: unknown;
  time_range?: unknown;
  sources?: unknown;
  include_domains?: unknown;
}

interface ReadBody {
  urls?: unknown;
}

export interface ExtensionWebDeps {
  /** The allowance a user's paid web calls are checked against and charged to; null when nothing is metered. */
  meter: (user: ExtensionRequest['user']) => Promise<ServiceMeter | null>;
  searchTool?: (options: FirecrawlToolOptions) => DynamicStructuredTool;
  readTool?: (options: WebpageReaderToolOptions) => DynamicStructuredTool;
  env?: NodeJS.ProcessEnv;
}

const searchConfigured = (env: NodeJS.ProcessEnv): boolean => {
  try {
    getFirecrawlConfig(env);
    return true;
  } catch {
    return false;
  }
};

const refuse = (res: Response, status: number, code: string, message: string): void => {
  res.status(status).json({ error: { code, message } });
};

const strings = (value: unknown, max: number): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .slice(0, max)
    : [];

/** The search the model asked for, with only the options `search_web` documents. */
function searchArgs(body: SearchBody): Record<string, unknown> | null {
  const query = typeof body.query === 'string' ? body.query.trim() : '';
  if (!query || query.length > MAX_QUERY) {
    return null;
  }
  const limit =
    typeof body.limit === 'number' && Number.isInteger(body.limit)
      ? Math.min(Math.max(body.limit, 1), MAX_RESULTS)
      : undefined;
  const timeRange =
    typeof body.time_range === 'string' && TIME_RANGES.has(body.time_range)
      ? body.time_range
      : undefined;
  const sources = strings(body.sources, 2).filter((source) => SOURCES.has(source));
  const domains = strings(body.include_domains, 10);
  return {
    query,
    ...(limit ? { limit } : {}),
    ...(timeRange ? { time_range: timeRange } : {}),
    ...(sources.length ? { sources } : {}),
    ...(domains.length ? { include_domains: domains } : {}),
  };
}

const textOf = (content: unknown): string => {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((part: { text?: unknown }) => (typeof part?.text === 'string' ? part.text : ''))
    .join('');
};

/**
 * Web search and page reading for the extension's agent, through the same tools chat uses: Firecrawl search, and
 * the self-hosted reader with Firecrawl as its fallback. Each call is charged to the signed-in user's ledger and
 * allowance like a chat's, and is refused when the allowance cannot cover it.
 */
export function createExtensionWebHandlers(deps: ExtensionWebDeps): ExtensionWebHandlers {
  const env = deps.env ?? process.env;
  const searchTool =
    deps.searchTool ?? ((options) => createFirecrawlTool(FIRECRAWL_SEARCH_TOOL_NAME, options));
  const readTool = deps.readTool ?? ((options) => createWebpageReaderTool(options));

  const ledgerFor = async (req: ExtensionRequest): Promise<FirecrawlLedger | null> => {
    const user = req.user?.id;
    if (!user) {
      return null;
    }
    return {
      user,
      tenantId: req.user?.tenantId,
      pricePerCreditUsd: resolveServicePricing(req.config?.servicePricing).firecrawl
        .pricePerCreditUsd,
      meter: await deps.meter(req.user),
    };
  };

  const run = async (
    req: ExtensionRequest,
    res: Response,
    name: string,
    make: (ledger: FirecrawlLedger) => DynamicStructuredTool,
    args: Record<string, unknown>,
  ): Promise<void> => {
    const ledger = await ledgerFor(req);
    if (!ledger) {
      refuse(res, 401, 'signed_out', 'Sign in to Synapse again.');
      return;
    }
    try {
      const message = await make(ledger).invoke({
        id: randomUUID(),
        name,
        type: 'tool_call',
        args,
      });
      res.json({ text: textOf((message as { content?: unknown }).content ?? message) });
    } catch (error) {
      logger.error(
        `[browserExtension] ${name} failed`,
        error instanceof Error ? error.message : '',
      );
      refuse(res, 502, 'web_failed', 'Synapse could not reach the web just now.');
    }
  };

  const search: Handler = async (req, res) => {
    if (!searchConfigured(env)) {
      refuse(res, 503, 'off', 'Web search is not set up on this server.');
      return;
    }
    const args = searchArgs((req.body ?? {}) as SearchBody);
    if (!args) {
      refuse(res, 400, 'bad_query', `Send a search query of 1 to ${MAX_QUERY} characters.`);
      return;
    }
    await run(req, res, FIRECRAWL_SEARCH_TOOL_NAME, (ledger) => searchTool({ ledger }), args);
  };

  const read: Handler = async (req, res) => {
    if (!isWebpageReaderConfigured(env)) {
      refuse(res, 503, 'off', 'Reading web pages is not set up on this server.');
      return;
    }
    const urls = strings(((req.body ?? {}) as ReadBody).urls, MAX_URLS).filter((url) =>
      /^https?:\/\//i.test(url.trim()),
    );
    if (urls.length === 0) {
      refuse(res, 400, 'bad_urls', `Send 1 to ${MAX_URLS} full http(s) addresses.`);
      return;
    }
    await run(req, res, WEBPAGE_READER_TOOL_NAME, (ledger) => readTool({ ledger }), { urls });
  };

  return { search, read };
}
