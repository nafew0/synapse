import type { FileMark } from 'librechat-data-provider';

/** A shared conversation carries only these fields of a mark. */
export type SentMark = Pick<FileMark, 'kind' | 'label' | 'note'> & { quote?: string };

/** What a shortened label stands for. A shared conversation has the label alone. */
export const getFullLabel = (mark: { quote?: string; label?: string }): string | undefined =>
  mark.quote ?? mark.label;

/** The name to show for a mark: areas of a picture have none until the server names them. */
export const getMarkLabel = (
  mark: Pick<FileMark, 'kind' | 'label'>,
  number: number,
  localize: (key: 'com_ui_mark_area', values: Record<string, number>) => string,
): string | undefined =>
  mark.label ?? (mark.kind === 'area' ? localize('com_ui_mark_area', { 0: number }) : undefined);
