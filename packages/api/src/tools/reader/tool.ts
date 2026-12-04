import { randomUUID } from 'crypto';
import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { FirecrawlBudgetScope } from '~/tools/firecrawl/budget';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { FirecrawlLedger } from '~/tools/firecrawl/ledger';
import type { WebpageReaderSettings } from './settings';
import type { WebReaderConfig } from './reader';
import type { WebReaderStore } from './store';
import { getWebpageReaderSettings, hasFirecrawlFallback } from './settings';
import { WEBPAGE_READER_TOOL_NAME, webpageReaderDefinitionFor } from './definitions';
import { refusalFor, reporterFor } from '~/tools/firecrawl/ledger';
import { getFirecrawlConfig } from '~/tools/firecrawl/client';
import { reserveCall } from '~/tools/firecrawl/budget';
import { getWebReaderConfig } from './reader';
import { getWebReaderStore } from './store';
import { readWebPages } from './batch';

interface ToolRunConfig {
  signal?: AbortSignal;
  toolCall?: { id?: string };
}

/** `urls` is the documented field; `url` is the single-page shape of the tool's former version. */
export interface WebpageReaderInput {
  urls?: string[];
  url?: string;
}

export interface WebpageReaderToolOptions {
  /** `webpage_reader`, or its legacy alias for agents stored before the rename. */
  name?: string;
  /** The self-hosted reader; `null` sends every page to the fallback. */
  reader?: WebReaderConfig | null;
  store?: WebReaderStore;
  /** The fallback for pages the reader can't read; `null` when there is none. */
  firecrawl?: FirecrawlConfig | null;
  settings?: WebpageReaderSettings;
  /** Reads made under the same scope share the turn's limit; see `resolveFirecrawlBudgetScope`. */
  budgetScope?: FirecrawlBudgetScope;
  /** When set, each page that falls back writes a ledger row and draws from the allowance. */
  ledger?: FirecrawlLedger;
}

const urlsOf = ({ urls, url }: WebpageReaderInput): string[] => [
  ...(Array.isArray(urls) ? urls : []),
  ...(typeof url === 'string' ? [url] : []),
];

const defaultFirecrawl = (): FirecrawlConfig | null =>
  hasFirecrawlFallback() ? getFirecrawlConfig() : null;

/** Creates the page-reading tool; the reader, fallback and limits come from the environment. */
export function createWebpageReaderTool({
  name = WEBPAGE_READER_TOOL_NAME,
  reader = getWebReaderConfig(),
  store = getWebReaderStore(),
  firecrawl = defaultFirecrawl(),
  settings = getWebpageReaderSettings(),
  budgetScope = {},
  ledger,
}: WebpageReaderToolOptions = {}): DynamicStructuredTool {
  const fallback = settings.fallback ? firecrawl : null;
  return tool(async (input: WebpageReaderInput, runConfig?: ToolRunConfig) => {
    const callId = runConfig?.toolCall?.id ?? randomUUID();
    return readWebPages(
      {
        deps: { firecrawl: fallback, reader, store, maxChars: settings.maxChars },
        parallel: settings.parallel,
        reserve: () => reserveCall(budgetScope, 'scrape', settings.maxReads),
        chargeFor: (index) => ({
          onCredits: reporterFor(ledger, 'scrape', `${callId}:${index}`),
          refusal: () => refusalFor(ledger, 'scrape'),
        }),
      },
      urlsOf(input),
      runConfig?.signal,
    );
  }, webpageReaderDefinitionFor(name)) as DynamicStructuredTool;
}
