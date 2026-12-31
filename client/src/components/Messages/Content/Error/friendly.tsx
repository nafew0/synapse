import { useContext, useEffect, useMemo } from 'react';
import { useGenerationsByLatest } from '@librechat/chat/react';
import { ErrorAction, ErrorActions, hasErrorCard } from '@librechat/chat/components';
import { ErrorTypes, ViolationTypes, PublicErrorCodes } from 'librechat-data-provider';
import type { ErrorTextProps } from '@librechat/chat/react';
import type { TAttachment } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TQuotaExceeded } from '~/components/Messages/Content/QuotaNotice';
import type { TErrorInfo } from '~/utils/errors';
import type { TranslationKeys } from '~/hooks';
import AccessEndedNotice, {
  parseAccessEnded,
} from '~/components/Messages/Content/AccessEndedNotice';
import useGetAddedConvo from '~/hooks/Conversations/useGetAddedConvo';
import Deliverables from '~/components/Messages/Content/Deliverables';
import QuotaNotice from '~/components/Messages/Content/QuotaNotice';
import { useMessageContext } from '~/Providers/MessageContext';
import { getErrorInfo, recordError } from '~/utils/errors';
import { ChatContext } from '~/Providers/ChatContext';
import { ReportButton } from '~/components/Report';
import { parseQuotaNotice } from './describe';
import { useLocalize } from '~/hooks';

export { parseQuotaNotice };

/** Code stored on a response that stopped before it finished (see `UnfinishedMessage`). */
export const UNFINISHED_ERROR_CODE = 'response_incomplete';

const langChainModelNotFoundUrl = /langchain\.com\/.*\/MODEL_NOT_FOUND(?:\/|\b)/i;

type TChatErrorCopy = {
  title: TranslationKeys;
  body: TranslationKeys;
  /** Whether "Try again" can help; false when the user or an administrator must act first. */
  retry: boolean;
};

const copy = (title: TranslationKeys, body: TranslationKeys, retry = true): TChatErrorCopy => ({
  title,
  body,
  retry,
});

const busy = copy('com_error_title_busy', 'com_error_chat_busy');
const offline = copy('com_error_title_offline', 'com_error_chat_offline');
const unavailable = copy('com_error_title_unavailable', 'com_error_chat_unavailable', false);
const unknown = copy('com_error_title_unknown', 'com_error_chat_unknown');
const tools = copy('com_error_title_tools', 'com_error_chat_tools');
const outputTooLong = copy('com_error_title_output_too_long', 'com_error_output_too_long');
const setup = (body: TranslationKeys) => copy('com_error_title_setup', body, false);
const limit = (body: TranslationKeys, retry = false) => copy('com_error_title_limit', body, retry);
const access = (body: TranslationKeys) => copy('com_error_title_access', body, false);

/**
 * Every code the chat states in its own words, as a plain title and an explanation. None name a
 * model, provider, endpoint or technical detail. A code not listed here that the chat package
 * states itself keeps the package's card; anything else renders the generic copy.
 */
const chatErrors: Record<string, TChatErrorCopy> = {
  [PublicErrorCodes.SERVICE_BUSY]: busy,
  [PublicErrorCodes.SERVICE_UNAVAILABLE]: offline,
  [PublicErrorCodes.MODEL_UNAVAILABLE]: unavailable,
  [PublicErrorCodes.REQUEST_FAILED]: copy('com_error_title_rejected', 'com_error_chat_rejected'),
  [PublicErrorCodes.CONTEXT_TOO_LONG]: copy(
    'com_error_title_too_long',
    'com_error_context_too_long',
    false,
  ),
  [PublicErrorCodes.CONTENT_FILTERED]: copy(
    'com_error_title_filtered',
    'com_error_content_filtered',
    false,
  ),
  [PublicErrorCodes.TOOLS_UNAVAILABLE]: tools,
  [PublicErrorCodes.CONNECTION_LOST]: copy(
    'com_error_title_interrupted',
    'com_error_connection_lost',
  ),
  [PublicErrorCodes.STEP_LIMIT]: copy('com_error_title_stopped', 'com_error_step_limit'),
  [PublicErrorCodes.OUTPUT_TOO_LONG]: outputTooLong,
  [ErrorTypes.TOOL_CALL_TRUNCATED]: outputTooLong,
  [PublicErrorCodes.NOT_FOUND]: unknown,
  [PublicErrorCodes.FORBIDDEN]: access('com_error_forbidden'),
  [PublicErrorCodes.UNKNOWN]: unknown,
  [ErrorTypes.MODERATION]: copy('com_error_title_filtered', 'com_error_moderation', false),
  [ErrorTypes.REFUSAL]: copy('com_error_title_filtered', 'com_error_content_filtered', false),
  [ErrorTypes.CONTENT_FILTER_BLOCK]: copy(
    'com_error_title_filtered',
    'com_error_content_filtered',
    false,
  ),
  [ErrorTypes.INPUT_LENGTH]: copy('com_error_title_too_long', 'com_error_context_too_long', false),
  [ErrorTypes.NO_USER_KEY]: setup('com_error_no_user_key'),
  [ErrorTypes.INVALID_USER_KEY]: setup('com_error_invalid_user_key'),
  [ErrorTypes.EXPIRED_USER_KEY]: setup('com_error_user_key_expired'),
  [ErrorTypes.NO_BASE_URL]: setup('com_error_no_base_url'),
  [ErrorTypes.INVALID_BASE_URL]: setup('com_error_invalid_base_url'),
  [ErrorTypes.MISSING_MODEL]: setup('com_error_no_model_selected'),
  [ErrorTypes.MODELS_NOT_LOADED]: setup('com_error_models_not_loaded'),
  [ErrorTypes.ENDPOINT_MODELS_NOT_LOADED]: setup('com_error_models_not_loaded'),
  [ErrorTypes.INVALID_ACTION]: access('com_error_invalid_action_error'),
  [ErrorTypes.INVALID_REQUEST]: copy('com_error_title_rejected', 'com_error_chat_rejected'),
  [ErrorTypes.NO_SYSTEM_MESSAGES]: unavailable,
  [ErrorTypes.INVALID_AGENT_PROVIDER]: unavailable,
  [ErrorTypes.MODEL_NOT_FOUND]: unavailable,
  [ErrorTypes.UPSTREAM_MODEL_ERROR]: unavailable,
  [ErrorTypes.MODEL_RATE_LIMIT]: busy,
  [ErrorTypes.CODE_WORKSPACE_UNAVAILABLE]: tools,
  [ErrorTypes.GOOGLE_ERROR]: unknown,
  [ErrorTypes.GOOGLE_TOOL_CONFLICT]: setup('com_error_google_tool_conflict'),
  [ErrorTypes.GOOGLE_VIDEO_UNPROCESSABLE]: copy(
    'com_error_title_rejected',
    'com_error_google_video_unprocessable',
    false,
  ),
  [ErrorTypes.RESOURCE_RECOVERY_REQUIRED]: copy(
    'com_error_title_files',
    'com_error_resource_recovery_required',
    false,
  ),
  [ErrorTypes.INVALID_FILE_MARK]: copy(
    'com_error_title_files',
    'com_error_invalid_file_mark',
    false,
  ),
  [ErrorTypes.STREAM_EXPIRED]: copy('com_error_title_interrupted', 'com_error_stream_expired'),
  [ViolationTypes.BAN]: access('com_error_ban'),
  [ViolationTypes.TOKEN_BALANCE]: limit('com_error_token_balance'),
  [ViolationTypes.ILLEGAL_MODEL_REQUEST]: unavailable,
  invalid_api_key: unavailable,
  insufficient_quota: unavailable,
  [ViolationTypes.CONCURRENT]: limit('com_error_concurrent_reply', true),
  [ViolationTypes.MESSAGE_LIMIT]: limit('com_error_message_limit_reached'),
  [ErrorTypes.CHAT_ACCESS_ENDED]: access('com_error_access_ended'),
  [UNFINISHED_ERROR_CODE]: copy('com_error_title_stopped', 'com_error_response_incomplete'),
};

/** Whether a message error should be presented as a notice rather than a failure. */
export function getErrorSeverity(text: string): 'error' | 'notice' {
  return parseQuotaNotice(text) || parseAccessEnded(text) ? 'notice' : 'error';
}

function parseError(text: string): TErrorInfo {
  if (langChainModelNotFoundUrl.test(text)) {
    return { code: PublicErrorCodes.MODEL_UNAVAILABLE };
  }
  return getErrorInfo(text);
}

/** The copy for a code, or `undefined` when the chat package's own card should state it. */
function chatErrorCopy(code: string): TChatErrorCopy | undefined {
  if (Object.hasOwn(chatErrors, code)) {
    return chatErrors[code];
  }
  return hasErrorCard(code) ? undefined : unknown;
}

function RetryButton({ messageId }: { messageId: string }) {
  const localize = useLocalize();
  const chat = useContext(ChatContext);
  const getAddedConvo = useGetAddedConvo();
  const { regenerateEnabled } = useGenerationsByLatest({
    messageId,
    error: true,
    isSubmitting: chat?.isSubmitting ?? true,
    endpoint: chat?.conversation?.endpointType ?? chat?.conversation?.endpoint ?? '',
  });

  if (chat == null || !regenerateEnabled) {
    return null;
  }

  const handleRetry = () => {
    const message = chat.getMessages()?.find((item) => item.messageId === messageId);
    if (!message || message.isCreatedByUser === true) {
      return;
    }
    chat.regenerate(message, { addedConvo: getAddedConvo() });
  };

  return (
    <ErrorAction variant="outline" onClick={handleRetry}>
      {localize('com_ui_try_again')}
    </ErrorAction>
  );
}

function FriendlyError({
  code,
  requestId,
  copy: { title, body, retry },
  messageId,
  attachments,
}: {
  code: string;
  requestId?: string;
  copy: TChatErrorCopy;
  messageId?: string;
  attachments?: TAttachment[];
}) {
  const localize = useLocalize();
  const messageContext = useMessageContext();
  const targetMessageId = messageId ?? messageContext.messageId;
  const heading = localize(title);
  const explanation = localize(body);

  useEffect(() => {
    recordError({ code, requestId });
  }, [code, requestId]);

  return (
    <>
      <p className="text-text-primary font-medium">{heading}</p>
      <p>{explanation}</p>
      <Deliverables attachments={attachments} />
      <ErrorActions>
        {retry && targetMessageId ? <RetryButton messageId={targetMessageId} /> : null}
        <ReportButton
          code={code}
          requestId={requestId}
          shownMessage={`${heading} ${explanation}`}
          messageId={targetMessageId}
          conversationId={messageContext.conversationId ?? undefined}
        />
      </ErrorActions>
    </>
  );
}

/**
 * The chat's own wording for a failure: a plain title, an explanation, "Try again" when it can
 * help, and a report button. Raw provider text is never shown. Returns `null` for a code the chat
 * package states itself (a key, context or limit card), so those keep the package's actions.
 */
function AppErrorText({ text, messageId, attachments }: ErrorTextProps): ReactNode {
  const { code, requestId } = useMemo(() => parseError(text), [text]);
  const errorCopy = chatErrorCopy(code);
  if (errorCopy == null) {
    return null;
  }
  return (
    <FriendlyError
      code={code}
      requestId={requestId}
      copy={errorCopy}
      messageId={messageId}
      attachments={attachments}
    />
  );
}

/** Whether the chat states this failure itself, decided without rendering. */
function ownsErrorText(text: string): boolean {
  return chatErrorCopy(parseError(text).code) != null;
}

/** Fills the parts host's `renderErrorText` slot. */
export function renderAppErrorText(props: ErrorTextProps): ReactNode {
  return ownsErrorText(props.text) ? <AppErrorText {...props} /> : null;
}

/** Fills the parts host's `renderErrorNotice` slot: usage limits and ended access. */
export function renderAppErrorNotice({ text }: ErrorTextProps): ReactNode {
  const accessEnded = parseAccessEnded(text);
  if (accessEnded) {
    return <AccessEndedNotice info={accessEnded.info} />;
  }
  const quota = parseQuotaNotice(text);
  if (quota) {
    return <QuotaNoticeCard json={quota} />;
  }
  return null;
}

function QuotaNoticeCard({ json }: { json: TQuotaExceeded }) {
  const localize = useLocalize();
  return <QuotaNotice json={json} localize={localize} />;
}
