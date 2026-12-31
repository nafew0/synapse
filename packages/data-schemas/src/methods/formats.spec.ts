import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage } from '~/config/tenantContext';
import { createKbFormatMethods, type KbFormatMethods } from './formats';
import { createModels } from '~/models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

let mongoServer: InstanceType<typeof MongoMemoryServer>;
let methods: KbFormatMethods;
let modelsToCleanup: string[] = [];

const asTenant = <T>(tenantId: string, fn: () => Promise<T>): Promise<T> =>
  tenantStorage.run({ tenantId }, fn);

const docId = () => new mongoose.Types.ObjectId().toString();
const spec = { kind: 'xlsx-cells', sheet: 'Sheet1', fields: {}, clear: [], dropSheets: [] };

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const models = createModels(mongoose);
  modelsToCleanup = Object.keys(models);
  Object.assign(mongoose.models, models);
  methods = createKbFormatMethods(mongoose);
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
  for (const name of modelsToCleanup) {
    delete mongoose.models[name];
  }
});

afterEach(async () => {
  await mongoose.models.KbFormat.deleteMany({});
});

describe('institution formats', () => {
  it('needs a tenant to start a draft', async () => {
    await expect(
      methods.startKbFormatDraft({ documentId: docId(), version: 1, name: 'Requisition' }),
    ).rejects.toThrow('tenant');
  });

  it('approves only with a spec and an admin-written "used for"', async () => {
    const documentId = docId();
    await asTenant('uni-a', async () => {
      const draft = await methods.startKbFormatDraft({ documentId, version: 1, name: 'Req' });
      const id = String(draft._id);
      expect(draft.status).toBe('drafting');

      await methods.updateKbFormat(id, { status: 'draft', spec, kind: 'xlsx-cells' });
      expect(await methods.approveKbFormat(id)).toBeNull();

      await methods.updateKbFormat(id, { usedFor: '   ' });
      expect(await methods.approveKbFormat(id)).toBeNull();

      await methods.updateKbFormat(id, { usedFor: 'Buying goods over the office budget' });
      const approved = await methods.approveKbFormat(id);
      expect(approved?.status).toBe('approved');
      expect(approved?.approvedAt).toBeInstanceOf(Date);
    });
  });

  it('keeps an approved format live while a new version is drafted', async () => {
    const documentId = docId();
    await asTenant('uni-a', async () => {
      const draft = await methods.startKbFormatDraft({ documentId, version: 1, name: 'Claim' });
      const id = String(draft._id);
      await methods.updateKbFormat(id, {
        status: 'draft',
        spec,
        kind: 'xlsx-cells',
        usedFor: 'Local travel claims',
      });
      await methods.approveKbFormat(id);

      const redraft = await methods.startKbFormatDraft({ documentId, version: 2, name: 'Claim' });
      expect(String(redraft._id)).toBe(id);
      expect(redraft.status).toBe('approved');
      expect(redraft.version).toBe(2);
    });
  });

  it('lists and serves approved formats of one tenant only', async () => {
    const mine = await asTenant('uni-a', async () => {
      const draft = await methods.startKbFormatDraft({
        documentId: docId(),
        version: 1,
        name: 'Office order',
      });
      const id = String(draft._id);
      await methods.updateKbFormat(id, {
        status: 'draft',
        spec,
        kind: 'docx-layout',
        category: 'office-order',
        usedFor: 'Postings and transfers',
      });
      await methods.approveKbFormat(id);
      await methods.startKbFormatDraft({ documentId: docId(), version: 1, name: 'Unapproved' });
      return id;
    });

    const catalog = await asTenant('uni-a', () => methods.listApprovedKbFormats('uni-a'));
    expect(catalog).toEqual([
      {
        id: mine,
        name: 'Office order',
        category: 'office-order',
        usedFor: 'Postings and transfers',
        kind: 'docx-layout',
      },
    ]);

    const other = await asTenant('uni-b', () => methods.listApprovedKbFormats('uni-b'));
    expect(other).toEqual([]);
    const leaked = await asTenant('uni-b', () => methods.getApprovedKbFormat('uni-b', mine));
    expect(leaked).toBeNull();
    const own = await asTenant('uni-a', () => methods.getApprovedKbFormat('uni-a', mine));
    expect(own?.name).toBe('Office order');
  });

  it('deletes a document’s formats and hands back their assets', async () => {
    const documentId = docId();
    await asTenant('uni-a', async () => {
      const draft = await methods.startKbFormatDraft({ documentId, version: 1, name: 'Order' });
      await methods.updateKbFormat(String(draft._id), {
        assets: [{ name: 'logo.png', fileRef: 'kb/x/logo.png' }],
      });
      const { assets } = await methods.deleteKbFormatsOfDocument(documentId);
      expect(assets).toEqual([{ name: 'logo.png', fileRef: 'kb/x/logo.png' }]);
      expect(await methods.getKbFormatByDocument(documentId)).toBeNull();
    });
  });

  it('treats malformed ids as not found', async () => {
    await asTenant('uni-a', async () => {
      expect(await methods.getKbFormat('nope')).toBeNull();
      expect(await methods.approveKbFormat('nope')).toBeNull();
      expect(await methods.deleteKbFormat('nope')).toBeNull();
    });
  });
});
