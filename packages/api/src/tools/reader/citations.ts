import type { ProcessedOrganic, SearchResultData } from 'librechat-data-provider';
import { citationCode, domainOf, snippetOf } from '../citations';
import { PAGE_SEPARATOR } from './batch';

/** Titles in the source list are cut here, so the list stays small with many pages. */
const LIST_TITLE_CHARS = 100;
/** A readable page block starts with its header: an optional `# title` line, then `URL:`. */
const BLOCK_HEADER = /^(?:# (.+)\n)?URL: (\S+)/;

export interface CitedPages {
  /**
   * The tool result, opening with a list of every readable page and its citation code, then a
   * `Cite as:` code under each page's URL. The list comes first because a result over the agent's
   * tool-result limit loses its middle: the codes of later pages must survive that cut.
   */
  text: string;
  /** The pages, in citation order, as the chat's source cards read them. */
  sources: SearchResultData;
}

const cutTitle = (title: string): string =>
  title.length <= LIST_TITLE_CHARS ? title : `${title.slice(0, LIST_TITLE_CHARS).trimEnd()}…`;

const sourceList = (organic: ProcessedOrganic[], turn: number): string =>
  [
    'Pages read, each with the code to cite it by:',
    ...organic.map(
      ({ title, link }, index) =>
        `${index + 1}. ${cutTitle(title ?? link)}\n   ${link}\n   Cite as: ${citationCode(turn, index)}`,
    ),
  ].join('\n');

/**
 * Gives each readable page of one reader result a citation code and a source card. Pages that
 * could not be read, notes and image lists get neither. Returns `null` when no page was read.
 */
export function citePages(text: string, turn: number): CitedPages | null {
  const organic: ProcessedOrganic[] = [];
  const blocks = text.split(PAGE_SEPARATOR).map((block) => {
    const header = block.match(BLOCK_HEADER);
    if (!header) {
      return block;
    }
    const [matched, title, link] = header;
    const index = organic.length;
    organic.push({
      position: index + 1,
      link,
      title: title?.trim() || domainOf(link),
      snippet: snippetOf(block.slice(matched.length)),
      attribution: domainOf(link),
    });
    return `${matched}\nCite as: ${citationCode(turn, index)}${block.slice(matched.length)}`;
  });
  if (organic.length === 0) {
    return null;
  }
  return {
    text: [sourceList(organic, turn), ...blocks].join(PAGE_SEPARATOR),
    sources: { turn, organic, topStories: [], images: [], references: [] },
  };
}
