import { createServer } from 'http';
import type { Server, IncomingMessage, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import type { FirecrawlConfig } from '~/tools/firecrawl/client';
import type { ReadWebPagesOptions } from './batch';
import type { WebReaderConfig } from './reader';
import type { PagesRead } from './record';
import { readWebPages, shareRoom, MAX_RESULT_CHARS, PAGE_SEPARATOR } from './batch';
import { createMemoryStore } from './store';

type Reply = { status: number; body: object; delayMs?: number };

const LONG_TEXT = 'BdREN connects universities across Bangladesh. '.repeat(10);

const jinaPage = (title: string, delayMs = 0): Reply => ({
  status: 200,
  delayMs,
  body: { code: 200, data: { title, url: `https://site.test/${title}`, content: LONG_TEXT } },
});

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

describe('readWebPages', () => {
  let readerServer: Server;
  let firecrawlServer: Server;
  let routes: Map<string, Reply>;
  let pageTargets: string[];
  let active: number;
  let maxActive: number;
  let firecrawlCalls: number;
  let reader: WebReaderConfig;
  let firecrawl: FirecrawlConfig;

  beforeAll(async () => {
    const r = await listen((req, res) => {
      const target = decodeURI((req.url ?? '/').slice(1));
      const reply = routes.get(target) ?? { status: 404, body: { code: 404 } };
      const isRobots = target.endsWith('/robots.txt');
      if (!isRobots) {
        pageTargets.push(target);
        active++;
        maxActive = Math.max(maxActive, active);
      }
      setTimeout(() => {
        if (!isRobots) {
          active--;
        }
        res.writeHead(reply.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply.body));
      }, reply.delayMs ?? 0);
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
  });

  beforeEach(() => {
    routes = new Map();
    routes.set('https://site.test/robots.txt', { status: 200, body: { data: { content: '' } } });
    pageTargets = [];
    active = 0;
    maxActive = 0;
    firecrawlCalls = 0;
  });

  const unlimited = () => null;

  const options = (overrides: Partial<ReadWebPagesOptions> = {}): ReadWebPagesOptions => ({
    deps: { firecrawl, reader, store: createMemoryStore(), maxChars: 5000 },
    parallel: 3,
    reserve: unlimited,
    ...overrides,
  });

  it('returns one block per page in the order asked, even when later pages finish first', async () => {
    routes.set('https://site.test/a', jinaPage('a', 120));
    routes.set('https://site.test/b', jinaPage('b', 10));
    routes.set('https://site.test/c', jinaPage('c', 60));
    const text = await readWebPages(options(), [
      'https://site.test/a',
      'https://site.test/b',
      'https://site.test/c',
    ]);
    const blocks = text.split(PAGE_SEPARATOR);
    expect(blocks).toHaveLength(3);
    expect(blocks.map((b) => b.split('\n')[0])).toEqual(['# a', '# b', '# c']);
  });

  it('returns a single page exactly as a one-page read did before', async () => {
    routes.set('https://site.test/a', jinaPage('a'));
    const text = await readWebPages(options(), ['https://site.test/a']);
    expect(text.startsWith('# a\nURL: https://site.test/a\n\n')).toBe(true);
    expect(text).not.toContain(PAGE_SEPARATOR);
  });

  it('keeps the other pages when one fails', async () => {
    routes.set('https://site.test/a', jinaPage('a'));
    routes.set('https://site.test/gone', {
      status: 200,
      body: { data: { warning: 'Target URL returned error 404' } },
    });
    routes.set('https://site.test/c', jinaPage('c'));
    const blocks = (
      await readWebPages(options(), [
        'https://site.test/a',
        'https://site.test/gone',
        'https://site.test/c',
      ])
    ).split(PAGE_SEPARATOR);
    expect(blocks[0]).toContain('# a');
    expect(blocks[1]).toContain('does not exist');
    expect(blocks[2]).toContain('# c');
  });

  it('turns an error on one page into a message for that page only', async () => {
    routes.set('https://site.test/a', jinaPage('a'));
    routes.set('https://site.test/down', { status: 502, body: {} });
    const broken: FirecrawlConfig = { ...firecrawl, apiUrl: 'http://127.0.0.1:1' };
    const blocks = (
      await readWebPages(
        options({
          deps: { firecrawl: broken, reader, store: createMemoryStore(), maxChars: 5000 },
        }),
        ['https://site.test/a', 'https://site.test/down'],
      )
    ).split(PAGE_SEPARATOR);
    expect(blocks[0]).toContain('# a');
    expect(blocks[1]).toBe("The page at https://site.test/down can't be read.");
  });

  it('reads a repeated URL once', async () => {
    routes.set('https://site.test/a', jinaPage('a'));
    const text = await readWebPages(options(), [
      'https://site.test/a',
      'https://site.test/a#top',
      'https://site.test/a?utm_source=x',
    ]);
    expect(pageTargets).toHaveLength(1);
    expect(text.split(PAGE_SEPARATOR)).toHaveLength(1);
  });

  it('never sends more than `parallel` pages of one call to the reader at once', async () => {
    const urls = ['p1', 'p2', 'p3', 'p4', 'p5'].map((p) => `https://site.test/${p}`);
    urls.forEach((url, i) => routes.set(url, jinaPage(`p${i + 1}`, 60)));
    await readWebPages(options({ parallel: 2 }), urls);
    expect(pageTargets).toHaveLength(5);
    expect(maxActive).toBe(2);
  });

  it('reads the pages the turn has left and names the ones skipped', async () => {
    let left = 2;
    const reserve = () =>
      left-- > 0 ? null : 'Budget reached: Reading web pages has been used 5 of 5 times';
    const urls = ['p1', 'p2', 'p3', 'p4', 'p5'].map((p) => `https://site.test/${p}`);
    urls.forEach((url, i) => routes.set(url, jinaPage(`p${i + 1}`)));
    const text = await readWebPages(options({ reserve }), urls);
    expect(pageTargets).toEqual(urls.slice(0, 2));
    const blocks = text.split(PAGE_SEPARATOR);
    expect(blocks).toHaveLength(3);
    expect(blocks[2]).toContain('Budget reached');
    expect(blocks[2]).toContain(`Not read: ${urls.slice(2).join(', ')}`);
  });

  it('reads at most five pages per call and names the rest', async () => {
    const urls = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((p) => `https://site.test/${p}`);
    urls.forEach((url, i) => routes.set(url, jinaPage(`p${i + 1}`)));
    const text = await readWebPages(options(), urls);
    expect(pageTargets).toHaveLength(5);
    expect(text).toContain('Only 5 pages are read per call.');
    expect(text).toContain('Not read: https://site.test/p6');
  });

  it('answers an invalid URL without spending the limit', async () => {
    let reserved = 0;
    const reserve = () => {
      reserved++;
      return null;
    };
    const text = await readWebPages(options({ reserve }), ['ftp://site.test/x']);
    expect(text).toContain('is not a full http(s) URL');
    expect(reserved).toBe(0);
  });

  it('asks for the pages when none are given', async () => {
    await expect(readWebPages(options(), [' '])).resolves.toContain('No page to read');
  });

  it('charges each fallback page under its own position in the call', async () => {
    routes.set('https://site.test/s1', jinaPage('s1'));
    const keys: string[] = [];
    const chargeFor = (index: number) => ({
      onCredits: () => {
        keys.push(`call:${index}`);
      },
    });
    routes.set('https://site.test/scan1', { status: 200, body: { data: { content: 'tiny' } } });
    routes.set('https://site.test/scan2', { status: 200, body: { data: { content: 'tiny' } } });
    await readWebPages(options({ chargeFor }), [
      'https://site.test/s1',
      'https://site.test/scan1',
      'https://site.test/scan2',
    ]);
    expect(firecrawlCalls).toBe(2);
    expect(keys.sort()).toEqual(['call:1', 'call:2']);
  });

  it('fits five long pages in one result and records what was shown of each page read', async () => {
    const pages = ['a', 'b', 'c', 'd', 'e'].map((name) => `https://site.test/${name}`);
    for (const url of pages.slice(0, 4)) {
      routes.set(url, {
        status: 200,
        body: { code: 200, data: { title: 'Long', url, content: 'A long page. '.repeat(1500) } },
      });
    }
    const recorded: PagesRead[] = [];
    const text = await readWebPages(
      options({
        deps: { firecrawl: null, reader, store: createMemoryStore(), maxChars: 20000 },
        record: (read) => recorded.push(read),
      }),
      pages,
    );
    expect(text.length).toBeLessThan(MAX_RESULT_CHARS + 1000);
    expect(text.match(/\[Cut here so that 5 pages fit one result\.\]/g)).toHaveLength(4);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].asked).toEqual(pages);
    expect(recorded[0].pages.map(({ urls }) => urls[0])).toEqual(pages.slice(0, 4));
    recorded[0].pages.forEach((page) => expect(text).toContain(page.text));
  });

  it('records the address a page led to as well as the one asked for', async () => {
    routes.set('https://site.test/old', jinaPage('new'));
    const recorded: PagesRead[] = [];
    await readWebPages(options({ record: (read) => recorded.push(read) }), [
      'https://site.test/old',
    ]);
    expect(recorded[0].pages[0].urls).toEqual(['https://site.test/old', 'https://site.test/new']);
  });
});

describe('shareRoom', () => {
  it('leaves texts that fit alone and shortens only the longest', () => {
    const [short, long] = ['s'.repeat(100), 'l'.repeat(900)];
    expect(shareRoom([short, long], 1000)).toEqual([short, long]);
    const [kept, cut, alsoCut] = shareRoom([short, long, long], 1000);
    expect(kept).toBe(short);
    expect(cut.startsWith('l'.repeat(450))).toBe(true);
    expect(cut.length).toBeLessThan(550);
    expect(alsoCut).toBe(cut);
  });
});
