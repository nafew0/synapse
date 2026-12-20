/**
 * Draft blocks: text the user will send or paste elsewhere (a letter, an email, a notice),
 * written by the model as a `:::draft{kind="letter" title="…"}` container directive.
 * Client and server both locate drafts with this parser, so the index a card sends when it
 * saves an edit is the index the server resolves.
 */

export const DRAFT_DIRECTIVE = 'draft';

export const DRAFT_KINDS = ['letter', 'email', 'application', 'notice', 'post', 'other'] as const;

export type DraftKind = (typeof DRAFT_KINDS)[number];

export type DraftAttributes = {
  kind: DraftKind;
  title?: string;
  subject?: string;
  edited: boolean;
};

export type DraftBlock = {
  /** Offset of the opening `:::draft` line. */
  start: number;
  /** Offset just past the opening line, before its newline. */
  openEnd: number;
  bodyStart: number;
  /** Offset where the body ends, before the newline that precedes the closing line. */
  bodyEnd: number;
  /** Offset of the closing `:::` line, or the text's length while it is still streaming. */
  closeStart: number;
  /** Offset just past the closing marker. */
  end: number;
  closed: boolean;
  attributes: DraftAttributes;
};

export type MessageDraft = DraftBlock &
  ({ source: 'content'; partIndex: number; text: string } | { source: 'text'; text: string });

export type DraftBodyError = 'empty' | 'marker';

type DraftSourcePart = { type?: string; text?: unknown } | null | undefined;

export type DraftSourceMessage = {
  content?: ReadonlyArray<DraftSourcePart> | null;
  text?: string | null;
};

const OPEN_LINE = /^ {0,3}:::draft(?:\[[^\]\n]*\])?(?:\{([^}\n]*)\})?[ \t]*$/;
const OTHER_OPEN_LINE = /^ {0,3}:{3,}[A-Za-z]/;
const CLOSE_LINE = /^ {0,3}:{3,}[ \t]*$/;
const MARKER_LINE = /^ {0,3}:{3,}/m;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATTRIBUTE = /([A-Za-z][\w-]*)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`}]+)))?/;
const KIND_SET = new Set<string>(DRAFT_KINDS);

type Fence = { marker: string; length: number };

const lineEndAt = (text: string, start: number): number => {
  const index = text.indexOf('\n', start);
  return index === -1 ? text.length : index;
};

/** Attribute tokens in order. An exec loop, since this package's build target cannot spread a
 *  `matchAll` iterator. */
const attributeMatches = (raw: string): RegExpExecArray[] => {
  const pattern = new RegExp(ATTRIBUTE.source, 'g');
  const matches: RegExpExecArray[] = [];
  let match = pattern.exec(raw);
  while (match) {
    matches.push(match);
    match = pattern.exec(raw);
  }
  return matches;
};

const openingFence = (line: string): Fence | null => {
  const match = line.match(CODE_FENCE);
  return match ? { marker: match[1][0], length: match[1].length } : null;
};

const closesFence = (line: string, fence: Fence): boolean =>
  new RegExp(`^ {0,3}\\${fence.marker}{${fence.length},}[ \\t]*$`).test(line);

export const parseDraftAttributes = (raw: string | undefined): DraftAttributes => {
  const values = new Map(
    attributeMatches(raw ?? '').map((match) => [match[1], match[2] ?? match[3] ?? match[4] ?? '']),
  );
  const kind = values.get('kind') ?? '';
  const edited = values.get('edited');
  return {
    kind: KIND_SET.has(kind) ? (kind as DraftKind) : 'other',
    title: values.get('title') || undefined,
    subject: values.get('subject') || undefined,
    edited: edited === '' || edited === 'true',
  };
};

/** Finds the line that closes a draft opened on the line ending at `openEnd`, skipping code
 *  fences and nested containers the way the Markdown renderer does. */
const findClose = (text: string, openEnd: number): number => {
  let index = openEnd + 1;
  let fence: Fence | null = null;
  let depth = 0;
  while (index < text.length) {
    const lineEnd = lineEndAt(text, index);
    const line = text.slice(index, lineEnd);
    if (fence) {
      fence = closesFence(line, fence) ? null : fence;
    } else if (CLOSE_LINE.test(line)) {
      if (depth === 0) {
        return index;
      }
      depth -= 1;
    } else if (OTHER_OPEN_LINE.test(line)) {
      depth += 1;
    } else {
      fence = openingFence(line);
    }
    index = lineEnd + 1;
  }
  return -1;
};

const toBlock = (text: string, start: number, openEnd: number, rawAttributes?: string) => {
  const bodyStart = Math.min(openEnd + 1, text.length);
  const closeIndex = findClose(text, openEnd);
  const closed = closeIndex !== -1;
  const closeStart = closed ? closeIndex : text.length;
  const bodyEnd =
    closed && closeStart > bodyStart && text[closeStart - 1] === '\n' ? closeStart - 1 : closeStart;
  const end = closed ? lineEndAt(text, closeStart) : text.length;
  return {
    start,
    openEnd,
    bodyStart,
    bodyEnd: Math.max(bodyEnd, bodyStart),
    closeStart,
    end,
    closed,
    attributes: parseDraftAttributes(rawAttributes),
  };
};

/** Every draft block in one Markdown text, in order. Drafts inside code fences are not drafts. */
export const findDrafts = (text: string): DraftBlock[] => {
  const drafts: DraftBlock[] = [];
  let index = 0;
  let fence: Fence | null = null;
  while (index < text.length) {
    const lineEnd = lineEndAt(text, index);
    const line = text.slice(index, lineEnd);
    if (fence) {
      fence = closesFence(line, fence) ? null : fence;
      index = lineEnd + 1;
      continue;
    }
    const open = line.match(OPEN_LINE);
    if (!open) {
      fence = openingFence(line);
      index = lineEnd + 1;
      continue;
    }
    const block = toBlock(text, index, lineEnd, open[1]);
    drafts.push(block);
    index = block.end + 1;
  }
  return drafts;
};

const partText = (part: DraftSourcePart): string | null =>
  part?.type === 'text' && typeof part.text === 'string' ? part.text : null;

/**
 * Every draft in a message, numbered across its parts. A message with a content array is
 * read from its text parts only, as it is rendered; otherwise from `text`.
 */
export const findMessageDrafts = (message: DraftSourceMessage): MessageDraft[] => {
  if (message.content?.length) {
    return message.content.flatMap((part, partIndex) => {
      const text = partText(part);
      return text == null
        ? []
        : findDrafts(text).map((block) => ({
            ...block,
            source: 'content' as const,
            partIndex,
            text,
          }));
    });
  }
  const text = message.text ?? '';
  return findDrafts(text).map((block) => ({ ...block, source: 'text' as const, text }));
};

export const getDraftBody = (text: string, block: DraftBlock): string =>
  text.slice(block.bodyStart, block.bodyEnd);

/** Why a body cannot be saved into a draft: blank, or a line that would open or close a
 *  directive and so end the draft early. */
export const getDraftBodyError = (body: string): DraftBodyError | null => {
  if (body.trim() === '') {
    return 'empty';
  }
  return MARKER_LINE.test(body) ? 'marker' : null;
};

/** The opening line with `key="value"` set, keeping every other attribute as written. The value
 *  is written in double quotes, so it must not contain one. */
export const setDraftAttribute = (openLine: string, key: string, value: string): string => {
  const pair = `${key}="${value}"`;
  const open = openLine.lastIndexOf('{');
  const close = openLine.lastIndexOf('}');
  if (open === -1 || close < open) {
    return `${openLine.trimEnd()}{${pair}}`;
  }
  const inner = openLine.slice(open + 1, close);
  const existing = attributeMatches(inner).find((match) => match[1] === key);
  const updated =
    existing?.index != null
      ? `${inner.slice(0, existing.index)}${pair}${inner.slice(existing.index + existing[0].length)}`
      : `${inner.trimEnd()}${inner.trim() === '' ? '' : ' '}${pair}`;
  return `${openLine.slice(0, open + 1)}${updated}${openLine.slice(close)}`;
};

/** The opening line with `edited="true"` set. */
export const markDraftEdited = (openLine: string): string =>
  setDraftAttribute(openLine, 'edited', 'true');

/**
 * Replaces a closed draft's body and marks it edited. Returns null when the draft is still
 * open, or when its stored body no longer matches `original` (the message changed under the
 * editor), so a stale edit never overwrites newer text.
 */
export const replaceDraftBody = (
  text: string,
  block: DraftBlock,
  original: string,
  updated: string,
): string | null => {
  if (!block.closed || getDraftBody(text, block) !== original.replace(/\n+$/, '')) {
    return null;
  }
  const openLine = markDraftEdited(text.slice(block.start, block.openEnd));
  const body = updated.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return `${text.slice(0, block.start)}${openLine}\n${body}\n${text.slice(block.closeStart)}`;
};
