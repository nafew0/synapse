import { memo } from 'react';
import { clickHouseToolInfo } from '@librechat/chat/clickhouse';
import { WEB_READ_TOOL_NAMES, WEB_SEARCH_TOOL_NAMES } from '@librechat/chat';
import { Part as ChatPart, extendPartRenderers } from '@librechat/chat/components';
import type { StoredContentPart, TAttachment } from 'librechat-data-provider';
import type { PartRenderers, ToolRenderer } from '@librechat/chat/components';
/** Registers the key dialog and recovery actions an error part draws through the host. */
import '~/components/Messages/Content/Error/register';
import useAskAnswerMode from '~/hooks/Input/useAskAnswerMode';
import { useChatApprovalHost } from './ApprovalContext';
import { setAppApprovalHooks } from './Parts/slots';
import WebToolCall from './Parts/WebToolCall';
import './toolCallSlots';

/** A paused question or tool call resumes through the chat's approval host, and a question can
 *  move into this app's composer. */
setAppApprovalHooks({
  useApprovalResumeHost: useChatApprovalHost,
  useAskAnswerMode,
});

/** A web search or page read through this deployment's own tools: a label and the sources used,
 *  with favicons, instead of the query, settings and page text. */
const renderWebTool: ToolRenderer = ({
  toolCall,
  attachments,
  isSubmitting,
  hideAttachments,
  onToolExpand,
}) => (
  <WebToolCall
    name={toolCall.name ?? ''}
    args={toolCall.args}
    output={toolCall.output ?? ''}
    initialProgress={toolCall.progress ?? 0.1}
    isSubmitting={isSubmitting}
    runStepStatus={toolCall.runStepStatus}
    attachments={attachments}
    hideAttachments={hideAttachments}
    onExpand={onToolExpand}
  />
);

const webTools: Record<string, ToolRenderer> = Object.fromEntries(
  [...WEB_SEARCH_TOOL_NAMES, ...WEB_READ_TOOL_NAMES].map((name) => [name, renderWebTool]),
);

/** The chat package's renderers with this app's web tool rows, and the package's card for the
 *  tools of a ClickHouse server: this app draws every part with them. */
export const renderers: PartRenderers = extendPartRenderers({
  tools: webTools,
  matchToolInfo: clickHouseToolInfo(),
});

type PartProps = {
  part?: StoredContentPart;
  isLast?: boolean;
  isSubmitting: boolean;
  showCursor: boolean;
  isCreatedByUser: boolean;
  attachments?: TAttachment[];
  hideAttachments?: boolean;
  onToolExpand?: () => void;
};

/** One content part, drawn with the chat package's renderers. */
const Part = memo(function Part(props: PartProps) {
  return <ChatPart {...props} renderers={renderers} />;
});
Part.displayName = 'Part';

export default Part;
