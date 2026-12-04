import { createServer } from 'http';
import type { Server, IncomingMessage, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import type { WebReaderConfig } from './reader';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { WebReaderStore } from './store';
import { readWebPage, normalizeUrl } from './page';
import { createMemoryStore } from './store';

type Reply = { status: number; body: object };

interface ReaderRequest {
  target: string;
  headers: IncomingMessage['headers'];
}

const LONG_TEXT = 'BdREN connects universities across Bangladesh. '.repeat(10);

const jinaPage = (content: string, extra: object = {}): Reply => ({
  status: 200,
  body: {
    code: 200,
    data: {
      title: 'A page',
      url: 'https://site.test/page',
      content,
      images: { 'Image 1': 'https://site.test/a.jpg', 'Image 2': 'data:image/png;base64,xx' },
      ...extra,
    },
  },
});

const firecrawlPage = (markdown: string): Reply => ({
  status: 200,
  body: {
    success: true,
    creditsUsed: 1,
    data: { markdown, metadata: { title: 'From fallback', url: 'https://site.test/page' } },
  },
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

describe('readWebPage', () => {
  let readerServer: Server;
  let firecrawlServer: Server;
  let readerRoutes: Map<string, Reply>;
  let readerRequests: ReaderRequest[];
  let firecrawlReply: Reply;
  let firecrawlCalls: number;
  let reader: WebReaderConfig;
  let firecrawl: FirecrawlConfig;
  let store: WebReaderStore;
  let credits: number[];

  beforeAll(async () => {
    const r = await listen((req, res) => {
      const target = decodeURI((req.url ?? '/').slice(1));
      readerRequests.push({ target, headers: req.headers });
      const reply = readerRoutes.get(target) ?? { status: 404, body: { code: 404 } };
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
    const f = await listen((req, res) => {
      req.resume();
      req.on('end', () => {
        firecrawlCalls++;
        res.writeHead(firecrawlReply.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(firecrawlReply.body));
      });
    });
    readerServer = r.server;
    firecrawlServer = f.server;
    reader = {
      url: r.url,
      token: 'reader-token',
      timeoutMs: 2000,
      minChars: 200,
      cacheTtlSec: 3600,
      shortCacheTtlSec: 600,
      shortCacheHosts: ['news.test'],
      hostRpm: 3,
      blockTtlSec: 1800,
      userAgent: 'SynapseReader/1.0 (+https://bdren.ai/bot)',
      obeyRobots: true,
      removeSelector: 'header, nav, footer',
      maxImages: 20,
    };
    firecrawl = {
      apiKey: 'fc-test',
      apiUrl: f.url,
      maxChars: 5000,
      timeoutMs: 2000,
      maxSearches: 2,
      maxScrapes: 5,
      pdfMaxPages: 5,
    };
  });

  afterAll(async () => {
    await close(readerServer);
    await close(firecrawlServer);
  });

  beforeEach(() => {
    readerRoutes = new Map([['https://site.test/robots.txt', jinaPage('')]]);
    readerRequests = [];
    firecrawlReply = firecrawlPage(LONG_TEXT);
    firecrawlCalls = 0;
    store = createMemoryStore();
    credits = [];
  });

  const read = (url: string, overrides: Partial<Parameters<typeof readWebPage>[0]> = {}) =>
    readWebPage(
      {
        firecrawl,
        reader,
        store,
        maxChars: 5000,
        onCredits: (c) => {
          credits.push(c);
        },
        ...overrides,
      },
      { url },
    );

  const pageRequests = () => readerRequests.filter((r) => !r.target.endsWith('/robots.txt'));

  it('returns the reader page with its image list and no Firecrawl call', async () => {
    readerRoutes.set('https://site.test/page', jinaPage(LONG_TEXT));
    const text = await read('https://site.test/page');

    expect(text).toContain('# A page');
    expect(text).toContain('URL: https://site.test/page');
    expect(text).toContain('Images on the page:\n- https://site.test/a.jpg');
    expect(text).not.toContain('data:image');
    expect(firecrawlCalls).toBe(0);
    expect(credits).toEqual([]);
  });

  it('sends the token, user agent, timing and selector headers', async () => {
    readerRoutes.set('https://site.test/page', jinaPage(LONG_TEXT));
    await read('https://site.test/page');

    const { headers } = pageRequests()[0];
    expect(headers.authorization).toBe('Bearer reader-token');
    expect(headers['x-user-agent']).toBe('SynapseReader/1.0 (+https://bdren.ai/bot)');
    expect(headers['x-respond-timing']).toBe('visible-content');
    expect(headers['x-remove-selector']).toBe('header, nav, footer');
    expect(headers.accept).toBe('application/json');
  });

  it('serves a repeat read from the cache, ignoring tracking parameters', async () => {
    readerRoutes.set('https://site.test/page', jinaPage(LONG_TEXT));
    const first = await read('https://site.test/page?utm_source=x');
    const second = await read('https://site.test/page#section');

    expect(second).toBe(first);
    expect(pageRequests()).toHaveLength(1);
  });

  it('falls back to Firecrawl on a check page and skips the reader for that host afterwards', async () => {
    readerRoutes.set(
      'https://site.test/page',
      jinaPage(LONG_TEXT, { warning: 'This page maybe requiring CAPTCHA' }),
    );
    const text = await read('https://site.test/page');
    expect(text).toContain('# From fallback');
    expect(firecrawlCalls).toBe(1);
    expect(credits).toEqual([1]);

    await read('https://site.test/other');
    expect(pageRequests()).toHaveLength(1);
    expect(firecrawlCalls).toBe(2);
  });

  it('falls back to Firecrawl when the reader returns too little text, as with a scanned PDF', async () => {
    readerRoutes.set('https://site.test/scan.pdf', jinaPage(''));
    const text = await read('https://site.test/scan.pdf');
    expect(text).toContain('# From fallback');
    expect(firecrawlCalls).toBe(1);
  });

  it('falls back to Firecrawl when the reader is down', async () => {
    const down = { ...reader, url: 'http://127.0.0.1:9' };
    const text = await read('https://site.test/page', { reader: down });
    expect(text).toContain('# From fallback');
  });

  it('marks a host blocked after a 403 from the site', async () => {
    readerRoutes.set(
      'https://site.test/page',
      jinaPage('Forbidden', { warning: 'Target URL returned error 403: Forbidden' }),
    );
    await read('https://site.test/page');
    await read('https://site.test/page2');
    expect(pageRequests()).toHaveLength(1);
    expect(firecrawlCalls).toBe(2);
  });

  it('sends a read to Firecrawl when the reader is busy, without marking the host', async () => {
    readerRoutes.set('https://site.test/page', {
      status: 503,
      body: { code: 503, name: 'ReaderBusy', message: 'The reader is at its limit' },
    });
    const text = await read('https://site.test/page');
    expect(text).toContain('# From fallback');
    expect(firecrawlCalls).toBe(1);

    readerRoutes.set('https://site.test/next', jinaPage(LONG_TEXT));
    const next = await read('https://site.test/next');
    expect(next).toContain('# A page');
    expect(pageRequests()).toHaveLength(2);
  });

  it('caches pages from listed sites for the short TTL and others for the long one', async () => {
    const set = jest.spyOn(store, 'set');
    readerRoutes.set('https://www.news.test/story', jinaPage(LONG_TEXT));
    readerRoutes.set('https://site.test/page', jinaPage(LONG_TEXT));
    readerRoutes.set(
      'https://news.test/blocked',
      jinaPage(LONG_TEXT, { warning: 'This page maybe requiring CAPTCHA' }),
    );

    await read('https://www.news.test/story');
    await read('https://site.test/page');
    await read('https://news.test/blocked');

    const pageTtls = set.mock.calls
      .filter(([key]) => key.startsWith('webreader:v1:page:'))
      .map(([, , ttl]) => ttl);
    expect(pageTtls).toEqual([600, 3600, 600]);
  });

  it('reports a missing page without spending a Firecrawl credit', async () => {
    readerRoutes.set(
      'https://site.test/gone',
      jinaPage('Not here', { warning: 'Target URL returned error 404: Not Found' }),
    );
    const text = await read('https://site.test/gone');
    expect(text).toContain('does not exist (HTTP 404)');
    expect(firecrawlCalls).toBe(0);
  });

  it('refuses a private address without calling either service', async () => {
    const text = await read('http://169.254.169.254/latest/meta-data/');
    expect(text).toContain('is private');
    expect(readerRequests).toHaveLength(0);
    expect(firecrawlCalls).toBe(0);
  });

  it('refuses what the reader refuses as non-public, without Firecrawl', async () => {
    readerRoutes.set('https://site.test/page', {
      status: 451,
      body: { code: 451, name: 'SecurityCompromiseError', readableMessage: 'non-public IP' },
    });
    const text = await read('https://site.test/page');
    expect(text).toContain("can't be read");
    expect(firecrawlCalls).toBe(0);
  });

  it('follows robots.txt and does not fall back to Firecrawl', async () => {
    readerRoutes.set(
      'https://site.test/robots.txt',
      jinaPage('User-agent: SynapseReader\nDisallow: /private'),
    );
    const text = await read('https://site.test/private/report');
    expect(text).toContain('does not allow automated reading');
    expect(pageRequests()).toHaveLength(0);
    expect(firecrawlCalls).toBe(0);
  });

  it('fetches robots.txt once per site', async () => {
    readerRoutes.set('https://site.test/a', jinaPage(LONG_TEXT));
    readerRoutes.set('https://site.test/b', jinaPage(LONG_TEXT));
    await read('https://site.test/a');
    await read('https://site.test/b');
    expect(readerRequests.filter((r) => r.target.endsWith('/robots.txt'))).toHaveLength(1);
  });

  it('sends reads over the per-host limit to Firecrawl', async () => {
    for (const path of ['a', 'b', 'c', 'd']) {
      readerRoutes.set(`https://site.test/${path}`, jinaPage(LONG_TEXT));
      await read(`https://site.test/${path}`);
    }
    expect(pageRequests()).toHaveLength(3);
    expect(firecrawlCalls).toBe(1);
  });

  it('without a fallback, keeps reading a site over its per-minute limit or after it blocked a page', async () => {
    readerRoutes.set(
      'https://site.test/denied',
      jinaPage('Forbidden', { warning: 'Target URL returned error 403: Forbidden' }),
    );
    const denied = await read('https://site.test/denied', { firecrawl: null });
    expect(denied).toBe("The page at https://site.test/denied can't be read.");
    for (const path of ['a', 'b', 'c', 'd']) {
      readerRoutes.set(`https://site.test/${path}`, jinaPage(LONG_TEXT));
      expect(await read(`https://site.test/${path}`, { firecrawl: null })).toContain('# A page');
    }
    expect(pageRequests()).toHaveLength(5);
    expect(firecrawlCalls).toBe(0);
  });

  it('checks the allowance only before a Firecrawl call', async () => {
    let checks = 0;
    const refusal = async () => {
      checks++;
      return 'Your allowance is used up.';
    };
    readerRoutes.set('https://site.test/page', jinaPage(LONG_TEXT));
    await read('https://site.test/page', { refusal });
    expect(checks).toBe(0);

    readerRoutes.set('https://site.test/scan.pdf', jinaPage(''));
    const text = await read('https://site.test/scan.pdf', { refusal });
    expect(checks).toBe(1);
    expect(text).toBe('Your allowance is used up.');
    expect(firecrawlCalls).toBe(0);
  });

  it('uses only Firecrawl, uncached, when the reader is off', async () => {
    await read('https://site.test/page', { reader: null });
    await read('https://site.test/page', { reader: null });
    expect(readerRequests).toHaveLength(0);
    expect(firecrawlCalls).toBe(2);
  });

  it('does not cache a failed read', async () => {
    readerRoutes.set('https://site.test/scan.pdf', jinaPage(''));
    firecrawlReply = { status: 200, body: { success: true, data: { markdown: '', metadata: {} } } };
    const text = await read('https://site.test/scan.pdf');
    expect(text).toContain('No readable content');
    await read('https://site.test/scan.pdf');
    expect(pageRequests()).toHaveLength(2);
    expect(firecrawlCalls).toBe(2);
  });
});

describe('normalizeUrl', () => {
  it('drops the fragment and tracking parameters and sorts the rest', () => {
    const url = new URL('https://Site.Test/p?b=2&utm_source=x&a=1&fbclid=y#top');
    expect(normalizeUrl(url)).toBe('https://site.test/p?a=1&b=2');
  });
});
