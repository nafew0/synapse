import sharp from 'sharp';
import { join } from 'path';
import { tmpdir } from 'os';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { createReadStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import { ErrorTypes, FileContext, FileMarkRejection } from 'librechat-data-provider';
import type { Agent } from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { TurnCaller } from '~/agents/scope';
import type { ServerRequest } from '~/types';
import { createFileMarkIntake } from './handler';

const owner = new mongoose.Types.ObjectId().toString();
const stranger = new mongoose.Types.ObjectId().toString();
const getDownloadStream = jest.fn(async (_req: TurnCaller, filepath: string) =>
  createReadStream(filepath),
);

let mongoServer: MongoMemoryServer;
let folder: string;
let getFiles: ReturnType<typeof createMethods>['getFiles'];
let getMessages: ReturnType<typeof createMethods>['getMessages'];

beforeAll(async () => {
  mongoose.set('autoIndex', false);
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  const methods = createMethods(mongoose);
  getFiles = methods.getFiles;
  getMessages = methods.getMessages;
  await methods.createFile(
    {
      user: new mongoose.Types.ObjectId(owner),
      file_id: 'f1',
      conversationId: 'c1',
      filename: 'plan.xlsx',
      filepath: join(__dirname, '../documents/sample.xlsx'),
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: 6000,
      context: FileContext.execute_code,
    },
    true,
  );
  folder = await mkdtemp(join(tmpdir(), 'marks-'));
  const filepath = join(folder, 'scene.png');
  await sharp({ create: { width: 200, height: 100, channels: 3, background: '#88aa55' } })
    .png()
    .toFile(filepath);
  await Promise.all(
    ['made', 'sent', 'loose'].map((file_id) =>
      methods.createFile(
        {
          user: new mongoose.Types.ObjectId(owner),
          file_id,
          filename: 'scene.png',
          filepath,
          type: 'image/png',
          bytes: 500,
        },
        true,
      ),
    ),
  );
  await mongoose.models.Message.create([
    { messageId: 'm1', conversationId: 'c1', user: owner, files: [{ file_id: 'sent' }] },
    { messageId: 'm2', conversationId: 'c1', user: owner, attachments: [{ file_id: 'made' }] },
    { messageId: 'm3', conversationId: 'c2', user: owner, files: [{ file_id: 'loose' }] },
    { messageId: 'm4', conversationId: 'c1', user: stranger, files: [{ file_id: 'loose' }] },
  ]);
});

afterAll(async () => {
  await rm(folder, { recursive: true });
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(() => getDownloadStream.mockClear());

const mark = { kind: 'cells', file_id: 'f1', sheet: 'Sheet One', range: 'A1', note: 'Bold' };

interface Setup {
  user?: string;
  enabled?: boolean;
  tools?: string[];
  /** Name of the model spec the request runs on. */
  spec?: string;
}

function send(
  body: object,
  { user = owner, enabled = true, tools = ['execute_code'], spec }: Setup = {},
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: user },
      config: {
        interfaceConfig: { fileMarks: enabled },
        modelSpecs: { list: [{ name: 'pictures', imageMarks: true }, { name: 'chat' }] },
      },
    });
    req.body.endpointOption = { spec, agent: Promise.resolve({ tools } as Agent) };
    next();
  });
  const intake = createFileMarkIntake({
    getFiles,
    getMessages,
    getStrategyFunctions: () => ({ getDownloadStream }),
  });
  app.post('/', intake as RequestHandler, (req, res) => {
    const { fileMarks, markedPicture } = req as ServerRequest;
    res.json({ fileMarks: fileMarks ?? null, picture: markedPicture?.bytes.length ?? 0 });
  });
  return request(app).post('/').send(body);
}

const refusal = (reason: FileMarkRejection) => ({
  code: ErrorTypes.INVALID_FILE_MARK,
  reason,
  message: expect.any(String),
});

describe('createFileMarkIntake', () => {
  it("puts the checked marks of the user's own file on the request", async () => {
    const res = await send({ conversationId: 'c1', marks: [mark] });

    expect(res.status).toBe(200);
    expect(res.body.fileMarks).toEqual([{ ...mark, label: 'Sheet One!A1', filename: 'plan.xlsx' }]);
  });

  it.each([[undefined], [null], [[]]])('passes a message with marks %j', async (marks) => {
    const res = await send({ conversationId: 'c1', marks }, { enabled: false, tools: [] });

    expect(res.status).toBe(200);
    expect(res.body.fileMarks).toBeNull();
  });

  it.each([
    ['the switch is off', { enabled: false }, 'c1', FileMarkRejection.DISABLED],
    ['the agent cannot run code', { tools: [] }, 'c1', FileMarkRejection.UNSUPPORTED_AGENT],
    ['the file is of another user', { user: stranger }, 'c1', FileMarkRejection.FILE_NOT_FOUND],
    ['the file is of another conversation', {}, 'c2', FileMarkRejection.FILE_NOT_FOUND],
    ['the conversation is new', {}, undefined, FileMarkRejection.FILE_NOT_FOUND],
  ])('refuses when %s, without reading the file', async (_, setup, conversationId, reason) => {
    const res = await send({ conversationId, marks: [mark] }, setup);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(refusal(reason));
    expect(getDownloadStream).not.toHaveBeenCalled();
  });

  describe('for areas of a picture', () => {
    const area = (file_id: string) => ({
      kind: 'area',
      file_id,
      page: 1,
      rect: [0.1, 0.2, 0.3, 0.4],
      note: 'Bluer',
    });
    const pictures = { tools: [], spec: 'pictures' };

    it.each(['made', 'sent'])('accepts a picture that was %s in the conversation', async (id) => {
      const res = await send({ conversationId: 'c1', marks: [area(id)] }, pictures);

      expect(res.status).toBe(200);
      expect(res.body.picture).toBeGreaterThan(0);
      expect(res.body.fileMarks).toEqual([
        {
          ...area(id),
          label: 'Area 1',
          filename: 'scene.png',
          target: { image: { width: 200, height: 100 } },
        },
      ]);
    });

    it.each([
      ['the switch is off', { ...pictures, enabled: false }, FileMarkRejection.DISABLED],
      ['the spec does not take them', { spec: 'chat' }, FileMarkRejection.UNSUPPORTED_AGENT],
      ['there is no spec', {}, FileMarkRejection.UNSUPPORTED_AGENT],
      ['the spec is unknown', { spec: 'made-up' }, FileMarkRejection.UNSUPPORTED_AGENT],
    ])('refuses when %s', async (_, setup, reason) => {
      const res = await send(
        { conversationId: 'c1', marks: [area('made')], spec: 'pictures', imageMarks: true },
        setup,
      );

      expect(res.status).toBe(400);
      expect(res.body).toEqual(refusal(reason));
    });

    it.each([
      ['of another conversation', 'loose', 'c1'],
      ['of no known conversation', 'made', { $ne: null }],
    ])('refuses a picture %s', async (_, id, conversationId) => {
      const res = await send({ conversationId, marks: [area(id)] }, pictures);

      expect(res.body).toEqual(refusal(FileMarkRejection.FILE_NOT_FOUND));
      expect(getDownloadStream).not.toHaveBeenCalled();
    });

    it('does not let the spec stand in for an agent that runs code', async () => {
      const res = await send({ conversationId: 'c1', marks: [mark] }, pictures);

      expect(res.body).toEqual(refusal(FileMarkRejection.UNSUPPORTED_AGENT));
    });
  });
});
