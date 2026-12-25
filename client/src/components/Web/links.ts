import type { SearchResultData } from 'librechat-data-provider';

type SearchResults = { [key: string]: SearchResultData };

const MARKER = '';

/**
 * A markdown link, optionally wrapped in parentheses: `([label](https://…))`. The URL may hold
 * one level of balanced parentheses, as Wikipedia addresses do.
 */
const LINK_PATTERN = /(\()?\[([^\]\n]*)\]\((https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)(\))?/g;

const normalizeUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${host}${path}${parsed.search}`;
  } catch {
    return url.trim();
  }
};

const normalizeLabel = (label: string): string =>
  label
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');

interface LinkedSource {
  code: string;
  labels: Set<string>;
}

const sourceIndexes = new WeakMap<SearchResults, Map<string, LinkedSource>>();

/** Maps each cited page's normalized URL to its citation code and the labels that name it. */
function indexSources(searchResults: SearchResults): Map<string, LinkedSource> {
  const cached = sourceIndexes.get(searchResults);
  if (cached) {
    return cached;
  }
  const index = new Map<string, LinkedSource>();
  for (const [turn, data] of Object.entries(searchResults)) {
    const groups: Array<[string, Array<{ link?: string; title?: string; attribution?: string }>]> =
      [
        ['search', data.organic ?? []],
        ['news', data.topStories ?? []],
      ];
    for (const [refType, sources] of groups) {
      sources.forEach((source, i) => {
        if (!source.link) {
          return;
        }
        const key = normalizeUrl(source.link);
        if (index.has(key)) {
          return;
        }
        const labels = [source.link, key, key.split('/')[0], source.title, source.attribution]
          .filter((label): label is string => !!label)
          .map(normalizeLabel);
        index.set(key, { code: `${MARKER}turn${turn}${refType}${i}`, labels: new Set(labels) });
      });
    }
  }
  sourceIndexes.set(searchResults, index);
  return index;
}

/** A link reads as a citation when its text only names the source: its site, title, URL or a number. */
const namesSource = (label: string, source: LinkedSource): boolean => {
  const text = normalizeLabel(label);
  return text === '' || /^\d+$/.test(text) || source.labels.has(text);
};

/**
 * Whether the same citation code already sits right before or after the link, in either the
 * Unicode or the literal `` form: some replies write both, `[](https://…)turn200search5`.
 */
const hasCodeBeside = (content: string, offset: number, length: number, code: string): boolean => {
  const anchor = code.slice(MARKER.length);
  const after = content.slice(offset + length).match(/^\s*(?:\\ue202|)(turn\d+[a-z]+\d+)/);
  const before = content.slice(0, offset).match(/(?:\\ue202|)(turn\d+[a-z]+\d+)\s*$/);
  return after?.[1] === anchor || before?.[1] === anchor;
};

/**
 * Models told to cite with codes sometimes write markdown links to the same pages instead. This
 * turns each link that points to a page the message's tools returned, and whose text only names
 * that page, into the page's citation code, so it shows as a source chip. The parentheses around
 * such a link go too. Links in running text, and links to other pages, are left as they are.
 */
export function citeSourceLinks(content: string, searchResults?: SearchResults): string {
  if (!searchResults || !content.includes('](http')) {
    return content;
  }
  const index = indexSources(searchResults);
  if (index.size === 0) {
    return content;
  }
  return content.replace(
    LINK_PATTERN,
    (
      match: string,
      open: string | undefined,
      label: string,
      url: string,
      close: string | undefined,
      offset: number,
    ) => {
      const source = index.get(normalizeUrl(url));
      if (!source || !namesSource(label, source)) {
        return match;
      }
      const code = hasCodeBeside(content, offset, match.length, source.code) ? '' : source.code;
      return open && close ? code : `${open ?? ''}${code}${close ?? ''}`;
    },
  );
}
