import sharp from 'sharp';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import type { IMongoFile } from '@librechat/data-schemas';
import type { FindPhotosArtifact, FindPhotosInput } from './tool';
import type { ImageToSave } from '~/tools/reader/images';
import type { PhotoSettings } from './settings';
import { SAVED_FILES_ARTIFACT_KEY } from '~/files/authoring/definitions';
import { createFindPhotosTool, PHOTO_MARK } from './tool';
import { getPhotoSettings, isPhotoSearchConfigured } from './settings';
import { getWebReaderConfig } from '~/tools/reader/reader';
import { previewUrlOf, resizedUrl } from './sources';

interface Seen {
  path: string;
  query: URLSearchParams;
  authorization?: string;
}

interface ChatBody {
  model: string;
  messages: Array<{ content: string | Array<{ type: string; text?: string }> }>;
}

const pexelsPhoto = (id: number) => ({
  id,
  width: 6000,
  height: 4000,
  url: `https://www.pexels.com/photo/${id}/`,
  alt: `Rice farmers ${id}`,
  photographer: 'Rahim Uddin',
  src: {
    large2x: `https://images.pexels.com/${id}/large.jpg`,
    medium: `https://images.pexels.com/${id}/medium.jpg`,
  },
});

const openversePhoto = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Dhaka <b>street</b> ${id}`,
  url: `https://live.staticflickr.com/${id}.jpg`,
  foreign_landing_url: `https://www.flickr.com/photos/${id}`,
  creator: 'সাদিয়া',
  license: 'by',
  license_version: '2.0',
  license_url: 'https://creativecommons.org/licenses/by/2.0/',
  source: 'flickr',
  width: 1024,
  height: 683,
  ...extra,
});

describe('find_photos', () => {
  const seen: Seen[] = [];
  const chats: ChatBody[] = [];
  let pexels: unknown[] = [];
  let openverse: unknown[] = [];
  let pexelsStatus = 200;
  let busy = 0;
  let retryAfter = '';
  let picks: Array<number | string> = [];
  let photo: Buffer;
  let base: string;
  let saved: ImageToSave[];

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      seen.push({
        path: url.pathname,
        query: url.searchParams,
        authorization: req.headers.authorization,
      });
      const json = (value: unknown, status = 200) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === '/pexels/search') {
        busy -= 1;
        if (busy >= 0 && retryAfter) {
          res.setHeader('retry-after', retryAfter);
        }
        return json({ photos: pexels }, busy >= 0 ? 429 : pexelsStatus);
      }
      if (url.pathname === '/openverse/auth_tokens/token/') {
        return json({ access_token: 'token-1', expires_in: 3600 });
      }
      if (url.pathname === '/openverse/images/') {
        return json({ results: openverse });
      }
      if (url.pathname === '/image') {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        return res.end(photo);
      }
      chats.push(JSON.parse(body) as ChatBody);
      const pick = picks.shift() ?? 1;
      return json({
        choices: [
          {
            message: {
              content:
                typeof pick === 'string'
                  ? pick
                  : JSON.stringify({
                      pick,
                      focus: [0.3, 0.6],
                      alt: 'Farmers cut rice.',
                      why: 'ok',
                    }),
            },
          },
        ],
        usage: { cost: 0.001 },
      });
    });
  });

  beforeAll(async () => {
    photo = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: '#4a7' },
    })
      .withExif({ IFD0: { Artist: 'someone', ImageDescription: 'home address' } })
      .jpeg()
      .toBuffer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  beforeEach(() => {
    seen.length = 0;
    chats.length = 0;
    saved = [];
    pexels = [pexelsPhoto(1), pexelsPhoto(2)];
    openverse = [openversePhoto('a'), openversePhoto('b')];
    pexelsStatus = 200;
    busy = 0;
    retryAfter = '';
    picks = [];
  });

  const settings = (extra: Partial<PhotoSettings> = {}): PhotoSettings => ({
    pexels: { url: `${base}/pexels`, apiKey: 'pexels-key' },
    openverse: { url: `${base}/openverse`, clientId: 'id', clientSecret: 'secret' },
    judge: { apiUrl: `${base}/model`, apiKey: 'model-key', model: 'vision' },
    maxPerTurn: 8,
    ...extra,
  });

  const run = async (
    photos: FindPhotosInput['photos'],
    extra: Partial<PhotoSettings> = {},
    budgetScope: object = {},
  ): Promise<{ text: string; artifact?: FindPhotosArtifact }> => {
    const tool = createFindPhotosTool({
      settings: settings(extra),
      reader: getWebReaderConfig({ WEB_READER_URL: base }),
      budgetScope,
      saveImage: async (image) => {
        saved.push(image);
        return { filename: image.filename, type: image.mimeType } as IMongoFile;
      },
    });
    const message = await tool.invoke({
      id: 'call-1',
      name: 'find_photos',
      type: 'tool_call',
      args: { photos },
    });
    return { text: message.content as string, artifact: message.artifact as FindPhotosArtifact };
  };

  const searched = () => seen.filter(({ path }) => /search|images\//.test(path)).map((s) => s.path);

  const creditIn = (image: ImageToSave) => {
    const text = image.buffer.toString('latin1');
    const start = text.indexOf(PHOTO_MARK) + PHOTO_MARK.length;
    return JSON.parse(text.slice(start, text.indexOf('\0', start)));
  };

  it('takes a general scene from Pexels and writes its credit into the photo', async () => {
    picks = [2];
    const { text, artifact } = await run([
      { subject: 'farmers harvesting rice', search: 'rice harvest', real: false },
    ]);
    expect(searched()).toEqual(['/pexels/search']);
    expect(seen[0].authorization).toBe('pexels-key');
    expect(text).toContain(
      '"farmers harvesting rice": /mnt/data/photo-farmers-harvesting-rice.jpg',
    );
    expect(text).toContain('Farmers cut rice.');
    expect(artifact?.[SAVED_FILES_ARTIFACT_KEY]).toHaveLength(1);
    expect(saved[0]).toMatchObject({ mimeType: 'image/jpeg', width: 1920, height: 1280 });
    expect(creditIn(saved[0])).toEqual({
      subject: 'farmers harvesting rice',
      alt: 'Farmers cut rice.',
      focus: [0.3, 0.6],
      width: 1920,
      height: 1280,
      title: 'Rice farmers 2',
      creator: 'Rahim Uddin',
      source: 'Pexels',
      via: '',
      url: 'https://www.pexels.com/photo/2/',
      license: '',
      licenseUrl: '',
    });
  });

  it("drops the original's own metadata", async () => {
    await run([{ subject: 'rice' }]);
    expect(saved[0].buffer.toString('latin1')).not.toMatch(/home address|someone/);
  });

  it('looks for a real place in Openverse first, with credit-only and free licences', async () => {
    const { text } = await run([
      { subject: 'street in Dhaka', search: 'Dhaka street', real: true },
    ]);
    expect(searched()).toEqual(['/openverse/images/']);
    const query = seen.find(({ path }) => path === '/openverse/images/');
    expect(query?.query.get('license')).toBe('cc0,pdm,by');
    expect(query?.authorization).toBe('Bearer token-1');
    expect(text).toContain('photo-street-in-dhaka.jpg');
    expect(creditIn(saved[0])).toMatchObject({
      title: 'Dhaka street a',
      creator: 'সাদিয়া',
      source: 'Flickr',
      via: 'Openverse',
      license: 'CC BY 2.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/2.0/',
    });
  });

  it('leaves out photos that are small, under another licence, or cannot be credited', async () => {
    openverse = [
      openversePhoto('small', { width: 640 }),
      openversePhoto('sa', { license: 'by-sa' }),
      openversePhoto('nobody', { creator: '' }),
      openversePhoto('good'),
    ];
    await run([{ subject: 'street in Dhaka', real: true }]);
    expect(creditIn(saved[0]).url).toBe('https://www.flickr.com/photos/good');
    const content = chats[0].messages[1].content as Array<{ type: string }>;
    expect(content.filter(({ type }) => type === 'image_url')).toHaveLength(1);
  });

  it('tries the other source when the model likes none, and saves nothing when both fail', async () => {
    picks = [0, 0];
    const { text, artifact } = await run([{ subject: 'garment factory' }]);
    expect(searched()).toEqual(['/pexels/search', '/openverse/images/']);
    expect(text).toContain('"garment factory": no suitable photo');
    expect(text).not.toContain('compose.js');
    expect(artifact).toBeUndefined();
    expect(saved).toHaveLength(0);
  });

  it('searches once more with one word fewer when nothing has every word', async () => {
    pexels = [];
    openverse = [];
    await run([{ subject: 'rice', search: 'rice harvest Bangladesh' }]);
    const asked = seen.flatMap(({ query }) => query.get('query') ?? query.get('q') ?? []);
    expect(asked).toEqual([
      'rice harvest Bangladesh',
      'rice harvest',
      'rice harvest Bangladesh',
      'rice harvest',
    ]);
  });

  it('never uses a photo the model gave no clear answer on', async () => {
    picks = ['I am not sure', '{"pick": 9}'];
    const { text } = await run([{ subject: 'garment factory' }]);
    expect(text).toContain('no suitable photo');
    expect(saved).toHaveLength(0);
  });

  it('goes on to the next source when one is down', async () => {
    pexelsStatus = 503;
    const { text } = await run([{ subject: 'students in a library' }]);
    expect(text).toContain('photo-students-in-a-library.jpg');
    expect(creditIn(saved[0]).source).toBe('Flickr');
  });

  it('asks once more when a source says requests come too fast', async () => {
    busy = 1;
    await run([{ subject: 'students in a library' }]);
    expect(searched()).toEqual(['/pexels/search', '/pexels/search']);
    expect(creditIn(saved[0]).source).toBe('Pexels');
  });

  it("does not ask again when the day's searches are used up", async () => {
    busy = 1;
    retryAfter = '82599';
    await run([{ subject: 'students in a library' }]);
    expect(searched()).toEqual(['/pexels/search', '/openverse/images/']);
  });

  it('gives two slides two different photos', async () => {
    picks = [1, 1, 1, 1];
    await run([{ subject: 'rice one' }, { subject: 'rice two' }]);
    const urls = saved.map((image) => creditIn(image).url);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toHaveLength(2);
  });

  it('keeps to the limits of a call and of a turn', async () => {
    const scope = {};
    openverse = [];
    pexels = Array.from({ length: 8 }, (_, i) => pexelsPhoto(i + 1));
    picks = Array.from({ length: 20 }, (_, i) => (i % 8) + 1);
    const wishes = Array.from({ length: 7 }, (_, i) => ({ subject: `subject ${i}` }));
    const first = await run(wishes, { maxPerTurn: 7 }, scope);
    expect(first.text).toContain('"subject 6": not looked for; only 6 photos');
    const second = await run(wishes.slice(0, 2), { maxPerTurn: 7 }, scope);
    expect(second.text).toContain('Budget reached: Finding photos');
  });

  it('answers a call without a subject', async () => {
    expect((await run([{ search: 'rice' }])).text).toContain('Give each photo a "subject"');
  });
});

describe('photo settings', () => {
  const ready = { WEB_READER_URL: 'http://reader', OPENROUTER_KEY: 'k' };

  it('needs a source, a checking model and the web reader', () => {
    expect(isPhotoSearchConfigured({ ...ready, PEXELS_API_KEY: 'p' })).toBe(true);
    expect(
      isPhotoSearchConfigured({ ...ready, OPENVERSE_CLIENT_ID: 'i', OPENVERSE_CLIENT_SECRET: 's' }),
    ).toBe(true);
    expect(isPhotoSearchConfigured({ ...ready, OPENVERSE_CLIENT_ID: 'i' })).toBe(false);
    expect(isPhotoSearchConfigured({ ...ready, PEXELS_API_KEY: '${PEXELS_API_KEY}' })).toBe(false);
    expect(isPhotoSearchConfigured({ OPENROUTER_KEY: 'k', PEXELS_API_KEY: 'p' })).toBe(false);
    expect(isPhotoSearchConfigured({ WEB_READER_URL: 'http://r', PEXELS_API_KEY: 'p' })).toBe(
      false,
    );
  });

  it('checks photos with GPT-6 Luna unless another model is set', () => {
    expect(getPhotoSettings(ready).judge?.model).toBe('openai/gpt-6-luna');
    expect(getPhotoSettings({ ...ready, PHOTO_SEARCH_MODEL: 'x' }).judge?.model).toBe('x');
  });

  it("asks Wikimedia for a resized copy of a very large photo, and leaves other sites' alone", () => {
    const original = 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Dhaka_street.jpg';
    expect(resizedUrl(original, 6000)).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Dhaka_street.jpg/1920px-Dhaka_street.jpg',
    );
    expect(resizedUrl(original, 1200)).toBe(original);
    expect(resizedUrl('https://live.staticflickr.com/1.jpg', 6000)).toBe(
      'https://live.staticflickr.com/1.jpg',
    );
  });

  it('judges by a small copy where the site keeps one', () => {
    expect(previewUrlOf('https://live.staticflickr.com/65535/1_ab_b.jpg', 1024)).toBe(
      'https://live.staticflickr.com/65535/1_ab_z.jpg',
    );
    expect(
      previewUrlOf('https://upload.wikimedia.org/wikipedia/commons/a/ab/Dhaka.jpg', 1200),
    ).toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Dhaka.jpg/500px-Dhaka.jpg');
    expect(previewUrlOf('https://example.org/a.jpg', 5000)).toBe('https://example.org/a.jpg');
  });
});
