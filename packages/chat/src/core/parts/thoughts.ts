const MARKDOWN_MARKS = /[*_`#>]+/g;
/** A sentence ends at a full stop, question mark, exclamation or Bangla dari, or at a line break. */
const SENTENCE_END = /[.!?।](?=[ \t]|$)|\n/g;
const LIVE_THOUGHT_CHARS = 110;

/** A thought's first line without markdown, used as its label in an activity block. */
export function summarizeThought(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim().length > 0) ?? '';
  return line.replace(MARKDOWN_MARKS, '').replace(/\s+/g, ' ').trim();
}

/**
 * The newest finished sentence of a thought while it streams, without markdown, so a long think
 * shows what the model is weighing now. Empty until one sentence ends.
 */
export function latestThought(text: string): string {
  const clean = text
    .split('\n')
    .map((line) =>
      line
        .replace(MARKDOWN_MARKS, '')
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
    .join('\n');
  const ends = Array.from(clean.matchAll(SENTENCE_END), (match) => (match.index ?? 0) + 1);
  for (let i = ends.length - 1; i >= 0; i--) {
    const start = i > 0 ? ends[i - 1] : 0;
    const sentence = clean.slice(start, ends[i]).trim();
    if (sentence) {
      return sentence.length > LIVE_THOUGHT_CHARS
        ? `${sentence.slice(0, LIVE_THOUGHT_CHARS - 1)}…`
        : sentence;
    }
  }
  return '';
}
