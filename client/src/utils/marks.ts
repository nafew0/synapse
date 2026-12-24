import { isAgentsEndpoint, normalizeMarkText } from 'librechat-data-provider';
import type { FileMark, MarkPlace, FileMarkKind, TStartupConfig } from 'librechat-data-provider';
import type { LocalizeFunction } from '~/common';
import { getModelSpec } from './endpoints';

/** The kinds of place a user can select in a file's preview page. Areas are drawn on pictures. */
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

/** The name to show for a mark: areas of a picture have none until the server names them. */
export const getMarkLabel = (
  mark: Pick<FileMark, 'kind' | 'label'>,
  number: number,
  localize: LocalizeFunction,
): string | undefined =>
  mark.label ?? (mark.kind === 'area' ? localize('com_ui_mark_area', { 0: number }) : undefined);

interface MarkTargetModel {
  specName?: string | null;
  startupConfig?: TStartupConfig;
}

/** Whether the model behind a spec changes marked areas of a picture. */
export const takesImageMarks = ({ specName, startupConfig }: MarkTargetModel): boolean =>
  startupConfig?.interface?.fileMarks === true &&
  getModelSpec({ specName, startupConfig })?.imageMarks === true;

/** Whether the chat's model can act on these comments; the marks of a message share one file. */
export function canSendMarks(
  marks: FileMark[],
  { endpoint, ...model }: MarkTargetModel & { endpoint?: string | null },
): boolean {
  if (marks[0]?.kind === 'area') {
    return takesImageMarks(model);
  }
  return model.startupConfig?.interface?.fileMarks === true && isAgentsEndpoint(endpoint);
}

/** Both are the same cells, the same words of the same paragraph, or the same box. */
export function isSamePlace(a: MarkPlace, b: MarkPlace): boolean {
  if (a.kind === 'cells' && b.kind === 'cells') {
    return a.sheet === b.sheet && a.range === b.range;
  }
  if (a.kind === 'area' && b.kind === 'area') {
    return a.page === b.page && a.rect.every((side, index) => side === b.rect[index]);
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
