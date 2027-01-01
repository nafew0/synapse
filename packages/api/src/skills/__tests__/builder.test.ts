import { EventEmitter } from 'events';
import {
  SKILL_BUILDER_MAX_EXAMPLES,
  SKILL_BUILDER_PROMPT_MAX_LENGTH,
} from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { BuilderModel, SkillGenerateDeps } from '../generate';
import type { ServerRequest } from '~/types';
import {
  toSkillDraft,
  toSkillMarkdown,
  parseBuilderInput,
  buildBuilderMessage,
  SKILL_BUILDER_PROMPT,
} from '../builder';
import { createGenerateHandler } from '../generate';

const VALID_SKILL = `---
name: meeting-minutes
description: Turns meeting notes into formal minutes with decisions and action items. Use when the user asks for minutes from notes or a transcript.
---

# Meeting minutes

## Steps
1. Read the notes.
2. List decisions and action items with owners.
`;

describe('parseBuilderInput', () => {
  it('trims the prompt and drops empty examples', () => {
    const result = parseBuilderInput({ prompt: '  Write minutes  ', examples: ['a', ' ', 'b'] });
    expect(result).toEqual({ input: { prompt: 'Write minutes', examples: ['a', 'b'] } });
  });

  it.each([
    ['an empty body', {}, 'Describe what the skill should do'],
    [
      'a prompt over the limit',
      { prompt: 'x'.repeat(SKILL_BUILDER_PROMPT_MAX_LENGTH + 1) },
      'characters or less',
    ],
    ['examples that are not a list', { prompt: 'ok', examples: 'nope' }, 'must be a list'],
    [
      'too many examples',
      { prompt: 'ok', examples: Array.from({ length: SKILL_BUILDER_MAX_EXAMPLES + 1 }, () => 'e') },
      'at most',
    ],
    ['feedback without a draft', { prompt: 'ok', feedback: 'shorter' }, 'Feedback needs the draft'],
  ])('rejects %s', (_label, body, message) => {
    const result = parseBuilderInput(body);
    expect('error' in result && result.error).toContain(message);
  });

  it('keeps draft and feedback together for a revision', () => {
    const draft = { name: 'meeting-minutes', description: 'Does minutes', body: '# Minutes' };
    const result = parseBuilderInput({ prompt: 'ok', draft, feedback: 'add a table' });
    expect(result).toEqual({ input: { prompt: 'ok', draft, feedback: 'add a table' } });
  });

  it('ignores a draft sent without feedback', () => {
    const draft = { name: 'meeting-minutes', description: 'Does minutes', body: '# Minutes' };
    expect(parseBuilderInput({ prompt: 'ok', draft })).toEqual({ input: { prompt: 'ok' } });
  });
});

describe('toSkillDraft', () => {
  it('returns name, description and body without the frontmatter', () => {
    const draft = toSkillDraft(VALID_SKILL);
    expect(draft?.name).toBe('meeting-minutes');
    expect(draft?.description).toMatch(/^Turns meeting notes/);
    expect(draft?.body.startsWith('# Meeting minutes')).toBe(true);
    expect(draft?.body).not.toContain('---');
  });

  it('unwraps a reply the model put in a code fence', () => {
    expect(toSkillDraft('```markdown\n' + VALID_SKILL + '```')?.name).toBe('meeting-minutes');
  });

  it.each([
    ['no frontmatter', '# Just a heading\n\nSteps'],
    ['a name that is not kebab-case', VALID_SKILL.replace('meeting-minutes', 'Meeting Minutes')],
    ['a reserved prefix', VALID_SKILL.replace('meeting-minutes', 'claude-minutes')],
    ['an empty body', VALID_SKILL.split('\n# Meeting')[0]],
    ['broken YAML', VALID_SKILL.replace('name: meeting-minutes', 'name: [unclosed')],
  ])('rejects a reply with %s', (_label, reply) => {
    expect(toSkillDraft(reply)).toBeNull();
  });

  it('round-trips through toSkillMarkdown, so a revision can be parsed again', () => {
    const draft = toSkillDraft(VALID_SKILL);
    expect(draft).not.toBeNull();
    expect(toSkillDraft(toSkillMarkdown(draft!))).toEqual(draft);
  });
});

describe('buildBuilderMessage', () => {
  it('fences the request, examples, draft and feedback in tags', () => {
    const draft = { name: 'meeting-minutes', description: 'Does minutes', body: '# Minutes' };
    const message = buildBuilderMessage({
      prompt: 'Write minutes',
      examples: ['minutes please'],
      draft,
      feedback: 'add a table',
    });
    expect(message).toContain('<request>\nWrite minutes\n</request>');
    expect(message).toContain('- minutes please');
    expect(message).toContain('<current_draft>\n---\nname: meeting-minutes');
    expect(message).toContain('<feedback>\nadd a table\n</feedback>');
  });
});

describe('createGenerateHandler', () => {
  const appConfig = {
    endpoints: {
      agents: { skills: { builder: { endpoint: 'TestRouter', model: 'test-model' } } },
      custom: [
        {
          name: 'TestRouter',
          apiKey: 'test-key',
          baseURL: 'https://router.test/v1',
          models: { default: ['test-model'] },
        },
      ],
    },
  } as unknown as AppConfig;

  function makeRes() {
    const emitter = new EventEmitter();
    const res = Object.assign(emitter, {
      statusCode: 200,
      body: undefined as unknown,
      writableEnded: false,
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      json(payload: unknown) {
        res.body = payload;
        res.writableEnded = true;
        return res;
      },
    });
    return res;
  }

  function makeReq(body: unknown, config: AppConfig | undefined = appConfig) {
    return { user: { id: 'user-1' }, body, config } as unknown as ServerRequest;
  }

  function setup(reply: string, usage = { input_tokens: 120, output_tokens: 340 }) {
    const invoke = jest.fn<ReturnType<BuilderModel['invoke']>, Parameters<BuilderModel['invoke']>>(
      async () => ({ content: reply, usage_metadata: usage }),
    );
    const spendTokens = jest.fn<
      ReturnType<SkillGenerateDeps['spendTokens']>,
      Parameters<SkillGenerateDeps['spendTokens']>
    >(async () => undefined);
    const createModel = jest.fn(() => ({ invoke }));
    const handler = createGenerateHandler({
      db: { getUserKey: jest.fn(), getUserKeyValues: jest.fn() },
      spendTokens,
      createModel,
    });
    return { handler, invoke, spendTokens, createModel };
  }

  it('drafts a skill, bills the call and saves nothing', async () => {
    const { handler, invoke, spendTokens, createModel } = setup(VALID_SKILL);
    const res = makeRes();
    await handler(makeReq({ prompt: 'Turn notes into minutes' }), res as unknown as Response);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ name: 'meeting-minutes' });
    const [provider, clientOptions] = createModel.mock.calls[0] as unknown as [
      string,
      { model?: string; maxTokens?: number },
    ];
    expect(provider).toBe('openAI');
    expect(clientOptions.model).toBe('test-model');
    expect(clientOptions.maxTokens).toBe(4096);
    const [messages] = invoke.mock.calls[0];
    expect(messages[0]).toEqual({ role: 'system', content: SKILL_BUILDER_PROMPT });
    expect(messages[1].content).toContain('Turn notes into minutes');
    expect(spendTokens).toHaveBeenCalledTimes(1);
    expect(spendTokens.mock.calls[0][0]).toMatchObject({
      user: 'user-1',
      model: 'test-model',
      context: 'skill_builder',
    });
    expect(spendTokens.mock.calls[0][1]).toEqual({ promptTokens: 120, completionTokens: 340 });
  });

  it('returns 422 when the model reply is not a valid SKILL.md, but still bills it', async () => {
    const { handler, spendTokens } = setup('Sure! Here is a skill for you.');
    const res = makeRes();
    await handler(makeReq({ prompt: 'Turn notes into minutes' }), res as unknown as Response);
    expect(res.statusCode).toBe(422);
    expect(spendTokens).toHaveBeenCalledTimes(1);
  });

  it('returns 400 for an empty prompt without calling the model', async () => {
    const { handler, createModel } = setup(VALID_SKILL);
    const res = makeRes();
    await handler(makeReq({ prompt: '   ' }), res as unknown as Response);
    expect(res.statusCode).toBe(400);
    expect(createModel).not.toHaveBeenCalled();
  });

  it('returns 404 when the builder is not configured', async () => {
    const { handler, createModel } = setup(VALID_SKILL);
    const res = makeRes();
    await handler(
      makeReq({ prompt: 'ok' }, { endpoints: {} } as AppConfig),
      res as unknown as Response,
    );
    expect(res.statusCode).toBe(404);
    expect(createModel).not.toHaveBeenCalled();
  });

  it('returns 502 when the provider call fails', async () => {
    const { handler, invoke } = setup(VALID_SKILL);
    invoke.mockRejectedValueOnce(new Error('upstream 500'));
    const res = makeRes();
    await handler(makeReq({ prompt: 'ok' }), res as unknown as Response);
    expect(res.statusCode).toBe(502);
  });
});
