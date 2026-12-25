import React, { memo, useMemo, useRef, useState, useEffect, useContext } from 'react';
import type { NamedExoticComponent } from 'react';
import type { MarkdownSource } from '../../react/host';
import { remarkWithoutCitations, withoutUnfinishedCitation } from '../../core/markdown/citations';
import { remarkResources, withoutUnfinishedMarker } from '../../core/markdown/resources';
import { ResourceContext } from '../../react/parts/resources';
import { useRehypeModules } from '../../react/parts/rehype';
import { useMessagePartsHost } from '../../react/host';
import { rehypeList, replyRemark } from './plugins';
import { FADE_HYDRATION_THRESHOLD } from '../fade';
import MarkdownErrorBoundary from './Boundary';
import { markdownElements } from './elements';
import { resourceElements } from './Resource';
import { hideSandboxPaths } from './sandbox';
import MarkdownBlocks from './Blocks';

export interface MarkdownProps {
  content: string;
  /** Whether this is the conversation's latest message, the one that streams while a run is on. */
  isLatestMessage: boolean;
}

/** The source of a reply for a host that prepares nothing. */
const useWrittenSource = (content: string): MarkdownSource => ({ content });

/**
 * A reply's markdown as LibreChat draws it: block by block while it streams, with newly arrived
 * words fading in where the reader has smooth streaming on, math and highlighted code once their
 * plugins have loaded, and whatever syntax the host adds through `markdownExtensions`.
 */
const Markdown: NamedExoticComponent<MarkdownProps> = memo(function Markdown({
  content: rawContent = '',
  isLatestMessage,
}: MarkdownProps) {
  const { useMessage, useLaTeXParsing, useSmoothStreaming, markdownExtensions } =
    useMessagePartsHost();
  const extensions = markdownExtensions?.();
  /** Kept for the life of the reply: a host may register its extensions after the first render, and
   *  a hook that changed between renders would throw. */
  const [useSource] = useState(() => extensions?.useSource ?? useWrittenSource);
  const { content: prepared, wrap } = useSource(rawContent);
  const written = useMemo(() => hideSandboxPaths(prepared), [prepared]);
  const { isSubmitting = false } = useMessage();
  const smoothStreaming = useSmoothStreaming();
  const LaTeXParsing = useLaTeXParsing();
  const streaming = isLatestMessage && isSubmitting;
  /** Markers are read only where something draws them; elsewhere they stay text. */
  const resources = useContext(ResourceContext) != null;
  const citations = extensions?.elements?.citation != null;
  let content = written;
  if (streaming) {
    content = citations ? content : withoutUnfinishedCitation(content);
    content = resources ? withoutUnfinishedMarker(content) : content;
  }
  const rehypeModules = useRehypeModules(content);
  const isInitializing = content === '';
  const remarkPlugins = useMemo(
    () =>
      replyRemark(LaTeXParsing, [
        ...(extensions?.remarkPlugins ?? []),
        ...(resources ? [remarkResources] : []),
        ...(citations ? [] : [remarkWithoutCitations]),
      ]),
    [LaTeXParsing, extensions, resources, citations],
  );
  const components = useMemo(
    () =>
      extensions?.elements || resources
        ? { ...markdownElements, ...(resources && resourceElements), ...extensions?.elements }
        : markdownElements,
    [extensions, resources],
  );

  const animate = smoothStreaming && streaming;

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

  if (isInitializing) {
    return (
      <div className="absolute">
        <p className="relative">
          <span className={isLatestMessage ? 'result-thinking' : ''} />
        </p>
      </div>
    );
  }

  const blocks = (
    <MarkdownBlocks
      content={content}
      streaming={streaming}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypeList(rehypeModules)}
      components={components}
      animate={animate}
      hydrated={hydratedRef.current}
    />
  );

  return (
    <MarkdownErrorBoundary content={wrap ? rawContent : content} codeExecution={true}>
      {wrap ? wrap(blocks) : blocks}
    </MarkdownErrorBoundary>
  );
});
Markdown.displayName = 'Markdown';

export default Markdown;
