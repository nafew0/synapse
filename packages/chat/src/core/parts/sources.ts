import { parseJsonField } from './parseJsonField';

/** A page a web tool returned or asked for. */
export interface SourceLink {
  link: string;
  title?: string;
}

const SEARCH_RESULT = /^\d+\. (.+)\nURL: (\S+)/gm;
const PAGE_TITLE = /^# (.+)$/m;
const PAGE_URL = /^URL: (\S+)/m;
const UNREADABLE_PAGE = /^No readable content at (\S+) \(/;
/** Separates the pages of one multi-page read, as the server joins them. */
const PAGE_SEPARATOR = '\n\n---\n\n';
/** A page block's own header: an optional `# title` line, then `URL:`, at the very start of the block. */
const BLOCK_HEADER = /^(?:# (.+)\n)?URL: (\S+)/;
const BLOCK_UNREADABLE =
  /^(?:The page at|No readable content at) (\S+?)(?: can't| does not| \(|\.?$)/;

/** Sources listed in a web search's output (numbered title, then `URL:` line). */
export function parseSearchSources(output: string): SourceLink[] {
  const sources = new Map<string, SourceLink>();
  for (const [, title, link] of output.matchAll(SEARCH_RESULT)) {
    if (!sources.has(link)) {
      sources.set(link, { link, title: title.trim() });
    }
  }
  return Array.from(sources.values());
}

/** The page a read returned (`# title` and `URL:` header), falling back to the requested URL. */
export function parsePageSource(
  output: string,
  args?: string | Record<string, unknown>,
): SourceLink | null {
  const link =
    output.match(PAGE_URL)?.[1] ??
    output.match(UNREADABLE_PAGE)?.[1] ??
    parseRequestedUrls(args)[0];
  if (!link) {
    return null;
  }
  const title = output.match(PAGE_TITLE)?.[1]?.trim();
  return title ? { link, title } : { link };
}

/** The URLs a page read asked for: `urls`, or the single `url` of the tool's former shape. */
export function parseRequestedUrls(args?: string | Record<string, unknown>): string[] {
  let parsed: unknown = args;
  if (typeof args === 'string') {
    try {
      parsed = JSON.parse(args);
    } catch {
      parsed = null;
    }
  }
  const urls =
    parsed && typeof parsed === 'object' ? (parsed as { urls?: unknown }).urls : undefined;
  if (Array.isArray(urls)) {
    return urls.filter((url): url is string => typeof url === 'string' && url.length > 0);
  }
  const single = parseJsonField(args, 'url');
  return single ? [single] : [];
}

/** The image addresses a read asked to download (`images`). */
export function parseRequestedImages(args?: string | Record<string, unknown>): string[] {
  let parsed: unknown = args;
  if (typeof args === 'string') {
    try {
      parsed = JSON.parse(args);
    } catch {
      parsed = null;
    }
  }
  const images =
    parsed && typeof parsed === 'object' ? (parsed as { images?: unknown }).images : undefined;
  return Array.isArray(images)
    ? images.filter((image): image is string => typeof image === 'string' && image.length > 0)
    : [];
}

/**
 * The pages a read returned, one per block in the order asked. Only a block's own header counts,
 * so a `URL:` line inside page text is never taken for a page. Before there is output, falls back
 * to the asked-for URLs.
 */
export function parsePageSources(
  output: string,
  args?: string | Record<string, unknown>,
): SourceLink[] {
  const sources = new Map<string, SourceLink>();
  for (const block of output.split(PAGE_SEPARATOR)) {
    const header = block.match(BLOCK_HEADER);
    const link = header?.[2] ?? block.match(BLOCK_UNREADABLE)?.[1];
    if (!link || sources.has(link)) {
      continue;
    }
    const title = header?.[1]?.trim();
    sources.set(link, title ? { link, title } : { link });
  }
  if (sources.size > 0 || output.trim().length > 0) {
    return Array.from(sources.values());
  }
  return parseRequestedUrls(args).map((link) => ({ link }));
}
