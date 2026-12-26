import { memo, useMemo, useState, useCallback, useRef, useId } from 'react';
import { useAtomValue } from 'jotai';
import { ContentTypes } from 'librechat-data-provider';
import type { MouseEvent, FocusEvent } from 'react';
import { ThinkingContent, ThinkingButton, FloatingThinkingBar } from './Thinking';
import { useLocalize, useExpandCollapse, useLazyCollapseBody } from '~/hooks';
import useSmoothStreaming from '~/hooks/Messages/useSmoothStreaming';
import { showThinkingAtom } from '~/store/showThinking';
import { useMessageContext } from '~/Providers';
import { useDenseSteps } from './StepRow';
import { cn } from '~/utils';

type ReasoningProps = {
  reasoning: string;
  isLast: boolean;
  reasoningLabel?: string;
};

/**
 * Reasoning Component (MODERN SYSTEM)
 *
 * Used for structured content parts with ContentTypes.THINK type.
 * This handles modern message format where content is an array of typed parts.
 *
 * Pattern: `{ content: [{ type: "think", think: "<think>content</think>" }, ...] }`
 *
 * Used by:
 * - ContentParts.tsx → Part.tsx for structured messages
 * - Agent/Assistant responses (OpenAI Assistants, custom agents)
 * - O-series models (o1, o3) with reasoning capabilities
 * - Modern Claude responses with thinking blocks
 *
 * Key differences from legacy Thinking.tsx:
 * - Works with content parts array instead of plain text
 * - Strips `<think>` tags instead of `:::thinking:::` markers
 * - Each THINK part has its own independent toggle button
 * - Can be interleaved with other content types
 *
 * For legacy text-based messages, see Thinking.tsx component.
 */
const MARKDOWN_MARKS = /[*_`#>]+/g;

/** A thought's first line without markdown, used as its label in an activity block. */
export function summarizeThought(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim().length > 0) ?? '';
  return line.replace(MARKDOWN_MARKS, '').replace(/\s+/g, ' ').trim();
}

/** A sentence ends at a full stop, question mark, exclamation or Bangla dari, or at a line break. */
const SENTENCE_END = /[.!?।](?=[ \t]|$)|\n/g;
const LIVE_THOUGHT_CHARS = 110;

/** Stands in for an internal detail, so its sentence can be skipped once the markdown is gone. */
const INTERNAL_MARK = '\uE000';
/** How the work is done rather than what is being made: code, paths, tool ids, sandbox, skills. */
const INTERNAL_DETAILS = new RegExp(
  [
    '`[^`\\n]+`',
    '(?<![\\w/])(?:~|\\.{1,2})?/[a-z][\\w./-]*\\w',
    '\\b[a-z0-9]+(?:_[a-z0-9]+)+\\b',
    '\\b[\\w-]+\\.(?:md|py|js|ts|sh|json|ya?ml)\\b',
    '\\b(?:sandbox(?:es)?|skills?|tools?|scripts?|specs?|commands?)\\b',
    '\\b(?:bash|python|openpyxl|soffice|libreoffice|heredoc|stdout|stderr)\\b',
    '\\b(?:system|developer) (?:prompt|message|instructions?)\\b',
    '\\bcode execution\\b|\\b(?:run|runs|running|execute) (?:the |any )?code\\b',
    'স্যান্ডবক্স|স্ক্রিপ্ট|স্কিল|টুল',
  ].join('|'),
  'gi',
);

/**
 * The newest finished sentence of a thought while it streams, without markdown,
 * so a long think shows what the model is weighing now. Sentences about internal
 * details are passed over for the newest one without any. Empty until one can be shown.
 */
export function latestThought(text: string): string {
  const clean = text
    .replace(INTERNAL_DETAILS, INTERNAL_MARK)
    .split('\n')
    .map((line) =>
      line
        .replace(MARKDOWN_MARKS, '')
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
    .join('\n');
  const ends = Array.from(clean.matchAll(SENTENCE_END), (match) => (match.index ?? 0) + 1);
  for (let i = ends.length - 1; i >= 0; i--) {
    const start = i > 0 ? ends[i - 1] : 0;
    const sentence = clean.slice(start, ends[i]).trim();
    if (sentence && !sentence.includes(INTERNAL_MARK)) {
      return sentence.length > LIVE_THOUGHT_CHARS
        ? `${sentence.slice(0, LIVE_THOUGHT_CHARS - 1)}…`
        : sentence;
    }
  }
  return '';
}

const Reasoning = memo((props: ReasoningProps) => {
  const { reasoning, isLast, reasoningLabel } = props;
  const contentId = useId();
  const localize = useLocalize();
  const showThinking = useAtomValue(showThinkingAtom);
  const smoothStreaming = useSmoothStreaming();
  const [isExpanded, setIsExpanded] = useState(showThinking);
  const [isBarVisible, setIsBarVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { style: expandStyle, ref: expandRef } = useExpandCollapse(isExpanded);
  const { shouldRenderBody, mountBody, handleTransitionEnd } = useLazyCollapseBody(isExpanded);
  const { isSubmitting, isLatestMessage, nextType } = useMessageContext();
  const dense = useDenseSteps();

  // Strip <think> tags from the reasoning content (modern format)
  const reasoningText = useMemo(() => {
    return reasoning
      .replace(/^<think>\s*/, '')
      .replace(/\s*<\/think>$/, '')
      .trim();
  }, [reasoning]);

  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.preventDefault();
      mountBody();
      setIsExpanded((prev) => !prev);
    },
    [mountBody],
  );

  const handleFocus = useCallback(() => {
    setIsBarVisible(true);
  }, []);

  const handleBlur = useCallback((e: FocusEvent) => {
    if (!containerRef.current?.contains(e.relatedTarget as Node)) {
      setIsBarVisible(false);
    }
  }, []);

  const handleMouseEnter = useCallback(() => {
    setIsBarVisible(true);
  }, []);

  const handleMouseLeave = useCallback(() => {
    if (!containerRef.current?.contains(document.activeElement)) {
      setIsBarVisible(false);
    }
  }, []);

  const effectiveIsSubmitting = isLatestMessage ? isSubmitting : false;

  const label = useMemo(() => {
    const generated = reasoningLabel?.trim();
    if (generated) {
      return generated;
    }
    const summary = dense ? summarizeThought(reasoningText) : '';
    if (summary) {
      return summary;
    }
    if (effectiveIsSubmitting && isLast) {
      return latestThought(reasoningText) || localize('com_ui_thinking');
    }
    return localize('com_ui_thoughts');
  }, [dense, effectiveIsSubmitting, isLast, localize, reasoningLabel, reasoningText]);

  if (!reasoningText) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="group/reasoning"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <div className="group/thinking-container">
        <div className={dense ? 'my-0.5' : 'mb-2 pb-2 pt-2'}>
          <ThinkingButton
            compact={dense}
            isExpanded={isExpanded}
            onClick={handleClick}
            label={label}
            content={reasoningText}
            contentId={contentId}
            animateLabel={
              smoothStreaming && effectiveIsSubmitting && Boolean(reasoningLabel?.trim())
            }
          />
        </div>
        <div
          id={contentId}
          role="group"
          aria-label={label}
          aria-hidden={!isExpanded || undefined}
          className={cn(nextType !== ContentTypes.THINK && isExpanded && (dense ? 'mb-2' : 'mb-4'))}
          style={expandStyle}
          onTransitionEnd={handleTransitionEnd}
        >
          <div className="relative overflow-hidden" ref={expandRef}>
            {shouldRenderBody && (
              <>
                <ThinkingContent
                  animate={smoothStreaming && effectiveIsSubmitting && isLast && isExpanded}
                >
                  {reasoningText}
                </ThinkingContent>
                <FloatingThinkingBar
                  isVisible={isBarVisible && isExpanded}
                  isExpanded={isExpanded}
                  onClick={handleClick}
                  content={reasoningText}
                  contentId={contentId}
                />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export default Reasoning;
