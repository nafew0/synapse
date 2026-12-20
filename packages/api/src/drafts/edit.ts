import { findMessageDrafts, getDraftBodyError, replaceDraftBody } from 'librechat-data-provider';
import type {
  DraftBodyError,
  TEditDraftRequest,
  TEditDraftResponse,
} from 'librechat-data-provider';
import type { IMessage, MessageMethods } from '@librechat/data-schemas';
import { CHILD_THREAD_READ_ONLY_ERROR } from '~/agents/guard';

export type DraftEditDeps = Pick<MessageMethods, 'getMessage' | 'saveMessage'> & {
  /** True when the conversation is a subagent thread the user may only read. */
  isWriteBlocked?: (conversationId: string) => Promise<boolean>;
};

export type DraftEditContext = Parameters<MessageMethods['saveMessage']>[0];

export type DraftEditInput = {
  messageId: string;
  index: unknown;
  original: unknown;
  updated: unknown;
};

export type DraftEditResult =
  | { status: 200; body: TEditDraftResponse }
  | { status: 400 | 404 | 409 | 422; body: { error: string; reason?: DraftBodyError } };

type TextPart = { type: 'text'; text: string };

const isTextPart = (part: unknown): part is TextPart =>
  typeof part === 'object' &&
  part != null &&
  (part as { type?: unknown }).type === 'text' &&
  typeof (part as { text?: unknown }).text === 'string';

const readRequest = (input: DraftEditInput): Omit<TEditDraftRequest, 'messageId'> | null => {
  const { index, original, updated } = input;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    return null;
  }
  if (typeof original !== 'string' || typeof updated !== 'string') {
    return null;
  }
  return { index, original, updated };
};

/** The message with one text replaced: a content part when the draft lives in one, else `text`. */
const withDraftText = (
  message: IMessage,
  partIndex: number | undefined,
  text: string,
): Pick<IMessage, 'text' | 'content'> => {
  if (partIndex == null) {
    return { text, content: message.content };
  }
  return {
    text: message.text,
    content: (message.content ?? []).map((part, index) =>
      index === partIndex && isTextPart(part) ? { ...part, text } : part,
    ),
  };
};

/**
 * Saves the user's edit to one draft block of their own message. The stored draft must still
 * hold `original`, so an editor opened on older text gets a 409 instead of overwriting newer
 * text; a body that is blank or would close the draft early gets a 422.
 */
export async function editDraft(
  deps: DraftEditDeps,
  context: DraftEditContext,
  input: DraftEditInput,
): Promise<DraftEditResult> {
  const request = readRequest(input);
  if (!request) {
    return { status: 400, body: { error: 'Invalid request parameters' } };
  }

  const reason = getDraftBodyError(request.updated);
  if (reason) {
    return { status: 422, body: { error: 'Draft text cannot be saved', reason } };
  }

  const message = await deps.getMessage({ user: context.userId, messageId: input.messageId });
  if (!message) {
    return { status: 404, body: { error: 'Message not found' } };
  }

  if (await deps.isWriteBlocked?.(message.conversationId)) {
    return { status: 409, body: { error: CHILD_THREAD_READ_ONLY_ERROR } };
  }

  const drafts = findMessageDrafts({
    text: message.text,
    content: message.content?.map((part) => (isTextPart(part) ? part : null)),
  });
  const draft = drafts[request.index];
  if (!draft) {
    return { status: 400, body: { error: 'Draft index out of bounds' } };
  }

  const text = replaceDraftBody(draft.text, draft, request.original, request.updated);
  if (text == null) {
    return { status: 409, body: { error: 'Draft changed since it was opened' } };
  }

  const partIndex = draft.source === 'content' ? draft.partIndex : undefined;
  const saved = await deps.saveMessage(
    context,
    {
      messageId: message.messageId,
      conversationId: message.conversationId,
      user: context.userId,
      ...withDraftText(message, partIndex, text),
    },
    { context: 'POST /api/messages/draft/:messageId' },
  );
  if (!saved) {
    return { status: 404, body: { error: 'Message not found' } };
  }

  return {
    status: 200,
    body: {
      conversationId: saved.conversationId,
      content: saved.content as TEditDraftResponse['content'],
      text: saved.text ?? '',
    },
  };
}
