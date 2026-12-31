import { Types } from 'mongoose';
import { logger } from '@librechat/data-schemas';
import { Run, Providers, GraphEvents } from '@librechat/agents';
import { AIMessage, ToolMessage, HumanMessage } from '@librechat/agents/langchain/messages';
import {
  Tools,
  Permissions,
  ErrorTypes,
  MemoryScope,
  RetentionMode,
  EModelEndpoint,
  PermissionTypes,
  AgentCapabilities,
  MemoryAccess,
} from 'librechat-data-provider';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { FiltersConfig } from 'librechat-data-provider';
import type { RuntimeProviderName } from '@librechat/agents';
import type { IUser, IRole } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { ServerRequest } from '~/types';
import {
  processMemory,
  selectMemoryWindow,
  memoryInstructions,
  MEMORY_REVIEW_REMINDER,
  formatMemoryContext,
  createMemoryProcessor,
  linkMemoryAbort,
  createMemoryTool,
  getMemoryAgentId,
  getRequestMemories,
  resolveMemoryAgent,
  loadRequestMemories,
  buildInlineMemoryTool,
  createDeleteMemoryTool,
  invalidateRequestMemories,
  agentHasInlineMemoryTools,
  getMemoryAccess,
  mergeMemoryValue,
  createMemoryLedger,
  compactMemories,
  parseCompactedMemories,
  takeFinishedMemory,
  memoryExampleTurns,
} from './memory';
import { GenerationJobManager } from '~/stream/GenerationJobManager';
import Tokenizer from '~/utils/tokenizer';

jest.mock('~/middleware/access', () => ({
  checkAccess: jest.fn().mockResolvedValue(true),
}));
jest.mock('~/stream/GenerationJobManager');

const mockCreateSafeUser = jest.fn((user) => ({
  id: user?.id,
  email: user?.email,
  name: user?.name,
  username: user?.username,
}));

const mockResolveHeaders = jest.fn((opts) => {
  const headers = opts.headers || {};
  const user = opts.user || {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    let resolved = value as string;
    resolved = resolved.replace(/\$\{(\w+)\}/g, (_match, envVar) => process.env[envVar] || '');
    resolved = resolved.replace(/\{\{LIBRECHAT_USER_EMAIL\}\}/g, user.email || '');
    resolved = resolved.replace(/\{\{LIBRECHAT_USER_ID\}\}/g, user.id || '');
    result[key] = resolved;
  }
  return result;
});

type HeaderCarrier = { defaultHeaders?: Record<string, string> };
const mockResolveConfigHeaders = jest.fn(
  (opts: {
    llmConfig?: { configuration?: HeaderCarrier; clientOptions?: HeaderCarrier };
    user?: { id?: string; email?: string };
  }) => {
    const cfg = opts?.llmConfig;
    if (cfg?.configuration?.defaultHeaders != null) {
      cfg.configuration.defaultHeaders = mockResolveHeaders({
        headers: cfg.configuration.defaultHeaders,
        user: opts.user,
      });
    }
    if (cfg?.clientOptions?.defaultHeaders != null) {
      cfg.clientOptions.defaultHeaders = mockResolveHeaders({
        headers: cfg.clientOptions.defaultHeaders,
        user: opts.user,
      });
    }
  },
);

jest.mock('~/utils', () => ({
  Tokenizer: {
    getTokenCount: jest.fn(() => 10),
  },
  createSafeUser: (user: unknown) => mockCreateSafeUser(user),
  getSafeErrorMetadata: (error: unknown) => ({
    type:
      error != null && typeof error === 'object' && (error as { name?: unknown }).name === 'Error'
        ? 'Error'
        : 'Object',
  }),
  resolveConfigHeaders: (opts: unknown) => mockResolveConfigHeaders(opts as never),
}));

const { createSafeUser } = jest.requireMock('~/utils');

beforeEach(() => {
  jest.spyOn(Run, 'create').mockImplementation(
    () =>
      ({
        processStream: jest.fn(() => Promise.resolve('success')),
      }) as never,
  );
});

function createTestUser(overrides: Partial<IUser> = {}): IUser {
  return {
    _id: new Types.ObjectId(),
    id: new Types.ObjectId().toString(),
    username: 'testuser',
    email: 'test@example.com',
    name: 'Test User',
    avatar: 'https://example.com/avatar.png',
    provider: 'email',
    role: 'user',
    createdAt: new Date('2021-01-01'),
    updatedAt: new Date('2021-01-01'),
    emailVerified: true,
    ...overrides,
  } as IUser;
}

describe('Memory attachment generation fencing', () => {
  it('emits artifacts with the generation epoch that started memory processing', async () => {
    const memoryArtifact = {
      type: 'update' as const,
      key: 'response_style',
      value: 'concise',
    };
    const processStream = jest.fn(async () => {
      const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
      runConfig.customHandlers[GraphEvents.TOOL_END].handle(
        GraphEvents.TOOL_END,
        {
          output: {
            tool_call_id: 'memory-call-1',
            artifact: { [Tools.memory]: memoryArtifact },
          },
        },
        {
          run_id: 'response-1',
          thread_id: 'conversation-1',
        },
      );
      return 'success';
    });
    (Run.create as jest.Mock).mockReturnValueOnce({ processStream });

    const [, runMemory] = await createMemoryProcessor({
      res: {
        headersSent: true,
        write: jest.fn(),
      } as unknown as Response,
      userId: 'user-1',
      messageId: 'response-1',
      conversationId: 'conversation-1',
      streamId: 'conversation-1',
      jobCreatedAt: 1234,
      memoryMethods: {
        setMemory: jest.fn(),
        deleteMemory: jest.fn(),
        getUserMemories: jest.fn().mockResolvedValue([]),
        getFormattedMemories: jest.fn().mockResolvedValue({
          withKeys: '',
          withoutKeys: '',
          totalTokens: 0,
        }),
      },
    });

    await runMemory!([]);

    expect(GenerationJobManager.emitChunk).toHaveBeenCalledWith(
      'conversation-1',
      {
        event: 'attachment',
        data: {
          type: Tools.memory,
          toolCallId: 'memory-call-1',
          messageId: 'response-1',
          conversationId: 'conversation-1',
          [Tools.memory]: memoryArtifact,
        },
      },
      { expectedCreatedAt: 1234 },
    );
  });
});

describe('linkMemoryAbort', () => {
  it('cancels extraction when the reply is stopped', () => {
    const reply = new AbortController();
    const { signal } = linkMemoryAbort(reply.signal);
    reply.abort();
    expect(signal.aborted).toBe(true);
  });

  it('keeps extraction running when the job aborts after the reply settled', () => {
    const reply = new AbortController();
    const { signal, detach } = linkMemoryAbort(reply.signal);
    detach();
    reply.abort();
    expect(signal.aborted).toBe(false);
  });

  it('starts cancelled when the reply is already stopped', () => {
    const reply = new AbortController();
    reply.abort();
    expect(linkMemoryAbort(reply.signal).signal.aborted).toBe(true);
  });
});

describe('Memory run usage and cancellation', () => {
  const createRunner = async () => {
    const [, runMemory] = await createMemoryProcessor({
      res: { headersSent: true, write: jest.fn() } as unknown as Response,
      userId: 'user-1',
      messageId: 'response-1',
      conversationId: 'conversation-1',
      config: { llmConfig: { provider: Providers.OPENROUTER, model: 'memory-model' } as never },
      memoryMethods: {
        setMemory: jest.fn(),
        deleteMemory: jest.fn(),
        getUserMemories: jest.fn().mockResolvedValue([]),
        getFormattedMemories: jest.fn().mockResolvedValue({
          withKeys: '',
          withoutKeys: '',
          totalTokens: 0,
        }),
      },
    });
    return runMemory!;
  };

  it('collects the usage of each model call in the memory run', async () => {
    const processStream = jest.fn(async () => {
      const runConfig = (Run.create as jest.Mock).mock.lastCall[0];
      runConfig.customHandlers[GraphEvents.CHAT_MODEL_END].handle(GraphEvents.CHAT_MODEL_END, {
        output: { usage_metadata: { input_tokens: 40, output_tokens: 5 } },
      });
      return 'success';
    });
    (Run.create as jest.Mock).mockReturnValueOnce({ processStream });
    const collectedUsage: UsageMetadata[] = [];

    await (
      await createRunner()
    )([], undefined, undefined, undefined, undefined, collectedUsage);

    expect(collectedUsage).toEqual([
      {
        input_tokens: 40,
        output_tokens: 5,
        model: 'memory-model',
        provider: Providers.OPENROUTER,
        runId: expect.any(String),
      },
    ]);
  });

  it('stops with the reply: passes the signal and resolves quietly on abort', async () => {
    const controller = new AbortController();
    const processStream = jest.fn(
      (_inputs: unknown, config: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          config.signal.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    );
    (Run.create as jest.Mock).mockReturnValueOnce({ processStream });
    const errorSpy = jest.spyOn(logger, 'error');

    const pending = (await createRunner())([], undefined, undefined, controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();

    await expect(pending).resolves.toBeUndefined();
    expect(processStream.mock.calls[0][1].signal).toBe(controller.signal);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('Memory Agent Header Resolution', () => {
  let testUser: IUser;
  let mockRes: Response;
  let mockMemoryMethods: {
    setMemory: jest.Mock;
    deleteMemory: jest.Mock;
    getFormattedMemories: jest.Mock;
  };

  beforeEach(() => {
    process.env.CUSTOM_API_KEY = 'sk-custom-test-key';
    process.env.TEST_CUSTOM_API_KEY = 'sk-custom-test-key';

    testUser = createTestUser({
      id: 'user-123',
      email: 'test@example.com',
    });

    mockRes = {
      write: jest.fn(),
      end: jest.fn(),
      headersSent: false,
    } as unknown as Response;

    mockMemoryMethods = {
      setMemory: jest.fn(),
      deleteMemory: jest.fn(),
      getFormattedMemories: jest.fn(() =>
        Promise.resolve({
          withKeys: 'formatted memories',
          withoutKeys: 'memories without keys',
          totalTokens: 100,
        }),
      ),
    };

    jest.clearAllMocks();
  });

  afterEach(() => {
    delete process.env.CUSTOM_API_KEY;
    delete process.env.TEST_CUSTOM_API_KEY;
  });

  it('should resolve environment variables in custom endpoint headers', async () => {
    const llmConfig = {
      provider: 'custom' as RuntimeProviderName,
      model: 'gpt-4o-mini',
      configuration: {
        defaultHeaders: {
          'x-custom-api-key': '${CUSTOM_API_KEY}',
          'api-key': '${TEST_CUSTOM_API_KEY}',
        },
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'test memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
    expect(runConfig.graphConfig.llmConfig.configuration.defaultHeaders).toEqual({
      'x-custom-api-key': 'sk-custom-test-key',
      'api-key': 'sk-custom-test-key',
    });
  });

  it('should resolve user placeholders in custom endpoint headers', async () => {
    const llmConfig = {
      provider: 'custom' as RuntimeProviderName,
      model: 'gpt-4o-mini',
      configuration: {
        defaultHeaders: {
          'X-User-Identifier': '{{LIBRECHAT_USER_EMAIL}}',
          'X-User-ID': '{{LIBRECHAT_USER_ID}}',
        },
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'test memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
      tenantId: 'request-tenant',
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
    expect(runConfig.graphConfig.llmConfig.configuration.defaultHeaders).toEqual({
      'X-User-Identifier': 'test@example.com',
      'X-User-ID': 'user-123',
    });
    expect(mockResolveConfigHeaders).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'request-tenant' }),
    );
  });

  it('should handle mixed environment variables and user placeholders', async () => {
    const llmConfig = {
      provider: 'custom' as RuntimeProviderName,
      model: 'gpt-4o-mini',
      configuration: {
        defaultHeaders: {
          'x-custom-api-key': '${CUSTOM_API_KEY}',
          'X-User-Identifier': '{{LIBRECHAT_USER_EMAIL}}',
          'X-Application-Identifier': 'LibreChat - Test',
        },
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'test memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
    expect(runConfig.graphConfig.llmConfig.configuration.defaultHeaders).toEqual({
      'x-custom-api-key': 'sk-custom-test-key',
      'X-User-Identifier': 'test@example.com',
      'X-Application-Identifier': 'LibreChat - Test',
    });
  });

  it('should resolve env vars when user is undefined', async () => {
    const llmConfig = {
      provider: 'custom' as RuntimeProviderName,
      model: 'gpt-4o-mini',
      configuration: {
        defaultHeaders: {
          'x-custom-api-key': '${CUSTOM_API_KEY}',
        },
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'test memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: undefined,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
    expect(runConfig.graphConfig.llmConfig.configuration.defaultHeaders).toEqual({
      'x-custom-api-key': 'sk-custom-test-key',
    });
  });

  it('should not throw when llmConfig has no configuration', async () => {
    const llmConfig = {
      provider: Providers.OPENAI,
      model: 'gpt-4o-mini',
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'test memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
    expect(runConfig.graphConfig.llmConfig.configuration).toBeUndefined();
  });

  it('should use createSafeUser to sanitize user data', async () => {
    const userWithSensitiveData = createTestUser({
      id: 'user-123',
      email: 'test@example.com',
      password: 'sensitive-password',
      refreshToken: 'sensitive-token',
    } as unknown as Partial<IUser>);

    const llmConfig = {
      provider: Providers.OPENAI,
      model: 'gpt-4o-mini',
      configuration: {
        defaultHeaders: {
          'X-User-ID': '{{LIBRECHAT_USER_ID}}',
        },
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'test memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: userWithSensitiveData,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();

    // Verify createSafeUser was used - the user object passed to Run.create should not have sensitive fields
    const safeUser = createSafeUser(userWithSensitiveData);
    expect(safeUser).not.toHaveProperty('password');
    expect(safeUser).not.toHaveProperty('refreshToken');
    expect(safeUser).toHaveProperty('id');
    expect(safeUser).toHaveProperty('email');
  });

  it('should include instructions in user message for Bedrock provider', async () => {
    const llmConfig = {
      provider: Providers.BEDROCK,
      model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
    };

    const { HumanMessage } = await import('@librechat/agents/langchain/messages');
    const testMessage = new HumanMessage('test chat content');

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [testMessage],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    // For Bedrock, instructions should NOT be passed to graphConfig
    expect(runConfig.graphConfig.instructions).toBeUndefined();
    expect(runConfig.graphConfig.additional_instructions).toBeUndefined();

    const { processStream } = (Run.create as jest.Mock).mock.results[0].value;
    const [{ messages }] = processStream.mock.calls[0];
    const examples = memoryExampleTurns();
    expect(messages).toHaveLength(examples.length + 1);
    expect(messages[0].content).toBe(
      `test instructions\n\n# Existing memory:\nexisting memory\n\n${examples[0].content}`,
    );
    expect(messages[messages.length - 1].content).toBe(
      `test chat content\n\n${MEMORY_REVIEW_REMINDER}`,
    );
  });

  it('should pass instructions to graphConfig for non-Bedrock providers', async () => {
    const llmConfig = {
      provider: Providers.OPENAI,
      model: 'gpt-4o-mini',
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    // For non-Bedrock providers, instructions should be passed to graphConfig
    expect(runConfig.graphConfig.instructions).toBe('test instructions');
    expect(runConfig.graphConfig.additional_instructions).toBeDefined();
  });

  it('should set temperature to 1 for Bedrock with thinking enabled', async () => {
    const llmConfig = {
      provider: Providers.BEDROCK,
      model: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
      temperature: 0.7,
      additionalModelRequestFields: {
        thinking: {
          type: 'enabled',
          budget_tokens: 5000,
        },
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    expect(runConfig.graphConfig.llmConfig.temperature).toBe(1);
  });

  it('should not modify temperature for Bedrock without thinking enabled', async () => {
    const llmConfig = {
      provider: Providers.BEDROCK,
      model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
      temperature: 0.7,
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    expect(runConfig.graphConfig.llmConfig.temperature).toBe(0.7);
  });

  it('should remove temperature for Anthropic with thinking enabled', async () => {
    const llmConfig = {
      provider: Providers.ANTHROPIC,
      model: 'claude-sonnet-4-20250514',
      temperature: 0.7,
      thinking: {
        type: 'enabled',
        budget_tokens: 5000,
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    expect(runConfig.graphConfig.llmConfig.temperature).toBeUndefined();
    expect(runConfig.graphConfig.llmConfig.thinking).toEqual({
      type: 'enabled',
      budget_tokens: 5000,
    });
  });

  it.each([
    [Providers.ANTHROPIC, 'claude-haiku-5-5'],
    [Providers.ANTHROPIC, 'claude-sonnet-5-5'],
    [Providers.ANTHROPIC, 'claude-opus-4-7'],
    [Providers.BEDROCK, 'anthropic.claude-sonnet-5-v1:0'],
  ])(
    'should omit sampling parameters for %s model %s that rejects them',
    async (provider, model) => {
      await processMemory({
        res: mockRes,
        userId: 'user-123',
        setMemory: mockMemoryMethods.setMemory,
        deleteMemory: mockMemoryMethods.deleteMemory,
        messages: [],
        memory: 'existing memory',
        messageId: 'msg-123',
        conversationId: 'conv-123',
        validKeys: ['preferences'],
        instructions: 'test instructions',
        llmConfig: { provider, model, topP: 0.9, topK: 40 },
        user: testUser,
      });

      const { llmConfig: sent } = (Run.create as jest.Mock).mock.calls[0][0].graphConfig;
      expect(sent.model).toBe(model);
      expect(sent.temperature).toBeUndefined();
      expect(sent.topP).toBeUndefined();
      expect(sent.topK).toBeUndefined();
    },
  );

  it('should omit temperature and nested sampling fields for Bedrock models that reject them even with thinking', async () => {
    const additionalModelRequestFields = {
      thinking: { type: 'adaptive' },
      top_k: 40,
      top_p: 0.9,
      temperature: 0.5,
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig: {
        provider: Providers.BEDROCK,
        model: 'us.anthropic.claude-sonnet-5-v1:0',
        additionalModelRequestFields,
      } as Record<string, unknown>,
      user: testUser,
    });

    const { llmConfig: sent } = (Run.create as jest.Mock).mock.calls[0][0].graphConfig;
    expect(sent.temperature).toBeUndefined();
    expect(sent.additionalModelRequestFields).toEqual({
      thinking: { type: 'adaptive' },
    });
    expect(additionalModelRequestFields).toEqual({
      thinking: { type: 'adaptive' },
      top_k: 40,
      top_p: 0.9,
      temperature: 0.5,
    });
  });

  it('should drop additionalModelRequestFields when stripping sampling params leaves it empty', async () => {
    const additionalModelRequestFields = { top_k: 40 };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig: {
        provider: Providers.BEDROCK,
        model: 'anthropic.claude-sonnet-5-v1:0',
        additionalModelRequestFields,
      } as Record<string, unknown>,
      user: testUser,
    });

    const { llmConfig: sent } = (Run.create as jest.Mock).mock.calls[0][0].graphConfig;
    expect(sent.temperature).toBeUndefined();
    expect(sent.additionalModelRequestFields).toBeUndefined();
    expect(additionalModelRequestFields).toEqual({ top_k: 40 });
  });

  it('should strip sampling fields from Anthropic invocationKwargs without mutating caller config', async () => {
    const invocationKwargs = {
      temperature: 0.5,
      top_p: 0.9,
      top_k: 40,
      metadata: { user_id: 'user-123' },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig: {
        provider: Providers.ANTHROPIC,
        model: 'claude-opus-4-7',
        invocationKwargs,
      } as Record<string, unknown>,
      user: testUser,
    });

    const { llmConfig: sent } = (Run.create as jest.Mock).mock.calls[0][0].graphConfig;
    expect(sent.temperature).toBeUndefined();
    expect(sent.invocationKwargs).toEqual({
      metadata: { user_id: 'user-123' },
    });
    expect(invocationKwargs).toEqual({
      temperature: 0.5,
      top_p: 0.9,
      top_k: 40,
      metadata: { user_id: 'user-123' },
    });
  });

  it('should strip sampling parameters for Anthropic with adaptive thinking enabled', async () => {
    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig: {
        provider: Providers.ANTHROPIC,
        model: 'claude-opus-4-6',
        topP: 0.9,
        topK: 40,
        thinking: { type: 'adaptive' },
      } as Record<string, unknown>,
      user: testUser,
    });

    const { llmConfig: sent } = (Run.create as jest.Mock).mock.calls[0][0].graphConfig;
    expect(sent.temperature).toBeUndefined();
    expect(sent.topP).toBeUndefined();
    expect(sent.topK).toBeUndefined();
    expect(sent.thinking).toEqual({ type: 'adaptive' });
  });

  it('should not modify temperature for Anthropic without thinking enabled', async () => {
    const llmConfig = {
      provider: Providers.ANTHROPIC,
      model: 'claude-sonnet-4-20250514',
      temperature: 0.7,
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    expect(runConfig.graphConfig.llmConfig.temperature).toBe(0.7);
  });

  it('should not modify temperature for Anthropic with thinking type not enabled', async () => {
    const llmConfig = {
      provider: Providers.ANTHROPIC,
      model: 'claude-sonnet-4-20250514',
      temperature: 0.7,
      thinking: {
        type: 'disabled',
      },
    };

    await processMemory({
      res: mockRes,
      userId: 'user-123',
      setMemory: mockMemoryMethods.setMemory,
      deleteMemory: mockMemoryMethods.deleteMemory,
      messages: [],
      memory: 'existing memory',
      messageId: 'msg-123',
      conversationId: 'conv-123',
      validKeys: ['preferences'],
      instructions: 'test instructions',
      llmConfig,
      user: testUser,
    });

    expect(Run.create as jest.Mock).toHaveBeenCalled();
    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];

    expect(runConfig.graphConfig.llmConfig.temperature).toBe(0.7);
  });
});

describe('createMemoryTool tokenLimit enforcement', () => {
  it('serializes parallel set_memory calls so they cannot collectively exceed tokenLimit', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    /** ~100 tokens; two of these (≈200) exceed the 150 limit, but each fits alone. */
    const value = 'word '.repeat(100).trim();
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
      totalTokens: 0,
    });

    await Promise.all([tool.invoke({ key: 'k1', value }), tool.invoke({ key: 'k2', value })]);

    /** Only the first write is committed; the second is rejected against the
     *  updated running total instead of the stale construction-time total. */
    expect(setMemory).toHaveBeenCalledTimes(1);
  });

  it('allows sequential writes that each fit within the remaining capacity', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const value = 'word '.repeat(10).trim();
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      tokenLimit: 1000,
      totalTokens: 0,
    });

    await tool.invoke({ key: 'k1', value });
    await tool.invoke({ key: 'k2', value });

    expect(setMemory).toHaveBeenCalledTimes(2);
  });

  it('stores the real token count for a long value written before the tokenizer loads', async () => {
    const tokenizer = Tokenizer as unknown as {
      tokenizersCache: Record<string, unknown>;
      loadingPromises: Record<string, unknown>;
    };
    delete tokenizer.tokenizersCache.o200k_base;
    delete tokenizer.loadingPromises.o200k_base;
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    /** Over the 4 KiB slice length, where the cold-start estimate is the byte length. */
    const value = 'The user prefers concise answers about gardening. '.repeat(100).trim();
    const tool = createMemoryTool({ userId: 'user-1', setMemory, tokenLimit: 5000 });

    await tool.invoke({ key: 'k1', value });

    const count = await Tokenizer.createExactTokenCounter('o200k_base');
    expect(setMemory).toHaveBeenCalledWith(expect.objectContaining({ tokenCount: count(value) }));
    expect(count(value)).toBeLessThan(Buffer.byteLength(value, 'utf8') / 2);
  });

  it('rejects values longer than charLimit without writing', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const tool = createMemoryTool({ userId: 'user-1', setMemory, charLimit: 10 });

    await tool.invoke({ key: 'k1', value: 'this value is far longer than ten characters' });

    expect(setMemory).not.toHaveBeenCalled();
  });

  it('treats a repeat write to the same key as a replacement, not an addition', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    /** ~100 tokens; two distinct keys would exceed the 150 limit, but rewriting
     *  the same key only replaces its value and must stay within the cap. */
    const value = 'word '.repeat(100).trim();
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
      totalTokens: 0,
    });

    await tool.invoke({ key: 'k1', value });
    await tool.invoke({ key: 'k1', value: `${value} again`, replace: true });

    expect(setMemory).toHaveBeenCalledTimes(2);
  });

  it('does not write a fact that is already saved', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const tool = createMemoryTool({ userId: 'user-1', setMemory });

    await tool.invoke({ key: 'personal_info', value: "The user's name is Imtiaz." });
    await tool.invoke({ key: 'personal_info', value: "The user's name is Imtiaz" });

    expect(setMemory).toHaveBeenCalledTimes(1);
  });

  it('treats a persisted key as a replacement in a new tool instance', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    /** ~100 tokens; adding this value to its previous version would exceed the
     *  limit, while replacing it correctly remains within the limit. */
    const value = 'word '.repeat(100).trim();
    const firstTool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
    });

    await firstTool.invoke({ key: 'k1', value });

    const secondTool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
      totalTokens: 100,
      tokenCountsByKey: new Map([['k1', 100]]),
    });

    await secondTool.invoke({ key: 'k1', value, replace: true });

    expect(setMemory).toHaveBeenCalledTimes(2);
  });

  it('fires onWrite after a successful set, but not when the write fails', async () => {
    const onWrite = jest.fn();
    const okTool = createMemoryTool({
      userId: 'user-1',
      setMemory: jest.fn().mockResolvedValue({ ok: true }),
      onWrite,
    });
    await okTool.invoke({ key: 'k1', value: 'a fact' });
    expect(onWrite).toHaveBeenCalledTimes(1);

    onWrite.mockClear();
    const failTool = createMemoryTool({
      userId: 'user-1',
      setMemory: jest.fn().mockResolvedValue({ ok: false }),
      onWrite,
    });
    await failTool.invoke({ key: 'k1', value: 'a fact' });
    expect(onWrite).not.toHaveBeenCalled();
  });

  it('fires onWrite after a successful delete', async () => {
    const onWrite = jest.fn();
    const tool = createDeleteMemoryTool({
      userId: 'user-1',
      deleteMemory: jest.fn().mockResolvedValue({ ok: true }),
      onWrite,
    });

    await tool.invoke({ key: 'k1' });

    expect(onWrite).toHaveBeenCalledTimes(1);
  });
});

describe('memory token limit guidance', () => {
  it('describes the aggregate limit and never reports negative remaining capacity', async () => {
    const [, process] = await createMemoryProcessor({
      res: { headersSent: false, write: jest.fn() } as unknown as Response,
      userId: 'user-1',
      messageId: 'message-1',
      conversationId: 'conversation-1',
      config: { tokenLimit: 100 },
      memoryMethods: {
        setMemory: jest.fn().mockResolvedValue({ ok: true }),
        deleteMemory: jest.fn().mockResolvedValue({ ok: true }),
        getUserMemories: jest.fn().mockResolvedValue([]),
        getFormattedMemories: jest.fn().mockResolvedValue({
          withKeys: 'existing memory',
          withoutKeys: 'existing memory',
          totalTokens: 150,
          tokenCountsByKey: new Map([['preferences', 150]]),
        }),
      },
    });

    await process!([]);

    const runCalls = (Run.create as jest.Mock).mock.calls;
    const runConfig = runCalls[runCalls.length - 1][0];
    expect(runConfig.graphConfig.instructions).toContain(
      'Maximum 100 tokens across all memory values.',
    );
    expect(runConfig.graphConfig.additional_instructions).toContain('Remaining capacity: 0 tokens');
  });
});

describe('buildInlineMemoryTool content filtering', () => {
  it('keeps a legacy-only message filter scoped to ingress messages', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const req = {
      config: {
        endpoints: {
          [EModelEndpoint.agents]: {
            capabilities: [AgentCapabilities.memory],
          },
        },
        memory: {
          disabled: false,
        },
        messageFilter: {
          pii: {
            customPatterns: [
              {
                id: 'organization-token',
                label: 'secret token',
                regex: 'ORG-[A-Z]+',
              },
            ],
          },
        },
      },
      user: {
        id: 'user-1',
        personalization: {
          memories: true,
        },
      },
    } as ServerRequest;

    const memoryTool = await buildInlineMemoryTool({
      toolName: 'set_memory',
      req,
      agent: {
        tools: [AgentCapabilities.memory],
      },
      userId: 'user-1',
      memoryMethods: {
        setMemory,
        deleteMemory: jest.fn(),
        getFormattedMemories: jest.fn().mockResolvedValue({ totalTokens: 0 }),
      },
      getRoleByName: jest.fn(),
    });

    expect(memoryTool).not.toBeNull();
    await memoryTool?.func({ key: 'preferences', value: 'Keep ORG-SECRET' });

    expect(setMemory).toHaveBeenCalledTimes(1);
    expect(setMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'preferences',
        value: 'Keep ORG-SECRET',
      }),
    );
  });
});

describe('buildInlineMemoryTool stored keys', () => {
  const build = async (getFormattedMemories: jest.Mock) => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const req = {
      config: {
        endpoints: { [EModelEndpoint.agents]: { capabilities: [AgentCapabilities.memory] } },
        memory: { disabled: false },
      },
      user: { id: 'user-1', personalization: { memories: true } },
    } as ServerRequest;
    const memoryTool = await buildInlineMemoryTool({
      toolName: 'set_memory',
      req,
      agent: { tools: [AgentCapabilities.memory] },
      userId: 'user-1',
      memoryMethods: { setMemory, deleteMemory: jest.fn(), getFormattedMemories },
      getRoleByName: jest.fn(),
    });
    return { setMemory, memoryTool };
  };

  it('updates a stored key that predates the format rule without a token limit', async () => {
    const getFormattedMemories = jest.fn().mockResolvedValue({
      withKeys: '',
      withoutKeys: '',
      totalTokens: 4,
      tokenCountsByKey: new Map([['work-info', 4]]),
    });
    const { setMemory, memoryTool } = await build(getFormattedMemories);

    await memoryTool?.func({ key: 'preferences', value: 'Tea' });

    await memoryTool?.func({ key: 'work-info', value: 'Works on backend' });
    const refused = await memoryTool?.func({ key: 'home-info', value: 'Lives by the sea' });

    expect(refused[0]).toContain('Invalid key "home-info"');
    expect(setMemory.mock.calls.map(([{ key }]) => key)).toEqual(['preferences', 'work-info']);
  });

  it('adds to what is stored under the key instead of replacing it', async () => {
    const { setMemory, memoryTool } = await build(
      jest.fn().mockResolvedValue({
        totalTokens: 4,
        tokenCountsByKey: new Map([['preferences', 4]]),
        valuesByKey: new Map([['preferences', 'Likes tea.']]),
      }),
    );

    await memoryTool?.func({ key: 'preferences', value: 'Likes chess.' });

    expect(setMemory).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'preferences', value: 'Likes tea. Likes chess.' }),
    );
  });

  it('reports a failed write, not an invalid key, when the stored keys could not be read', async () => {
    const { setMemory, memoryTool } = await build(
      jest
        .fn()
        .mockResolvedValue({ totalTokens: 0, tokenCountsByKey: new Map(), readFailed: true }),
    );
    const result = await memoryTool?.func({ key: 'work-info', value: 'Works on backend' });
    expect(result[0]).toBe('Error setting memory for key "work-info"');
    expect(setMemory).not.toHaveBeenCalled();
  });
});

describe('buildInlineMemoryTool token limit across tool rounds', () => {
  const createStore = (entries: [string, number][]) => {
    const counts = new Map(entries);
    return {
      counts,
      setMemory: jest.fn(async ({ key, tokenCount }) => {
        counts.set(key, tokenCount);
        return { ok: true };
      }),
      deleteMemory: jest.fn(async ({ key }) => ({ ok: counts.delete(key) })),
      getFormattedMemories: jest.fn(async () => ({
        withKeys: '',
        withoutKeys: '',
        totalTokens: [...counts.values()].reduce((sum, count) => sum + count, 0),
        tokenCountsByKey: new Map(counts),
      })),
    };
  };
  const createRequest = (tokenLimit: number) =>
    ({
      config: {
        endpoints: { [EModelEndpoint.agents]: { capabilities: [AgentCapabilities.memory] } },
        memory: { disabled: false, tokenLimit },
      },
      user: { id: 'user-1', personalization: { memories: true } },
    }) as ServerRequest;
  const build = (
    toolName: string,
    req: ServerRequest,
    memoryMethods: ReturnType<typeof createStore>,
  ) =>
    buildInlineMemoryTool({
      toolName,
      req,
      agent: { tools: [AgentCapabilities.memory] },
      userId: 'user-1',
      memoryMethods: memoryMethods as never,
      getRoleByName: jest.fn(),
    });

  it('measures a save against the total left by a delete in the same batch', async () => {
    const store = createStore([['preferences', 20]]);
    const req = createRequest(20);
    const [remove, save] = await Promise.all([
      build('delete_memory', req, store),
      build('set_memory', req, store),
    ]);

    await Promise.all([
      remove?.func({ key: 'preferences' }),
      save?.func({ key: 'interests', value: 'Likes chess' }),
    ]);

    expect([...store.counts.keys()]).toEqual(['interests']);
  });

  it('does not let saves from separate tool instances pass the limit together', async () => {
    const store = createStore([]);
    /** Room for one of the two values, not both. */
    const req = createRequest(3);
    const first = await build('set_memory', req, store);
    const second = await build('set_memory', req, store);

    await Promise.all([
      first?.func({ key: 'interests', value: 'Likes chess' }),
      second?.func({ key: 'hobbies', value: 'Likes chess' }),
    ]);

    expect([...store.counts.keys()]).toEqual(['interests']);
  });
});

describe('buildInlineMemoryTool read failure', () => {
  it('refuses a limited write when current usage could not be read', async () => {
    const setMemory = jest.fn();
    const getFormattedMemories = jest.fn().mockResolvedValue({
      withKeys: undefined,
      withoutKeys: undefined,
      totalTokens: 0,
      readFailed: true,
    });
    const req = {
      config: {
        endpoints: { [EModelEndpoint.agents]: { capabilities: [AgentCapabilities.memory] } },
        memory: { disabled: false, tokenLimit: 100 },
      },
      user: { id: 'user-1', personalization: { memories: true } },
    } as ServerRequest;

    const memoryTool = await buildInlineMemoryTool({
      toolName: 'set_memory',
      req,
      agent: { tools: [AgentCapabilities.memory] },
      userId: 'user-1',
      memoryMethods: { setMemory, deleteMemory: jest.fn(), getFormattedMemories },
      getRoleByName: jest.fn(),
    });

    expect(memoryTool).toBeNull();
    expect(getFormattedMemories).toHaveBeenCalledTimes(1);
    expect(setMemory).not.toHaveBeenCalled();
  });
});

describe('agentHasInlineMemoryTools', () => {
  it('returns false for a nullish agent', () => {
    expect(agentHasInlineMemoryTools(null)).toBe(false);
    expect(agentHasInlineMemoryTools(undefined)).toBe(false);
  });

  it('honors an explicit memoryToolsRegistered flag over the raw marker', () => {
    /** Initialized config whose registration was denied (memoryAvailable false)
     *  but whose raw `memory` marker survived in tools must not be treated as
     *  memory-enabled. */
    expect(agentHasInlineMemoryTools({ memoryToolsRegistered: false, tools: ['memory'] })).toBe(
      false,
    );
    expect(agentHasInlineMemoryTools({ memoryToolsRegistered: true, tools: [] })).toBe(true);
  });

  it('falls back to the raw memory marker when no flag is present', () => {
    expect(agentHasInlineMemoryTools({ tools: ['memory'] })).toBe(true);
    expect(agentHasInlineMemoryTools({ tools: [{ name: 'memory' }] })).toBe(true);
    expect(agentHasInlineMemoryTools({ tools: ['execute_code'] })).toBe(false);
    expect(agentHasInlineMemoryTools({ tools: [] })).toBe(false);
  });
});

describe('formatMemoryContext', () => {
  it('distinguishes unavailable memory from an eligible empty store', () => {
    expect(formatMemoryContext(undefined)).toBeUndefined();
    expect(formatMemoryContext('')).toBe(memoryInstructions);
    expect(memoryInstructions).toMatch(/persistent memory.*across conversations/i);
    expect(memoryInstructions).not.toContain('automatically stores');
    expect(memoryInstructions).not.toContain('No existing memories');
    expect(memoryInstructions).not.toMatch(/librechat/i);
  });

  it('omits the empty-store notice when the caller opts out of announcing it', () => {
    expect(formatMemoryContext('', { announceEmpty: false })).toBeUndefined();
    expect(formatMemoryContext(undefined, { announceEmpty: false })).toBeUndefined();
    expect(formatMemoryContext('name: Danny', { announceEmpty: false })).toBe(
      `${memoryInstructions}\n\n# Existing memory about the user:\nname: Danny`,
    );
  });

  it('includes existing memories without losing the capability guidance', () => {
    expect(formatMemoryContext('name: Danny')).toBe(
      `${memoryInstructions}\n\n# Existing memory about the user:\nname: Danny`,
    );
  });
});

describe('getMemoryAccess', () => {
  const tool = { id: 'agent', tools: ['memory'] };
  const plain = { id: 'agent', tools: [] };
  const { read, none } = MemoryAccess;
  const first = { first: true };
  const other = { first: false };

  /** What an agent may do in a run of the person, and in one of an API key. */
  it.each([
    ['the memory tool', tool, first, 'edit', 'edit'],
    ['the memory tool', tool, other, 'edit', 'edit'],
    ['read', { ...plain, memory_access: read }, first, 'read', 'read'],
    ['read', { ...plain, memory_access: read }, other, 'read', 'read'],
    ['read and the memory tool', { ...tool, memory_access: read }, first, 'edit', 'edit'],
    ['none', { ...plain, memory_access: none }, first, 'none', 'none'],
    ['none and the memory tool', { ...tool, memory_access: none }, first, 'none', 'none'],
    ['none and the memory tool', { ...tool, memory_access: none }, other, 'none', 'none'],
    [
      'a tool the person may not use',
      { ...tool, memoryToolsRegistered: false },
      other,
      'none',
      'none',
    ],
    /** Whoever holds an API key may be a stranger, so its owner has to choose first. */
    ['nothing', plain, first, 'read', 'none'],
    ['null', { ...plain, memory_access: null }, first, 'read', 'none'],
    ['nothing', plain, other, 'none', 'none'],
    ['nothing, with the automatic step on', plain, { ...other, extracts: true }, 'read', 'none'],
    [
      'none, with the automatic step on',
      { ...plain, memory_access: none },
      { ...first, extracts: true },
      'none',
      'none',
    ],
  ])('for an agent with %s (%#)', (_name, agent, run, person, key) => {
    expect(getMemoryAccess(agent, { ...run, reader: 'person' })).toBe(person);
    expect(getMemoryAccess(agent, { ...run, reader: 'key' })).toBe(key);
  });
});

describe('createMemoryProcessor read failure', () => {
  it('skips extraction and reads again later in the request', async () => {
    const req = {};
    const getFormattedMemories = jest.fn().mockResolvedValue({
      withKeys: undefined,
      withoutKeys: undefined,
      totalTokens: 0,
      readFailed: true,
    });
    const result = await createMemoryProcessor({
      req,
      res: { headersSent: false, write: jest.fn() } as unknown as Response,
      userId: 'user-1',
      messageId: 'message-1',
      conversationId: 'conversation-1',
      memoryMethods: {
        setMemory: jest.fn(),
        deleteMemory: jest.fn(),
        getUserMemories: jest.fn(),
        getFormattedMemories,
      },
    });
    expect(result).toEqual([undefined, undefined]);
    await expect(
      getRequestMemories({ req, userId: 'user-1', getFormattedMemories }),
    ).resolves.toMatchObject({ readFailed: true, withKeys: undefined, withoutKeys: undefined });
    expect(getFormattedMemories).toHaveBeenCalledTimes(2);
    expect(Run.create).not.toHaveBeenCalled();
  });
});

describe('loadRequestMemories', () => {
  it('returns the saved values, so a turn without the memory step can pick the relevant ones', async () => {
    const valuesByKey = new Map([['work', 'Teaches physics.']]);
    const getFormattedMemories = jest
      .fn()
      .mockResolvedValue({ withKeys: 'keyed', withoutKeys: 'plain', valuesByKey });
    await expect(
      loadRequestMemories({ req: {}, userId: 'user-1', getFormattedMemories }),
    ).resolves.toEqual({ withKeys: 'keyed', withoutKeys: 'plain', valuesByKey });
  });
});

describe('resolveMemoryAgent', () => {
  const memories = { withKeys: 'k', withoutKeys: 'tea: yes', totalTokens: 3 };
  const refused = () =>
    Promise.reject(new Error(JSON.stringify({ type: ErrorTypes.ENDPOINT_ADDRESS_BLOCKED })));

  it('reads what is stored when the endpoint of the memory agent is refused', async () => {
    const getFormattedMemories = jest.fn().mockResolvedValue(memories);
    const params = { req: {}, userId: 'user-1', getFormattedMemories };

    await expect(resolveMemoryAgent(Promise.resolve({ id: 'a' }), params)).resolves.toEqual({
      agent: { id: 'a' },
    });
    expect(getFormattedMemories).not.toHaveBeenCalled();
    await expect(resolveMemoryAgent(refused(), params)).resolves.toEqual({
      memories: { withKeys: 'k', withoutKeys: 'tea: yes' },
    });
    await expect(resolveMemoryAgent(Promise.reject(new Error('other')), params)).rejects.toThrow(
      'other',
    );
  });

  it('leaves the turn without memories when they cannot be loaded', async () => {
    const getFormattedMemories = jest.fn().mockRejectedValue(new Error('down'));
    const params = { req: {}, userId: 'user-1', getFormattedMemories };
    await expect(resolveMemoryAgent(refused(), params)).resolves.toEqual({ memories: undefined });
  });
});

describe('buildInlineMemoryTool in temporary chats', () => {
  const build = (toolName: string, body: { isTemporary?: boolean }) =>
    buildInlineMemoryTool({
      toolName,
      req: {
        body,
        user: createTestUser(),
        config: {
          memory: {},
          endpoints: { [EModelEndpoint.agents]: { capabilities: [AgentCapabilities.memory] } },
        },
      } as unknown as ServerRequest,
      agent: { id: 'agent_memory', memoryToolsRegistered: true },
      userId: 'user-1',
      memoryMethods: {
        setMemory: jest.fn(),
        deleteMemory: jest.fn(),
        getFormattedMemories: jest
          .fn()
          .mockResolvedValue({ withKeys: '', withoutKeys: '', totalTokens: 0 }),
      },
      getRoleByName: jest.fn().mockResolvedValue({
        permissions: {
          [PermissionTypes.MEMORIES]: {
            [Permissions.USE]: true,
            [Permissions.CREATE]: true,
            [Permissions.UPDATE]: true,
          },
        },
      } as unknown as IRole),
    });

  it.each(['set_memory', 'delete_memory'])('withholds %s only there', async (toolName) => {
    await expect(build(toolName, { isTemporary: true })).resolves.toBeNull();
    await expect(build(toolName, {})).resolves.toMatchObject({ name: toolName });
  });
});

describe('getRequestMemories caching', () => {
  it('memoizes per request, then re-fetches after invalidation', async () => {
    const getFormattedMemories = jest
      .fn()
      .mockResolvedValue({ withKeys: '', withoutKeys: '', totalTokens: 10 });
    const req = {};

    await getRequestMemories({ req, userId: 'user-1', getFormattedMemories });
    await getRequestMemories({ req, userId: 'user-1', getFormattedMemories });
    /** A second memory-enabled agent in the same run reuses the first fetch. */
    expect(getFormattedMemories).toHaveBeenCalledTimes(1);

    /** A successful inline write invalidates the cache so a later tool round in
     *  the same response re-reads the post-write usage total. */
    invalidateRequestMemories(req);
    await getRequestMemories({ req, userId: 'user-1', getFormattedMemories });
    expect(getFormattedMemories).toHaveBeenCalledTimes(2);
  });

  it('caches and invalidates per partition', async () => {
    const getFormattedMemories = jest
      .fn()
      .mockResolvedValue({ withKeys: '', withoutKeys: '', totalTokens: 10 });
    const req = {};

    await getRequestMemories({ req, userId: 'user-1', getFormattedMemories });
    await getRequestMemories({ req, userId: 'user-1', agentId: 'agent_a', getFormattedMemories });
    await getRequestMemories({ req, userId: 'user-1', agentId: 'agent_a', getFormattedMemories });
    /** Personal pool and agent partition are distinct cache entries. */
    expect(getFormattedMemories).toHaveBeenCalledTimes(2);
    expect(getFormattedMemories).toHaveBeenLastCalledWith({
      userId: 'user-1',
      agentId: 'agent_a',
    });

    /** Invalidating one partition leaves the other cached. */
    invalidateRequestMemories(req, 'agent_a');
    await getRequestMemories({ req, userId: 'user-1', getFormattedMemories });
    expect(getFormattedMemories).toHaveBeenCalledTimes(2);
    await getRequestMemories({ req, userId: 'user-1', agentId: 'agent_a', getFormattedMemories });
    expect(getFormattedMemories).toHaveBeenCalledTimes(3);
  });
});

describe('getRequestMemories after a failed read', () => {
  const stored = { withKeys: '', withoutKeys: '', totalTokens: 10 };

  it.each([
    ['rejected', () => Promise.reject(new Error('read failed'))],
    ['reported as failed', () => Promise.resolve({ ...stored, readFailed: true })],
  ])('reads again when the earlier read %s', async (_case, fail) => {
    const getFormattedMemories = jest.fn().mockImplementationOnce(fail).mockResolvedValue(stored);
    const req = {};
    const read = () => getRequestMemories({ req, userId: 'user-1', getFormattedMemories });

    await read().catch(() => undefined);

    await expect(read()).resolves.toEqual(stored);
  });
});

describe('getMemoryAgentId', () => {
  it('resolves the agent partition only for memory_scope "agent"', () => {
    expect(getMemoryAgentId({ id: 'agent_a', memory_scope: MemoryScope.agent })).toBe('agent_a');
    expect(getMemoryAgentId({ id: 'agent_a', memory_scope: MemoryScope.user })).toBeUndefined();
    expect(getMemoryAgentId({ id: 'agent_a' })).toBeUndefined();
    expect(getMemoryAgentId({ memory_scope: MemoryScope.agent })).toBeUndefined();
    expect(getMemoryAgentId(null)).toBeUndefined();
  });

  it('strips runtime id suffixes so added-conversation runs share the persisted partition', () => {
    expect(getMemoryAgentId({ id: 'agent_a____1', memory_scope: MemoryScope.agent })).toBe(
      'agent_a',
    );
  });
});

describe('mergeMemoryValue', () => {
  it('adds a new fact after what is saved', () => {
    expect(mergeMemoryValue("The user's name is Imtiaz.", 'The user is 30 years old.')).toBe(
      "The user's name is Imtiaz. The user is 30 years old.",
    );
  });

  it('adds a full stop between facts when the saved one has none', () => {
    expect(mergeMemoryValue('Name is Imtiaz', 'Born on 5 March 1995.')).toBe(
      'Name is Imtiaz. Born on 5 March 1995.',
    );
  });

  it('keeps the saved value when the fact is already there', () => {
    const saved = "The user's name is Imtiaz. The user is 30 years old.";
    expect(mergeMemoryValue(saved, 'the user is 30 years old')).toBe(saved);
  });

  it('takes a rewrite that already contains the saved value', () => {
    expect(
      mergeMemoryValue("The user's name is Imtiaz.", "The user's name is Imtiaz. Born in 1995."),
    ).toBe("The user's name is Imtiaz. Born in 1995.");
  });

  it('uses the new fact when nothing is saved', () => {
    expect(mergeMemoryValue(undefined, ' A fact. ')).toBe('A fact.');
  });
});

describe('createMemoryTool merging', () => {
  it('keeps the name when the age is saved under the same key', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      valuesByKey: new Map([['personal_info', "The user's name is Imtiaz."]]),
      tokenCountsByKey: new Map([['personal_info', 7]]),
      totalTokens: 7,
    });

    await tool.invoke({ key: 'personal_info', value: 'The user is 30 years old.' });
    await tool.invoke({ key: 'personal_info', value: 'The user was born on 5 March 1995.' });

    expect(setMemory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: 'personal_info',
        value:
          "The user's name is Imtiaz. The user is 30 years old. The user was born on 5 March 1995.",
      }),
    );
  });

  it('replaces the key when replace is set', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      valuesByKey: new Map([['work_info', 'The user is a lecturer at Rajshahi University.']]),
    });

    await tool.invoke({
      key: 'work_info',
      value: 'The user is a physics lecturer at Chittagong University.',
      replace: true,
    });

    expect(setMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        value: 'The user is a physics lecturer at Chittagong University.',
      }),
    );
  });

  it('compacts saved memories and retries when a write would pass the limit', async () => {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    const ledger = createMemoryLedger({
      totalTokens: 140,
      tokenCountsByKey: new Map([['context', 140]]),
      valuesByKey: new Map([['context', 'word '.repeat(140).trim()]]),
    });
    const compact = jest.fn(async () => {
      ledger.totalTokens = 10;
      ledger.tokensByKey.set('context', 10);
      ledger.valuesByKey.set('context', 'A short summary.');
      return true;
    });
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
      ledger,
      compact,
    });

    await tool.invoke({ key: 'personal_info', value: 'word '.repeat(30).trim() });

    expect(compact).toHaveBeenCalledTimes(1);
    expect(setMemory).toHaveBeenCalledWith(expect.objectContaining({ key: 'personal_info' }));
  });

  it('frees a deleted key in the shared ledger', async () => {
    const ledger = createMemoryLedger({
      totalTokens: 100,
      tokenCountsByKey: new Map([['k1', 100]]),
      valuesByKey: new Map([['k1', 'old']]),
    });
    const deleteTool = createDeleteMemoryTool({
      userId: 'user-1',
      deleteMemory: jest.fn().mockResolvedValue({ ok: true }),
      ledger,
    });

    await deleteTool.invoke({ key: 'k1' });

    expect(ledger.totalTokens).toBe(0);
    expect(ledger.valuesByKey.has('k1')).toBe(false);
  });
});

describe('parseCompactedMemories', () => {
  const current = new Map([
    ['personal_info', 'a'],
    ['work_info', 'b'],
  ]);

  it('reads a fenced JSON reply and keeps only known keys', () => {
    const text = '```json\n{"personal_info": "Name is Imtiaz.", "secret": "x"}\n```';
    expect(parseCompactedMemories(text, current)).toEqual(
      new Map([['personal_info', 'Name is Imtiaz.']]),
    );
  });

  it('returns undefined for a reply that is not JSON', () => {
    expect(parseCompactedMemories('NONE', current)).toBeUndefined();
  });
});

describe('compactMemories', () => {
  it('writes the shorter profile the model returns', async () => {
    jest.spyOn(Run, 'create').mockImplementation(
      () =>
        ({
          processStream: jest.fn(() =>
            Promise.resolve([
              { type: 'text', text: '{"personal_info": "Name is Imtiaz. Born 5 March 1995."}' },
            ]),
          ),
        }) as never,
    );
    const long = 'The user is called Imtiaz. '.repeat(20).trim();
    const ledger = createMemoryLedger({
      totalTokens: 120,
      tokenCountsByKey: new Map([['personal_info', 120]]),
      valuesByKey: new Map([['personal_info', long]]),
    });
    const setMemory = jest.fn().mockResolvedValue({ ok: true });

    const compacted = await compactMemories({
      ledger,
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
      conversationId: 'conv-1',
      llmConfig: { provider: Providers.OPENAI, model: 'gemma-4' },
    });

    expect(compacted).toBe(true);
    expect(setMemory).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'personal_info',
        value: 'Name is Imtiaz. Born 5 March 1995.',
      }),
    );
    expect(ledger.totalTokens).toBeLessThan(120);
  });

  it('keeps memories when the model returns nothing shorter', async () => {
    jest.spyOn(Run, 'create').mockImplementation(
      () =>
        ({
          processStream: jest.fn(() => Promise.resolve([{ type: 'text', text: 'NONE' }])),
        }) as never,
    );
    const ledger = createMemoryLedger({
      totalTokens: 5,
      tokenCountsByKey: new Map([['personal_info', 5]]),
      valuesByKey: new Map([['personal_info', 'Name is Imtiaz.']]),
    });
    const setMemory = jest.fn();

    const compacted = await compactMemories({
      ledger,
      userId: 'user-1',
      setMemory,
      tokenLimit: 150,
      conversationId: 'conv-1',
      llmConfig: { provider: Providers.OPENAI, model: 'gemma-4' },
    });

    expect(compacted).toBe(false);
    expect(setMemory).not.toHaveBeenCalled();
  });
});

describe('takeFinishedMemory', () => {
  it('returns the result of extraction that already finished', async () => {
    const done = Promise.resolve(['attachment']);
    await done;
    await expect(takeFinishedMemory(done)).resolves.toEqual(['attachment']);
  });

  it('does not wait for extraction that is still running', async () => {
    let resolve: (value: string[]) => void = () => undefined;
    const running = new Promise<string[]>((r) => {
      resolve = r;
    });
    const started = Date.now();
    await expect(takeFinishedMemory(running)).resolves.toBeUndefined();
    expect(Date.now() - started).toBeLessThan(50);
    resolve([]);
  });

  it('returns undefined without a promise', async () => {
    await expect(takeFinishedMemory(null)).resolves.toBeUndefined();
  });
});

describe('memory model-bound content preflight', () => {
  const res = {
    write: jest.fn(),
    end: jest.fn(),
    headersSent: false,
  } as unknown as Response;
  const setMemory = jest.fn().mockResolvedValue({ ok: true });
  const deleteMemory = jest.fn().mockResolvedValue({ ok: true });
  const baseArgs = {
    res,
    userId: 'user-1',
    setMemory,
    deleteMemory,
    messages: [],
    memory: '',
    messageId: 'message-1',
    conversationId: 'conversation-1',
    instructions: 'Safe memory instructions',
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('blocks a canonical memory key before creating a model run', async () => {
    const rawValue = 'PRIVATE-MEMORY-KEY';

    await processMemory({
      ...baseArgs,
      memory: `1. ["key": "${rawValue}"]. ["value": "safe"]`,
      memoryEntries: [{ key: rawValue, value: 'safe' }],
      filters: {
        memories: {
          pii: {
            fields: ['key'],
            starterPatterns: [],
            customPatterns: [{ id: 'private', label: 'private value', regex: rawValue }],
          },
        },
      },
    });

    expect(Run.create).not.toHaveBeenCalled();
  });

  it('conservatively checks flattened memory for direct callers without canonical rows', async () => {
    const rawValue = 'PRIVATE-FLATTENED-KEY';

    await processMemory({
      ...baseArgs,
      memory: `["key": "${rawValue}"]`,
      filters: {
        memories: {
          pii: {
            fields: ['key'],
            starterPatterns: [],
            customPatterns: [{ id: 'private', label: 'private value', regex: rawValue }],
          },
        },
      },
    });

    expect(Run.create).not.toHaveBeenCalled();
  });

  it('checks human input and agent configuration without classifying model output as submitted', async () => {
    const rawValue = 'PRIVATE-MEMORY-INPUT';
    const filters: FiltersConfig = {
      messages: {
        pii: {
          fields: ['text'],
          starterPatterns: [],
          customPatterns: [{ id: 'private', label: 'private value', regex: rawValue }],
        },
      },
    };

    await processMemory({
      ...baseArgs,
      messages: [new HumanMessage(rawValue)],
      filters,
    });
    expect(Run.create).not.toHaveBeenCalled();

    jest.clearAllMocks();
    await processMemory({
      ...baseArgs,
      messages: [new AIMessage(rawValue)],
      filters,
    });
    expect(Run.create).toHaveBeenCalledTimes(1);
  });

  it('uses role-preserving inspection messages for a flattened memory prompt', async () => {
    const rawValue = 'PRIVATE-MEMORY-MODEL-OUTPUT';
    const filters: FiltersConfig = {
      messages: {
        pii: {
          fields: ['text'],
          starterPatterns: [],
          customPatterns: [{ id: 'private', label: 'private value', regex: rawValue }],
        },
      },
    };

    await processMemory({
      ...baseArgs,
      messages: [new HumanMessage(`# Current Chat:\n\nAI: ${rawValue}`)],
      inspectionMessages: [new HumanMessage('Safe user input'), new AIMessage(rawValue)],
      filters,
    });

    expect(Run.create).toHaveBeenCalledTimes(1);
  });

  it('fails closed when canonical memory rows cannot be loaded under active policy', async () => {
    const getUserMemories = jest.fn().mockRejectedValue(new Error('database unavailable'));

    await expect(
      createMemoryProcessor({
        res,
        userId: 'user-1',
        messageId: 'message-1',
        conversationId: 'conversation-1',
        filters: {
          memories: {
            pii: {
              fields: ['key'],
              starterPatterns: ['sk_prefix'],
            },
          },
        },
        memoryMethods: {
          setMemory,
          deleteMemory,
          getUserMemories,
          getFormattedMemories: jest.fn().mockResolvedValue({
            withKeys: 'formatted memory',
            withoutKeys: 'memory',
            totalTokens: 1,
          }),
        },
      }),
    ).rejects.toThrow('database unavailable');
    expect(getUserMemories).toHaveBeenCalledTimes(1);
    expect(Run.create).not.toHaveBeenCalled();
  });
});

describe('automatic memory canonical token trust', () => {
  const token = `[EMAIL_1_${'a'.repeat(32)}]`;
  const filters: FiltersConfig = {
    messages: {
      pii: {
        fields: ['text', 'content_part'],
        starterPatterns: [],
        customPatterns: [{ id: 'hex', label: 'Credential', regex: '[a-f0-9]{32}' }],
      },
    },
  };
  it.each([true, false])('admits only verified generated tokens, trusted: %s', async (trusted) => {
    await processMemory({
      res: {} as Response,
      userId: 'owner',
      messageId: 'response',
      conversationId: 'conversation',
      messages: [new HumanMessage(token)],
      inspectionMessages: [new HumanMessage(token)],
      privateTextTokens: trusted ? new Set([token]) : undefined,
      memory: '',
      instructions: 'Extract explicitly requested memories',
      filters,
      setMemory: jest.fn(),
      deleteMemory: jest.fn(),
    });
    expect(Run.create).toHaveBeenCalledTimes(trusted ? 1 : 0);
  });
  it('still rejects raw credentials surrounding a trusted token', async () => {
    await processMemory({
      res: {} as Response,
      userId: 'owner',
      messageId: 'response',
      conversationId: 'conversation',
      messages: [new HumanMessage(`${token} ${'b'.repeat(32)}`)],
      privateTextTokens: new Set([token]),
      memory: '',
      instructions: 'Extract',
      filters,
      setMemory: jest.fn(),
      deleteMemory: jest.fn(),
    });
    expect(Run.create).not.toHaveBeenCalled();
  });
});

it('does not invoke automatic extraction when its generation has already aborted', async () => {
  const controller = new AbortController();
  controller.abort();
  await processMemory({
    res: {} as Response,
    userId: 'owner',
    messageId: 'response',
    conversationId: 'conversation',
    messages: [new HumanMessage('Safe')],
    memory: '',
    instructions: 'Extract',
    signal: controller.signal,
    setMemory: jest.fn(),
    deleteMemory: jest.fn(),
  });
  expect(Run.create).not.toHaveBeenCalled();
});

it('forwards generation cancellation into the automatic memory SDK run', async () => {
  const controller = new AbortController();
  const processStream = jest.fn(async () => 'success');
  (Run.create as jest.Mock).mockReturnValueOnce({ processStream });
  await processMemory({
    res: {} as Response,
    userId: 'owner',
    messageId: 'response',
    conversationId: 'conversation',
    messages: [new HumanMessage('Safe')],
    memory: '',
    instructions: 'Extract',
    signal: controller.signal,
    setMemory: jest.fn(),
    deleteMemory: jest.fn(),
  });
  expect(processStream).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ signal: controller.signal }),
  );
});

describe('processMemory review reminder', () => {
  it('appends the reminder after the transcript for non-Bedrock providers', async () => {
    await processMemory({
      res: {} as Response,
      userId: 'owner',
      messageId: 'response',
      conversationId: 'conversation',
      messages: [new HumanMessage('# Current Chat:\n\nHuman: What are my campaigns?')],
      memory: '',
      instructions: 'Extract',
      llmConfig: { provider: Providers.OPENAI, model: 'gpt-4o-mini' },
      setMemory: jest.fn(),
      deleteMemory: jest.fn(),
    });

    const runConfig = (Run.create as jest.Mock).mock.calls[0][0];
    expect(runConfig.graphConfig.instructions).toBe('Extract');
    const { processStream } = (Run.create as jest.Mock).mock.results[0].value;
    const [{ messages }] = processStream.mock.calls[0];
    expect(messages).toHaveLength(memoryExampleTurns().length + 1);
    expect(messages[messages.length - 1].content).toBe(
      `# Current Chat:\n\nHuman: What are my campaigns?\n\n${MEMORY_REVIEW_REMINDER}`,
    );
  });
});

describe('selectMemoryWindow', () => {
  const toolTurn = () => [
    new HumanMessage('I just joined BdREN. Whom should I email, and draft it for me.'),
    new AIMessage({
      content: [{ type: 'text', text: '' }],
      tool_calls: [{ id: 't1', name: 'institution_kb', args: { query: 'team directory' } }],
    }),
    new ToolMessage({ tool_call_id: 't1', content: '| 1 | CEO | ceo@bdren.net.bd |\n'.repeat(50) }),
    new ToolMessage({ tool_call_id: 't2', content: 'Network availability report' }),
    new AIMessage('Here is a draft: Dear Mr. Sayem, ...'),
  ];

  it('always ends at the latest user message after a turn with tool calls', () => {
    const latest = new HumanMessage(
      'We call everyone except the CEO, CMO and CFO "Vai", in emails too.',
    );
    const window = selectMemoryWindow([...toolTurn(), latest], 5);
    expect(window[window.length - 1]).toBe(latest);
  });

  it('leaves out tool calls and tool results', () => {
    const window = selectMemoryWindow([...toolTurn(), new HumanMessage('Thanks')], 5);
    expect(window.map((message) => message.getType())).toEqual(['human', 'ai', 'human']);
    expect(window.some((message) => String(message.content).includes('ceo@bdren'))).toBe(false);
  });

  it('keeps short conversations whole', () => {
    const messages = [new HumanMessage('hi'), new AIMessage('hello')];
    expect(selectMemoryWindow(messages, 5)).toEqual(messages);
  });

  const toolCall = (id: string, name: string) =>
    new AIMessage({ content: '', tool_calls: [{ id, name, args: {} }] });
  const toolResult = (id: string, content: string) =>
    new ToolMessage({ content, tool_call_id: id });
  const contents = (messages: BaseMessage[]) => messages.map((message) => message.content);

  it('drops tool exchanges so the window keeps the user turns', () => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('How many rows for Canada?'),
        toolCall('1', 'submit_query'),
        toolResult('1', '{"query_id":"q1"}'),
        toolCall('2', 'get_query_status'),
        toolResult('2', '{"state":"FINISHED"}'),
        toolCall('3', 'get_query_results'),
        toolResult('3', '[[95820092]]'),
        new AIMessage('Canada has 95,820,092 rows.'),
        new HumanMessage('Remember that I work on org 499'),
      ],
      5,
    );

    expect(contents(window)).toEqual([
      'How many rows for Canada?',
      'Canada has 95,820,092 rows.',
      'Remember that I work on org 499',
    ]);
  });

  it('counts only conversational messages toward the window size', () => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('Message 1'),
        new AIMessage('Response 1'),
        toolCall('1', 'lookup'),
        toolResult('1', 'payload one'),
        toolCall('2', 'lookup'),
        toolResult('2', 'payload two'),
        new HumanMessage('Message 2'),
      ],
      3,
    );

    expect(contents(window)).toEqual(['Message 1', 'Response 1', 'Message 2']);
  });

  it('keeps the last conversational messages when the tail is all tool exchanges', () => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('Message 1'),
        new AIMessage('Response 1'),
        new HumanMessage('Message 2'),
        toolCall('1', 'lookup'),
        toolResult('1', 'payload one'),
        toolCall('2', 'lookup'),
        toolResult('2', 'payload two'),
      ],
      2,
    );

    expect(contents(window)).toEqual(['Response 1', 'Message 2']);
  });

  it('keeps the newest messages when the window has no user message', () => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('Message 1'),
        new AIMessage('Step 1'),
        new AIMessage('Step 2'),
        new AIMessage('Step 3'),
        new AIMessage('Step 4'),
      ],
      3,
    );

    expect(contents(window)).toEqual(['Step 2', 'Step 3', 'Step 4']);
  });

  it('keeps a short reply together with the assistant message it answers', () => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('Message 1'),
        new AIMessage('Should I remember that you prefer metric units?'),
        new HumanMessage('Yes'),
      ],
      2,
    );

    expect(contents(window)).toEqual(['Should I remember that you prefer metric units?', 'Yes']);
  });

  it('returns every conversational message when the window is larger than the history', () => {
    const messages = [new AIMessage('Welcome!'), new HumanMessage('Hi')];

    const window = selectMemoryWindow(messages, 50);

    expect(window).toEqual(messages);
    expect(window[0]).toBe(messages[0]);
    expect(window[1]).toBe(messages[1]);
  });

  it.each([0, -3, Number.NaN])('keeps the whole chat for a window size of %s', (size) => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('Message 1'),
        toolCall('1', 'lookup'),
        toolResult('1', 'payload'),
        new AIMessage('Response 1'),
        new HumanMessage('Message 2'),
      ],
      size,
    );

    expect(contents(window)).toEqual(['Message 1', 'Response 1', 'Message 2']);
  });

  it('rounds a fractional window size down', () => {
    const window = selectMemoryWindow(
      [new HumanMessage('Message 1'), new AIMessage('Response 1'), new HumanMessage('Message 2')],
      2.5,
    );

    expect(contents(window)).toEqual(['Response 1', 'Message 2']);
  });

  it('returns an empty window when there is nothing conversational to review', () => {
    expect(selectMemoryWindow([], 5)).toEqual([]);
    expect(selectMemoryWindow([toolCall('1', 'lookup'), toolResult('1', 'payload')], 5)).toEqual(
      [],
    );
  });

  it('keeps the text of AI messages that also call tools, without the call payload', () => {
    const message = new AIMessage({
      content: [
        { type: 'text', text: 'Let me check the status.' },
        { type: 'tool_use', id: '1', name: 'get_query_status', input: {} },
      ],
      tool_calls: [{ id: '1', name: 'get_query_status', args: {} }],
    });

    const [, kept] = selectMemoryWindow([new HumanMessage('Status?'), message], 5);

    expect(kept._getType()).toBe('ai');
    expect(kept.content).toBe('Let me check the status.');
    expect((kept as AIMessage).tool_calls ?? []).toHaveLength(0);
  });

  it('keeps only the text of AI messages with reasoning and tool-use blocks', () => {
    const window = selectMemoryWindow(
      [
        new HumanMessage('Status?'),
        new AIMessage({
          content: [
            { type: 'thinking', thinking: 'PRIVATE-REASONING' },
            { type: 'tool_use', id: '1', name: 'get_query_status', input: {} },
          ],
        }),
        new AIMessage({
          content: [
            { type: 'thinking', thinking: 'PRIVATE-REASONING' },
            { type: 'text', text: 'It finished.' },
          ],
        }),
      ],
      5,
    );

    expect(contents(window)).toEqual(['Status?', 'It finished.']);
  });
});

describe('memory example turns', () => {
  it('shows each example as a user turn followed by its tool calls or NONE', () => {
    const turns = memoryExampleTurns();
    expect(turns.map((message) => message.getType())).toEqual([
      'human',
      'ai',
      'tool',
      'ai',
      'human',
      'ai',
      'human',
      'ai',
      'tool',
      'tool',
      'ai',
    ]);
    const firstCall = (turns[1] as AIMessage).tool_calls?.[0];
    expect(firstCall?.name).toBe('set_memory');
    expect(firstCall?.args).toEqual(expect.objectContaining({ key: 'work_info' }));
    expect((turns[2] as ToolMessage).tool_call_id).toBe(firstCall?.id);
  });

  it('puts the examples before the chat in the memory run', async () => {
    const processStream = jest.fn(() => Promise.resolve('done'));
    jest.spyOn(Run, 'create').mockImplementation(() => ({ processStream }) as never);
    const chat = new HumanMessage('# Current Chat:\n\nHuman: আমি একজন নার্স');

    await processMemory({
      res: { headersSent: false } as never,
      userId: 'user-1',
      setMemory: jest.fn(),
      deleteMemory: jest.fn(),
      messages: [chat],
      memory: '',
      messageId: 'm1',
      conversationId: 'c1',
      instructions: 'test',
      llmConfig: { provider: Providers.OPENAI, model: 'gemma-4' },
    });

    const sent = (processStream.mock.calls[0] as unknown as [{ messages: unknown[] }])[0].messages;
    expect(sent).toHaveLength(memoryExampleTurns().length + 1);
    expect((sent[sent.length - 1] as HumanMessage).content).toBe(
      `${chat.content}\n\n${MEMORY_REVIEW_REMINDER}`,
    );
  });
});

describe('temporary turns never write memories', () => {
  const piiFilters: FiltersConfig = {
    memories: {
      pii: {
        fields: ['key'],
        starterPatterns: [],
        customPatterns: [{ id: 'private', label: 'private value', regex: 'SYNTHETIC-[0-9]+' }],
      },
    },
  };

  const createProcessor = (isTemporary: boolean) => {
    const memoryMethods = {
      setMemory: jest.fn(),
      deleteMemory: jest.fn(),
      getUserMemories: jest.fn().mockResolvedValue([]),
      getFormattedMemories: jest.fn().mockResolvedValue({
        withKeys: 'preferred_name: Synthetic',
        withoutKeys: 'Synthetic',
        totalTokens: 2,
      }),
    };
    const result = createMemoryProcessor({
      req: {},
      res: { headersSent: false, write: jest.fn() } as unknown as Response,
      userId: 'user-1',
      messageId: 'message-1',
      conversationId: 'conversation-1',
      filters: piiFilters,
      isTemporary,
      memoryMethods,
    });
    return { result, memoryMethods };
  };

  const memoryRequest = ({
    isTemporary,
    retentionMode,
  }: { isTemporary?: boolean; retentionMode?: RetentionMode } = {}) =>
    ({
      config: {
        endpoints: { [EModelEndpoint.agents]: { capabilities: [AgentCapabilities.memory] } },
        memory: { disabled: false },
        ...(retentionMode != null && { interfaceConfig: { retentionMode } }),
      },
      user: { id: 'user-1', personalization: { memories: true } },
      body: { isTemporary },
    }) as ServerRequest;

  const buildTool = (toolName: string, req: ServerRequest) => {
    const memoryMethods = {
      setMemory: jest.fn().mockResolvedValue({ ok: true }),
      deleteMemory: jest.fn().mockResolvedValue({ ok: true }),
      getFormattedMemories: jest.fn().mockResolvedValue({ totalTokens: 0 }),
    };
    const tool = buildInlineMemoryTool({
      toolName,
      req,
      agent: { tools: [AgentCapabilities.memory] },
      userId: 'user-1',
      memoryMethods,
      getRoleByName: jest.fn(),
    });
    return { tool, memoryMethods };
  };

  it('gives a temporary turn the memory context without a memory processor', async () => {
    const { result, memoryMethods } = createProcessor(true);

    await expect(result).resolves.toEqual(['Synthetic', undefined]);
    expect(memoryMethods.getUserMemories).not.toHaveBeenCalled();
    expect(Run.create).not.toHaveBeenCalled();
  });

  it('still creates the memory processor for a normal turn', async () => {
    const { result, memoryMethods } = createProcessor(false);

    const [context, processor] = await result;
    expect(context).toBe('Synthetic');
    expect(typeof processor).toBe('function');
    expect(memoryMethods.getUserMemories).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['set_memory', 'a temporary chat', { isTemporary: true }],
    ['delete_memory', 'a temporary chat', { isTemporary: true }],
    ['set_memory', 'forced ephemeral retention', { retentionMode: RetentionMode.EPHEMERAL }],
    ['delete_memory', 'forced ephemeral retention', { retentionMode: RetentionMode.EPHEMERAL }],
  ])('refuses the inline %s tool in %s', async (toolName, _name, options) => {
    const { tool, memoryMethods } = buildTool(toolName, memoryRequest(options));

    await expect(tool).resolves.toBeNull();
    expect(memoryMethods.setMemory).not.toHaveBeenCalled();
    expect(memoryMethods.deleteMemory).not.toHaveBeenCalled();
  });

  it('writes through the inline set_memory tool on a normal turn', async () => {
    const { tool, memoryMethods } = buildTool('set_memory', memoryRequest({ isTemporary: false }));
    const memoryTool = await tool;

    expect(memoryTool).not.toBeNull();
    await memoryTool?.func({ key: 'preferences', value: 'Synthetic preference' });
    expect(memoryMethods.setMemory).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'preferences', value: 'Synthetic preference' }),
    );
  });

  it('deletes through the inline delete_memory tool on a normal turn', async () => {
    const { tool, memoryMethods } = buildTool('delete_memory', memoryRequest());
    const memoryTool = await tool;

    expect(memoryTool).not.toBeNull();
    await memoryTool?.func({ key: 'preferences' });
    expect(memoryMethods.deleteMemory).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'preferences' }),
    );
  });
});

describe('processMemory example leaks', () => {
  const work = 'The user is an Instructor at Sylhet Polytechnic Institute.';
  const leaked =
    'The user is an Assistant Librarian at the University of Chittagong library.\nThe user teaches physics at Khulna Zilla School.';

  /** Runs memory with a model that makes the given `set_memory` call, and returns what was saved. */
  async function save(input: string, args: { key: string; value: string; replace?: boolean }) {
    const setMemory = jest.fn().mockResolvedValue({ ok: true });
    await processMemory({
      res: { headersSent: false } as Response,
      userId: 'user-1',
      setMemory,
      deleteMemory: jest.fn(),
      messages: [new HumanMessage(`# Current Chat:\n\n${input}`)],
      memory: work,
      messageId: 'msg-1',
      conversationId: 'conv-1',
      instructions: 'test',
      valuesByKey: new Map([['work_info', work]]),
    });
    const [{ graphConfig }] = (Run.create as jest.Mock).mock.calls.slice(-1)[0];
    const [setTool] = graphConfig.tools as ReturnType<typeof createMemoryTool>[];
    const result = await setTool.invoke({
      type: 'tool_call',
      id: 'call-1',
      name: 'set_memory',
      args,
    });
    return { saved: setMemory.mock.calls.map(([call]) => call.value), result };
  }

  const khulna = 'Human: I now teach physics at Khulna Zilla School.';

  it('adds the real fact and overwrites nothing when a replace carries an example', async () => {
    const { saved } = await save(khulna, { key: 'work_info', value: leaked, replace: true });
    expect(saved).toEqual([`${work} The user teaches physics at Khulna Zilla School.`]);
  });

  it('does not repeat saved facts the model restated around the example', async () => {
    const { saved } = await save(khulna, {
      key: 'work_info',
      value: `${leaked} ${work}`,
      replace: true,
    });
    expect(saved).toEqual([`${work} The user teaches physics at Khulna Zilla School.`]);
  });

  it('saves nothing and reports nothing when the value is only an example', async () => {
    const value =
      'The user works as an Assistant Librarian at the University of Chittagong library.';
    const { saved, result } = await save(khulna, { key: 'work_info', value });
    expect(saved).toEqual([]);
    expect(result.artifact).toBeUndefined();
  });

  it('does not count the words of the assistant as the words of the user', async () => {
    const value = 'The user is a librarian.';
    const chat = 'Human: Where can I read?\nAI: Ask a librarian.\nHuman: Thanks';
    expect((await save(chat, { key: 'work_info', value })).saved).toEqual([]);
  });

  it('saves the same fact for a user who says it', async () => {
    const value = 'The user is an Assistant Librarian at the University of Chittagong.';
    const { saved } = await save('Human: ami CU library te assistant librarian', {
      key: 'work_info',
      value,
      replace: true,
    });
    expect(saved).toEqual([value]);
  });

  it('lets a rewrite keep an example-like fact that was already saved', async () => {
    const tool = createMemoryTool({
      userId: 'user-1',
      setMemory: jest.fn().mockResolvedValue({ ok: true }),
      valuesByKey: new Map([['work_info', 'The user is a Librarian at BUET.']]),
      userWords: 'I was promoted to head of section.',
    });
    const value = 'The user is a Librarian and head of section at BUET.';
    const result = await tool.invoke({
      type: 'tool_call',
      id: 'call-1',
      name: 'set_memory',
      args: { key: 'work_info', value, replace: true },
    });
    expect(result.artifact[Tools.memory].value).toBe(value);
  });
});
