import { findDrafts, setDraftAttribute } from 'librechat-data-provider';
import type { DraftBlock } from 'librechat-data-provider';

/** Attribute that carries a draft's position in its text to the rendered card. */
export const DRAFT_ORDINAL = 'n';

export type NumberedDrafts = {
  /** The text with each draft's opening line tagged with its ordinal. */
  content: string;
  drafts: DraftBlock[];
};

/**
 * Tags each draft's opening line with its position in this text. The renderer splits a reply
 * into blocks parsed one by one, so a card cannot count drafts itself; the tag tells it which
 * source block it was rendered from. Text without a draft comes back unchanged.
 */
export function numberDrafts(content: string): NumberedDrafts {
  const drafts = content.includes(':::draft') ? findDrafts(content) : [];
  if (drafts.length === 0) {
    return { content, drafts };
  }
  const pieces = drafts.map((draft, ordinal) => {
    const before = content.slice(drafts[ordinal - 1]?.openEnd ?? 0, draft.start);
    const openLine = content.slice(draft.start, draft.openEnd);
    return before + setDraftAttribute(openLine, DRAFT_ORDINAL, String(ordinal));
  });
  return { content: pieces.join('') + content.slice(drafts[drafts.length - 1].openEnd), drafts };
}
