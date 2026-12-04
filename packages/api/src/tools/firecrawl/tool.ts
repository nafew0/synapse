import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { FirecrawlConfig, FirecrawlSearchInput } from './client';
import type { FirecrawlBudgetScope } from './budget';
import type { FirecrawlLedger } from './ledger';
import { firecrawlToolkit, isFirecrawlTool } from './definitions';
import { getFirecrawlConfig, searchFirecrawl } from './client';
import { refusalFor, reporterFor } from './ledger';
import { reserveFirecrawlCall } from './budget';

export type { FirecrawlLedger } from './ledger';

interface ToolRunConfig {
  signal?: AbortSignal;
  toolCall?: { id?: string };
}

export interface FirecrawlToolOptions {
  config?: FirecrawlConfig;
  /** Calls made under the same scope share one budget; see `resolveFirecrawlBudgetScope`. */
  budgetScope?: FirecrawlBudgetScope;
  /** When set, each call that returns a document writes a ledger row. */
  ledger?: FirecrawlLedger;
}

/** Creates the web search tool; the API key, limits and budget come from the environment. */
export function createFirecrawlTool(
  toolName: string,
  { config = getFirecrawlConfig(), budgetScope = {}, ledger }: FirecrawlToolOptions = {},
): DynamicStructuredTool {
  if (!isFirecrawlTool(toolName)) {
    throw new Error(`Unknown Firecrawl tool: ${toolName}`);
  }
  return tool(
    async (input: FirecrawlSearchInput, runConfig?: ToolRunConfig) =>
      reserveFirecrawlCall(budgetScope, 'search', config) ??
      (await refusalFor(ledger, 'search', input.limit ?? 5)) ??
      searchFirecrawl(
        config,
        input,
        runConfig?.signal,
        reporterFor(ledger, 'search', runConfig?.toolCall?.id),
      ),
    firecrawlToolkit.search_web,
  ) as DynamicStructuredTool;
}
