import { Tools } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { SearchResultData } from 'librechat-data-provider';
import type { FirecrawlConfig, FirecrawlSearchInput } from './client';
import type { FirecrawlBudgetScope } from './budget';
import type { FirecrawlLedger } from './ledger';
import { firecrawlToolkit, isFirecrawlTool } from './definitions';
import { getFirecrawlConfig, searchFirecrawl } from './client';
import { refusalFor, reporterFor } from './ledger';
import { reserveFirecrawlCall } from './budget';
import { SEARCH_FIRST_TURN } from '../citations';

export type { FirecrawlLedger } from './ledger';

/** The chat turns `web_search` into source cards for the result's citation codes. */
type SearchArtifact = { [Tools.web_search]: SearchResultData };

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
  let nextTurn = SEARCH_FIRST_TURN;
  return tool(
    async (
      input: FirecrawlSearchInput,
      runConfig?: ToolRunConfig,
    ): Promise<[string, SearchArtifact | undefined]> => {
      const refusal =
        reserveFirecrawlCall(budgetScope, 'search', config) ??
        (await refusalFor(ledger, 'search', input.limit ?? 5));
      if (refusal) {
        return [refusal, undefined];
      }
      const { text, sources } = await searchFirecrawl(
        config,
        input,
        runConfig?.signal,
        reporterFor(ledger, 'search', runConfig?.toolCall?.id),
        nextTurn,
      );
      if (!sources) {
        return [text, undefined];
      }
      nextTurn++;
      return [text, { [Tools.web_search]: sources }];
    },
    { ...firecrawlToolkit.search_web, responseFormat: 'content_and_artifact' },
  ) as DynamicStructuredTool;
}
