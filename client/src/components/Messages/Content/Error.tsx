import { useContext, useEffect, useMemo } from 'react';
import { Button } from '@librechat/client';
import { ErrorTypes, ViolationTypes, PublicErrorCodes } from 'librechat-data-provider';
import type { ContextType } from 'react';
import type { TQuotaExceeded } from './QuotaNotice';
import type { TErrorInfo } from '~/utils/errors';
import type { TranslationKeys } from '~/hooks';
import { getErrorInfo, recordError } from '~/utils/errors';
import { useGenerationsByLatest, useLocalize } from '~/hooks';
import { ChatContext, useMessageContext } from '~/Providers';
import { ReportButton } from '~/components/Report';
import { useGetAddedConvo } from '~/hooks/Chat';
import { extractJson } from '~/utils/json';
import Deliverables from './Deliverables';
import QuotaNotice from './QuotaNotice';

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
const setup = (body: TranslationKeys) => copy('com_error_title_setup', body, false);
const limit = (body: TranslationKeys, retry = false) => copy('com_error_title_limit', body, retry);
const access = (body: TranslationKeys) => copy('com_error_title_access', body, false);

/**
 * Every code the chat can show, as a plain title and an explanation. None name a model,
 * provider, endpoint or technical detail; anything not listed renders the generic copy.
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
  [PublicErrorCodes.TOOLS_UNAVAILABLE]: copy('com_error_title_tools', 'com_error_chat_tools'),
  [PublicErrorCodes.CONNECTION_LOST]: copy(
    'com_error_title_interrupted',
    'com_error_connection_lost',
  ),
  [PublicErrorCodes.STEP_LIMIT]: copy('com_error_title_stopped', 'com_error_step_limit'),
  [PublicErrorCodes.OUTPUT_TOO_LONG]: copy(
    'com_error_title_output_too_long',
    'com_error_output_too_long',
  ),
  [PublicErrorCodes.NOT_FOUND]: unknown,
  [PublicErrorCodes.FORBIDDEN]: access('com_error_forbidden'),
  [PublicErrorCodes.UNKNOWN]: unknown,
  [ErrorTypes.MODERATION]: copy('com_error_title_filtered', 'com_error_moderation', false),
  [ErrorTypes.REFUSAL]: copy('com_error_title_filtered', 'com_error_content_filtered', false),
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
  concurrent: limit('com_error_concurrent', true),
  message_limit: limit('com_error_message_limit'),
  [ErrorTypes.CHAT_ACCESS_ENDED]: access('com_error_access_ended'),
  [UNFINISHED_ERROR_CODE]: copy('com_error_title_stopped', 'com_error_response_incomplete'),
};

type TChat = NonNullable<ContextType<typeof ChatContext>>;

type TErrorProps = {
  text: string;
  messageId?: string;
  conversationId?: string | null;
};

/** Error types that are an EXPECTED state rather than a failure. A usage limit
 *  is planned behaviour: the user did nothing wrong and retrying will not help,
 *  so destructive red is the wrong signal. */
const noticeErrorTypes = new Set<string>([ErrorTypes.TOKEN_QUOTA_EXCEEDED, 'TOKEN_QUOTA_EXCEEDED']);

/** The quota envelope's display fields, or `undefined` when `text` is not a quota refusal. */
export function parseQuotaNotice(text: string): TQuotaExceeded | undefined {
  const jsonString = extractJson(text);
  if (!jsonString) {
    return undefined;
  }
  try {
    const json = JSON.parse(jsonString);
    return noticeErrorTypes.has(json?.code ?? json?.type) ? json : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a message error should be presented as a notice rather than a failure. */
export function getErrorSeverity(text: string): 'error' | 'notice' {
  return parseQuotaNotice(text) ? 'notice' : 'error';
}

function parseError(text: string): TErrorInfo {
  if (langChainModelNotFoundUrl.test(text)) {
    return { code: PublicErrorCodes.MODEL_UNAVAILABLE };
  }
  return getErrorInfo(text);
}

function RetryButton({ chat, messageId }: { chat: TChat; messageId: string }) {
  const localize = useLocalize();
  const getAddedConvo = useGetAddedConvo();
  const { conversation, isSubmitting, regenerate, getMessages } = chat;
  const { regenerateEnabled } = useGenerationsByLatest({
    messageId,
    isSubmitting,
    endpoint: conversation?.endpointType ?? conversation?.endpoint ?? '',
  });

  if (!regenerateEnabled) {
    return null;
  }

  const handleRetry = () => {
    const message = getMessages()?.find((item) => item.messageId === messageId);
    if (!message || message.isCreatedByUser === true) {
      return;
    }
    regenerate(message, { addedConvo: getAddedConvo() });
  };

  return (
    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={handleRetry}>
      {localize('com_ui_try_again')}
    </Button>
  );
}

const Error = ({ text, messageId, conversationId }: TErrorProps) => {
  const localize = useLocalize();
  const chat = useContext(ChatContext);
  const messageContext = useMessageContext();
  const { code, requestId } = useMemo(() => parseError(text), [text]);
  const quota = useMemo(() => parseQuotaNotice(text), [text]);
  const targetMessageId = messageId ?? messageContext.messageId;
  const targetConversationId = conversationId ?? messageContext.conversationId ?? undefined;

  const { title, body, retry } = Object.hasOwn(chatErrors, code) ? chatErrors[code] : unknown;
  const heading = localize(title);
  const explanation = localize(body);

  useEffect(() => {
    recordError({ code, requestId });
  }, [code, requestId]);

  if (quota) {
    return <QuotaNotice json={quota} localize={localize} />;
  }

  return (
    <>
      <p className="font-medium text-text-primary">{heading}</p>
      <p>{explanation}</p>
      <Deliverables attachments={messageContext.attachments} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {retry && chat && targetMessageId ? (
          <RetryButton chat={chat} messageId={targetMessageId} />
        ) : null}
        <ReportButton
          code={code}
          requestId={requestId}
          shownMessage={`${heading} ${explanation}`}
          messageId={targetMessageId}
          conversationId={targetConversationId}
        />
      </div>
    </>
  );
};

export default Error;
