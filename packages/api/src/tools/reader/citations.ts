import type { ProcessedOrganic, SearchResultData } from 'librechat-data-provider';
import { PAGE_SEPARATOR } from './batch';

/**
 * Reader calls number their turns from here, so their citations never share a turn with the
 * built-in web search, whose turns start at 0 in the same message.
 */
export const READER_FIRST_TURN = 100;

const SNIPPET_CHARS = 220;
/** A paragraph this long, on one line and with a sentence end, is prose rather than a menu or infobox. */
const PROSE_MIN_CHARS = 80;
/** A readable page block starts with its header: an optional `# title` line, then `URL:`. */
const BLOCK_HEADER = /^(?:# (.+)\n)?URL: (\S+)/;

export interface CitedPages {
  /** The tool result with a `Cite as:` code under each readable page's URL. */
  text: string;
  /** The pages, in citation order, as the chat's source cards read them. */
  sources: SearchResultData;
}

/** The marker the chat turns into a source chip; written as the literal escape the model copies. */
export const citationCode = (turn: number, index: number): string =>
  `\\ue202turn${turn}search${index}`;

const plainText = (markdown: string): string =>
  markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[\d+\]\]\([^)]*\)/g, '')
    .replace(/\)\[/g, ') [')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/^[#>*\-\s]+/gm, '')
    .replace(/[*_`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const isProse = (paragraph: string): boolean => {
  const line = paragraph.trim();
  return (
    !line.includes('\n') &&
    !line.includes('|') &&
    /[.!?]/.test(line) &&
    plainText(line).length >= PROSE_MIN_CHARS
  );
};

/**
 * The page's first paragraph of prose, cut at a word, for the source card. Menus, infoboxes and
 * captions come before the text on many pages, so they are skipped when a prose paragraph exists.
 */
export function snippetOf(body: string): string {
  const lead = body.split(/\n\s*\n/).find(isProse);
  const text = plainText(lead ?? body);
  if (text.length <= SNIPPET_CHARS) {
    return text;
  }
  const cut = text.slice(0, SNIPPET_CHARS);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > SNIPPET_CHARS / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

const domainOf = (link: string): string => {
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return link;
  }
};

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
    text: blocks.join(PAGE_SEPARATOR),
    sources: { turn, organic, topStories: [], images: [], references: [] },
  };
}
