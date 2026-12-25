/**
 * Covers the production binding of `institution_format` in `handleTools.js`: the files it stages
 * must go to the same sandbox route the agent's code calls use.
 */
const mockStage = jest.fn(() => true);
const mockLoadFormat = jest.fn();

jest.mock('~/server/services/Config', () => ({
  ...jest.requireActual('~/server/services/Config'),
  checkCapability: jest.fn(async () => true),
  getMCPServerTools: jest.fn(async () => ({})),
}));
jest.mock('~/server/services/formats', () => ({
  loadFormat: mockLoadFormat,
  stageFormatFiles: mockStage,
}));

jest.mock('~/models', () => ({
  ...jest.requireActual('~/models'),
  listApprovedKbFormats: jest.fn(async () => [
    { id: 'format-1', name: 'Leave form', category: 'forms', usedFor: 'Leave', kind: 'xlsx-cells' },
  ]),
}));

const { loadTools } = require('./handleTools');

const format = {
  id: 'format-1',
  name: 'Leave form',
  spec: { kind: 'xlsx-cells', sheet: 'Sheet1', fields: {}, clear: [], dropSheets: [] },
  original: { extension: '.xlsx', buffer: Buffer.from('xlsx') },
  assets: [],
};

const load = async (
  options = {},
  user = { id: 'user-1', tenantId: 'tenant-1', name: 'Member' },
) => {
  const req = { user, body: { conversationId: 'conversation-1' }, config: {} };
  const { loadedTools } = await loadTools({
    user: user.id,
    agent: { id: 'agent_1', model: 'some-model', tools: ['execute_code'] },
    tools: ['institution_format'],
    options: { req, ...options },
  });
  return { req, tool: loadedTools.find(({ name }) => name === 'institution_format') };
};

describe('loadTools — institution_format', () => {
  beforeEach(() => {
    mockStage.mockClear();
    mockLoadFormat.mockReset().mockResolvedValue(format);
  });

  it('stages the files on the default sandbox route when none was resolved for the run', async () => {
    const { req, tool } = await load();
    await tool.invoke({ action: 'get', format_id: 'format-1' });

    expect(mockLoadFormat).toHaveBeenCalledWith('tenant-1', 'format-1');
    expect(mockStage).toHaveBeenCalledWith(
      req,
      expect.arrayContaining([expect.objectContaining({ buffer: format.original.buffer })]),
      expect.objectContaining({ executionProfile: 'default' }),
    );
  });

  it('stages the files on the route the run already resolved', async () => {
    const codeExecutionContext = {
      baseUrl: 'https://stateful.example.com/v1',
      executionProfile: 'stateful',
      executionRouteKey: 'stateful:a',
      bridgeWorkerId: 'worker-1',
    };
    const { tool } = await load({ codeExecutionContext });
    await tool.invoke({ action: 'get', format_id: 'format-1' });

    expect(mockStage.mock.calls[0][2]).toBe(codeExecutionContext);
  });

  it('gives no tool to a user outside an institution', async () => {
    const { tool } = await load({}, { id: 'user-1' });
    expect(tool).toBeUndefined();
  });
});
