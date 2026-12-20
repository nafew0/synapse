import { createContext, useContext } from 'react';
import type { DraftBlock } from 'librechat-data-provider';

export type DraftSource = {
  /** The text the drafts were found in, exactly as stored in the message. */
  text: string;
  drafts: DraftBlock[];
};

const DraftSourceContext = createContext<DraftSource | null>(null);

export const DraftSourceProvider = DraftSourceContext.Provider;

/** The source text and block a card was rendered from, or null outside a reply. */
export const useDraftBlock = (
  ordinal: number | null,
): { text: string; block: DraftBlock } | null => {
  const source = useContext(DraftSourceContext);
  const block = ordinal == null ? undefined : source?.drafts[ordinal];
  return source && block ? { text: source.text, block } : null;
};
