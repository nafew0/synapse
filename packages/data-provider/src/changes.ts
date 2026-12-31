import type { FileVersionInfo } from './types/files';
import type { MarkHighlight } from './marks';

const CELL_CHANGES = new Set(['value', 'formula', 'look', 'merge']);

/**
 * The cells or paragraphs a version changed, as outlines for the preview page. Changes inside a
 * mark carry its number. Changes with nothing to outline, such as a chart, a column width or a
 * removed paragraph, are left out.
 */
export function getChangeHighlights({
  changes = [],
}: Pick<FileVersionInfo, 'changes'>): MarkHighlight[] {
  return changes.flatMap(({ what, mark, locator }) => {
    if (!locator || (locator.kind === 'cells' && !CELL_CHANGES.has(what))) {
      return [];
    }
    return [{ ...(mark != null && { number: mark }), mark: locator }];
  });
}
