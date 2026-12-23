import { normalizeMarkText } from 'librechat-data-provider';
import type { FileMark, MarkPlace, FileMarkKind } from 'librechat-data-provider';

/** The kinds of place a user can comment on. */
export type CommentPlace = Extract<MarkPlace, { kind: 'cells' | 'text' }>;

/** As long as the labels the server gives Word marks. */
const QUOTE_LENGTH = 40;

export const isCommentKind = (kind: FileMarkKind): kind is CommentPlace['kind'] =>
  kind === 'cells' || kind === 'text';

export const isCommentPlace = <T extends MarkPlace>(
  place: T,
): place is Extract<T, { kind: CommentPlace['kind'] }> => isCommentKind(place.kind);

/** The place alone, without the comment on it. */
export function getPlace(mark: CommentPlace): CommentPlace {
  if (mark.kind === 'cells') {
    const { kind, sheet, range } = mark;
    return { kind, sheet, range };
  }
  const { kind, quote, paragraph, occurrence } = mark;
  return { kind, quote, paragraph, occurrence };
}

/** The name of a place until the server gives it one: `Sheet1!B2:D9` or `“within 30 days”`. */
export function getPlaceLabel(place: CommentPlace): string {
  if (place.kind === 'cells') {
    return `${place.sheet}!${place.range}`;
  }
  const characters = Array.from(normalizeMarkText(place.quote));
  const isCut = characters.length > QUOTE_LENGTH;
  const text = isCut
    ? `${characters.slice(0, QUOTE_LENGTH).join('').trimEnd()}…`
    : characters.join('');
  return `“${text}”`;
}

/** What a shortened label stands for. A shared conversation has the label alone. */
export const getFullLabel = (mark: { quote?: string; label?: string }): string | undefined =>
  mark.quote ?? mark.label;

/** Both are the same cells, or the same words of the same paragraph. */
export function isSamePlace(a: MarkPlace, b: MarkPlace): boolean {
  if (a.kind === 'cells' && b.kind === 'cells') {
    return a.sheet === b.sheet && a.range === b.range;
  }
  return (
    a.kind === 'text' &&
    b.kind === 'text' &&
    a.occurrence === b.occurrence &&
    normalizeMarkText(a.quote) === normalizeMarkText(b.quote) &&
    normalizeMarkText(a.paragraph) === normalizeMarkText(b.paragraph)
  );
}

export const joinNotes = (...notes: FileMark['note'][]): string =>
  [...new Set(notes.filter(Boolean))].join('\n');
