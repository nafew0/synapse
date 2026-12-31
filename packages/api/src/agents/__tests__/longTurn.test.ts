import { z } from 'zod';
import { tool } from '@langchain/core/tools';
import { Run, Providers } from '@librechat/agents';
import { HumanMessage } from '@langchain/core/messages';
import type { TokenCounter } from '@librechat/agents';

interface WireBody {
  messages: { role: string; content?: string | object[] | null }[];
  tools?: object[];
}

const REQUEST = 'Make the PhD admission guide in Bangla, minimum font size 13';
const CHECKPOINT_PROMPT = 'Write a checkpoint of everything so far.';
const CHECKPOINT = 'CHECKPOINT: lookups done, facts kept';
const STEPS = 12;
const encoder = new TextEncoder();

let responseCount = 0;

function sse(delta: object, finish: string, promptTokens: number): Response {
  responseCount += 1;
  const base = {
    id: `gen-${responseCount}`,
    object: 'chat.completion.chunk',
    created: 1,
    model: 'test',
  };
  const events = [
    { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: 5,
        total_tokens: promptTokens + 5,
      },
    },
  ];
  const payload = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

const countTokens: TokenCounter = (message) =>
  Math.ceil(JSON.stringify(message.content).length / 4) + 3;
const textOf = (body: WireBody): string => JSON.stringify(body.messages);
const isCheckpointCall = (body: WireBody): boolean =>
  JSON.stringify(body.messages[body.messages.length - 1]).includes(CHECKPOINT_PROMPT);

/** One user request answered over many tool steps, with a budget that fits only a few of them. */
async function runLongTurn(checkpointWorks: boolean, history: HumanMessage[] = []) {
  const calls: WireBody[] = [];
  const checkpoints: WireBody[] = [];
  const fetchMock = async (_url: unknown, init?: { body?: unknown }): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as WireBody;
    const promptTokens = Math.round(textOf(body).length / 4);
    if (isCheckpointCall(body)) {
      checkpoints.push(body);
      return checkpointWorks
        ? sse({ role: 'assistant', content: CHECKPOINT }, 'stop', promptTokens)
        : new Response('{"error":{"message":"bad"}}', { status: 400 });
    }
    calls.push(body);
    if (calls.length > STEPS) {
      return sse({ role: 'assistant', content: 'done' }, 'stop', promptTokens);
    }
    const id = `call_${calls.length}`;
    const call = { name: 'lookup', arguments: JSON.stringify({ query: id }) };
    return sse(
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ index: 0, id, type: 'function', function: call }],
      },
      'tool_calls',
      promptTokens,
    );
  };

  const lookup = tool(async ({ query }) => `${query} ${'fact number seven. '.repeat(110)}`, {
    name: 'lookup',
    description: 'Look something up',
    schema: z.object({ query: z.string() }),
  });
  const run = await Run.create({
    runId: 'long-turn-test',
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'agent',
          provider: Providers.OPENROUTER,
          clientOptions: {
            model: 'test',
            apiKey: 'test-key',
            streaming: true,
            configuration: {
              baseURL: 'http://openrouter.invalid/api/v1',
              fetch: fetchMock as typeof fetch,
            },
            maxRetries: 0,
          },
          tools: [lookup],
          instructions: 'You are a careful assistant.',
          maxContextTokens: 3000,
          summarizationEnabled: true,
          summarizationConfig: {
            reserveRatio: 0.1,
            retainRecent: { turns: 4 },
            prompt: CHECKPOINT_PROMPT,
            updatePrompt: CHECKPOINT_PROMPT,
          },
        },
      ],
    },
    returnContent: true,
    tokenCounter: countTokens,
    indexTokenCountMap: {},
  });
  await run.processStream(
    { messages: [...history, new HumanMessage(REQUEST)] },
    {
      configurable: { thread_id: 'long-turn' },
      recursionLimit: 100,
      version: 'v2',
    },
  );
  return { calls, checkpoints };
}

function expectPairedToolCalls(body: WireBody) {
  const messages = body.messages as {
    role: string;
    tool_call_id?: string;
    tool_calls?: { id: string }[];
  }[];
  const called = messages.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []);
  const answered = messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
  expect(answered).toEqual(called);
}

describe('a single request that outgrows the context budget', () => {
  it('keeps the request in every call and checkpoints the older steps', async () => {
    const { calls, checkpoints } = await runLongTurn(true);
    expect(calls).toHaveLength(STEPS + 1);
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(textOf(checkpoints[0])).toContain('call_1 fact');
    for (const body of checkpoints) {
      expect(textOf(body)).toContain(REQUEST);
    }
    for (const body of calls) {
      expect(textOf(body).split(REQUEST)).toHaveLength(2);
      expectPairedToolCalls(body);
    }
    const last = textOf(calls[calls.length - 1]);
    expect(last).toContain(CHECKPOINT);
    expect(last).toContain(`call_${STEPS} fact`);
    expect(last).not.toContain('call_1 fact');
  });

  it('checkpoints earlier short turns together with the older steps', async () => {
    const { calls } = await runLongTurn(true, [new HumanMessage('Hello there')]);
    const last = textOf(calls[calls.length - 1]);
    expect(last).toContain(REQUEST);
    expect(last).not.toContain('Hello there');
  });

  it('still writes a checkpoint when the earlier chat alone is over the budget', async () => {
    const history = Array.from(
      { length: 30 },
      (_, i) => new HumanMessage(`Earlier message ${i}. ${'An older remark. '.repeat(90)}`),
    );
    const { calls, checkpoints } = await runLongTurn(true, history);
    expect(checkpoints.length).toBeGreaterThan(0);
    const last = textOf(calls[calls.length - 1]);
    expect(last).toContain(CHECKPOINT);
    expect(last).toContain(REQUEST);
  });

  it('keeps the request when the checkpoint cannot be written', async () => {
    const { calls } = await runLongTurn(false);
    expect(calls).toHaveLength(STEPS + 1);
    for (const body of calls) {
      expect(textOf(body)).toContain(REQUEST);
      expectPairedToolCalls(body);
    }
  });
});
