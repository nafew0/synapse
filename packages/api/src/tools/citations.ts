/**
 * Each tool that cites numbers its turns from its own start, so two tools' citations never share a
 * turn with each other or with the built-in web search, whose turns start at 0 in the same message.
 */
export const READER_FIRST_TURN = 100;
export const SEARCH_FIRST_TURN = 200;
const SNIPPET_CHARS = 220;
/** A paragraph this long, on one line and with a sentence end, is prose rather than a menu or infobox. */
const PROSE_MIN_CHARS = 80;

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

export const domainOf = (link: string): string => {
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return link;
  }
};
