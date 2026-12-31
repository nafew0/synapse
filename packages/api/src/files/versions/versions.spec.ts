import mongoose from 'mongoose';
import { Readable } from 'stream';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { FileContext, FileSources } from 'librechat-data-provider';
import { createMethods, createModels } from '@librechat/data-schemas';
import type { IMongoFile, IUser } from '@librechat/data-schemas';
import type { RestoreVersionDeps, VersionStorage } from './types';
import type { OutputVersionInput } from './output';
import type { ServerRequest } from '~/types';
import { handleListVersions, handleRestoreVersion, handleVersionPreview } from './handlers';
import { archiveVersion, keepVersion, MAX_FILE_VERSIONS } from './keep';
import { createOutputVersions } from './output';
import { getStorageMetadata } from '~/storage';
import { withVersionDeletion } from './remove';
import { findSourceFileId } from './source';
import { restoreVersion } from './restore';
import { toVersionFile } from './store';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Storage that holds its objects in memory. */
class MemoryStorage implements VersionStorage {
  objects = new Map<string, Buffer>();

  saveBuffer: NonNullable<VersionStorage['saveBuffer']> = async ({ userId, fileName, buffer }) => {
    const filepath = `/uploads/${userId}/${fileName}`;
    this.objects.set(filepath, buffer);
    return filepath;
  };

  getDownloadStream: NonNullable<VersionStorage['getDownloadStream']> = async (_req, filepath) => {
    const bytes = this.objects.get(filepath);
    if (!bytes) {
      throw new Error(`No object at ${filepath}`);
    }
    return Readable.from([bytes]);
  };

  deleteFile: NonNullable<VersionStorage['deleteFile']> = async (_req, { filepath }) => {
    this.objects.delete(filepath);
  };
}

describe('file versions', () => {
  const userId = new mongoose.Types.ObjectId();
  const asUser = (id: string, fileMarks: boolean): ServerRequest =>
    ({
      user: { id } as IUser,
      body: {},
      config: { interfaceConfig: { fileMarks } },
    }) as ServerRequest;
  const req = asUser(userId.toString(), true);
  const reqOff = asUser(userId.toString(), false);
  let mongoServer: MongoMemoryServer;
  let methods: ReturnType<typeof createMethods>;
  let storage: MemoryStorage;
  let deps: RestoreVersionDeps;
  let started: Array<{ buffer: Buffer; file: IMongoFile }>;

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
    storage = new MemoryStorage();
    started = [];
    deps = {
      getStrategyFunctions: () => storage,
      getStorageMetadata,
      updateFile: methods.updateFile,
      getFileVersions: methods.getFileVersions,
      pushFileVersion: methods.pushFileVersion,
      startPreview: (params) => started.push(params),
    };
  });

  const load = async (file_id = 'file-1') =>
    (await methods.findFileById(file_id)) as unknown as IMongoFile;

  const create = async (content: string, extra: Partial<IMongoFile> = {}) => {
    const filename = extra.filename ?? 'plan.xlsx';
    const buffer = Buffer.from(content);
    const filepath = await storage.saveBuffer({
      buffer,
      userId: userId.toString(),
      fileName: `file-1__${filename}`,
    });
    await methods.createFile(
      {
        file_id: 'file-1',
        user: userId,
        filename,
        filepath,
        type: XLSX_TYPE,
        bytes: buffer.length,
        messageId: 'reply-1',
        conversationId: 'convo-1',
        source: FileSources.local,
        context: FileContext.execute_code,
        ...extra,
      },
      true,
    );
    return load();
  };

  /** What `processCodeOutput` does to a record that already exists. */
  const deliver = async (content: string, messageId: string, by = req) => {
    const file = await load();
    const buffer = Buffer.from(content);
    const result = await keepVersion({ req: by, file, buffer, messageId }, deps);
    storage.objects.set(file.filepath, buffer);
    await methods.updateFile({
      file_id: file.file_id,
      bytes: buffer.length,
      ...(result.current && { currentVersion: result.current }),
    });
    return result;
  };

  const versionsOf = async () => (await methods.getFileVersions(['file-1']))[0]?.versions ?? [];
  const textAt = (filepath: string) => storage.objects.get(filepath)?.toString();

  describe('createOutputVersions', () => {
    const open = (extra: Partial<OutputVersionInput> = {}, by = req) =>
      createOutputVersions(by, {
        ...deps,
        getFiles: methods.getFiles,
        getConvoFiles: async () => [],
        claimCodeFile: methods.claimCodeFile,
      })?.({
        filename: 'plan.xlsx',
        conversationId: 'convo-1',
        messageId: 'reply-2',
        file_id: 'new-id',
        buffer: Buffer.from('second'),
        sourceDispatchedAt: Date.now() + 1000,
        isDetached: false,
        ...extra,
      });

    it('is off without file marks, and for working files', async () => {
      expect(open({}, reqOff)).toBeUndefined();
      expect(await open({ filename: 'qa/build.py' })).toBeNull();
    });

    it('starts a file at version 1', async () => {
      const output = await open();
      expect(output).toMatchObject({ file_id: 'new-id', isSuperseded: false });
      expect((await output?.keep())?.fields).toMatchObject({
        usage: 1,
        messageId: 'reply-2',
        currentVersion: { version: 1, messageId: 'reply-2' },
        metadata: { codeEnvStale: false },
      });
      expect(await versionsOf()).toEqual([]);
    });

    it('continues the record of the same name and keeps what it held', async () => {
      await create('first', { usage: 1 });
      const output = await open();
      expect(output?.file_id).toBe('file-1');
      expect((await output?.keep())?.fields).toMatchObject({
        usage: 2,
        messageId: 'reply-1',
        currentVersion: { version: 2, messageId: 'reply-2' },
      });
      const [entry] = await versionsOf();
      expect(textAt(entry.filepath)).toBe('first');
    });

    it('lets a newer write win over a detached run only', async () => {
      await create('first');
      const old = { sourceDispatchedAt: 1 };
      expect((await open({ ...old, isDetached: true }))?.isSuperseded).toBe(true);
      expect((await open(old))?.isSuperseded).toBe(false);
    });
  });

  describe('withVersionDeletion', () => {
    const remove = async (deleteVersion: () => Promise<void>) => {
      await create('first');
      await deliver('second', 'reply-2');
      const deleteFile = jest.fn(async () => undefined);
      const run = withVersionDeletion({
        versions: await versionsOf(),
        getDeleteFile: () => deleteVersion,
        deleteFile,
      });
      return { deleteFile, done: run(req, await load()) };
    };

    it('goes on when the bytes of a version are already gone', async () => {
      const missing = Object.assign(new Error('gone'), { code: 'ENOENT' });
      const { deleteFile, done } = await remove(() => Promise.reject(missing));
      await done;
      expect(deleteFile).toHaveBeenCalledTimes(1);
    });

    it('keeps the file when a version cannot be deleted', async () => {
      const { deleteFile, done } = await remove(() => Promise.reject(new Error('storage is down')));
      await expect(done).rejects.toThrow('storage is down');
      expect(deleteFile).not.toHaveBeenCalled();
    });
  });

  describe('keepVersion', () => {
    it('files the stored bytes before they are overwritten', async () => {
      await create('first');
      const { current, kept, previous } = await deliver('second', 'reply-2');

      expect(previous?.toString()).toBe('first');
      expect(current).toMatchObject({ version: 2, messageId: 'reply-2' });
      const versions = await versionsOf();
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ version: 1, bytes: 5, messageId: 'reply-1' });
      expect(versions[0].filepath).toBe(kept?.filepath);
      expect(textAt(versions[0].filepath)).toBe('first');
      expect(textAt((await load()).filepath)).toBe('second');
    });

    it('files nothing when the bytes are the same', async () => {
      await create('first');
      const { current, kept } = await deliver('first', 'reply-2');

      expect(kept).toBeNull();
      expect(current).toMatchObject({ version: 1, messageId: 'reply-1' });
      expect(await versionsOf()).toEqual([]);
      expect(storage.objects.size).toBe(1);
    });

    it('tells apart different bytes of the same length', async () => {
      await create('aaaa');
      expect((await deliver('bbbb', 'reply-2')).kept).not.toBeNull();
    });

    it('carries what was recorded about the version it files', async () => {
      const changes = [{ what: 'value' as const, mark: 1, label: 'Sheet1!B2', outside: false }];
      await create('first', { currentVersion: { version: 4, messageId: 'reply-9', changes } });
      await deliver('second', 'reply-10');

      const [entry] = await versionsOf();
      expect(entry).toMatchObject({ version: 4, messageId: 'reply-9', changes });
      expect((await load()).currentVersion).not.toHaveProperty('changes');
    });

    it('keeps the newest ten and deletes the bytes of the oldest', async () => {
      await create('v1');
      for (let n = 2; n <= MAX_FILE_VERSIONS + 2; n++) {
        await deliver(`v${n}`, `reply-${n}`);
      }

      const versions = await versionsOf();
      expect(versions.map(({ version }) => version)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      expect(versions.map(({ filepath }) => textAt(filepath))).toEqual(
        versions.map(({ version }) => `v${version}`),
      );
      expect(storage.objects.size).toBe(MAX_FILE_VERSIONS + 1);
    });

    it('files under the next number when another writer took this one', async () => {
      const file = await create('first');
      const params = { req, file, buffer: Buffer.from('second') };
      await archiveVersion(params, deps);
      const { kept, current } = await archiveVersion(params, deps);

      expect(kept?.version).toBe(2);
      expect(current.version).toBe(3);
    });

    it('counts all saves of one run as one version, compared with the bytes from before it', async () => {
      await create('first');
      await deliver('draft', 'reply-2');
      await methods.updateFile({
        file_id: 'file-1',
        currentVersion: { version: 2, messageId: 'reply-2', check: { status: 'pending' } },
      });
      const later = await deliver('final', 'reply-2');

      expect(later.kept).toBeNull();
      expect(later.previous?.toString()).toBe('first');
      expect(later.current).toMatchObject({ version: 2, messageId: 'reply-2' });
      expect(later.current).not.toHaveProperty('check');
      expect((await versionsOf()).map(({ filepath }) => textAt(filepath))).toEqual(['first']);

      const next = await deliver('third', 'reply-3');
      expect(next.previous?.toString()).toBe('final');
      expect(next.current?.version).toBe(3);
    });

    it('has nothing to compare with when the run made the file, or lost its first version', async () => {
      await create('first', { currentVersion: { version: 1, messageId: 'reply-1' } });
      expect((await deliver('again', 'reply-1')).previous).toBeNull();
      expect(await versionsOf()).toEqual([]);

      await deliver('second', 'reply-2');
      storage.objects.delete((await versionsOf())[0].filepath);
      expect(await deliver('third', 'reply-2')).toMatchObject({
        previous: null,
        current: { version: 2 },
      });
    });

    it('files a restored version even when the run that made it saves again', async () => {
      await create('first');
      await deliver('second', 'reply-2');
      await restoreVersion({ req, file: await load(), version: 1 }, deps);
      expect((await deliver('third', 'reply-1')).kept).not.toBeNull();
    });

    it('keeps and records nothing while file marks are off', async () => {
      await create('first');
      expect(await deliver('second', 'reply-2', reqOff)).toEqual({});
      expect(await versionsOf()).toEqual([]);
      expect(storage.objects.size).toBe(1);
      expect(await load()).not.toHaveProperty('currentVersion');
    });

    it('gives new bytes a new number when file marks were turned off later', async () => {
      const changes = [{ what: 'value' as const, label: 'A1', outside: true }];
      await create('first', { currentVersion: { version: 4, messageId: 'reply-4', changes } });
      const { current, kept } = await deliver('second', 'reply-5', reqOff);
      expect(kept).toBeUndefined();
      expect(current).toEqual({
        version: 5,
        messageId: 'reply-5',
        createdAt: expect.any(Date),
      });
    });

    it('lets the delivery go ahead when the stored bytes cannot be read', async () => {
      const file = await create('first');
      storage.objects.clear();
      const params = { req, file, buffer: Buffer.from('second'), messageId: 'reply-2' };

      expect(await keepVersion(params, deps)).toMatchObject({
        kept: null,
        previous: null,
        current: { version: 2, messageId: 'reply-2' },
      });
      await expect(archiveVersion(params, deps)).rejects.toThrow('No object');
    });
  });

  describe('restoreVersion', () => {
    it('puts the earlier bytes back and files the current ones, so it can be undone', async () => {
      await create('first', { text: '<p>old</p>', textFormat: 'html', status: 'ready' });
      await deliver('second', 'reply-2');

      const result = await restoreVersion({ req, file: await load(), version: 1 }, deps);

      expect(result.outcome).toBe('restored');
      const file = await load();
      expect(textAt(file.filepath)).toBe('first');
      expect(file).toMatchObject({ bytes: 5, status: 'pending', text: null });
      expect(file.previewRevision).toBeTruthy();
      expect(file.currentVersion).toMatchObject({
        version: 3,
        restoredFrom: 1,
        messageId: 'reply-1',
      });
      expect((await versionsOf()).map(({ filepath }) => textAt(filepath))).toEqual([
        'first',
        'second',
      ]);
      expect(started).toHaveLength(1);
      expect(started[0].buffer.toString()).toBe('first');
      expect(started[0].file.previewRevision).toBe(file.previewRevision);

      await restoreVersion({ req, file, version: 2 }, deps);
      expect(textAt((await load()).filepath)).toBe('second');
    });

    it('restores the oldest version even though filing the current one drops it', async () => {
      await create('v1');
      for (let n = 2; n <= MAX_FILE_VERSIONS + 1; n++) {
        await deliver(`v${n}`, `reply-${n}`);
      }
      await restoreVersion({ req, file: await load(), version: 1 }, deps);

      expect(textAt((await load()).filepath)).toBe('v1');
      expect((await versionsOf()).map(({ version }) => version)).not.toContain(1);
    });

    it('marks the sandbox copy stale', async () => {
      const codeEnvRef = {
        kind: 'user' as const,
        id: userId.toString(),
        storage_session_id: 'session-1',
        file_id: 'sandbox-1',
      };
      await create('first', { metadata: { codeEnvRef } });
      await deliver('second', 'reply-2');
      await restoreVersion({ req, file: await load(), version: 1 }, deps);

      expect((await load()).metadata).toMatchObject({ codeEnvRef, codeEnvStale: true });
    });

    it('stores the text of a file that has no rendered preview', async () => {
      await create('first', { filename: 'notes.txt', type: 'text/plain' });
      await deliver('second', 'reply-2');
      await restoreVersion({ req, file: await load(), version: 1 }, deps);

      expect(await load()).toMatchObject({ text: 'first', textFormat: 'text', status: null });
      expect(started).toEqual([]);
    });

    it('changes nothing when the current bytes cannot be kept', async () => {
      await create('first');
      await deliver('second', 'reply-2');
      const file = await load();
      deps.pushFileVersion = async () => null;

      await expect(restoreVersion({ req, file, version: 1 }, deps)).rejects.toThrow();
      expect(textAt(file.filepath)).toBe('second');
      expect(await load()).toEqual(file);
      expect(storage.objects.size).toBe(2);
    });
  });

  describe('handlers', () => {
    const renderPreview = async ({ buffer }: { buffer: Buffer }) => ({
      text: `<p>${buffer.toString()}</p>`,
      textFormat: 'html' as const,
    });

    it('lists versions newest first without saying where they are stored', async () => {
      await create('first');
      await deliver('second', 'reply-2');
      const { status, body } = await handleListVersions({ req, file: await load() }, deps);

      expect(status).toBe(200);
      expect(body).toMatchObject({
        file_id: 'file-1',
        current: 2,
        versions: [
          { version: 2, bytes: 6, messageId: 'reply-2' },
          { version: 1, bytes: 5, messageId: 'reply-1' },
        ],
      });
      expect(JSON.stringify(body)).not.toMatch(/filepath|uploads|storage/);
    });

    it('shows no history while file marks are off', async () => {
      await create('first');
      await deliver('second', 'reply-2');
      const file = await load();
      const request = { req: reqOff, file, version: '1' };
      expect((await handleListVersions(request, deps)).body).toMatchObject({ versions: [] });
      expect((await handleRestoreVersion(request, deps)).status).toBe(404);
      expect((await handleVersionPreview(request, { ...deps, renderPreview })).status).toBe(404);
      expect(textAt(file.filepath)).toBe('second');
    });

    it('lets only the owner restore', async () => {
      await create('first');
      await deliver('second', 'reply-2');
      const viewer = asUser('someone-else', true);
      const request = { file: await load(), version: '1' };

      expect((await handleRestoreVersion({ req: viewer, ...request }, deps)).status).toBe(403);
      expect(textAt((await load()).filepath)).toBe('second');
      expect(await handleRestoreVersion({ req, ...request }, deps)).toEqual({
        status: 200,
        body: { file_id: 'file-1', status: 'pending', version: 3, bytes: 5 },
      });
    });

    it.each([
      ['0', 400],
      ['1.5', 400],
      ['x', 400],
      ['7', 404],
      ['1', 409],
    ])('answers a restore of version %s with %i', async (version, status) => {
      const file = await create('first');
      expect((await handleRestoreVersion({ req, file, version }, deps)).status).toBe(status);
    });

    it('renders any version, storing nothing', async () => {
      await create('first');
      await deliver('second', 'reply-2');
      const file = await load();
      const preview = (version: string) =>
        handleVersionPreview({ req, file, version }, { ...deps, renderPreview });

      expect((await preview('1')).body).toMatchObject({ status: 'ready', text: '<p>first</p>' });
      expect((await preview('2')).body).toMatchObject({ status: 'ready', text: '<p>second</p>' });
      expect((await preview('3')).status).toBe(404);
      expect(await load()).toEqual(file);
    });

    it('reports a render that failed', async () => {
      const file = await create('first');
      const { body } = await handleVersionPreview(
        { req, file, version: '1' },
        { ...deps, renderPreview: async () => ({ previewError: 'timeout' }) },
      );
      expect(body).toEqual({ file_id: 'file-1', status: 'failed', previewError: 'timeout' });
    });
  });

  it('gives storage what it needs to delete a version after the file changed hands', async () => {
    const file = { ...(await create('first')), tenantId: 'tenant-a' } as IMongoFile;
    await keepVersion({ req, file, buffer: Buffer.from('second') }, deps);
    const [entry] = await versionsOf();
    const heir = new mongoose.Types.ObjectId();
    const moved = { ...file, user: heir, tenantId: 'tenant-b' } as IMongoFile;

    expect(toVersionFile(moved, entry)).toMatchObject({
      user: heir,
      filepath: entry.filepath,
      storageUserId: userId.toString(),
      storageTenantId: 'tenant-a',
    });
  });

  describe('findSourceFileId', () => {
    const upload = (file_id: string, extra: Partial<IMongoFile>) =>
      methods.createFile(
        {
          file_id,
          user: userId,
          filename: 'plan.xlsx',
          filepath: `/uploads/${file_id}`,
          type: XLSX_TYPE,
          bytes: 1,
          context: FileContext.message_attachment,
          ...extra,
        },
        true,
      );
    const find = (convoFiles: string[] = [], requestFileIds: string[] = []) =>
      findSourceFileId(
        {
          userId: userId.toString(),
          filename: 'plan.xlsx',
          conversationId: 'convo-1',
          requestFileIds,
        },
        { getFiles: methods.getFiles, getConvoFiles: async () => convoFiles },
      );

    it('finds an upload by conversation, conversation file list or this message', async () => {
      await upload('upload-1', {});
      expect(await find()).toBeUndefined();
      expect(await find(['upload-1'])).toBe('upload-1');
      expect(await find([], ['upload-1'])).toBe('upload-1');
      await methods.updateFile({ file_id: 'upload-1', conversationId: 'convo-1' });
      expect(await find()).toBe('upload-1');
    });

    it("ignores someone else's upload and generated files", async () => {
      await upload('theirs', { user: new mongoose.Types.ObjectId(), conversationId: 'convo-1' });
      await upload('made', { context: FileContext.execute_code, conversationId: 'convo-1' });
      expect(await find(['theirs', 'made'])).toBeUndefined();
    });
  });
});
