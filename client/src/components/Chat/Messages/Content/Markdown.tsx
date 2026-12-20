import React, { memo, useMemo, useRef, useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { getRemarkPlugins, getRehypePlugins, getMarkdownComponents } from './markdownConfig';
import useSmoothStreaming from '~/hooks/Messages/useSmoothStreaming';
import { useMessageContext, useSearchContext } from '~/Providers';
import MarkdownErrorBoundary from './MarkdownErrorBoundary';
import { FADE_HYDRATION_THRESHOLD } from './animate';
import MarkdownBlocks from './MarkdownBlocks';
import { citeSourceLinks } from '~/components/Web/links';
import { hideSandboxPaths } from './sandbox';
import { DraftSourceProvider, numberDrafts } from './Draft';
import { preprocessLaTeX } from '~/utils';
import store from '~/store';

type TContentProps = {
  content: string;
  isLatestMessage: boolean;
};

const Markdown = memo(function Markdown({ content = '', isLatestMessage }: TContentProps) {
  const { isSubmitting = false } = useMessageContext();
  const { searchResults } = useSearchContext();
  const smoothStreaming = useSmoothStreaming();
  const LaTeXParsing = useRecoilValue<boolean>(store.LaTeXParsing);
  const isInitializing = content === '';

  const animate = smoothStreaming && isLatestMessage && isSubmitting;

  // Hydration signal for the fade: substantial content already present at the
  // render where `animate` flips on means resumed/switched-to/follow-up
  // content, which becomes the fade baseline instead of re-animating. The flag
  // is cleared after that render commits, so blocks mounting later in the same
  // stream (new paragraphs, however large) always animate.
  const prevAnimateRef = useRef(false);
  const hydratedRef = useRef(false);
  if (animate && !prevAnimateRef.current) {
    hydratedRef.current = content.length > FADE_HYDRATION_THRESHOLD;
  }
  prevAnimateRef.current = animate;
  useEffect(() => {
    if (animate) {
      hydratedRef.current = false;
    }
  }, [animate]);

  const { currentContent, draftSource } = useMemo(() => {
    if (isInitializing) {
      return { currentContent: '', draftSource: { text: '', drafts: [] } };
    }
    const numbered = numberDrafts(content);
    const visible = citeSourceLinks(hideSandboxPaths(numbered.content), searchResults);
    return {
      currentContent: LaTeXParsing ? preprocessLaTeX(visible) : visible,
      draftSource: { text: content, drafts: numbered.drafts },
    };
  }, [content, LaTeXParsing, isInitializing, searchResults]);

  if (isInitializing) {
    return (
      <div className="absolute">
        <p className="relative">
          <span className={isLatestMessage ? 'result-thinking' : ''} />
        </p>
      </div>
    );
  }

  return (
    <MarkdownErrorBoundary content={content} codeExecution={true}>
      <DraftSourceProvider value={draftSource}>
        <MarkdownBlocks
          content={currentContent}
          remarkPlugins={getRemarkPlugins()}
          rehypePlugins={getRehypePlugins()}
          components={getMarkdownComponents()}
          animate={animate}
          hydrated={hydratedRef.current}
        />
      </DraftSourceProvider>
    </MarkdownErrorBoundary>
  );
});
Markdown.displayName = 'Markdown';

export default Markdown;
