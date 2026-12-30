import mongoose from 'mongoose';
import { createServer } from 'http';
import { createModels } from '@librechat/data-schemas';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Server, IncomingMessage, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { WebpageReaderSettings } from './settings';
import type { WebReaderConfig } from './reader';
import { isWebpageReaderConfigured, getWebpageReaderSettings } from './settings';
import { createWebpageReaderTool } from './tool';
import { createMemoryStore } from './store';
import { PAGE_SEPARATOR } from './batch';

const LONG_TEXT = 'BdREN connects universities across Bangladesh. '.repeat(10);

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

describe('webpage_reader tool', () => {
  let mongo: MongoMemoryServer;
  let readerServer: Server;
  let firecrawlServer: Server;
  let reader: WebReaderConfig;
  let firecrawl: FirecrawlConfig;
  let firecrawlCalls: number;
  const settings: WebpageReaderSettings = {
    maxReads: 5,
    parallel: 3,
    maxChars: 5000,
    fallback: true,
  };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    await mongoose.models.Transaction.init();
    const r = await listen((req, res) => {
      const target = decodeURI((req.url ?? '/').slice(1));
      const short = target.includes('/scan');
      const body = target.endsWith('/robots.txt')
        ? { data: { content: '' } }
        : { data: { title: 'Page', url: target, content: short ? 'tiny' : LONG_TEXT } };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    const f = await listen((req, res) => {
      req.resume();
      req.on('end', () => {
        firecrawlCalls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            creditsUsed: 1,
            data: { markdown: LONG_TEXT, metadata: { title: 'Fallback', url: 'https://x.test/' } },
          }),
        );
      });
    });
    readerServer = r.server;
    firecrawlServer = f.server;
    reader = {
      url: r.url,
      token: '',
      timeoutMs: 3000,
      minChars: 200,
      cacheTtlSec: 3600,
      shortCacheTtlSec: 600,
      shortCacheHosts: [],
      hostRpm: 100,
      blockTtlSec: 1800,
      userAgent: 'SynapseReader/1.0',
      obeyRobots: true,
      removeSelector: '',
      maxImages: 20,
    };
    firecrawl = {
      apiKey: 'fc-test',
      apiUrl: f.url,
      maxChars: 5000,
      timeoutMs: 3000,
      maxSearches: 2,
      maxScrapes: 5,
      pdfMaxPages: 5,
    };
  });

  afterAll(async () => {
    await close(readerServer);
    await close(firecrawlServer);
    await mongoose.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    firecrawlCalls = 0;
    await mongoose.models.Transaction.deleteMany({});
  });

  const make = (overrides: Parameters<typeof createWebpageReaderTool>[0] = {}) =>
    createWebpageReaderTool({
      reader,
      store: createMemoryStore(),
      firecrawl,
      settings,
      budgetScope: {},
      ...overrides,
    });

  it('works without a Firecrawl key, and a page it cannot read gets a plain message', async () => {
    const tool = make({ firecrawl: null });
    expect(tool.name).toBe('webpage_reader');
    const text = await tool.invoke({
      urls: ['https://site.test/a', 'https://site.test/scan.pdf'],
    });
    const blocks = text.split(PAGE_SEPARATOR);
    expect(blocks[0]).toContain('Cite as: \\ue202turn100search0');
    expect(blocks[1]).toContain('# Page');
    expect(blocks[2]).toBe("The page at https://site.test/scan.pdf can't be read.");
    expect(firecrawlCalls).toBe(0);
    expect(text).not.toMatch(/firecrawl|jina/i);
  });

  it('numbers the pages it read for citing, one turn per call, and hands them to the chat', async () => {
    const tool = make({ firecrawl: null });
    const call = (id: string) =>
      tool.invoke({
        id,
        name: tool.name,
        type: 'tool_call',
        args: { urls: ['https://site.test/a', 'https://site.test/scan.pdf'] },
      });

    const first = await call('call-1');
    expect(first.content).toContain('Cite as: \\ue202turn100search0');
    expect(first.artifact.web_search).toMatchObject({
      turn: 100,
      organic: [{ position: 1, link: expect.stringContaining('site.test/a'), title: 'Page' }],
    });
    expect(first.artifact.web_search.organic).toHaveLength(1);

    const second = await call('call-2');
    expect(second.content).toContain('Cite as: \\ue202turn101search0');
    expect(second.artifact.web_search.turn).toBe(101);
  });

  it('hands nothing to cite when no page could be read', async () => {
    const result = await make({ firecrawl: null }).invoke({
      id: 'call-3',
      name: 'webpage_reader',
      type: 'tool_call',
      args: { urls: ['https://site.test/scan.pdf'] },
    });
    expect(result.content).not.toContain('Cite as');
    expect(result.artifact).toBeUndefined();
  });

  it('falls back for a page the reader cannot read when a key is set', async () => {
    const text = await make().invoke({ urls: ['https://site.test/scan.pdf'] });
    expect(text).toContain('# Fallback');
    expect(firecrawlCalls).toBe(1);
  });

  it('does not fall back when the fallback is switched off', async () => {
    const tool = make({ settings: { ...settings, fallback: false } });
    await tool.invoke({ urls: ['https://site.test/scan.pdf'] });
    expect(firecrawlCalls).toBe(0);
  });

  it('accepts the former single-url shape', async () => {
    await expect(make().invoke({ url: 'https://site.test/a' })).resolves.toContain('# Page');
  });

  it('accepts six URLs and a blank entry through its schema, reading five and naming the sixth', async () => {
    const urls = ['1', '2', '3', '4', '5', '6'].map((p) => `https://site.test/${p}`);
    const text = await make().invoke({ urls: [...urls, ''] });
    expect(text.split(PAGE_SEPARATOR).filter((b: string) => b.startsWith('# Page'))).toHaveLength(
      5,
    );
    expect(text).toContain('Not read: https://site.test/6');
  });

  it('loads under its legacy name with the same schema', () => {
    const tool = make({ name: 'read_web_page' });
    expect(tool.name).toBe('read_web_page');
    expect(tool.description).toContain('up to 5');
  });

  it('counts the per-turn limit per page across calls, and refuses the sixth page', async () => {
    const budgetScope = {};
    const first = make({ budgetScope });
    const second = make({ budgetScope });
    await first.invoke({ urls: ['1', '2', '3'].map((p) => `https://site.test/${p}`) });
    const text = await second.invoke({
      urls: ['4', '5', '6'].map((p) => `https://site.test/${p}`),
    });
    expect(text).toContain('Budget reached: Reading web pages has been used 5 of 5 times');
    expect(text).toContain('Not read: https://site.test/6');
  });

  it('writes one ledger row per fallback page, under distinct keys', async () => {
    const tool = make({
      ledger: {
        user: new mongoose.Types.ObjectId().toString(),
        conversationId: 'c1',
        messageId: 'm1',
        pricePerCreditUsd: 0.0038,
      },
    });
    await tool.invoke(
      {
        urls: [
          'https://site.test/scan1.pdf',
          'https://site.test/scan2.pdf',
          'https://site.test/ok',
        ],
      },
      { toolCall: { id: 'call_1' } } as never,
    );
    const rows = await mongoose.models.Transaction.find({ service: 'firecrawl' }).lean<
      Array<{ requestKey: string }>
    >();
    expect(firecrawlCalls).toBe(2);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.requestKey)).size).toBe(2);
  });
});

describe('webpage_reader settings', () => {
  it('is offered with the reader alone, with Firecrawl alone, and not with neither', () => {
    expect(isWebpageReaderConfigured({ WEB_READER_URL: 'http://r' })).toBe(true);
    expect(isWebpageReaderConfigured({ FIRECRAWL_API_KEY: 'fc' })).toBe(true);
    expect(
      isWebpageReaderConfigured({ FIRECRAWL_API_KEY: 'fc', WEB_READER_FALLBACK: 'false' }),
    ).toBe(false);
    expect(isWebpageReaderConfigured({ FIRECRAWL_API_KEY: '${FIRECRAWL_API_KEY}' })).toBe(false);
    expect(isWebpageReaderConfigured({})).toBe(false);
  });

  it('falls back to the former Firecrawl settings and caps parallel reads at five', () => {
    expect(
      getWebpageReaderSettings({
        FIRECRAWL_MAX_SCRAPES: '7',
        FIRECRAWL_MAX_CHARS: '900',
        WEB_READER_PARALLEL: '9',
      }),
    ).toEqual({ maxReads: 7, parallel: 5, maxChars: 900, fallback: true });
    expect(
      getWebpageReaderSettings({ WEB_READER_MAX_READS: '3', FIRECRAWL_MAX_SCRAPES: '7' }).maxReads,
    ).toBe(3);
  });

  it('lets a deck read ten pages; the limit on paid scrapes does not count for the own reader', () => {
    expect(getWebpageReaderSettings({}).maxReads).toBe(10);
    expect(
      getWebpageReaderSettings({ WEB_READER_URL: 'http://r', FIRECRAWL_MAX_SCRAPES: '3' }).maxReads,
    ).toBe(10);
    expect(
      getWebpageReaderSettings({
        WEB_READER_URL: 'http://r',
        WEB_READER_MAX_READS: '4',
        FIRECRAWL_MAX_SCRAPES: '3',
      }).maxReads,
    ).toBe(4);
  });
});
