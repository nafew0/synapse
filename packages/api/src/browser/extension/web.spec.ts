import mongoose from 'mongoose';
import { createServer } from 'http';
import { createModels } from '@librechat/data-schemas';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Response } from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { ServiceMeter } from '~/bdren/meter';
import type { ExtensionRequest } from './auth';
import { createWebpageReaderTool } from '~/tools/reader/tool';
import { createFirecrawlTool } from '~/tools/firecrawl/tool';
import { createMemoryStore } from '~/tools/reader/store';
import { SERVICE_REFUSAL } from '~/bdren/meter';
import { createExtensionWebHandlers } from './web';

const ENV = { FIRECRAWL_API_KEY: 'fc-test' } as NodeJS.ProcessEnv;
const ARTICLE = 'Dhaka is the capital of Bangladesh. '.repeat(20);

interface Reply {
  status: number;
  body: { text?: string; error?: { code: string } };
}

describe('extension web search and page reads', () => {
  let mongo: MongoMemoryServer;
  let server: Server;
  let config: FirecrawlConfig;
  let calls: string[];

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    await mongoose.models.Transaction.init();
    server = createServer((req, res) => {
      calls.push(req.url ?? '');
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const body = req.url?.includes('scrape')
          ? {
              creditsUsed: 1,
              data: { markdown: ARTICLE, metadata: { title: 'Dhaka', statusCode: 200 } },
            }
          : {
              creditsUsed: 2,
              data: {
                web: [{ url: 'https://dhaka.example.org', title: 'Dhaka', description: 'City' }],
              },
            };
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    config = {
      apiKey: 'fc-test',
      apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      maxChars: 4000,
      timeoutMs: 5000,
      maxSearches: 5,
      maxScrapes: 5,
      pdfMaxPages: 3,
    };
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await mongoose.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    calls = [];
    await mongoose.models.Transaction.deleteMany({});
  });

  function setup(affordable = true, env = ENV) {
    const charges: string[] = [];
    const meter: ServiceMeter = {
      canAfford: async () => affordable,
      charge: async (_key, _credits, label) => {
        charges.push(label);
      },
    };
    const handlers = createExtensionWebHandlers({
      env,
      meter: async () => meter,
      searchTool: (options) => createFirecrawlTool('search_web', { ...options, config }),
      readTool: (options) =>
        createWebpageReaderTool({
          ...options,
          reader: null,
          firecrawl: config,
          store: createMemoryStore(),
        }),
    });
    return { handlers, charges };
  }

  const userId = new mongoose.Types.ObjectId().toString();
  const request = (body: unknown, signedIn = true): ExtensionRequest =>
    ({
      body,
      user: signedIn ? { id: userId, tenantId: 'run-test' } : undefined,
    }) as unknown as ExtensionRequest;

  async function call(
    handler: (req: ExtensionRequest, res: Response) => Promise<void>,
    req: ExtensionRequest,
  ): Promise<Reply> {
    const reply: Reply = { status: 200, body: {} };
    const res = {
      status(code: number) {
        reply.status = code;
        return res;
      },
      json(body: Reply['body']) {
        reply.body = body;
        return res;
      },
    } as unknown as Response;
    await handler(req, res);
    return reply;
  }

  it('searches the web and charges the search to the user', async () => {
    const { handlers, charges } = setup();
    const reply = await call(
      handlers.search,
      request({ query: 'capital of Bangladesh', limit: 50 }),
    );
    expect(reply.status).toBe(200);
    expect(reply.body.text).toContain('https://dhaka.example.org');
    expect(calls).toEqual(['/v2/search']);
    expect(charges).toEqual(['web_search']);
    const rows = await mongoose.models.Transaction.find({}).lean();
    expect(rows).toHaveLength(1);
    expect(String(rows[0].user)).toBe(userId);
  });

  it('reads pages and charges each page the fallback read', async () => {
    const { handlers, charges } = setup();
    const reply = await call(
      handlers.read,
      request({ urls: ['https://dhaka.example.org/history', 'not a url', 42] }),
    );
    expect(reply.status).toBe(200);
    expect(reply.body.text).toContain('Dhaka is the capital of Bangladesh.');
    expect(calls).toEqual(['/v2/scrape']);
    expect(charges).toEqual(['web_scrape']);
  });

  it('refuses a search the allowance cannot cover, without calling Firecrawl', async () => {
    const { handlers, charges } = setup(false);
    const reply = await call(handlers.search, request({ query: 'capital of Bangladesh' }));
    expect(reply.body.text).toBe(SERVICE_REFUSAL);
    expect(calls).toEqual([]);
    expect(charges).toEqual([]);
  });

  it('refuses empty or oversized queries, addresses that are not web pages, and signed-out calls', async () => {
    const { handlers } = setup();
    expect((await call(handlers.search, request({ query: '  ' }))).status).toBe(400);
    expect((await call(handlers.search, request({ query: 'x'.repeat(401) }))).status).toBe(400);
    expect(
      (await call(handlers.read, request({ urls: ['file:///etc/passwd', 'javascript:alert(1)'] })))
        .status,
    ).toBe(400);
    expect((await call(handlers.read, request({}))).status).toBe(400);
    expect((await call(handlers.search, request({ query: 'Dhaka' }, false))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('says so when the server has no web search or reader set up', async () => {
    const { handlers } = setup(true, {} as NodeJS.ProcessEnv);
    const search = await call(handlers.search, request({ query: 'Dhaka' }));
    const read = await call(handlers.read, request({ urls: ['https://dhaka.example.org'] }));
    expect([search.status, search.body.error?.code]).toEqual([503, 'off']);
    expect([read.status, read.body.error?.code]).toEqual([503, 'off']);
  });
});
