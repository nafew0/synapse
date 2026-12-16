const crypto = require('crypto');
const { logger } = require('@librechat/data-schemas');
const { parseConvo, isRequestId, isPublicErrorCode } = require('librechat-data-provider');
const {
  sendEvent,
  handleError,
  toChatError,
  historyOwner,
  announceErrorTurn,
  extractTypedError,
  sanitizeMessageForTransmit,
} = require('@librechat/api');
const { saveMessage, getMessages, getConvo, stampConvoLastResponse } = require('~/models');

function parseErrorJson(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns user-safe error text: `{"type": code, "requestId"?}` (plus the flat
 * fields of known typed errors such as violations). Text that is already a
 * public code passes through; anything else is classified and logged once.
 * @param {ServerRequest | undefined} req
 * @param {unknown} text
 * @param {string} [conversationId]
 * @returns {string}
 */
const toSafeErrorText = (req, text, conversationId) => {
  const parsed = typeof text === 'string' ? parseErrorJson(text) : undefined;
  if (parsed && isPublicErrorCode(parsed.type)) {
    return JSON.stringify({
      type: parsed.type,
      ...(isRequestId(parsed.requestId) && { requestId: parsed.requestId }),
    });
  }
  const typed = typeof text === 'string' ? extractTypedError(text) : undefined;
  if (typed) {
    const requestId = isRequestId(typed.requestId) ? typed.requestId : req?.requestId;
    return JSON.stringify({ ...typed, ...(requestId && { requestId }) });
  }
  return toChatError(text, {
    route: 'sendError',
    requestId: req?.requestId,
    userId: req?.user?.id,
    conversationId,
  });
};

/**
 * Processes an error with provided options, saves the error message and sends a corresponding SSE response
 * @async
 * @param {object} req - The request.
 * @param {object} res - The response.
 * @param {object} options - The options for handling the error containing message properties.
 * @param {object} options.user - The user ID.
 * @param {string} options.sender - The sender of the message.
 * @param {string} options.conversationId - The conversation ID.
 * @param {string} options.messageId - The message ID.
 * @param {string} options.parentMessageId - The parent message ID.
 * @param {string} options.text - The error message; sanitized to a typed JSON code when `error` is set.
 * @param {boolean} options.shouldSaveMessage - [Optional] Whether the message should be saved. Default is true.
 * @param {function} callback - [Optional] The callback function to be executed.
 */
const sendError = async (req, res, options, callback) => {
  const {
    user,
    sender,
    conversationId,
    messageId,
    parentMessageId,
    text,
    shouldSaveMessage,
    ...rest
  } = options;
  const errorMessage = {
    sender,
    messageId: messageId ?? crypto.randomUUID(),
    conversationId,
    parentMessageId,
    unfinished: false,
    error: true,
    final: true,
    text,
    isCreatedByUser: false,
    ...rest,
  };
  if (errorMessage.error) {
    errorMessage.text = toSafeErrorText(req, text, conversationId);
  }
  if (callback && typeof callback === 'function') {
    await callback();
  }

  if (shouldSaveMessage) {
    const isTemporary = req?.resolvedConversation?.isTemporary ?? req?.body?.isTemporary;
    const savedError = await saveMessage(
      {
        userId: req?.user?.id,
        isTemporary,
        expiredAt: req?.resolvedConversation?.expiredAt,
        interfaceConfig: req?.config?.interfaceConfig,
      },
      { ...errorMessage, user },
      {
        context: 'api/server/utils/streamResponse.js - sendError',
      },
    );
    const conversation = await announceErrorTurn(
      { stampConvoLastResponse },
      {
        userId: historyOwner(req, user),
        conversationId,
        messageId: savedError?.messageId,
        isTemporary: isTemporary === true,
        context: 'sendError',
      },
    );
    if (conversation) {
      errorMessage.conversation = conversation;
    }
  }

  if (!errorMessage.error) {
    const requestMessage = { messageId: parentMessageId, conversationId };
    let query = [],
      convo = {};
    try {
      query = await getMessages({ ...requestMessage, user: historyOwner(req, user) });
      convo = await getConvo(historyOwner(req, user), conversationId);
    } catch (err) {
      logger.error('[sendError] Error retrieving conversation data:', err);
      convo = parseConvo(errorMessage);
    }

    return sendEvent(res, {
      final: true,
      requestMessage: sanitizeMessageForTransmit(query?.[0] ?? requestMessage),
      responseMessage: errorMessage,
      conversation: convo,
    });
  }

  handleError(res, errorMessage);
};

/**
 * Sends the response based on whether headers have been sent or not.
 * @param {ServerRequest} req - The server response.
 * @param {Express.Response} res - The server response.
 * @param {Object} data - The data to be sent.
 * @param {string} [errorMessage] - The error message, if any.
 */
const sendResponse = (req, res, data, errorMessage) => {
  if (!res.headersSent) {
    if (errorMessage) {
      return res
        .status(500)
        .json({ error: toSafeErrorText(req, errorMessage, data?.conversationId) });
    }
    return res.json(data);
  }

  if (errorMessage) {
    return sendError(req, res, { ...data, text: errorMessage });
  }
  return sendEvent(res, data);
};

module.exports = {
  toSafeErrorText,
  sendError,
  sendResponse,
};
