import type { FileVersionChange, FileVersionMark } from 'librechat-data-provider';
import type { WordDifference, WordDifferences } from './compare';
import type { ScopeResult } from '../scope/types';
import type { Paragraph } from './read';
import { MARK_LIMITS } from 'librechat-data-provider';
import { settleChanges } from '../scope/result';
import { ScopeSkip } from '../scope/types';
import { findParagraph } from './text';

/** The start of a paragraph's text, short enough to be a mark. */
export const textWindow = (text: string): string => text.slice(0, MARK_LIMITS.text).trim();

function locatorOf({ text, occurrence }: Paragraph): FileVersionChange['locator'] {
  const paragraph = textWindow(text);
  return { kind: 'text', quote: paragraph, paragraph, occurrence };
}

/** The marks on each paragraph of the old document, by its number. */
function markedParagraphs(marks: FileVersionMark[], texts: string[]): Map<number, number[]> {
  const marked = new Map<number, number[]>();
  marks.forEach((mark, index) => {
    const found = mark.kind === 'text' ? findParagraph(texts, mark) : null;
    if (!found || !('number' in found)) {
      throw new ScopeSkip('failed', 'A marked paragraph is not in the file from before the run');
    }
    marked.set(found.number, [...(marked.get(found.number) ?? []), index]);
  });
  return marked;
}

/** Matches the differences between two documents to the marks and caps the list. */
export function placeWordDifferences(
  { differences, truncated, texts }: WordDifferences,
  marks: FileVersionMark[],
  limit: number,
): ScopeResult {
  const marked = markedParagraphs(marks, texts);
  const touched = new Set<number>();

  /** The mark a difference falls inside; every mark on its paragraphs counts as acted on. */
  const findMark = ({ on = [], whole }: WordDifference): number | undefined => {
    const group = on.find((numbers) => numbers.some((number) => marked.has(number))) ?? [];
    const held = group.flatMap((number) => marked.get(number) ?? []);
    held.forEach((index) => touched.add(index));
    const isInside = !whole || group.every((number) => marked.has(number));
    return held.length > 0 && isInside ? Math.min(...held) : undefined;
  };

  const said = new Set<string>();
  const changes: FileVersionChange[] = [];
  for (const difference of differences) {
    const { what, label, at, once } = difference;
    const mark = findMark(difference);
    const id = JSON.stringify([what, label, mark]);
    if (once && said.has(id)) {
      continue;
    }
    said.add(id);
    changes.push({
      what,
      ...(mark != null && { mark: mark + 1 }),
      label,
      outside: mark == null,
      ...(at?.text && { locator: locatorOf(at) }),
    });
  }
  return settleChanges({ changes, marks, touched, truncated, limit });
}
