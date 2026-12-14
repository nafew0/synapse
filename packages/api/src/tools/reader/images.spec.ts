import sharp from 'sharp';
import mongoose from 'mongoose';
import { crc32 } from 'zlib';
import { createServer } from 'http';
import { createModels } from '@librechat/data-schemas';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Server, IncomingMessage, ServerResponse } from 'http';
import type { IMongoFile } from '@librechat/data-schemas';
import type { AddressInfo } from 'net';
import type { WebReaderConfig } from './reader';
import type { ImageSaver } from './images';
import { createImageSaver, downloadImages, fetchImage, imageFileName } from './images';
import { createWebpageReaderTool, refererFinder } from './tool';
import { createMemoryStore } from './store';

type Reply = {
  status: number;
  type?: string;
  body: Buffer | string;
  headers?: Record<string, string>;
};

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}` };
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#3366cc' } })
    .png()
    .toBuffer();

/**
 * A grainy image: a gradient with `grain` levels of noise. With a little grain it is megabytes as
 * a PNG but fits the model once shrunk to JPEG; pure noise (grain 256) never fits.
 */
const grainyPng = async (size: number, grain: number) => {
  const raw = Buffer.alloc(size * size * 3);
  let seed = 12345;
  for (let i = 0; i < raw.length; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const pixel = Math.floor(i / 3);
    const gradient = (((pixel % size) + Math.floor(pixel / size)) >> 3) % 200;
    raw[i] = grain >= 256 ? (seed >> 16) % 256 : Math.min(255, gradient + ((seed >> 16) % grain));
  }
  return sharp(raw, { raw: { width: size, height: size, channels: 3 } })
    .png()
    .toBuffer();
};

/** A small PNG whose header claims `width`×`height`: a few bytes that would decode to gigabytes. */
const pngClaiming = async (width: number, height: number) => {
  const buffer = Buffer.from(await png(1, 1));
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  buffer.writeUInt32BE(crc32(buffer.subarray(12, 29)), 29);
  return buffer;
};

describe('refererFinder', () => {
  it('sends the only page of the call for every image', () => {
    const refererFor = refererFinder(['https://news.test/story']);
    expect(refererFor('https://cdn.other.test/a.png')).toBe('https://news.test/story');
  });

  it('sends a page on the image site, else the image site home page', () => {
    const refererFor = refererFinder(['https://a.test/one', 'https://www.b.test/two']);
    expect(refererFor('https://img.b.test/x.png')).toBe('https://www.b.test/two');
    expect(refererFor('https://a.test/y.png')).toBe('https://a.test/one');
    expect(refererFor('https://c.test/z.png')).toBe('https://c.test/');
  });
});

describe('image downloads', () => {
  let mongo: MongoMemoryServer;
  let readerServer: Server;
  let reader: WebReaderConfig;
  let routes: Map<string, Reply>;
  let requests: Array<{ url: string; referer: string | null; auth?: string }>;
  let stored: Map<string, Buffer>;
  let smallPng: Buffer;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    createModels(mongoose);
    smallPng = await png(40, 30);
    const r = await listen((req, res) => {
      const query = new URL(req.url ?? '/', 'http://reader').searchParams;
      const target = query.get('url') ?? '';
      requests.push({
        url: target,
        referer: query.get('referer'),
        auth: req.headers.authorization,
      });
      const reply = routes.get(target) ?? {
        status: 502,
        type: 'application/json',
        body: JSON.stringify({ status: 502, error: 'could not reach it' }),
      };
      res.writeHead(reply.status, { 'Content-Type': reply.type ?? 'image/png', ...reply.headers });
      res.end(reply.body);
    });
    readerServer = r.server;
    reader = {
      url: r.url,
      token: 'reader-token',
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
  });

  afterAll(async () => {
    await close(readerServer);
    await mongoose.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    routes = new Map();
    requests = [];
    stored = new Map();
    await mongoose.models.File.deleteMany({});
  });

  const userId = new mongoose.Types.ObjectId().toString();

  const saver = (): ImageSaver =>
    createImageSaver({
      userId,
      conversationId: 'convo-1',
      createFile: async (data) =>
        (await mongoose.models.File.create(data)).toObject() as unknown as IMongoFile,
      storeBuffer: async ({ fileName, buffer }) => {
        stored.set(fileName, buffer);
        return { filepath: `/images/${userId}/${fileName}`, source: 'local' };
      },
      getRetention: async () => ({}),
    });

  const unlimited = () => null;

  describe('fetchImage', () => {
    it('returns the bytes with the type read from them, and the address after redirects', async () => {
      routes.set('https://site.test/a.png', {
        status: 200,
        type: 'application/octet-stream',
        body: smallPng,
        headers: { 'X-Image-Url': 'https://cdn.site.test/a%20b.png' },
      });
      const result = await fetchImage(reader, 'https://site.test/a.png', {
        referer: 'https://site.test/page',
        maxBytes: 1024 * 1024,
      });
      expect(result).toMatchObject({
        ok: true,
        mimeType: 'image/png',
        url: 'https://cdn.site.test/a b.png',
      });
      expect(requests[0]).toEqual({
        url: 'https://site.test/a.png',
        referer: 'https://site.test/page',
        auth: 'Bearer reader-token',
      });
    });

    it.each([
      [415, 'not_image'],
      [451, 'refused'],
      [404, 'not_found'],
      [413, 'too_large'],
      [503, 'busy'],
      [502, 'unreachable'],
    ])('maps the reader status %i to %s', async (status, reason) => {
      routes.set('https://site.test/x', {
        status,
        type: 'application/json',
        body: JSON.stringify({ status, error: 'no' }),
      });
      const result = await fetchImage(reader, 'https://site.test/x', { maxBytes: 1024 });
      expect(result).toMatchObject({ ok: false, reason });
    });

    it('refuses bytes that are not an image or are cut short, whatever the server says', async () => {
      routes.set('https://site.test/page.png', { status: 200, body: '<html>hello</html>' });
      routes.set('https://site.test/cut.png', { status: 200, body: smallPng.subarray(0, 40) });
      for (const url of ['https://site.test/page.png', 'https://site.test/cut.png']) {
        const result = await fetchImage(reader, url, { maxBytes: 1024 * 1024 });
        expect(result).toMatchObject({ ok: false, reason: 'not_image' });
      }
    });

    it('refuses an image over the size limit', async () => {
      routes.set('https://site.test/big.png', { status: 200, body: smallPng });
      const result = await fetchImage(reader, 'https://site.test/big.png', { maxBytes: 100 });
      expect(result).toMatchObject({ ok: false, reason: 'too_large' });
    });
  });

  describe('imageFileName', () => {
    it('names the file after the address, with the extension its bytes call for', () => {
      expect(imageFileName('https://site.test/img/Dhaka%20map.jpeg?w=200', 'image/png', 0)).toBe(
        'Dhaka map.png',
      );
      expect(imageFileName('https://site.test/photo.webp', 'image/webp', 0)).toBe('photo.webp');
      expect(imageFileName('https://site.test/', 'image/jpeg', 2)).toBe('image-3.jpg');
      expect(imageFileName('https://site.test/..%2F..%2Fetc%2Fpasswd', 'image/gif', 0)).toBe(
        'passwd.gif',
      );
    });
  });

  describe('downloadImages', () => {
    it('stores the original for the user and gives the model a copy it can see', async () => {
      const photo = await grainyPng(1200, 24);
      routes.set('https://site.test/photo.png', { status: 200, body: photo });
      routes.set('https://site.test/logo.png', { status: 200, body: smallPng });
      const result = await downloadImages(
        { reader, save: saver(), reserve: unlimited, refererFor: () => 'https://site.test/' },
        ['https://site.test/photo.png', 'https://site.test/logo.png'],
      );

      expect(result.savedFiles).toHaveLength(2);
      const [photoFile, logoFile] = result.savedFiles;
      expect(photoFile).toMatchObject({
        filename: 'photo.png',
        type: 'image/png',
        width: 1200,
        height: 1200,
        bytes: photo.length,
        conversationId: 'convo-1',
        context: 'image_generation',
      });
      expect(logoFile).toMatchObject({ filename: 'logo.png', width: 40, height: 30 });
      expect(stored.get(`${photoFile.file_id}__photo.png`)?.equals(photo)).toBe(true);
      expect(await mongoose.models.File.countDocuments({ user: userId })).toBe(2);

      expect(result.content).toHaveLength(2);
      expect(result.content[0].image_url.url.startsWith('data:image/jpeg;base64,')).toBe(true);
      expect(result.content[0].image_url.url.length).toBeLessThan(photo.toString('base64').length);
      expect(result.content[1].image_url.url).toBe(
        `data:image/png;base64,${smallPng.toString('base64')}`,
      );
      expect(result.text).toContain('photo.png (1200×1200');
      expect(result.text).toContain('you can see it below');
    });

    it('saves an image even when no copy is small enough for the model, and says so', async () => {
      routes.set('https://site.test/noise.png', { status: 200, body: await grainyPng(700, 256) });
      const result = await downloadImages({ reader, save: saver(), reserve: unlimited }, [
        'https://site.test/noise.png',
      ]);
      expect(result.savedFiles).toHaveLength(1);
      expect(result.content).toHaveLength(0);
      expect(result.text).toContain('too large to show you');
    });

    it('saves an image with too many pixels to decode, without showing it to the model', async () => {
      routes.set('https://site.test/bomb.png', {
        status: 200,
        body: await pngClaiming(15000, 15000),
      });
      const result = await downloadImages({ reader, save: saver(), reserve: unlimited }, [
        'https://site.test/bomb.png',
      ]);
      expect(result.savedFiles).toHaveLength(1);
      expect(result.content).toHaveLength(0);
      expect(result.text).toContain('15000×15000');
      expect(result.text).toContain('too large to show you');
    });

    it('saves AVIF as WebP, which the chat can show, and shows the model a copy', async () => {
      const avif = await sharp({
        create: { width: 64, height: 48, channels: 3, background: '#cc6633' },
      })
        .avif()
        .toBuffer();
      routes.set('https://site.test/pic.avif', { status: 200, body: avif });
      const result = await downloadImages({ reader, save: saver(), reserve: unlimited }, [
        'https://site.test/pic.avif',
      ]);
      expect(result.savedFiles[0]).toMatchObject({ filename: 'pic.webp', type: 'image/webp' });
      expect(result.content).toHaveLength(1);
    });

    it('gives images with the same name distinct names, across calls of one turn', async () => {
      routes.set('https://a.test/logo.png', { status: 200, body: smallPng });
      routes.set('https://b.test/logo.png', { status: 200, body: smallPng });
      routes.set('https://c.test/logo.png', { status: 200, body: smallPng });
      const usedNames = new Set<string>();
      const options = { reader, save: saver(), reserve: unlimited, usedNames };
      const first = await downloadImages(options, [
        'https://a.test/logo.png',
        'https://b.test/logo.png',
      ]);
      const second = await downloadImages(options, ['https://c.test/logo.png']);
      expect([...first.savedFiles, ...second.savedFiles].map((f) => f.filename)).toEqual([
        'logo.png',
        'logo-2.png',
        'logo-3.png',
      ]);
    });

    it('names the sandbox path when images also go to the sandbox, and only then', async () => {
      const webp = await sharp({
        create: { width: 40, height: 30, channels: 3, background: '#336699' },
      })
        .webp()
        .toBuffer();
      routes.set('https://site.test/a.png', { status: 200, body: smallPng });
      routes.set('https://site.test/b.webp', { status: 200, body: webp });
      const urls = ['https://site.test/a.png', 'https://site.test/b.webp'];
      const withSandbox = await downloadImages(
        { reader, save: saver(), reserve: unlimited, sandboxPaths: true },
        urls,
      );
      const [pngLine, webpLine] = withSandbox.text.split('\n').slice(1);
      expect(pngLine).toContain('from your next step it is at /mnt/data/a.png.');
      expect(pngLine).not.toContain('convert');
      expect(webpLine).toContain('/mnt/data/b.webp');
      expect(webpLine).toContain('convert it into /mnt/data/qa/ first');

      const without = await downloadImages({ reader, save: saver(), reserve: unlimited }, urls);
      expect(without.text).not.toContain('/mnt/data');
    });

    it('gives no sandbox path for an image whose size could not be read', async () => {
      routes.set('https://site.test/tiny.png', { status: 200, body: smallPng });
      const sizeless: ImageSaver = async (image) =>
        ({ ...(await saver()(image)), width: undefined, height: undefined }) as IMongoFile;
      const result = await downloadImages(
        { reader, save: sizeless, reserve: unlimited, sandboxPaths: true },
        ['https://site.test/tiny.png'],
      );
      expect(result.savedFiles).toHaveLength(1);
      expect(result.text).not.toContain('/mnt/data');
    });

    it('downloads four per call and names the rest', async () => {
      const urls = ['1', '2', '3', '4', '5'].map((n) => `https://site.test/${n}.png`);
      urls.forEach((url) => routes.set(url, { status: 200, body: smallPng }));
      const result = await downloadImages({ reader, save: saver(), reserve: unlimited }, urls);
      expect(result.savedFiles).toHaveLength(4);
      expect(result.text).toContain(`${urls[4]}: not downloaded; only 4 images`);
      expect(requests).toHaveLength(4);
    });

    it('stops at the turn limit and does not fetch past it', async () => {
      let left = 1;
      const reserve = () => (left-- > 0 ? null : 'Budget reached: Downloading images');
      const urls = ['https://site.test/1.png', 'https://site.test/2.png'];
      urls.forEach((url) => routes.set(url, { status: 200, body: smallPng }));
      const result = await downloadImages({ reader, save: saver(), reserve }, urls);
      expect(result.savedFiles).toHaveLength(1);
      expect(result.text).toContain('2.png: not downloaded; Budget reached');
      expect(requests).toHaveLength(1);
    });

    it('refuses private and non-http addresses without asking the reader', async () => {
      const result = await downloadImages({ reader, save: saver(), reserve: unlimited }, [
        'http://127.0.0.1/x.png',
        'http://169.254.169.254/latest',
        'file:///etc/passwd',
        'not a url',
      ]);
      expect(requests).toHaveLength(0);
      expect(result.savedFiles).toHaveLength(0);
      expect(result.text.match(/not downloaded/g)).toHaveLength(4);
    });

    it('keeps the other images when one fails', async () => {
      routes.set('https://site.test/ok.png', { status: 200, body: smallPng });
      routes.set('https://site.test/page', {
        status: 415,
        type: 'application/json',
        body: JSON.stringify({ status: 415, error: 'not an image' }),
      });
      const result = await downloadImages({ reader, save: saver(), reserve: unlimited }, [
        'https://site.test/page',
        'https://site.test/ok.png',
      ]);
      expect(result.text).toContain('https://site.test/page: not downloaded, it is not an image.');
      expect(result.savedFiles.map((f) => f.filename)).toEqual(['ok.png']);
    });

    it('says downloads are unavailable without the reader or a place to save', async () => {
      const result = await downloadImages({ reader: null, save: saver(), reserve: unlimited }, [
        'https://site.test/a.png',
      ]);
      expect(result.text).toBe('Images: downloading images is not available here.');
      expect(requests).toHaveLength(0);
    });
  });

  describe('webpage_reader with images', () => {
    const make = (saveImage?: ImageSaver) =>
      createWebpageReaderTool({
        reader,
        store: createMemoryStore(),
        firecrawl: null,
        settings: { maxReads: 5, parallel: 3, maxChars: 5000, fallback: false },
        budgetScope: {},
        saveImage,
      });

    const callWith = (args: Record<string, unknown>) => ({
      id: 'call_1',
      name: 'webpage_reader',
      args,
      type: 'tool_call' as const,
    });

    it('returns the saved files and the model copies as the artifact, with no page read', async () => {
      routes.set('https://site.test/a.png', { status: 200, body: smallPng });
      const message = await make(saver()).invoke(callWith({ images: ['https://site.test/a.png'] }));
      expect(message.content).toContain('a.png (40×30');
      expect(message.content).not.toContain('No page to read');
      expect(message.artifact.saved_files).toHaveLength(1);
      expect(message.artifact.content).toHaveLength(1);
      expect(requests[0].referer).toBe('https://site.test/');
    });

    it('returns no artifact when nothing was saved', async () => {
      const message = await make(undefined).invoke(
        callWith({ images: ['https://site.test/a.png'] }),
      );
      expect(message.content).toContain('not available');
      expect(message.artifact).toBeUndefined();
    });

    it('limits images per turn across calls', async () => {
      const urls = Array.from({ length: 9 }, (_, n) => `https://site.test/${n}.png`);
      urls.forEach((url) => routes.set(url, { status: 200, body: smallPng }));
      const tool = make(saver());
      const counts: number[] = [];
      for (const batch of [urls.slice(0, 4), urls.slice(4, 8), urls.slice(8)]) {
        const message = await tool.invoke(callWith({ images: batch }));
        counts.push(message.artifact?.saved_files?.length ?? 0);
      }
      expect(counts).toEqual([4, 4, 0]);
    });
  });
});
