const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockGetAppConfig = jest.fn();

jest.mock('~/server/services/Config', () => ({
  getAppConfig: (...args) => mockGetAppConfig(...args),
}));

jest.mock('~/server/services/usageQuota', () => ({
  getCalendarMonthRange: () => ({
    start: new Date('2026-11-01T00:00:00.000Z'),
    end: new Date('2026-12-01T00:00:00.000Z'),
    timezone: 'UTC',
  }),
  zonedDateTimeToUtc: ({ year, month, day }) => new Date(Date.UTC(year, month - 1, day)),
  canonicalizeModel: ({ model }) => ({ modelKey: model }),
}));

const modelSpecs = {
  list: [
    {
      name: 'office-assistant',
      label: 'Office Assistant',
      preset: { endpoint: 'agents', agent_id: 'agent_office_assistant' },
    },
    { name: 'claude', label: 'Claude', preset: { endpoint: 'Claude', model: 'claude-haiku-4-5' } },
    {
      name: 'coding-expert',
      label: 'Coding Expert',
      preset: { endpoint: 'OpenRouter', model: 'qwen/qwen3-coder' },
    },
  ],
};

const TENANT = 'tenant-a';
const OTHER = 'tenant-b';
const MANY = 'tenant-many';
const id = () => new mongoose.Types.ObjectId();
const ADA = id();
const BEN = id();
const IDLE = id();
const OUTSIDER = id();

const user = (_id, name, tenantId = TENANT) => ({
  _id,
  name,
  email: `${name.toLowerCase()}@example.test`,
  tenantId,
  membershipStatus: 'active',
});

let seq = 0;
function spend({ userId, conversationId, model, tokens, tenantId = TENANT, day = '2026-11-10' }) {
  seq += 1;
  return ['prompt', 'completion'].map((tokenType) => ({
    user: userId,
    tenantId,
    conversationId,
    messageId: `msg-${seq}`,
    context: 'message',
    tokenType,
    model,
    providerModelId: model,
    providerKey: 'anthropic',
    rawAmount: -tokens / 2,
    tokenValue: -tokens,
    createdAt: new Date(`${day}T10:00:00.000Z`),
  }));
}

describe('bdrenUsage: the bdren.ai console tables', () => {
  let mongoServer;
  let bdrenUsage;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    require('~/db/models');
    ({ bdrenUsage } = require('./bdrenUsage'));
    mockGetAppConfig.mockResolvedValue({ modelSpecs });

    const db = mongoose.connection;
    await db
      .collection('institutions')
      .insertMany(
        [TENANT, OTHER, MANY].map((tenantId) => ({ tenantId, name: tenantId, timezone: 'UTC' })),
      );
    await db.collection('agents').insertOne({
      id: 'agent_office_assistant',
      name: 'Office Assistant',
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      author: id(),
    });
    const many = Array.from({ length: 120 }, (_, i) => ({ _id: id(), name: `Many ${i}` }));
    await db
      .collection('users')
      .insertMany([
        user(ADA, 'Ada'),
        user(BEN, 'Ben'),
        user(IDLE, 'Idle'),
        user(OUTSIDER, 'Outsider', OTHER),
        ...many.map((m) => user(m._id, m.name, MANY)),
      ]);
    await db.collection('conversations').insertMany([
      { conversationId: 'office', tenantId: TENANT, spec: 'office-assistant' },
      { conversationId: 'chat', tenantId: TENANT, spec: 'claude' },
      { conversationId: 'code', tenantId: TENANT, spec: 'coding-expert' },
      { conversationId: 'old', tenantId: TENANT },
      { conversationId: 'b-office', tenantId: OTHER, spec: 'office-assistant' },
    ]);
    await db.collection('transactions').insertMany([
      ...spend({ userId: ADA, conversationId: 'office', model: 'claude-haiku-4-5', tokens: 400 }),
      ...spend({ userId: BEN, conversationId: 'office', model: 'claude-haiku-4-5', tokens: 200 }),
      ...spend({ userId: ADA, conversationId: 'chat', model: 'claude-haiku-4-5', tokens: 250 }),
      ...spend({ userId: BEN, conversationId: 'code', model: 'qwen/qwen3-coder', tokens: 150 }),
      ...spend({ userId: ADA, conversationId: 'old', model: 'claude-sonnet-4-5', tokens: 90 }),
      ...spend({
        userId: ADA,
        conversationId: 'office',
        model: 'claude-haiku-4-5',
        tokens: 1000,
        day: '2026-12-01',
      }),
      ...spend({
        userId: OUTSIDER,
        conversationId: 'b-office',
        model: 'claude-haiku-4-5',
        tokens: 9999,
        tenantId: OTHER,
      }),
      ...many.flatMap((m, i) =>
        spend({
          userId: m._id,
          conversationId: `many-${i}`,
          model: 'claude-haiku-4-5',
          tokens: 10 + i * 2,
          tenantId: MANY,
        }),
      ),
    ]);
  }, 120_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  const range = { tenantId: TENANT, start: '2026-11-01', end: '2026-11-30' };

  it('shows the labeled models only, with tokens, requests and members, and no cost', async () => {
    const result = await bdrenUsage.byModel(range);
    expect(mockGetAppConfig).toHaveBeenCalledWith({ tenantId: TENANT });
    expect(result.range).toEqual({
      start: new Date('2026-11-01T00:00:00.000Z'),
      end: new Date('2026-12-01T00:00:00.000Z'),
      timezone: 'UTC',
    });
    expect(result.total).toBe(3);
    expect(
      result.models.map((m) => [m.displayName, m.totalTokens, m.eventCount, m.memberCount]),
    ).toEqual([
      ['Office Assistant', 600, 2, 2],
      ['Claude', 250, 1, 1],
      ['Coding Expert', 150, 1, 1],
    ]);
    for (const row of result.models) {
      expect(row).not.toHaveProperty('totalCost');
      expect(row).not.toHaveProperty('providerKey');
    }
  });

  it("never counts another tenant's usage", async () => {
    const a = await bdrenUsage.byModel(range);
    expect(a.models.reduce((sum, m) => sum + m.totalTokens, 0)).toBe(1000);
    const b = await bdrenUsage.byModel({ ...range, tenantId: OTHER });
    expect(b.models.map((m) => [m.displayName, m.totalTokens])).toEqual([
      ['Office Assistant', 9999],
    ]);
    const members = await bdrenUsage.byMember(range);
    expect(members.members.map((m) => m.userId)).not.toContain(String(OUTSIDER));
  });

  it('lists only members with usage, busiest first, without cost', async () => {
    const result = await bdrenUsage.byMember(range);
    expect(result.members.map((m) => [m.name, m.totalTokens, m.eventCount])).toEqual([
      ['Ada', 740, 3],
      ['Ben', 350, 2],
    ]);
    expect(result.members[0]).toMatchObject({ userId: String(ADA), email: 'ada@example.test' });
    expect(result.members[0]).not.toHaveProperty('totalCost');
  });

  it('returns every member past synapse-admin’s page size of 100', async () => {
    const result = await bdrenUsage.byMember({ ...range, tenantId: MANY });
    expect(result.total).toBe(120);
    expect(result.members).toHaveLength(120);
    expect(result.members[0].name).toBe('Many 119');
  });
});
