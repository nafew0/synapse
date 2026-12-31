jest.mock('@librechat/data-schemas', () => ({
  logger: { error: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));
jest.mock('@librechat/api', () => {
  const {
    getModelRefusalInfo,
    recordModelTruncation,
    getModelEndUsage,
    buildModelEndUsageEvent,
    captureResponseAccountingUsage,
    collectGoogleThoughtSignatures,
    editMarkedPicture,
    writeGuarded,
    getReplacer,
  } = jest.requireActual('@librechat/api');
  return {
    sendEvent: jest.fn(),
    emitEvent: jest.fn(),
    createToolExecuteHandler: jest.fn(),
    markSummarizationUsage: (usage) => usage,
    getModelRefusalInfo,
    recordModelTruncation,
    getModelEndUsage,
    buildModelEndUsageEvent,
    captureResponseAccountingUsage,
    collectGoogleThoughtSignatures,
    editMarkedPicture,
    writeGuarded,
    getReplacer,
    buildDescriptiveImageFilename: (text, prefix) => text || prefix,
  };
});
jest.mock('~/server/services/Files/Citations', () => ({
  processFileCitations: jest.fn(),
}));
jest.mock('~/server/services/Files/Code/process', () => ({
  processCodeOutput: jest.fn(),
  runPreviewFinalize: jest.fn(),
}));
jest.mock('~/server/services/Files/retention', () => ({ getRetentionExpiry: jest.fn() }));
jest.mock('~/server/services/Files/process', () => ({
  saveBase64Image: jest.fn(),
}));

const { ModelEndHandler, contextualizeModelUsage } = require('../callbacks');

const buildGraph = () => ({
  getAgentContext: () => ({
    provider: 'vertexai',
    clientOptions: { model: 'gemini-3.1-flash-lite-preview' },
  }),
});

describe('ModelEndHandler: Google thoughtSignature capture (issue #13006 follow-up)', () => {
  it('leaves usage usable when graph context is unavailable', () => {
    const usage = { input_tokens: 10, output_tokens: 5 };

    expect(contextualizeModelUsage(usage, undefined, undefined)).toEqual({
      ...usage,
      accountingIdentity: { modelSource: 'unknown' },
    });
    expect(contextualizeModelUsage(usage, undefined, null)).toEqual({
      ...usage,
      accountingIdentity: { modelSource: 'unknown' },
    });
  });

  it('captures configured provenance before billing fills the model and keeps it on repeated contextualization', () => {
    const usage = { input_tokens: 10, output_tokens: 5 };
    const context = { provider: 'bedrock', clientOptions: { model: 'configured-model' } };
    const first = contextualizeModelUsage(usage, undefined, context);
    expect(first.model).toBe('configured-model');
    expect(first.accountingIdentity).toEqual({
      model: 'configured-model',
      provider: 'bedrock',
      modelSource: 'configured',
    });
    expect(contextualizeModelUsage(first, undefined, context).accountingIdentity).toEqual(
      first.accountingIdentity,
    );
    expect(usage).not.toHaveProperty('accountingIdentity');
  });

  it('prefers the actually invoked fallback provider and model', () => {
    const usage = { input_tokens: 10, output_tokens: 5 };
    const result = contextualizeModelUsage(
      usage,
      {
        __invoked_provider: 'anthropic',
        __invoked_model: 'claude-fallback',
      },
      {
        provider: 'bedrock',
        agentId: 'agent-1',
        clientOptions: { model: 'configured-model' },
      },
    );

    expect(result).toEqual({
      ...usage,
      provider: 'anthropic',
      model: 'claude-fallback',
      agentId: 'agent-1',
      accountingIdentity: {
        model: 'claude-fallback',
        provider: 'anthropic',
        modelSource: 'runtime_reported',
      },
    });
  });

  it('prefers provider-reported model metadata over the invoked fallback model', () => {
    expect(
      contextualizeModelUsage(
        { input_tokens: 10, output_tokens: 5 },
        { ls_model_name: 'reported-model', __invoked_model: 'fallback-model' },
        { clientOptions: { model: 'configured-model' } },
      ).model,
    ).toBe('reported-model');
  });

  it('does not guess call ownership from ambiguous positional signatures', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          tool_calls: [
            { id: 'tc_a', name: 'a', args: {} },
            { id: 'tc_b', name: 'b', args: {} },
          ],
          additional_kwargs: { signatures: ['SIG_A', '', 'SIG_B'] },
        },
      },
      { ls_model_name: 'gemini-3.1-flash-lite-preview', user_id: 'u1' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({});
    expect(collectedUsage).toHaveLength(1);
  });

  it('accumulates per-id across multiple model_end events (multi-step tool turn)', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc_step1', name: 'a', args: {} }],
          additional_kwargs: {
            __gemini_function_call_thought_signatures__: { tc_step1: 'SIG_step1' },
          },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );
    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc_step2', name: 'b', args: {} }],
          additional_kwargs: {
            __gemini_function_call_thought_signatures__: { tc_step2: 'SIG_step2' },
          },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({
      calls: { tc_step1: 'SIG_step1', tc_step2: 'SIG_step2' },
    });
  });

  it('captures signed text even without token usage', async () => {
    const { AIMessage } = require('@langchain/core/messages');
    const { captureGeminiReplayParts } = require('@librechat/agents');
    const output = new AIMessage('Signed answer');
    captureGeminiReplayParts(output, [{ text: 'Signed answer', thoughtSignature: 'opaque' }]);
    const collected = {};
    await new ModelEndHandler([], collected).handle(
      'on_chat_model_end',
      { output },
      {},
      buildGraph(),
    );
    expect(collected.turns[0][0].thoughtSignature).toBe('opaque');
  });

  it('is a no-op for signatures when collectedThoughtSignatures is null', async () => {
    const collectedUsage = [];
    const handler = new ModelEndHandler(collectedUsage, null);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc1', name: 'a', args: {} }],
          additional_kwargs: { signatures: ['SIG'] },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedUsage).toHaveLength(1);
  });

  it('does not store anything when signatures field is missing (non-Vertex providers)', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          tool_calls: [{ id: 'tc1', name: 'a', args: {} }],
          additional_kwargs: {},
        },
      },
      { ls_model_name: 'gpt-4', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({});
  });

  it('does not store anything when tool_calls is missing', async () => {
    const collectedUsage = [];
    const collectedThoughtSignatures = {};
    const handler = new ModelEndHandler(collectedUsage, collectedThoughtSignatures);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
          additional_kwargs: { signatures: ['SIG_orphan'] },
        },
      },
      { ls_model_name: 'g', user_id: 'u' },
      buildGraph(),
    );

    expect(collectedThoughtSignatures).toEqual({});
  });

  it('tags the producing agent on collected + emitted usage for per-endpoint pricing', async () => {
    const collectedUsage = [];
    const emitUsage = jest.fn();
    const handler = new ModelEndHandler(collectedUsage, null, emitUsage);
    const graph = {
      getAgentContext: () => ({
        provider: 'openai',
        agentId: 'agent_sub',
        clientOptions: { model: 'gpt-4' },
      }),
    };

    await handler.handle(
      'on_chat_model_end',
      { output: { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
      { ls_model_name: 'gpt-4', run_id: 'r1', user_id: 'u1' },
      graph,
    );

    expect(collectedUsage[0].agentId).toBe('agent_sub');
    expect(collectedUsage[0].provider).toBe('openai');
    expect(collectedUsage[0].model).toBe('gpt-4');
    expect(emitUsage).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'agent_sub' }));
  });

  it('leaves usage untagged when the graph context has no agentId (single-endpoint)', async () => {
    const collectedUsage = [];
    const emitUsage = jest.fn();
    const handler = new ModelEndHandler(collectedUsage, null, emitUsage);

    await handler.handle(
      'on_chat_model_end',
      { output: { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
      { ls_model_name: 'gemini-3.1-flash-lite-preview', run_id: 'r1', user_id: 'u1' },
      buildGraph(),
    );

    expect(collectedUsage[0].agentId).toBeUndefined();
    expect(emitUsage).toHaveBeenCalledWith(expect.objectContaining({ agentId: undefined }));
  });

  it('carries the Anthropic 1-hour cache write count into collected and emitted usage', async () => {
    const collectedUsage = [];
    const emitUsage = jest.fn();
    const handler = new ModelEndHandler(collectedUsage, null, emitUsage);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: {
            input_tokens: 3510,
            output_tokens: 40,
            total_tokens: 3550,
            input_token_details: { cache_creation: 3000, cache_read: 500 },
          },
          response_metadata: {
            usage: {
              cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 },
            },
          },
        },
      },
      { ls_model_name: 'claude-sonnet-5-5', run_id: 'r1', user_id: 'u1' },
      buildGraph(),
    );

    expect(collectedUsage[0].input_token_details).toEqual({
      cache_creation: 3000,
      cache_creation_1h: 2000,
      cache_read: 500,
    });
    expect(emitUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        input_token_details: { cache_creation: 3000, cache_creation_1h: 2000, cache_read: 500 },
      }),
    );
  });

  it('throws when collectedUsage is not an array (existing contract)', () => {
    expect(() => new ModelEndHandler(null)).toThrow('collectedUsage must be an array');
  });
});

describe('ModelEndHandler: Gemini long-decode usage', () => {
  it('emits initial context input while preserving aggregate billing usage', async () => {
    const collectedUsage = [];
    const emitUsage = jest.fn();
    const handler = new ModelEndHandler(collectedUsage, null, emitUsage);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          usage_metadata: {
            input_tokens: 300,
            output_tokens: 65538,
            total_tokens: 65838,
            input_token_details: { cache_read: 250 },
          },
          response_metadata: { initial_prompt_token_count: 100 },
        },
      },
      { ls_model_name: 'gemini-4-carbon', run_id: 'r1', user_id: 'u1' },
      buildGraph(),
    );

    expect(collectedUsage[0]).toMatchObject({
      input_tokens: 300,
      output_tokens: 65538,
      total_tokens: 65838,
    });
    expect(emitUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        input_tokens: 300,
        output_tokens: 65538,
        total_tokens: 65838,
        context_input_tokens: 100,
      }),
    );
  });
});

describe('ModelEndHandler: Gemini output budget (issue #18649)', () => {
  const usage_metadata = { input_tokens: 68641, output_tokens: 65536, total_tokens: 134177 };
  const metadata = { ls_model_name: 'gemini-3-pro', user_id: 'u', run_id: 'r', thread_id: 't' };

  it('records a reasoning-only MAX_TOKENS call without failing the run', async () => {
    const collectedUsage = [];
    const truncationSink = {};
    const handler = new ModelEndHandler(collectedUsage, {}, null, truncationSink);

    await expect(
      handler.handle(
        'on_chat_model_end',
        {
          output: {
            content: '',
            usage_metadata,
            additional_kwargs: { reasoning: 'Thinking about the question...' },
            response_metadata: { index: 0, finishReason: 'MAX_TOKENS' },
          },
        },
        metadata,
        buildGraph(),
      ),
    ).resolves.toBeUndefined();

    expect(truncationSink).toEqual({ calls: { '': 'exhausted' } });
    expect(collectedUsage).toHaveLength(1);
  });

  it('clears an earlier truncation when a later call completes', async () => {
    const truncationSink = { calls: { '': 'exhausted' } };
    const handler = new ModelEndHandler([], {}, null, truncationSink);

    await handler.handle(
      'on_chat_model_end',
      { output: { content: 'Done', usage_metadata, response_metadata: { finishReason: 'STOP' } } },
      metadata,
      buildGraph(),
    );

    expect(truncationSink).toEqual({ calls: { '': 'complete' } });
  });

  it('leaves the sink to answer calls when a summarization call is truncated', async () => {
    const truncationSink = {};
    const handler = new ModelEndHandler([], {}, null, truncationSink);

    await handler.handle(
      'on_chat_model_end',
      {
        output: {
          content: '',
          usage_metadata,
          response_metadata: { finishReason: 'MAX_TOKENS' },
        },
      },
      { ...metadata, langgraph_node: 'summarize=agent_1' },
      buildGraph(),
    );

    expect(truncationSink).toEqual({});
  });
});

describe('ModelEndHandler: pictures returned on the reply', () => {
  const sharp = require('sharp');
  const { saveBase64Image } = require('~/server/services/Files/process');

  const picture = (background) =>
    sharp({ create: { width: 64, height: 48, channels: 3, background } })
      .png()
      .toBuffer();
  const toUrl = (bytes) => `data:image/png;base64,${bytes.toString('base64')}`;
  const mark = {
    kind: 'area',
    file_id: 'p1',
    page: 1,
    rect: [0, 0, 1, 1],
    note: 'Make it blue',
    label: 'Area 1',
    target: { image: { width: 64, height: 48 } },
  };

  const run = async (req, urls, res = { headersSent: false, write: jest.fn() }) => {
    const artifactPromises = [];
    const handler = new ModelEndHandler([], null, null, null, { req, res, artifactPromises });
    handler.handleInlineImages(
      { additional_kwargs: { images: urls.map((url) => ({ image_url: { url } })) } },
      { run_id: 'reply', thread_id: 'c1', provider: 'openrouter' },
    );
    return Promise.all(artifactPromises);
  };

  beforeEach(() => {
    saveBase64Image.mockReset();
    saveBase64Image.mockImplementation(async (_url, { fields }) => ({ file_id: 'new', ...fields }));
  });

  it('saves the edit of a marked picture with its version, for the first picture only', async () => {
    const [grey, blue] = await Promise.all(['#cccccc', '#2030a0'].map(picture));
    const req = {
      body: { text: '' },
      fileMarks: [mark],
      markedPicture: { file: { file_id: 'p1' }, bytes: grey },
    };
    const res = { headersSent: true, write: jest.fn() };

    const [first, second] = await run(req, [toUrl(blue), toUrl(blue)], res);

    expect(saveBase64Image).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ filename: 'Make it blue', keepSize: true }),
    );
    expect(first).toMatchObject({
      file_id: 'new',
      messageId: 'reply',
      conversationId: 'c1',
      metadata: { sourceFileId: 'p1' },
      currentVersion: {
        version: 1,
        messageId: 'reply',
        marks: [{ kind: 'area', label: 'Area 1', result: 'done' }],
        changes: [],
        check: { status: 'done' },
      },
    });
    expect(second).not.toHaveProperty('currentVersion');
    expect(res.write.mock.calls.map(([event]) => event).join('')).toContain('"sourceFileId":"p1"');
  });

  it('saves an ordinary picture as it came', async () => {
    const url = toUrl(await picture('#2030a0'));

    const [file] = await run({ body: { text: 'A lake' } }, [url]);

    expect(saveBase64Image).toHaveBeenCalledWith(url, {
      req: { body: { text: 'A lake' } },
      filename: 'A lake',
      endpoint: 'openrouter',
      context: 'image_generation',
    });
    expect(file).toEqual({ file_id: 'new', messageId: 'reply', conversationId: 'c1' });
  });
});
