import { useMemo } from 'react';
import type { MarkdownSource } from '@librechat/chat/react';
import { citeSourceLinks } from '~/components/Web/links';
import { DraftSourceProvider } from './context';
import { useSearchContext } from '~/Providers';
import { numberDrafts } from './number';

/**
 * Prepares a reply's markdown before it is parsed: tags its draft blocks so each card finds its
 * source, and turns links to pages the turn searched into their citation codes.
 */
export default function useReplySource(content: string): MarkdownSource {
  const { searchResults } = useSearchContext();
  return useMemo(() => {
    const numbered = numberDrafts(content);
    const source = { text: content, drafts: numbered.drafts };
    return {
      content: citeSourceLinks(numbered.content, searchResults),
      wrap: (reply) => <DraftSourceProvider value={source}>{reply}</DraftSourceProvider>,
    };
  }, [content, searchResults]);
}
