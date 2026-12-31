const MARKDOWN_MARKS = /[*_`#>]+/g;
/** A sentence ends at a full stop, question mark, exclamation or Bangla dari, or at a line break. */
const SENTENCE_END = /[.!?।](?=[ \t]|$)|\n/g;
const LIVE_THOUGHT_CHARS = 110;

/** Stands in for an internal detail, so its sentence can be skipped once the markdown is gone. */
const INTERNAL_MARK = '\uE000';
/** How the work is done rather than what is being made: code, paths, tool ids, sandbox, skills. */
const INTERNAL_DETAILS = new RegExp(
  [
    '`[^`\\n]+`',
    '(?<![\\w/])(?:~|\\.{1,2})?/[a-z][\\w./-]*\\w',
    '\\b[a-z0-9]+(?:_[a-z0-9]+)+\\b',
    '\\b[\\w-]+\\.(?:md|py|js|ts|sh|json|ya?ml)\\b',
    '\\b(?:sandbox(?:es)?|skills?|tools?|scripts?|specs?|commands?)\\b',
    '\\b(?:bash|python|openpyxl|soffice|libreoffice|heredoc|stdout|stderr)\\b',
    '\\b(?:system|developer) (?:prompt|message|instructions?)\\b',
    '\\bcode execution\\b|\\b(?:run|runs|running|execute) (?:the |any )?code\\b',
    'স্যান্ডবক্স|স্ক্রিপ্ট|স্কিল|টুল',
  ].join('|'),
  'gi',
);

/** A thought's first line without markdown, used as its label in an activity block. */
export function summarizeThought(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim().length > 0) ?? '';
  return line.replace(MARKDOWN_MARKS, '').replace(/\s+/g, ' ').trim();
}

/**
 * The newest finished sentence of a thought while it streams, without markdown,
 * so a long think shows what the model is weighing now. Sentences about internal
 * details are passed over for the newest one without any. Empty until one can be shown.
 */
export function latestThought(text: string): string {
  const clean = text
    .replace(INTERNAL_DETAILS, INTERNAL_MARK)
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
    if (sentence && !sentence.includes(INTERNAL_MARK)) {
      return sentence.length > LIVE_THOUGHT_CHARS
        ? `${sentence.slice(0, LIVE_THOUGHT_CHARS - 1)}…`
        : sentence;
    }
  }
  return '';
}
