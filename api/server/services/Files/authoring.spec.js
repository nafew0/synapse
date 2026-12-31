const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Constants, FileSources } = require('librechat-data-provider');

const mockStored = new Map();
const mockCodeUpload = jest.fn();

/** Storage on disk and the code service are the only stand-ins: everything else is real. */
jest.mock('~/server/services/Files/strategies', () => ({
  getStrategyFunctions: jest.fn((source) => {
    if (source === 'execute_code') {
      return { handleFileUpload: (...args) => mockCodeUpload(...args) };
    }
    return {
      saveBuffer: async ({ userId, fileName, buffer }) => {
        const filepath = `/images/${userId}/${fileName}`;
        mockStored.set(filepath, buffer);
        return filepath;
      },
      getDownloadStream: async (_req, filepath) =>
        require('stream').Readable.from([mockStored.get(filepath)]),
    };
  }),
}));

jest.mock('~/models', () => {
  const mongoose = require('mongoose');
  const { createModels, createMethods } = require('@librechat/data-schemas');
  createModels(mongoose);
  return {
    ...createMethods(mongoose, {
      removeAllPermissions: jest.fn().mockResolvedValue(undefined),
    }),
    /* `models/index.js` wires these from the Config module; nothing here reads the budget. */
    initializeMessageBudget: jest.fn(),
    initializeChannelStorageConfig: jest.fn(),
  };
});

require('module-alias/register');
const { bringDeferredCodeFiles, hasDeferredCodeFiles } = require('@librechat/api');
const { createWebImageSaver, createWebPageRecorder } = require('./authoring');
const db = require('~/models');

const sandbox = { baseUrl: 'http://code.test/v1', executionProfile: 'default' };
const image = {
  buffer: Buffer.from('fake-png-bytes'),
  mimeType: 'image/png',
  filename: 'skyline.png',
  width: 960,
  height: 407,
};

describe('createWebImageSaver', () => {
  let mongo;
  let userId;

  const requestFor = () => ({
    user: { id: userId },
    body: { conversationId: 'convo-1' },
    config: { fileStrategy: FileSources.local },
  });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    userId = new mongoose.Types.ObjectId().toString();
    mockStored.clear();
    mockCodeUpload.mockReset();
    mockCodeUpload.mockResolvedValue({ storage_session_id: 'session-1', file_id: 'code-file-1' });
    await mongoose.connection.db.collection('files').deleteMany({});
  });

  it('copies the image into the sandbox on the next code call and records the copy', async () => {
    const req = requestFor();
    const saved = await createWebImageSaver(req, sandbox)(image);

    expect(hasDeferredCodeFiles(req)).toBe(true);
    expect(mockCodeUpload).not.toHaveBeenCalled();

    const mounted = await bringDeferredCodeFiles(req);
    expect(mounted).toEqual([
      expect.objectContaining({ id: 'code-file-1', name: 'skyline.png', kind: 'user' }),
    ]);
    expect(mockCodeUpload).toHaveBeenCalledTimes(1);
    expect(mockCodeUpload.mock.calls[0][0]).toMatchObject({
      filename: 'skyline.png',
      codeApiBaseUrl: sandbox.baseUrl,
      executionProfile: 'default',
    });

    const record = await db.findFileById(saved.file_id);
    expect(record.metadata.codeEnvRef).toMatchObject({ file_id: 'code-file-1' });
    expect(record.metadata.codeEnvRefs.default).toMatchObject({ storage_session_id: 'session-1' });

    await bringDeferredCodeFiles(req);
    expect(mockCodeUpload).toHaveBeenCalledTimes(1);
  });

  it('never reuses a name taken in the conversation or earlier in the request', async () => {
    const req = requestFor();
    await db.createFile({
      file_id: 'earlier',
      user: userId,
      conversationId: 'convo-1',
      filename: 'Skyline.png',
      filepath: '/images/x/earlier',
      type: 'image/png',
      bytes: 1,
      object: 'file',
    });
    const first = await createWebImageSaver(req, sandbox)(image);
    const second = await createWebImageSaver(req, sandbox)(image);
    expect([first.filename, second.filename]).toEqual(['skyline-2.png', 'skyline-3.png']);

    const mounted = await bringDeferredCodeFiles(req);
    expect(mounted.map((file) => file.name).sort()).toEqual(['skyline-2.png', 'skyline-3.png']);
  });

  it('leaves the sandbox alone when the assistant has none', async () => {
    const req = requestFor();
    await createWebImageSaver(req)(image);
    expect(hasDeferredCodeFiles(req)).toBe(false);
  });

  it('does not send an image whose size could not be read', async () => {
    const req = requestFor();
    await createWebImageSaver(req, sandbox)({ ...image, width: undefined, height: undefined });
    expect(hasDeferredCodeFiles(req)).toBe(false);
  });

  it('keeps the saved file when the copy fails, and tries again on the next call', async () => {
    const req = requestFor();
    const saved = await createWebImageSaver(req, sandbox)(image);
    mockCodeUpload.mockRejectedValueOnce(new Error('code service down'));

    expect(await bringDeferredCodeFiles(req)).toEqual([]);
    const record = await db.findFileById(saved.file_id);
    expect(record.metadata?.codeEnvRef).toBeUndefined();

    expect(await bringDeferredCodeFiles(req)).toHaveLength(1);
    expect(mockCodeUpload).toHaveBeenCalledTimes(2);
  });
});

describe('createWebPageRecorder', () => {
  const url = 'https://example.org/report';
  const read = { asked: [url], pages: [{ urls: [url], text: '105 Total staff' }] };

  const recordWith = async (body, path) => {
    const req = { user: { id: 'user-1' }, body, path };
    createWebPageRecorder(req, sandbox)(read);
    const mounted = await bringDeferredCodeFiles(req);
    const [{ stream, filename }] = mockCodeUpload.mock.calls.at(-1);
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    return { mounted, filename, saved: JSON.parse(Buffer.concat(chunks).toString()) };
  };

  beforeEach(() => {
    mockCodeUpload.mockReset();
    mockCodeUpload.mockResolvedValue({ storage_session_id: 'session-1', file_id: 'page-1' });
  });

  it('puts the page text beside the deck outline and keeps no chat file', async () => {
    const { mounted, filename, saved } = await recordWith({
      parentMessageId: Constants.NO_PARENT,
    });
    expect(filename).toMatch(/^qa\/read\/[\w-]+\.json$/);
    expect(mounted).toEqual([
      expect.objectContaining({ id: 'page-1', name: filename, storage_session_id: 'session-1' }),
    ]);
    expect(saved).toEqual({ complete: true, ...read });
  });

  it('does not claim to hold every page when an earlier turn or run may have read some', async () => {
    const later = await recordWith({ parentMessageId: 'message-1' });
    const resumed = await recordWith({ parentMessageId: Constants.NO_PARENT }, '/resume');
    expect([later.saved.complete, resumed.saved.complete]).toEqual([false, false]);
  });
});
