const express = require('express');
const request = require('supertest');

jest.mock('@librechat/agents', () => ({
  ...jest.requireActual('@librechat/agents'),
  sleep: jest.fn(),
}));

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('../__test-utils__/playground'),
  handleDraftEdit: jest.requireActual('@librechat/api').handleDraftEdit,
  prepareToolCallPreviews: jest.fn(() => (messages) => Promise.resolve(messages)),
  createToolCallPartHandler: jest.fn(() => (_req, res) => res.status(404).end()),
  createSubagentAttachmentCallsHandler: jest.fn(() => (_req, res) => res.status(404).end()),
  rejectToolCallPreviewWrites: (_req, _res, next) => next(),
  withMessageToolCallPreviews: (_req, message) => message,
  unescapeLaTeX: jest.fn((value) => value),
  countTokens: jest.fn().mockResolvedValue(2),
  createPrivateTextView: jest.fn(() => (_req, _res, next) => next()),
  createContentFilter: jest.fn(() => (_req, _res, next) => next()),
  sendFeedbackScore: jest.fn().mockResolvedValue(undefined),
  traceIdForMessage: jest.fn((messageId) => `trace-${messageId}`),
  mergeQuotedTextForCount: jest.fn((text) => text),
  assertStoredMessageMutationAllowed: jest.fn(),
  assertChatMutationAllowed: jest.fn(),
  assertStoredMessageBranchAllowed: jest.fn(),
  mergeUserSubmittedPaths: (...lists) => [...new Set(lists.flat().filter(Boolean))],
  mergeUserSubmittedMessageFieldPaths: (...lists) => lists.flat().filter(Boolean),
  isContentFilterError: jest.fn(() => false),
  createConversationWriteGuard: jest.requireActual('../../../../packages/api/src/agents/guard')
    .createConversationWriteGuard,
  requireFeedbackEnabled: (req, res, next) => next(),
  createAcceptRatingHandler: jest.fn(() => (_req, _res, next) => next()),
  applyForcedRetention: jest.fn(),
}));

jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));

jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () => ({
  isThreadActiveForOwner: jest.fn().mockReturnValue(false),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock('~/models', () => ({
  getConvo: jest.fn(),
  getMessage: jest.fn(),
  saveMessage: jest.fn(),
}));

jest.mock('~/server/services/Artifacts/update', () => ({
  findAllArtifacts: jest.fn(),
  replaceArtifactContent: jest.fn(),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => next(),
  validateMessageReq: (req, res, next) => next(),
  configMiddleware: (req, res, next) => next(),
  sendValidationResponse: jest.fn(),
  prepareMessageRequestValidation: jest.fn(),
}));

const stored = {
  messageId: 'message-1',
  conversationId: 'conversation-1',
  text: ':::draft{kind="letter"}\nDear Sir,\n:::',
};

describe('POST /api/messages/draft/:messageId', () => {
  let app;
  const { getConvo, getMessage, saveMessage } = require('~/models');
  const { isContentFilterError, assertStoredMessageMutationAllowed } = require('@librechat/api');

  beforeAll(() => {
    const messagesRouter = require('../messages');
    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { id: 'user-1', tenantId: 'tenant-1' };
      next();
    });
    app.use('/api/messages', messagesRouter);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    getConvo.mockResolvedValue(null);
    getMessage.mockResolvedValue(stored);
    saveMessage.mockImplementation(async (_ctx, params) => params);
  });

  it("reads the caller's own message by the id in the path and saves the edit", async () => {
    const response = await request(app)
      .post('/api/messages/draft/message-1')
      .send({ index: 0, original: 'Dear Sir,', updated: 'Dear Madam,', messageId: 'other' });

    expect(response.status).toBe(200);
    expect(getMessage).toHaveBeenCalledWith({ user: 'user-1', messageId: 'message-1' });
    expect(saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' }),
      expect.objectContaining({
        messageId: 'message-1',
        user: 'user-1',
        text: ':::draft{kind="letter" edited="true"}\nDear Madam,\n:::',
      }),
      { context: 'POST /api/messages/draft/:messageId' },
    );
    expect(response.body).toEqual({
      conversationId: 'conversation-1',
      text: ':::draft{kind="letter" edited="true"}\nDear Madam,\n:::',
    });
  });

  it('passes the status of a refused edit through', async () => {
    const response = await request(app)
      .post('/api/messages/draft/message-1')
      .send({ index: 0, original: 'Dear Madam,', updated: 'Hello' });

    expect(response.status).toBe(409);
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('refuses a subagent thread the user may only read', async () => {
    getConvo.mockResolvedValueOnce({ subagentThread: { parentConversationId: 'parent-1' } });

    const response = await request(app)
      .post('/api/messages/draft/message-1')
      .send({ index: 0, original: 'Dear Sir,', updated: 'Dear Madam,' });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: jest.requireActual('@librechat/api').CHILD_THREAD_READ_ONLY_ERROR,
    });
    expect(getConvo).toHaveBeenCalledWith('user-1', 'conversation-1', { omitMessages: true });
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('refuses a conversation whose endpoint is retired', async () => {
    getConvo.mockResolvedValueOnce({ endpoint: 'assistants' });

    const response = await request(app)
      .post('/api/messages/draft/message-1')
      .send({ index: 0, original: 'Dear Sir,', updated: 'Dear Madam,' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('CONVERSATION_ENDPOINT_RETIRED');
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('refuses text the content filters block, and saves nothing', async () => {
    const refusal = { statusCode: 400, body: { error: 'blocked' } };
    assertStoredMessageMutationAllowed.mockImplementationOnce(() => {
      throw refusal;
    });
    isContentFilterError.mockReturnValueOnce(true);

    const response = await request(app)
      .post('/api/messages/draft/message-1')
      .send({ index: 0, original: 'Dear Sir,', updated: 'secret' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'blocked' });
    expect(saveMessage).not.toHaveBeenCalled();
  });
});
