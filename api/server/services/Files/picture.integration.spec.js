const sharp = require('sharp');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

jest.mock('@librechat/agents', () => ({
  EnvVar: { CODE_API_KEY: 'CODE_API_KEY' },
}));

jest.mock('@librechat/api', () => ({
  sanitizeFilename: jest.fn((n) => n),
  parseText: jest.fn().mockResolvedValue({ text: '', bytes: 0 }),
  processAudioFile: jest.fn(),
  getStorageMetadata: () => ({}),
  getRetentionExpiry: () => ({}),
}));

jest.mock('~/server/controllers/assistants/v2', () => ({
  addResourceFileId: jest.fn(),
  deleteResourceFileId: jest.fn(),
}));

jest.mock('~/server/controllers/assistants/helpers', () => ({
  getOpenAIClient: jest.fn(),
}));

jest.mock('~/server/services/serviceMeter', () => ({ createServiceMeter: jest.fn() }));

jest.mock('~/server/services/Tools/credentials', () => ({
  loadAuthValues: jest.fn(),
}));

jest.mock('~/server/services/Files/strategies', () => ({
  getStrategyFunctions: () => ({ saveBuffer: async ({ fileName }) => `/images/${fileName}` }),
}));

jest.mock('~/server/services/Files/Audio/STTService', () => ({
  STTService: { getInstance: jest.fn() },
}));

jest.mock('~/server/services/Config', () => ({
  checkCapability: jest.fn().mockResolvedValue(true),
}));

jest.mock('~/cache', () => ({
  getLogStores: jest.fn(() => ({ get: jest.fn(), set: jest.fn(), delete: jest.fn() })),
}));

jest.mock('~/models', () => {
  const mongoose = require('mongoose');
  const { createMethods } = require('@librechat/data-schemas');
  return createMethods(mongoose, {
    removeAllPermissions: jest.fn().mockResolvedValue(undefined),
  });
});

require('module-alias/register');
const db = require('~/models');
const { saveBase64Image } = require('./process');

describe('saveBase64Image', () => {
  const req = { user: { id: new mongoose.Types.ObjectId().toString() }, config: {} };
  let mongoServer;
  let url;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    createModels(mongoose);
    const bytes = await sharp({
      create: { width: 1600, height: 1000, channels: 3, background: '#88aa55' },
    })
      .png()
      .toBuffer();
    url = `data:image/png;base64,${bytes.toString('base64')}`;
  }, 30000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('stores an edited picture at its size, with its version and the picture it came from', async () => {
    const currentVersion = {
      version: 1,
      messageId: 'reply',
      marks: [{ kind: 'area', page: 1, rect: [0, 0, 1, 1], label: 'Area 1', result: 'done' }],
      changes: [{ what: 'picture', label: 'the rest of the picture', outside: true }],
      check: { status: 'done' },
    };
    const fields = { currentVersion, metadata: { sourceFileId: 'p1' } };

    const file = await saveBase64Image(url, { req, filename: 'blue', keepSize: true, fields });

    const expected = { width: 1600, height: 1000, type: 'image/png', ...fields };
    expect(file).toMatchObject(expected);
    expect((await db.getFiles({ file_id: file.file_id }))[0]).toMatchObject(expected);
  });

  it('resizes any other picture as before', async () => {
    const file = await saveBase64Image(url, { req, filename: 'made' });

    expect(file).toMatchObject({ width: 1229, height: 768 });
    expect(file).not.toHaveProperty('currentVersion');
  });
});
