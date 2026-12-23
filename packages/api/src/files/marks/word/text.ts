import { normalizeMarkText, FileMarkRejection } from 'librechat-data-provider';
import type { MarkPlace } from 'librechat-data-provider';
import type { Tick, XmlNode } from '../scope/xml';
import { eachBodyNode, openWord, readable } from './open';
import { eachNearest, rawText } from './walk';
import { ScopeSkip } from '../scope/types';

export type TextPlaceOf = Pick<
  Extract<MarkPlace, { kind: 'text' }>,
  'quote' | 'paragraph' | 'occurrence'
>;

const PARAGRAPH: ReadonlySet<string> = new Set(['p']);
const READ_TIMEOUT_MS = 6_000;

/** Every body paragraph's text as marks compare it; paragraph N is at index N - 1. */
export function readTexts(xml: string, tick: Tick): string[] {
  const texts: string[] = [];
  const visit = (node: XmlNode): void => {
    tick();
    if (node.name === 'p') {
      texts.push(normalizeMarkText(rawText(node)));
      return;
    }
    if (node.name !== 'sectPr') {
      eachNearest(node, PARAGRAPH, visit);
    }
  };
  eachBodyNode(xml, visit, tick);
  return texts;
}

export type ParagraphTexts =
  | { ok: true; texts: string[] }
  | { ok: false; reason: 'too_large' | 'unreadable' | 'timeout' };

/** The body paragraphs of a `.docx`, or why they could not be read; never throws. */
export async function readParagraphs(
  bytes: Buffer,
  timeoutMs: number = READ_TIMEOUT_MS,
): Promise<ParagraphTexts> {
  const deadline = Date.now() + timeoutMs;
  const tick: Tick = () => {
    if (Date.now() > deadline) {
      throw new ScopeSkip('timeout');
    }
  };
  try {
    const { xml } = await openWord(bytes, tick);
    return { ok: true, texts: await readable(async () => readTexts(xml, tick)) };
  } catch (error) {
    const reason = error instanceof ScopeSkip ? error.reason : 'unreadable';
    const known = reason === 'too_large' || reason === 'timeout';
    return { ok: false, reason: known ? reason : 'unreadable' };
  }
}

export type FoundParagraph =
  | { number: number }
  | { reason: FileMarkRejection.TEXT_NOT_FOUND | FileMarkRejection.TEXT_AMBIGUOUS };

const NOT_FOUND: FoundParagraph = { reason: FileMarkRejection.TEXT_NOT_FOUND };

/**
 * Finds a marked paragraph by its text, never by its position in the preview, which draws a
 * document differently from how the file is built. The whole text is tried first, then a part of a
 * paragraph: the preview splits one at a page break, and sends only a window of a long one.
 */
export function findParagraph(texts: string[], place: TextPlaceOf): FoundParagraph {
  const paragraph = normalizeMarkText(place.paragraph);
  const quote = normalizeMarkText(place.quote);
  if (!paragraph || !quote) {
    return NOT_FOUND;
  }
  const equal: number[] = [];
  const holding: number[] = [];
  texts.forEach((text, index) => {
    if (text === paragraph) {
      equal.push(index);
    } else if (text.includes(paragraph)) {
      holding.push(index);
    }
  });
  if (equal.length === 0 && holding.length > 1) {
    return { reason: FileMarkRejection.TEXT_AMBIGUOUS };
  }
  const index = equal.length > 0 ? equal[place.occurrence - 1] : holding[0];
  return index != null && texts[index].includes(quote) ? { number: index + 1 } : NOT_FOUND;
}

const SHORT = 40;

/** Cuts text to about `limit` characters, at a word where it can, never inside a letter. */
export function shorten(text: string, limit: number = SHORT): string {
  const letters = text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
  if (letters.length <= limit) {
    return text;
  }
  const cut = letters.slice(0, limit).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > cut.length / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

export const quoteLabel = (text: string): string => `“${shorten(normalizeMarkText(text))}”`;
