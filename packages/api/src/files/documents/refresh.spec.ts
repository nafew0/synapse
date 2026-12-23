import mongoose from 'mongoose';
import { Readable } from 'stream';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { FileContext, FileSources } from 'librechat-data-provider';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import { PREVIEW_FORMAT, refreshPreview } from './refresh';

const request = (fileMarks: boolean): ServerRequest =>
  ({ config: { interfaceConfig: { fileMarks } } }) as ServerRequest;

describe('refreshPreview', () => {
  let mongoServer: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  let started: IMongoFile[];
  let bytes: Buffer | null;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri(), { autoIndex: false });
    createModels(mongoose);
    methods = createMethods(mongoose);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  beforeEach(async () => {
    await mongoose.models.File.deleteMany({});
    started = [];
    bytes = Buffer.from('stored');
  });

  const load = async () => (await methods.findFileById('file-1')) as unknown as IMongoFile;

  const create = async (extra: Partial<IMongoFile> = {}) => {
    await methods.createFile(
      {
        file_id: 'file-1',
        user: new mongoose.Types.ObjectId(),
        filename: 'plan.xlsx',
        filepath: '/uploads/plan.xlsx',
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        bytes: 6,
        source: FileSources.local,
        context: FileContext.execute_code,
        text: '<html>old</html>',
        textFormat: 'html',
        status: 'ready',
        previewRevision: 'revision-1',
        ...extra,
      },
      true,
    );
    return load();
  };

  const refresh = (file: IMongoFile, fileMarks = true) =>
    refreshPreview(
      { req: request(fileMarks), file },
      {
        updateFile: methods.updateFile,
        startPreview: ({ file: claimed }) => void started.push(claimed),
        getStrategyFunctions: () => ({
          getDownloadStream: async () => {
            if (!bytes) {
              throw new Error('gone');
            }
            return Readable.from([bytes]);
          },
        }),
      },
    );

  it('renders an old page again, keeping the page and the revision until then', async () => {
    const refreshed = await refresh(await create());
    expect(refreshed.status).toBe('pending');
    expect(started).toHaveLength(1);
    expect(await load()).toMatchObject({
      status: 'pending',
      text: '<html>old</html>',
      previewRevision: 'revision-1',
    });
  });

  it('starts one render for requests at the same time', async () => {
    const file = await create({ previewRevision: undefined });
    const results = await Promise.all([refresh(file), refresh(file), refresh(file)]);
    expect(results.map(({ status }) => status)).toEqual(['pending', 'pending', 'pending']);
    expect(started).toHaveLength(1);
    await refresh(await load());
    expect(started).toHaveLength(1);
  });

  it('tries again after a restart cut a render short', async () => {
    await refresh(await create({ status: 'failed', previewError: 'orphaned' }));
    expect(started).toHaveLength(1);
  });

  it.each<[string, Partial<IMongoFile>]>([
    ['a page in the present format', { previewFormat: PREVIEW_FORMAT }],
    ['plain text', { textFormat: 'text' }],
    ['a file that never had a page', { text: undefined, textFormat: undefined }],
    ['a file too large to render', { bytes: 1024 * 1024 * 1024 }],
  ])('leaves %s alone', async (_, extra) => {
    const file = await create(extra);
    expect(await refresh(file)).toBe(file);
    expect(started).toEqual([]);
  });

  it('leaves everything alone while file marks are off', async () => {
    const file = await create();
    expect(await refresh(file, false)).toBe(file);
    expect((await load()).status).toBe('ready');
  });

  it('serves the old page when the bytes are gone', async () => {
    const file = await create();
    bytes = null;
    expect(await refresh(file)).toBe(file);
    expect((await load()).status).toBe('ready');
  });
});
