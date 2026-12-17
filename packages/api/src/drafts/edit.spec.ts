import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods } from '@librechat/data-schemas';
import type { AllMethods, IMessage } from '@librechat/data-schemas';
import { editDraft } from './edit';

let mongoServer: MongoMemoryServer;
let methods: AllMethods;

const owner = 'user-owner';
const conversationId = '11111111-2222-4333-8444-555555555555';

const reply = [
  'Here is the email.',
  ':::draft{kind="email" subject="Delivery date"}',
  'Dear Mr. Rahman,',
  '',
  'Please confirm the delivery date.',
  ':::',
].join('\n');

const second = ':::draft{kind="letter" title="Second"}\nTo whom it may concern\n:::';

const saveReply = (fields: Partial<IMessage>) =>
  methods.saveMessage(
    { userId: owner },
    { messageId: 'msg-1', conversationId, isCreatedByUser: false, ...fields },
  );

const storedMessage = () => methods.getMessage({ user: owner, messageId: 'msg-1' });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  Object.assign(mongoose.models, createModels(mongoose));
  methods = createMethods(mongoose);
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  await mongoose.models.Message.deleteMany({});
});

describe('editDraft', () => {
  it('saves the second draft of a content message and marks only it edited', async () => {
    await saveReply({
      text: '',
      content: [
        { type: 'text', text: reply },
        { type: 'tool_call', tool_call: { id: 't1', name: 'lookup', args: '{}', output: 'ok' } },
        { type: 'text', text: second },
      ],
    });

    const result = await editDraft(
      methods,
      { userId: owner },
      {
        messageId: 'msg-1',
        index: 1,
        original: 'To whom it may concern',
        updated: 'To the Registrar',
      },
    );

    expect(result.status).toBe(200);
    const stored = await storedMessage();
    const parts = stored?.content as Array<{ type: string; text?: string }>;
    expect(parts[0].text).toBe(reply);
    expect(parts[1].type).toBe('tool_call');
    expect(parts[2].text).toBe(
      ':::draft{kind="letter" title="Second" edited="true"}\nTo the Registrar\n:::',
    );
    expect(result.body).toEqual(
      expect.objectContaining({ conversationId, content: stored?.content }),
    );
  });

  it('saves a draft held in the text field', async () => {
    await saveReply({ text: reply });

    const result = await editDraft(
      methods,
      { userId: owner },
      {
        messageId: 'msg-1',
        index: 0,
        original: 'Dear Mr. Rahman,\n\nPlease confirm the delivery date.',
        updated: 'Dear Mr. Rahman,\n\nPlease confirm Thursday.',
      },
    );

    expect(result.status).toBe(200);
    expect((await storedMessage())?.text).toBe(
      [
        'Here is the email.',
        ':::draft{kind="email" subject="Delivery date" edited="true"}',
        'Dear Mr. Rahman,',
        '',
        'Please confirm Thursday.',
        ':::',
      ].join('\n'),
    );
  });

  it("refuses another user's message and leaves it unchanged", async () => {
    await saveReply({ text: reply });

    const result = await editDraft(
      methods,
      { userId: 'user-attacker' },
      {
        messageId: 'msg-1',
        index: 0,
        original: 'Dear Mr. Rahman,\n\nPlease confirm the delivery date.',
        updated: 'Changed',
      },
    );

    expect(result.status).toBe(404);
    expect((await storedMessage())?.text).toBe(reply);
  });

  it('refuses a stale original with 409 and leaves the message unchanged', async () => {
    await saveReply({ text: reply });

    const result = await editDraft(
      methods,
      { userId: owner },
      { messageId: 'msg-1', index: 0, original: 'Dear Sir,', updated: 'Changed' },
    );

    expect(result.status).toBe(409);
    expect((await storedMessage())?.text).toBe(reply);
  });

  it.each([
    ['blank text', '   ', 'empty'],
    ['a line that would close the draft', 'Dear Sir,\n:::\nP.S.', 'marker'],
  ])('refuses %s with 422', async (_label, updated, reason) => {
    await saveReply({ text: reply });

    const result = await editDraft(
      methods,
      { userId: owner },
      { messageId: 'msg-1', index: 0, original: 'unused', updated },
    );

    expect(result).toEqual({
      status: 422,
      body: { error: 'Draft text cannot be saved', reason },
    });
  });

  it.each([
    ['a negative index', { index: -1, original: 'a', updated: 'b' }],
    ['a fractional index', { index: 0.5, original: 'a', updated: 'b' }],
    ['a missing original', { index: 0, updated: 'b' }],
  ])('refuses %s with 400', async (_label, body) => {
    const result = await editDraft(
      methods,
      { userId: owner },
      { messageId: 'msg-1', original: undefined, ...body },
    );
    expect(result.status).toBe(400);
  });

  it('refuses a read-only subagent thread before reading the drafts', async () => {
    await saveReply({ text: reply });
    const isWriteBlocked = jest.fn().mockResolvedValue(true);

    const result = await editDraft(
      { ...methods, isWriteBlocked },
      { userId: owner },
      {
        messageId: 'msg-1',
        index: 0,
        original: 'Dear Mr. Rahman,\n\nPlease confirm the delivery date.',
        updated: 'Changed',
      },
    );

    expect(isWriteBlocked).toHaveBeenCalledWith(conversationId);
    expect(result.status).toBe(409);
    expect((await storedMessage())?.text).toBe(reply);
  });

  it('refuses an index past the last draft', async () => {
    await saveReply({ text: reply });

    const result = await editDraft(
      methods,
      { userId: owner },
      { messageId: 'msg-1', index: 1, original: 'a', updated: 'b' },
    );

    expect(result).toEqual({ status: 400, body: { error: 'Draft index out of bounds' } });
  });
});
