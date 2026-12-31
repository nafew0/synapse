import sharp from 'sharp';
import { ContentTypes } from 'librechat-data-provider';
import type { IMongoFile } from '@librechat/data-schemas';
import type { FileMark } from 'librechat-data-provider';
import type { ServerRequest } from '~/types';
import type { PictureRequest } from './turn';
import { addMarkedPicture, editMarkedPicture } from './turn';

const mark: FileMark = {
  kind: 'area',
  file_id: 'p1',
  page: 1,
  rect: [0.2, 0.2, 0.4, 0.4],
  note: 'Make it blue',
  label: 'Area 1',
  filename: 'scene.png',
  target: { image: { width: 100, height: 80 } },
};

const plain = (background: string, width = 100, height = 80) =>
  sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toBuffer();
const withSquare = async () =>
  sharp(await plain('#cccccc'))
    .composite([{ input: await plain('#2030a0', 40, 32), left: 20, top: 16 }])
    .png()
    .toBuffer();
const toUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`;

const request = async (text = ''): Promise<PictureRequest> =>
  ({
    body: { text },
    fileMarks: [mark],
    markedPicture: { file: { file_id: 'p1' } as IMongoFile, bytes: await plain('#cccccc') },
  }) as PictureRequest;

describe('addMarkedPicture', () => {
  it('puts both pictures before attached ones, on a copy of the message', async () => {
    const attached = {
      type: ContentTypes.IMAGE_URL as const,
      image_url: { url: 'data:image/png;base64,abc' },
    };
    const message = { isCreatedByUser: true, text: '', image_urls: [attached] };

    const added = await addMarkedPicture(await request(), message);

    const part = {
      type: 'image_url',
      image_url: { url: expect.stringMatching(/^data:image\/png;base64,\w/), detail: 'auto' },
    };
    expect(added).toEqual({ ...message, image_urls: [part, part, attached] });
    expect(added.image_urls[0]).not.toEqual(added.image_urls[1]);
    expect(message.image_urls).toEqual([attached]);
  });

  it('leaves a reply, and a message without a marked picture, as they are', async () => {
    const reply = { isCreatedByUser: false };
    const message = { isCreatedByUser: true };

    expect(await addMarkedPicture(await request(), reply)).toBe(reply);
    expect(await addMarkedPicture({ body: {} } as ServerRequest, message)).toBe(message);
  });
});

describe('editMarkedPicture', () => {
  it('gives the finished picture and its record, once', async () => {
    const req = await request();
    const url = toUrl(await withSquare());

    const edit = await editMarkedPicture(req, { url, messageId: 'reply' });

    expect(edit).toEqual({
      url: expect.stringMatching(/^data:image\/png;base64,/),
      title: 'Make it blue',
      options: {
        keepSize: true,
        fields: {
          currentVersion: {
            version: 1,
            messageId: 'reply',
            marks: [
              {
                kind: 'area',
                page: 1,
                rect: [0.2, 0.2, 0.4, 0.4],
                label: 'Area 1',
                note: 'Make it blue',
                result: 'done',
              },
            ],
            changes: [],
            check: { status: 'done' },
          },
          metadata: { sourceFileId: 'p1' },
        },
      },
    });
    expect(await editMarkedPicture(req, { url, messageId: 'reply' })).toBeNull();
  });

  it("keeps the model's picture and says so when it is another one", async () => {
    const url = toUrl(await plain('#202020'));

    const edit = await editMarkedPicture(await request('Night'), { url, messageId: 'reply' });

    expect(edit).toMatchObject({ url, title: 'Night', options: { keepSize: false } });
    expect(edit?.options.fields.currentVersion).toMatchObject({
      changes: [{ what: 'picture', label: 'the rest of the picture', outside: true }],
      check: { status: 'done' },
    });
  });
});
