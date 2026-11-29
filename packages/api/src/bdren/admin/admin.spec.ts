import os from 'os';
import fs from 'fs';
import path from 'path';
import http from 'http';
import multer from 'multer';
import express from 'express';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AccessRoleIds, ResourceType } from 'librechat-data-provider';
import {
  KbLimits,
  runAsSystem,
  createModels,
  createMethods,
  tenantStorage,
} from '@librechat/data-schemas';
import type { AllMethods } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { AddressInfo } from 'net';
import type { FormatDrafter } from '~/formats/draft';
import type { MemberUsageRow, ModelUsageRow, UsageQuery, UsageRange } from './usage';
import { createLocalKbFileStore } from '~/kb/store';
import { createKbFormatHooks } from '~/admin/formats';
import { recordKbStorage } from '~/kb/disk';
import { dhakaDay } from '~/usage/rollup';
import { createBdrenRouter } from './router';

const KEY = 'bdren_prod_key_test';
const ISSUER = 'https://auth.bdren.test';
const AGENT_VIEWER_ROLE = new Types.ObjectId();
const REMOTE_VIEWER_ROLE = new Types.ObjectId();

let mongoServer: MongoMemoryServer;
let methods: AllMethods;
let server: http.Server;
let base: string;
let root: string;
let productKey: string | undefined = KEY;
let ttl = 300;
let testStart = new Date();
const drafted: string[] = [];

const oneFile: RequestHandler = (req, res, next) => {
  const ticket = (req as unknown as { bdrenTicket: { sizeBytes: number } }).bdrenTicket;
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: ticket.sizeBytes + 1, files: 1 },
  }).single('file')(req, res, (error: unknown) => {
    if ((error as { code?: string } | undefined)?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'too large' });
      return;
    }
    if (error) {
      res.status(400).json({ error: String(error) });
      return;
    }
    next();
  });
};

/**
 * Stands in for synapse-admin's `listUsageByModel` / `listUsageByMember` (tested against real
 * ledger rows in api/server/services/bdrenUsage.spec.js): rows per tenant, in any order.
 */
const usageRows: Record<string, { models: ModelUsageRow[]; members: MemberUsageRow[] }> = {};
const usageCalls: UsageQuery[] = [];
let usageFailure: Error | null = null;
const usageRange = ({ start, end }: UsageQuery): UsageRange => {
  const next = new Date(`${end}T00:00:00+06:00`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { start: new Date(`${start}T00:00:00+06:00`), end: next, timezone: 'Asia/Dhaka' };
};
const usageReport = {
  byModel: async (query: UsageQuery) => {
    usageCalls.push(query);
    if (usageFailure) throw usageFailure;
    const models = usageRows[query.tenantId]?.models ?? [];
    return { range: usageRange(query), models, total: models.length };
  },
  byMember: async (query: UsageQuery) => {
    usageCalls.push(query);
    if (usageFailure) throw usageFailure;
    const members = usageRows[query.tenantId]?.members ?? [];
    return { range: usageRange(query), members, total: members.length };
  },
};

const ids = {
  adminA: '',
  memberA: '',
  adminB: '',
  suspendedA: '',
  globalAgent: '',
  agentA: '',
  agentB: '',
  specialist: '',
};

async function makeUser(tenantId: string, sub: string, extra: Record<string, unknown> = {}) {
  const user = await runAsSystem(() =>
    mongoose.models.User.create({
      name: `User ${sub}`,
      email: `${sub}@${tenantId}.test`,
      provider: 'openid',
      openidId: sub,
      openidIssuer: ISSUER,
      tenantId,
      ...extra,
    }),
  );
  return String(user._id);
}

async function call(
  method: string,
  route: string,
  opts: {
    org?: string;
    sub?: string;
    key?: string | null;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
) {
  const org = opts.org ?? 'org-a';
  const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
  if (opts.key !== null) headers['x-product-key'] = opts.key ?? KEY;
  if (opts.sub !== null && !('x-acting-subject' in headers))
    headers['x-acting-subject'] = opts.sub ?? 'sub-admin-a';
  const response = await fetch(`${base}/institutions/${org}${route}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

/** Writes are audited right after the response is sent, so wait briefly for the last one. */
async function auditEntries(tenantId: string, settle = true) {
  if (settle) await new Promise((r) => setTimeout(r, 800));
  return runAsSystem(() =>
    mongoose.models.AuditLog.find({ tenantId, createdAt: { $gte: testStart } }).lean(),
  );
}

async function makeDoc(tenantId: string, title: string) {
  return tenantStorage.run({ tenantId }, () =>
    methods.createKbDocument({
      title,
      createdBy: null,
      file: {
        fileRef: `kb/x/${title}.txt`,
        filename: `${title}.txt`,
        mimeType: 'text/plain',
        sha256: title,
        sizeBytes: 10,
      },
    }),
  );
}

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  Object.assign(mongoose.models, createModels(mongoose));
  methods = createMethods(mongoose);
  await mongoose.connect(mongoServer.getUri());
  await mongoose.models.AuditLog.init();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bdren-admin-'));
  const store = createLocalKbFileStore(root);
  /** Drafts at once, as a PDF or picture would: a docx-layout spec and the Word-file hint. */
  const drafter: FormatDrafter = {
    async draft(input) {
      drafted.push(input.mimeType);
      await tenantStorage.run({ tenantId: input.tenantId }, () =>
        methods.updateKbFormat(input.formatId, {
          status: 'draft',
          name: 'Name the drafter chose',
          category: 'letter',
          kind: 'docx-layout',
          spec: { kind: 'docx-layout' } as never,
          checks: ['Upload the Word file'],
        }),
      );
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    createBdrenRouter({
      productKey: () => productKey,
      issuer: () => ISSUER,
      uploadSecret: () => (productKey ? `upload:${productKey}` : undefined),
      uploadTtlSeconds: () => ttl,
      oneFile,
      methods,
      store,
      index: null,
      uploadBaseUrl: () => `${base}/upload`,
      recordAuditEntry: (entry) => methods.recordAuditEntry(entry as never),
      grantPermission: async ({
        principalType,
        principalId,
        tenantId,
        resourceType,
        resourceId,
        accessRoleId,
      }) =>
        runAsSystem(() =>
          mongoose.models.AclEntry.updateOne(
            { principalType, principalId, tenantId, resourceType, resourceId },
            {
              $set: {
                principalModel: 'Group',
                permBits: 1,
                roleId:
                  accessRoleId === AccessRoleIds.REMOTE_AGENT_VIEWER
                    ? REMOTE_VIEWER_ROLE
                    : AGENT_VIEWER_ROLE,
              },
            },
            { upsert: true },
          ),
        ),
      findRoleByIdentifier: async (id) => ({
        _id: id === AccessRoleIds.REMOTE_AGENT_VIEWER ? REMOTE_VIEWER_ROLE : AGENT_VIEWER_ROLE,
      }),
      deleteConfig: async () => null,
      formats: {
        methods,
        drafter,
        hooks: createKbFormatHooks({ methods, store, drafter }),
      },
      usage: usageReport,
    }),
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((done) => server.close(done));
  await mongoose.disconnect();
  await mongoServer.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  productKey = KEY;
  ttl = 300;
  usageCalls.length = 0;
  usageFailure = null;
  for (const key of Object.keys(usageRows)) delete usageRows[key];
  testStart = new Date();
  const names = [
    'Institution',
    'User',
    'Group',
    'AclEntry',
    'Agent',
    'KbDocument',
    'KbDocumentVersion',
    'KbIngestJob',
    'KbStorageDaily',
    'UsageDaily',
    'BdrenUploadTicket',
    'KbFormat',
  ];
  drafted.length = 0;
  await Promise.all(names.map((n) => runAsSystem(() => mongoose.models[n].deleteMany({}))));
  await runAsSystem(async () => {
    await mongoose.models.Institution.create([
      { tenantId: 'tenant-a', name: 'Uni A', bdrenOrganizationId: 'org-a' },
      { tenantId: 'tenant-b', name: 'Uni B', bdrenOrganizationId: 'org-b' },
    ]);
  });
  ids.adminA = await makeUser('tenant-a', 'sub-admin-a');
  ids.memberA = await makeUser('tenant-a', 'sub-member-a');
  ids.suspendedA = await makeUser('tenant-a', 'sub-suspended-a', { membershipStatus: 'suspended' });
  ids.adminB = await makeUser('tenant-b', 'sub-admin-b');
  await makeUser('tenant-b', 'sub-member-b');
  const agent = (over: Record<string, unknown>) =>
    runAsSystem(async () =>
      String(
        (
          await mongoose.models.Agent.create({
            author: new Types.ObjectId(),
            provider: 'x',
            model: 'y',
            versions: [],
            ...over,
          })
        )._id,
      ),
    );
  ids.specialist = await agent({ id: 'agent_spec', name: 'Specialist', orchestrationOnly: true });
  ids.globalAgent = await agent({
    id: 'agent_global',
    name: 'Global',
    edges: [{ from: 'agent_global', to: 'agent_spec', edgeType: 'handoff' }],
  });
  ids.agentA = await agent({ id: 'agent_a', name: 'Agent A', tenantId: 'tenant-a' });
  ids.agentB = await agent({ id: 'agent_b', name: 'Agent B', tenantId: 'tenant-b' });
  /** The superadmin enabled the platform agent (and its specialist) for tenant A only. */
  const audience = await runAsSystem(() =>
    mongoose.models.Group.create({
      name: 'All A',
      source: 'local',
      tenantId: 'tenant-a',
      managedKind: 'tenant_all_active_members',
      memberIds: [],
    }),
  );
  await runAsSystem(() =>
    mongoose.models.AclEntry.create(
      [ids.globalAgent, ids.specialist].map((resourceId) => ({
        principalType: 'group',
        principalModel: 'Group',
        principalId: audience._id,
        tenantId: 'tenant-a',
        resourceType: ResourceType.AGENT,
        resourceId,
        permBits: 1,
        roleId: AGENT_VIEWER_ROLE,
      })),
    ),
  );
});

const READ_ROUTES: [string, string][] = [
  ['GET', '/knowledge'],
  ['GET', '/knowledge/storage'],
  ['GET', '/groups'],
  ['GET', '/agents'],
  ['GET', '/members'],
  ['GET', '/usage/daily?start=2026-11-01&end=2026-11-02'],
  ['GET', '/formats'],
  ['GET', '/usage/models?start=2026-11-01&end=2026-11-02'],
  ['GET', '/usage/members?start=2026-11-01&end=2026-11-02'],
];

describe('authentication', () => {
  it('refuses every route without a product key (401)', async () => {
    for (const [method, route] of READ_ROUTES) {
      expect((await call(method, route, { key: null })).status).toBe(401);
    }
    expect((await call('POST', '/groups', { key: null, body: { name: 'x' } })).status).toBe(401);
    expect((await call('POST', '/knowledge/upload-url', { key: null, body: {} })).status).toBe(401);
    expect((await fetch(`${base}/admin-manifest`)).status).toBe(401);
  });

  it('refuses a wrong key (401) and fails closed when no key is configured (503)', async () => {
    for (const [method, route] of READ_ROUTES) {
      expect((await call(method, route, { key: 'nope' })).status).toBe(401);
    }
    productKey = undefined;
    expect((await call('GET', '/groups')).status).toBe(503);
  });

  it('serves the manifest to the product key', async () => {
    const response = await fetch(`${base}/admin-manifest`, { headers: { 'x-product-key': KEY } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sections.map((s: { key: string }) => s.key)).toEqual([
      'knowledge',
      'access-groups',
      'usage',
      'formats',
    ]);
    expect(body.sections[2].paths).toEqual({
      daily: 'GET /api/bdren/institutions/{orgId}/usage/daily?start&end',
      models: 'GET /api/bdren/institutions/{orgId}/usage/models?start&end',
      members: 'GET /api/bdren/institutions/{orgId}/usage/members?start&end',
    });
  });

  it('404 for an organization that is not mapped, 400 for malformed ids and a missing subject', async () => {
    expect((await call('GET', '/groups', { org: 'org-unknown' })).status).toBe(404);
    expect((await call('GET', '/groups', { org: 'bad%20id' })).status).toBe(400);
    expect((await call('GET', '/groups', { sub: null as never, key: KEY })).status).toBe(400);
  });

  it('403 for a subject that is unknown, suspended, from another issuer, or in no tenant', async () => {
    expect((await call('GET', '/groups', { sub: 'sub-nobody' })).status).toBe(403);
    expect((await call('GET', '/groups', { sub: 'sub-suspended-a' })).status).toBe(403);
    expect(
      (await call('GET', '/groups', { headers: { 'x-acting-issuer': 'https://evil.test' } }))
        .status,
    ).toBe(403);
    await runAsSystem(() =>
      mongoose.models.User.updateOne(
        { openidId: 'sub-member-a' },
        { $set: { openidIssuer: 'https://other.test' } },
      ),
    );
    expect((await call('GET', '/groups', { sub: 'sub-member-a' })).status).toBe(403);
  });
});

describe('tenant isolation: a forged or mismatched organization id', () => {
  it('tenant A admin on tenant B organization reaches nothing, on every read and write route', async () => {
    const docB = (await makeDoc('tenant-b', 'b-secret')).document;
    const group = await call('POST', '/groups', {
      org: 'org-b',
      sub: 'sub-admin-b',
      body: { name: 'B group', members: ['sub-member-b'] },
    });
    expect(group.status).toBe(201);
    const groupId = group.body.group.id;

    for (const [method, route] of READ_ROUTES) {
      expect((await call(method, route, { org: 'org-b', sub: 'sub-admin-a' })).status).toBe(403);
    }
    const attempts: [string, string, unknown?][] = [
      ['POST', '/knowledge/upload-url', { filename: 'a.txt', sizeBytes: 5 }],
      ['PATCH', `/knowledge/${docB._id}`, { title: 'pwned' }],
      ['DELETE', `/knowledge/${docB._id}`],
      ['POST', `/knowledge/${docB._id}/retry`],
      ['GET', `/knowledge/${docB._id}/versions`],
      ['POST', '/groups', { name: 'evil' }],
      ['GET', `/groups/${groupId}`],
      ['PATCH', `/groups/${groupId}`, { name: 'pwned' }],
      ['DELETE', `/groups/${groupId}`],
    ];
    for (const [method, route, body] of attempts) {
      const { status } = await call(method, route, { org: 'org-b', sub: 'sub-admin-a', body });
      expect([method, route, status]).toEqual([method, route, 403]);
    }
    const after = await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
      methods.getKbDocument(String(docB._id)),
    );
    expect(after?.title).toBe('b-secret');
    const groups = await call('GET', '/groups', { org: 'org-b', sub: 'sub-admin-b' });
    expect(groups.body.groups.map((g: { name: string }) => g.name)).toEqual(['B group']);
  });

  it('a subject cannot be borrowed across tenants even when it exists in both', async () => {
    await makeUser('tenant-b', 'sub-admin-a');
    const mine = await call('GET', '/groups', { org: 'org-a', sub: 'sub-admin-a' });
    expect(mine.status).toBe(200);
    const theirs = await call('GET', '/groups', { org: 'org-b', sub: 'sub-admin-a' });
    expect(theirs.status).toBe(200);
    await call('POST', '/groups', {
      org: 'org-a',
      sub: 'sub-admin-a',
      body: { name: 'only in A' },
    });
    const inB = await call('GET', '/groups', { org: 'org-b', sub: 'sub-admin-a' });
    expect(inB.body.groups).toEqual([]);
  });

  it("with the right organization, another tenant's ids are simply not found (404)", async () => {
    const docB = (await makeDoc('tenant-b', 'b-doc')).document;
    const groupB = await call('POST', '/groups', {
      org: 'org-b',
      sub: 'sub-admin-b',
      body: { name: 'B' },
    });
    const idB = groupB.body.group.id;
    for (const [method, route, body] of [
      ['PATCH', `/knowledge/${docB._id}`, { title: 'x' }],
      ['DELETE', `/knowledge/${docB._id}`],
      ['POST', `/knowledge/${docB._id}/retry`],
      ['GET', `/groups/${idB}`],
      ['PATCH', `/groups/${idB}`, { name: 'x' }],
      ['DELETE', `/groups/${idB}`],
    ] as [string, string, unknown?][]) {
      expect([method, route, (await call(method, route, { body })).status]).toEqual([
        method,
        route,
        404,
      ]);
    }
    const intact = await tenantStorage.run({ tenantId: 'tenant-b' }, () =>
      methods.getKbDocument(String(docB._id)),
    );
    expect(intact?.title).toBe('b-doc');
    expect(
      (await call('GET', '/groups', { org: 'org-b', sub: 'sub-admin-b' })).body.groups,
    ).toHaveLength(1);
  });
});

describe('knowledge base', () => {
  it("lists only the caller's documents", async () => {
    await makeDoc('tenant-a', 'a-doc');
    await makeDoc('tenant-b', 'b-doc');
    const a = await call('GET', '/knowledge');
    expect(a.body.documents.map((d: { title: string }) => d.title)).toEqual(['a-doc']);
    const b = await call('GET', '/knowledge', { org: 'org-b', sub: 'sub-admin-b' });
    expect(b.body.documents.map((d: { title: string }) => d.title)).toEqual(['b-doc']);
  });

  it("reports only the caller's disk use, now and per day, and adds versions to usage", async () => {
    await makeDoc('tenant-a', 'a-doc');
    await makeDoc('tenant-a', 'a-doc-2');
    await makeDoc('tenant-b', 'b-doc');
    await recordKbStorage(methods, 'tenant-a');
    await recordKbStorage(methods, 'tenant-b');

    const a = await call('GET', '/knowledge/storage?days=30');
    expect(a.status).toBe(200);
    expect(a.body).toEqual({
      current: {
        documents: 2,
        versions: 2,
        originalBytes: 20,
        parsedBytes: 0,
        indexChunks: 0,
        totalBytes: 20,
        limitBytes: KbLimits.maxTotalBytes,
        measuredAt: expect.any(String),
      },
      daily: [
        {
          day: dhakaDay(new Date()),
          documents: 2,
          versions: 2,
          originalBytes: 20,
          parsedBytes: 0,
          totalBytes: 20,
        },
      ],
    });
    const b = await call('GET', '/knowledge/storage', { org: 'org-b', sub: 'sub-admin-b' });
    expect(b.body.current).toMatchObject({ documents: 1, totalBytes: 10 });
    expect(b.body.daily).toEqual([expect.objectContaining({ totalBytes: 10 })]);

    const crossed = await call('GET', '/knowledge/storage', { org: 'org-b', sub: 'sub-admin-a' });
    expect(crossed.status).toBe(403);
    for (const days of ['0', '366', 'x', '1.5']) {
      expect((await call('GET', `/knowledge/storage?days=${days}`)).status).toBe(400);
    }

    const listed = await call('GET', '/knowledge');
    expect(listed.body.usage).toEqual({ documents: 2, bytes: 20, versions: 2, totalBytes: 20 });
  });

  const issue = (extra: Record<string, unknown> = {}, who: { org?: string; sub?: string } = {}) =>
    call('POST', '/knowledge/upload-url', {
      ...who,
      body: { filename: 'contacts.txt', sizeBytes: 12, title: 'Contacts', ...extra },
    });

  const send = (url: string, content: string, name = 'contacts.txt') => {
    const form = new FormData();
    form.append('file', new Blob([content]), name);
    return fetch(url, { method: 'POST', body: form });
  };

  it('issues a signed URL and accepts exactly one upload into the issuing tenant', async () => {
    const ticket = await issue();
    expect(ticket.status).toBe(201);
    expect(ticket.body).toMatchObject({ method: 'POST', fieldName: 'file', maxBytes: 12 });
    const first = await send(ticket.body.uploadUrl, 'hello world!');
    expect(first.status).toBe(201);
    const second = await send(ticket.body.uploadUrl, 'hello world!');
    expect(second.status).toBe(410);

    const a = await call('GET', '/knowledge');
    expect(a.body.documents).toHaveLength(1);
    expect(a.body.documents[0]).toMatchObject({ title: 'Contacts', filename: 'contacts.txt' });
    const b = await call('GET', '/knowledge', { org: 'org-b', sub: 'sub-admin-b' });
    expect(b.body.documents).toEqual([]);
    const created = await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      methods.listKbDocuments(),
    );
    expect(String(created[0].createdBy)).toBe(ids.adminA);
  });

  it('rejects an expired link (410)', async () => {
    ttl = 1;
    const ticket = await issue();
    await new Promise((r) => setTimeout(r, 2100));
    expect((await send(ticket.body.uploadUrl, 'hello world!')).status).toBe(410);
  });

  it('rejects forged, tampered and swapped links (403) and spends nothing', async () => {
    const t1 = await issue();
    const t2 = await issue({}, { org: 'org-b', sub: 'sub-admin-b' });
    const url = new URL(t1.body.uploadUrl);
    const other = new URL(t2.body.uploadUrl);
    const forged = new URL(url);
    forged.searchParams.set('sig', 'a'.repeat(64));
    expect((await send(forged.toString(), 'hello world!')).status).toBe(403);
    const tampered = new URL(url);
    tampered.searchParams.set('exp', String(Number(url.searchParams.get('exp')) + 600));
    expect((await send(tampered.toString(), 'hello world!')).status).toBe(403);
    const swapped = new URL(other);
    swapped.searchParams.set('sig', url.searchParams.get('sig')!);
    expect((await send(swapped.toString(), 'hello world!')).status).toBe(403);
    const noSig = new URL(url);
    noSig.search = '';
    expect((await send(noSig.toString(), 'hello world!')).status).toBe(403);
    expect((await send(`${base}/upload/not-a-ticket?exp=1&sig=ab`, 'x')).status).toBe(403);
    expect((await send(t1.body.uploadUrl, 'hello world!')).status).toBe(201);
  });

  it('a ticket from one tenant cannot write into another, and cannot target their document', async () => {
    const docB = (await makeDoc('tenant-b', 'b-doc')).document;
    expect((await issue({ documentId: String(docB._id) })).status).toBe(404);
    const t = await issue({}, { org: 'org-b', sub: 'sub-admin-b' });
    expect((await send(t.body.uploadUrl, 'hello world!')).status).toBe(201);
    expect((await call('GET', '/knowledge')).body.documents).toEqual([]);
    expect(
      (await call('GET', '/knowledge', { org: 'org-b', sub: 'sub-admin-b' })).body.documents,
    ).toHaveLength(2);
  });

  it('enforces the size and type fixed at issue time', async () => {
    expect((await issue({ filename: 'run.exe' })).status).toBe(400);
    expect((await issue({ sizeBytes: 0 })).status).toBe(400);
    expect((await issue({ sizeBytes: 10 * 1024 * 1024 * 1024 })).status).toBe(400);
    const big = await issue();
    expect((await send(big.body.uploadUrl, 'x'.repeat(5000))).status).toBe(413);
    const wrongType = await issue();
    expect((await send(wrongType.body.uploadUrl, 'hello world!', 'contacts.pdf')).status).toBe(400);
    expect((await call('GET', '/knowledge')).body.documents).toEqual([]);
  });

  it('refuses the upload when the acting admin has left the tenant meanwhile', async () => {
    const t = await issue();
    await runAsSystem(() =>
      mongoose.models.User.updateOne(
        { openidId: 'sub-admin-a' },
        { $set: { membershipStatus: 'suspended' } },
      ),
    );
    expect((await send(t.body.uploadUrl, 'hello world!')).status).toBe(403);
  });

  it('renames, retries and deletes inside the tenant, and audits each write', async () => {
    const doc = (await makeDoc('tenant-a', 'old')).document;
    expect((await call('PATCH', `/knowledge/${doc._id}`, { body: { title: 'new' } })).status).toBe(
      200,
    );
    expect((await call('DELETE', `/knowledge/${doc._id}`)).status).toBe(204);
    const t = await issue();
    await send(t.body.uploadUrl, 'hello world!');
    const actions = (await auditEntries('tenant-a')).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'institution.kb_document_renamed',
        'institution.kb_document_deleted',
        'institution.kb_upload_url_issued',
        'institution.kb_document_uploaded',
      ]),
    );
    expect(await auditEntries('tenant-b')).toEqual([]);
    const entry = (await auditEntries('tenant-a')).find(
      (e) => e.action === 'institution.kb_document_renamed',
    );
    expect(entry?.actor).toMatchObject({ type: 'api', id: ids.adminA });
    expect(entry?.actor.name).toContain('sub-admin-a');
  });
});

describe('access groups and agents', () => {
  it("lists grantable agents of the tenant and the platform, never another tenant's or specialists", async () => {
    const a = await call('GET', '/agents');
    expect(a.body.agents.map((x: { id: string }) => x.id).sort()).toEqual([
      'agent_a',
      'agent_global',
    ]);
    const b = await call('GET', '/agents', { org: 'org-b', sub: 'sub-admin-b' });
    expect(b.body.agents.map((x: { id: string }) => x.id)).toEqual(['agent_b']);
  });

  it('does not let an admin hand out a platform agent the superadmin has not enabled for the tenant', async () => {
    const res = await call('POST', '/groups', {
      org: 'org-b',
      sub: 'sub-admin-b',
      body: { name: 'x', agents: ['agent_global'] },
    });
    expect(res.status).toBe(400);
    expect(
      await runAsSystem(() => mongoose.models.AclEntry.countDocuments({ tenantId: 'tenant-b' })),
    ).toBe(0);
    const failed = (await auditEntries('tenant-b')).filter((e) => e.outcome === 'failure');
    expect(failed.map((e) => e.action)).toContain('institution.access_group_created');
  });

  it('creates, updates and deletes a group with members and agents, and audits it', async () => {
    const created = await call('POST', '/groups', {
      body: {
        name: 'Faculty',
        description: 'd',
        members: ['sub-member-a'],
        agents: ['agent_global', 'agent_a'],
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.group.id;
    expect(created.body.group.members.map((m: { subject: string }) => m.subject)).toEqual([
      'sub-member-a',
    ]);
    expect(created.body.group.agents.map((x: { id: string }) => x.id).sort()).toEqual([
      'agent_a',
      'agent_global',
    ]);
    const specialistAcl = await runAsSystem(() =>
      mongoose.models.AclEntry.countDocuments({
        principalId: new Types.ObjectId(id),
        resourceType: ResourceType.REMOTE_AGENT,
      }),
    );
    expect(specialistAcl).toBe(1);

    const updated = await call('PATCH', `/groups/${id}`, {
      body: { name: 'Faculty 2', members: ['sub-admin-a'], agents: ['agent_a'] },
    });
    expect(updated.body.group).toMatchObject({ name: 'Faculty 2' });
    expect(updated.body.group.agents.map((x: { id: string }) => x.id)).toEqual(['agent_a']);
    expect(updated.body.group.members.map((m: { subject: string }) => m.subject)).toEqual([
      'sub-admin-a',
    ]);
    expect(
      await runAsSystem(() =>
        mongoose.models.AclEntry.countDocuments({ principalId: new Types.ObjectId(id) }),
      ),
    ).toBe(1);

    expect((await call('DELETE', `/groups/${id}`)).status).toBe(204);
    expect(
      await runAsSystem(() =>
        mongoose.models.AclEntry.countDocuments({ principalId: new Types.ObjectId(id) }),
      ),
    ).toBe(0);
    expect((await call('GET', '/groups')).body.groups).toEqual([]);

    const actions = (await auditEntries('tenant-a')).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'institution.access_group_created',
        'institution.access_group_updated',
        'institution.access_group_deleted',
      ]),
    );
    expect(await auditEntries('tenant-b')).toEqual([]);
  });

  it("refuses another tenant's members and agents, and ids that are not real", async () => {
    const memberB = await call('POST', '/groups', {
      body: { name: 'x', members: ['sub-member-b'] },
    });
    expect(memberB.status).toBe(400);
    const agentB = await call('POST', '/groups', { body: { name: 'x', agents: ['agent_b'] } });
    expect(agentB.status).toBe(400);
    const specialist = await call('POST', '/groups', {
      body: { name: 'x', agents: ['agent_spec'] },
    });
    expect(specialist.status).toBe(400);
    const suspended = await call('POST', '/groups', {
      body: { name: 'x', members: ['sub-suspended-a'] },
    });
    expect(suspended.status).toBe(400);
    expect((await call('GET', '/groups/not-an-id')).status).toBe(404);
    expect((await call('POST', '/groups', { body: { name: '' } })).status).toBe(400);
    expect((await call('GET', '/groups')).body.groups).toEqual([]);
    expect(
      await runAsSystem(() =>
        mongoose.models.AclEntry.countDocuments({
          resourceType: ResourceType.AGENT,
          tenantId: 'tenant-a',
          principalId: { $ne: undefined },
          roleId: AGENT_VIEWER_ROLE,
        }),
      ),
    ).toBe(2);
  });

  it('never exposes or edits system-managed groups', async () => {
    const managed = await runAsSystem(() =>
      mongoose.models.Group.findOne({
        tenantId: 'tenant-a',
        managedKind: 'tenant_all_active_members',
      }).lean(),
    );
    if (!managed) throw new Error('audience missing');
    expect((await call('GET', '/groups')).body.groups).toEqual([]);
    expect((await call('PATCH', `/groups/${managed._id}`, { body: { name: 'x' } })).status).toBe(
      404,
    );
    expect((await call('DELETE', `/groups/${managed._id}`)).status).toBe(404);
  });

  it("lists members of the caller's tenant only", async () => {
    const a = await call('GET', '/members');
    expect(a.body.members.map((m: { subject: string }) => m.subject).sort()).toEqual([
      'sub-admin-a',
      'sub-member-a',
    ]);
  });
});

describe('usage', () => {
  it("returns only the caller's tenant, per member per day, and validates the range", async () => {
    const row = (tenantId: string, user: string, day: string) => ({
      key: `${tenantId}|${user}|${day}`,
      tenantId,
      user,
      day,
      service: 'openrouter',
      taskType: 'chat',
      billable: true,
      requests: 2,
      units: 10,
      costUsd: 0.001,
      rows: 2,
    });
    await runAsSystem(() =>
      mongoose.models.UsageDaily.create([
        row('tenant-a', ids.memberA, '2026-11-01'),
        row('tenant-a', ids.adminA, '2026-11-02'),
        row('tenant-b', ids.adminB, '2026-11-01'),
      ]),
    );
    const a = await call('GET', '/usage/daily?start=2026-11-01&end=2026-11-30');
    expect(a.status).toBe(200);
    expect(a.body.rows).toHaveLength(2);
    expect(a.body.rows.map((r: { member: { subject: string } }) => r.member.subject)).toEqual([
      'sub-member-a',
      'sub-admin-a',
    ]);
    expect(a.body.rows[0]).toMatchObject({
      requests: 2,
      units: 10,
      credits: 1000,
      taskType: 'chat',
    });
    const b = await call('GET', '/usage/daily?start=2026-11-01&end=2026-11-30', {
      org: 'org-b',
      sub: 'sub-admin-b',
    });
    expect(b.body.rows).toHaveLength(1);
    expect(b.body.rows[0].member.subject).toBe('sub-admin-b');
    expect((await call('GET', '/usage/daily?start=2026-11-01')).status).toBe(400);
    expect((await call('GET', '/usage/daily?start=2026-01-01&end=2026-12-31')).status).toBe(400);
  });

  const model = (displayName: string, totalTokens: number, over: Partial<ModelUsageRow> = {}) => ({
    displayName,
    modelKey: `${displayName.toLowerCase()}-model`,
    promptTokens: totalTokens - 10,
    completionTokens: 10,
    totalTokens,
    eventCount: 3,
    memberCount: 2,
    lastUsedAt: new Date('2026-11-20T08:00:00.000Z'),
    ...over,
  });

  it("lists models busiest first with each one's share of the tokens", async () => {
    usageRows['tenant-a'] = {
      models: [model('Claude', 250), model('Office Assistant', 600), model('Coding Expert', 150)],
      members: [],
    };
    usageRows['tenant-b'] = { models: [model('B Secret Model', 9999)], members: [] };

    const a = await call('GET', '/usage/models?start=2026-11-01&end=2026-11-30');
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({
      start: '2026-11-01',
      end: '2026-11-30',
      timezone: 'Asia/Dhaka',
      from: '2026-10-31T18:00:00.000Z',
      to: '2026-11-30T18:00:00.000Z',
      total: 1000,
      truncated: false,
    });
    expect(a.body.models.map((m: { name: string }) => m.name)).toEqual([
      'Office Assistant',
      'Claude',
      'Coding Expert',
    ]);
    expect(a.body.models[0]).toEqual({
      name: 'Office Assistant',
      tokens: 600,
      promptTokens: 590,
      completionTokens: 10,
      requests: 3,
      members: 2,
      share: 0.6,
      lastUsedAt: '2026-11-20T08:00:00.000Z',
    });
    const shares = a.body.models.map((m: { share: number }) => m.share);
    expect(shares).toEqual([0.6, 0.25, 0.15]);
    expect(JSON.stringify(a.body)).not.toContain('B Secret Model');
    expect(usageCalls).toEqual([{ tenantId: 'tenant-a', start: '2026-11-01', end: '2026-11-30' }]);

    const b = await call('GET', '/usage/models?start=2026-11-01&end=2026-11-30', {
      org: 'org-b',
      sub: 'sub-admin-b',
    });
    expect(b.body.models.map((m: { name: string }) => m.name)).toEqual(['B Secret Model']);
    expect(b.body.models[0].share).toBe(1);
    expect(usageCalls[1].tenantId).toBe('tenant-b');
  });

  it('reports an empty range as zero, not as a division by zero', async () => {
    const empty = await call('GET', '/usage/models?start=2026-11-01&end=2026-11-01');
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ total: 0, models: [] });
    usageRows['tenant-a'] = { models: [model('Claude', 0, { lastUsedAt: null })], members: [] };
    const idle = await call('GET', '/usage/models?start=2026-11-01&end=2026-11-01');
    expect(idle.body.models[0]).toMatchObject({ share: 0, lastUsedAt: null });
  });

  it("keys members by their bdren.ai subject and never resolves another tenant's user", async () => {
    const row = (userId: string, name: string, totalTokens: number) => ({
      userId,
      name,
      email: `${name}@x.test`,
      promptTokens: totalTokens,
      completionTokens: 0,
      totalTokens,
      eventCount: 1,
      lastUsedAt: '2026-11-03T00:00:00.000Z',
    });
    usageRows['tenant-a'] = {
      models: [],
      members: [
        row(ids.memberA, 'member', 500),
        row(ids.adminA, 'admin', 100),
        row(ids.adminB, 'foreign', 50),
      ],
    };
    const a = await call('GET', '/usage/members?start=2026-11-01&end=2026-11-30');
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({
      start: '2026-11-01',
      end: '2026-11-30',
      timezone: 'Asia/Dhaka',
    });
    expect(a.body.members.map((m: { subject: string | null }) => m.subject)).toEqual([
      'sub-member-a',
      'sub-admin-a',
      null,
    ]);
    expect(a.body.members[0]).toEqual({
      subject: 'sub-member-a',
      name: 'member',
      email: 'member@x.test',
      tokens: 500,
      promptTokens: 500,
      completionTokens: 0,
      requests: 1,
      lastUsedAt: '2026-11-03T00:00:00.000Z',
    });
    expect(usageCalls).toEqual([{ tenantId: 'tenant-a', start: '2026-11-01', end: '2026-11-30' }]);
  });

  it('refuses a bad range on both tables before reading anything, and passes report errors on', async () => {
    for (const table of ['models', 'members']) {
      for (const query of [
        'start=2026-11-01',
        'start=2026-11-30&end=2026-11-01',
        'start=2026-01-01&end=2026-12-31',
        'start=2026-11-1&end=2026-11-30',
      ]) {
        expect((await call('GET', `/usage/${table}?${query}`)).status).toBe(400);
      }
    }
    expect(usageCalls).toHaveLength(0);
    usageFailure = Object.assign(new Error('Institution not found'), { statusCode: 404 });
    expect((await call('GET', '/usage/models?start=2026-11-01&end=2026-11-30')).status).toBe(404);
    usageFailure = new Error('boom');
    const crash = await call('GET', '/usage/members?start=2026-11-01&end=2026-11-30');
    expect(crash).toEqual({ status: 500, body: { error: 'Failed to load member usage' } });
  });
});

describe('formats', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );

  const uploadPicture = async (
    extra: Record<string, unknown> = { useAsFormat: true },
    who: { org?: string; sub?: string } = {},
  ) => {
    const ticket = await call('POST', '/knowledge/upload-url', {
      ...who,
      body: {
        filename: 'notice.png',
        sizeBytes: PNG.length,
        title: 'Notice',
        category: 'Notice',
        ...extra,
      },
    });
    if (ticket.status !== 201) return { ticket, upload: null };
    const form = new FormData();
    form.append('file', new Blob([PNG]), 'notice.png');
    const response = await fetch(ticket.body.uploadUrl, { method: 'POST', body: form });
    const body = await response.json();
    return { ticket, upload: { status: response.status, body } };
  };

  const settle = () => new Promise((r) => setTimeout(r, 100));

  it('drafts an upload marked as a format, only in the uploading institution', async () => {
    const { upload } = await uploadPicture();
    expect(upload?.status).toBe(201);
    expect(upload?.body.format).toMatchObject({ name: 'Notice', status: 'drafting' });
    await settle();
    expect(drafted).toEqual(['image/png']);

    const a = await call('GET', '/formats');
    expect(a.body.formats).toEqual([
      expect.objectContaining({
        name: 'Notice',
        status: 'draft',
        checks: ['Upload the Word file'],
      }),
    ]);
    const id = a.body.formats[0].id;
    expect((await call('GET', `/formats/${id}`)).body.format.id).toBe(id);
    const b = await call('GET', '/formats', { org: 'org-b', sub: 'sub-admin-b' });
    expect(b.body.formats).toEqual([]);
    expect((await call('GET', `/formats/${id}`, { org: 'org-b', sub: 'sub-admin-b' })).status).toBe(
      404,
    );
  });

  it('refuses a picture that is not a format and a format flag on a new version', async () => {
    const plain = await uploadPicture({});
    expect(plain.upload?.status).toBe(400);
    const { document } = await makeDoc('tenant-a', 'letter');
    const version = await uploadPicture({ useAsFormat: true, documentId: String(document._id) });
    expect(version.ticket.status).toBe(400);
  });

  it('needs "used for" before approval, then approves, redrafts and deletes with an audit trail', async () => {
    await uploadPicture();
    await settle();
    const id = (await call('GET', '/formats')).body.formats[0].id;

    const early = await call('POST', `/formats/${id}/approve`);
    expect(early.status).toBe(409);
    expect(early.body.error).toContain('used for');

    const edited = await call('PATCH', `/formats/${id}`, {
      body: { name: 'Office notice', category: 'Notice', usedFor: 'Notices to all staff' },
    });
    expect(edited.body.format).toMatchObject({ name: 'Office notice', category: 'notice' });
    const approved = await call('POST', `/formats/${id}/approve`);
    expect(approved.body.format.status).toBe('approved');

    const redrafted = await call('POST', `/formats/${id}/redraft`);
    expect(redrafted.status).toBe(202);
    await settle();
    expect(drafted).toHaveLength(2);
    expect((await call('GET', `/formats/${id}`)).body.format.status).toBe('draft');

    expect(
      (await call('DELETE', `/formats/${id}`, { org: 'org-b', sub: 'sub-admin-b' })).status,
    ).toBe(404);
    expect((await call('DELETE', `/formats/${id}`)).status).toBe(204);
    expect((await call('GET', '/formats')).body.formats).toEqual([]);

    const actions = (await auditEntries('tenant-a')).map((entry) => entry.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'institution.kb_format_updated',
        'institution.kb_format_approved',
        'institution.kb_format_redrafted',
        'institution.kb_format_deleted',
      ]),
    );
  });

  it('makes a format from a document already in the knowledge base', async () => {
    const { upload } = await uploadPicture();
    const documentId = upload?.body.document.id;
    await settle();
    const first = (await call('GET', '/formats')).body.formats[0].id;
    expect((await call('DELETE', `/formats/${first}`)).status).toBe(204);

    const made = await call('POST', `/knowledge/${documentId}/format`);
    expect(made.status).toBe(202);
    expect(made.body.format).toMatchObject({ documentId, status: 'drafting' });
    const plain = (await makeDoc('tenant-a', 'plain')).document;
    expect((await call('POST', `/knowledge/${String(plain._id)}/format`)).status).toBe(400);
  });

  it('needs a name and a category to upload a format, and keeps both after drafting', async () => {
    for (const missing of [{ title: '' }, { category: ' ' }, { title: undefined }]) {
      const { ticket } = await uploadPicture({ useAsFormat: true, ...missing });
      expect(ticket.status).toBe(400);
      expect(ticket.body.error).toBe('Give the template a name and a category before uploading it');
    }
    await uploadPicture();
    await settle();
    const [format] = (await call('GET', '/formats')).body.formats;
    expect(format).toMatchObject({ name: 'Notice', category: 'notice', status: 'draft' });
  });

  it('draws the first page of the uploaded file and serves the file itself', async () => {
    await uploadPicture();
    await settle();
    const { id } = (await call('GET', '/formats')).body.formats[0];
    const asset = (name: string) =>
      fetch(`${base}/institutions/org-a/formats/${id}/assets/${name}`, {
        headers: { 'x-product-key': KEY, 'x-acting-subject': 'sub-admin-a' },
      });
    const thumbnail = await asset('thumbnail.png');
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toContain('image/png');
    const png = Buffer.from(await thumbnail.arrayBuffer());
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const source = await asset('source.png');
    expect(source.status).toBe(200);
    expect(Buffer.from(await source.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await asset('source.docx')).status).toBe(404);
  });

  it("serves an Excel format's uploaded workbook as its template, and only for Excel formats", async () => {
    await uploadPicture();
    await settle();
    const { id } = (await call('GET', '/formats')).body.formats[0];
    const asset = (org = 'org-a') =>
      fetch(`${base}/institutions/${org}/formats/${id}/assets/template.xlsx`, {
        headers: {
          'x-product-key': KEY,
          'x-acting-subject': org === 'org-a' ? 'sub-admin-a' : 'sub-admin-b',
        },
      });
    expect((await asset()).status).toBe(404);

    await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      methods.updateKbFormat(id, { kind: 'xlsx-cells', spec: { kind: 'xlsx-cells' } as never }),
    );
    expect((await call('GET', `/formats/${id}`)).body.format.assets).toEqual(['template.xlsx']);
    const served = await asset();
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toContain('spreadsheetml');
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await asset('org-b')).status).toBe(404);
  });

  it('lets the admin add, rename and remove a field, sending a format in use back to review', async () => {
    await uploadPicture();
    await settle();
    const { id } = (await call('GET', '/formats')).body.formats[0];
    const field = (body: Record<string, unknown>) =>
      call('POST', `/formats/${id}/fields`, { body });
    expect((await field({ cell: 'D4', label: 'Department' })).status).toBe(409);

    await tenantStorage.run({ tenantId: 'tenant-a' }, () =>
      methods.updateKbFormat(id, {
        kind: 'xlsx-cells',
        status: 'approved',
        spec: {
          kind: 'xlsx-cells',
          sheet: 'Form',
          dropSheets: [],
          clear: [],
          fields: { name: { label: 'Name', type: 'text', source: ['profile'], cell: 'B3' } },
        } as never,
      }),
    );
    const added = await field({ cell: 'D4', label: 'Department', source: ['profile'] });
    expect(added.status).toBe(201);
    expect(added.body.field).toBe('department');
    expect(added.body.format.status).toBe('draft');
    expect(added.body.format.spec.fields.department).toMatchObject({
      cell: 'D4',
      source: ['profile'],
    });
    expect((await field({ cell: 'D4', label: 'Again' })).body.error).toContain('already a field');
    expect(
      (
        await call('POST', `/formats/${id}/fields`, {
          org: 'org-b',
          sub: 'sub-admin-b',
          body: { cell: 'E5', label: 'X' },
        })
      ).status,
    ).toBe(404);

    const renamed = await call('PATCH', `/formats/${id}/fields/department`, {
      body: { label: 'Section' },
    });
    expect(renamed.body.format.spec.fields.department.label).toBe('Section');
    const removed = await call('DELETE', `/formats/${id}/fields/department`);
    expect(removed.status).toBe(200);
    expect(removed.body.format.spec.fields).not.toHaveProperty('department');
  });
});
