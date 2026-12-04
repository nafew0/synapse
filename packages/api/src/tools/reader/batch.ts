import { logger } from '@librechat/data-schemas';
import type { ReadWebPageDeps, PageRead } from './page';
import { assertHttpUrl } from '~/tools/firecrawl/client';
import { MAX_URLS_PER_CALL } from './definitions';
import { normalizeUrl, readPage } from './page';

/** Separates the pages of one result, in the order they were asked for. */
export const PAGE_SEPARATOR = '\n\n---\n\n';

export interface ReadWebPagesOptions {
  /** What every page of the call shares; per-page charging comes from `chargeFor`. */
  deps: ReadWebPageDeps;
  /** Pages of this call read at once. */
  parallel: number;
  /** Reserves one page against the turn's limit: the refusal message, or `null` to go ahead. */
  reserve: () => string | null;
  /** Ledger and allowance hooks for the page at `index` in the call. */
  chargeFor?: (index: number) => Pick<ReadWebPageDeps, 'onCredits' | 'refusal'>;
}

interface PlannedPage {
  url: string;
  index: number;
}

const keyOf = (url: string): string => {
  try {
    return normalizeUrl(new URL(url.trim()));
  } catch {
    return url.trim();
  }
};

/** The asked-for URLs without blanks or repeats, first occurrence kept. */
function uniqueUrls(urls: string[]): string[] {
  const seen = new Map<string, string>();
  for (const url of urls) {
    const trimmed = url.trim();
    const key = keyOf(trimmed);
    if (trimmed && !seen.has(key)) {
      seen.set(key, trimmed);
    }
  }
  return [...seen.values()];
}

const isValidUrl = (url: string): boolean => {
  try {
    assertHttpUrl(url);
    return true;
  } catch {
    return false;
  }
};

/** Runs `task` over `items` with at most `limit` running at once; results keep the items' order. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const position = next++;
      results[position] = await task(items[position]);
    }
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

const failedRead = (url: string): PageRead => ({
  text: `The page at ${url} can't be read.`,
  source: 'none',
  outcome: 'failed',
});

function skippedNote(skipped: string[], refusal: string | null, overflow: number): string {
  const lines = [
    refusal,
    overflow > 0 ? `Only ${MAX_URLS_PER_CALL} pages are read per call.` : null,
    `Not read: ${skipped.join(', ')}`,
  ];
  return lines.filter(Boolean).join('\n');
}

function logBatch(reads: PageRead[], skipped: number, startedAt: number, now: () => number): void {
  const count = (outcome: PageRead['outcome']) => reads.filter((r) => r.outcome === outcome).length;
  const ok = count('ok');
  const fallback = count('fallback');
  const other = reads.length - ok - fallback;
  logger.info(
    `[WebReader] batch pages=${reads.length} ok=${ok} fallback=${fallback} other=${other} skipped=${skipped} ms=${now() - startedAt}`,
  );
}

/**
 * Reads up to `MAX_URLS_PER_CALL` pages for one tool call. Each page is read on its own: one that
 * fails, is refused or falls back leaves the others intact. Repeats are read once, each page is
 * reserved against the turn's limit in order, and at most `parallel` are read at the same time.
 * Returns one block per page in the order asked, then a note naming any page not read.
 */
export async function readWebPages(
  options: ReadWebPagesOptions,
  urls: string[],
  signal?: AbortSignal,
): Promise<string> {
  const now = options.deps.now ?? Date.now;
  const startedAt = now();
  const requested = uniqueUrls(urls);
  if (requested.length === 0) {
    return 'No page to read: pass the full http(s) URLs of the pages in urls.';
  }

  const asked = requested.slice(0, MAX_URLS_PER_CALL);
  const overflow = requested.length - asked.length;
  const skipped: string[] = [];
  const planned: PlannedPage[] = [];
  const blocks = new Map<number, string>();
  let refusal: string | null = null;

  for (const [index, url] of asked.entries()) {
    if (!isValidUrl(url)) {
      blocks.set(index, `${url} is not a full http(s) URL, so it was not read.`);
      continue;
    }
    refusal = refusal ?? options.reserve();
    if (refusal) {
      skipped.push(url);
      continue;
    }
    planned.push({ url, index });
  }
  skipped.push(...requested.slice(MAX_URLS_PER_CALL));

  const reads = await mapLimit(planned, options.parallel, async ({ url, index }) => {
    const deps = { ...options.deps, ...options.chargeFor?.(index) };
    const read = await readPage(deps, { url }, signal).catch((error: Error) => {
      if (signal?.aborted) {
        throw error;
      }
      return failedRead(url);
    });
    blocks.set(index, read.text);
    return read;
  });

  logBatch(reads, skipped.length, startedAt, now);
  const ordered = asked.flatMap((_, index) => blocks.get(index) ?? []);
  if (skipped.length > 0) {
    ordered.push(skippedNote(skipped, refusal, overflow));
  }
  return ordered.join(PAGE_SEPARATOR);
}
