import { createReadStream } from 'fs';
import { join } from 'path';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels } from '@librechat/data-schemas';
import { ErrorTypes, FileContext, FileMarkRejection } from 'librechat-data-provider';
import type { Agent } from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types';
import { createFileMarkIntake } from './handler';

const owner = new mongoose.Types.ObjectId().toString();
const stranger = new mongoose.Types.ObjectId().toString();
const getDownloadStream = jest.fn(async (_req: ServerRequest, filepath: string) =>
  createReadStream(filepath),
);

let mongoServer: MongoMemoryServer;
let getFiles: ReturnType<typeof createMethods>['getFiles'];

beforeAll(async () => {
  mongoose.set('autoIndex', false);
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  createModels(mongoose);
  const methods = createMethods(mongoose);
  getFiles = methods.getFiles;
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
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(() => getDownloadStream.mockClear());

const mark = { kind: 'cells', file_id: 'f1', sheet: 'Sheet One', range: 'A1', note: 'Bold' };

interface Setup {
  user?: string;
  enabled?: boolean;
  tools?: string[];
}

function send(
  body: object,
  { user = owner, enabled = true, tools = ['execute_code'] }: Setup = {},
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: user },
      config: { interfaceConfig: { fileMarks: enabled } },
    });
    req.body.endpointOption = { agent: Promise.resolve({ tools } as Agent) };
    next();
  });
  const intake = createFileMarkIntake({
    getFiles,
    getStrategyFunctions: () => ({ getDownloadStream }),
  });
  app.post('/', intake as RequestHandler, (req, res) => {
    res.json({ fileMarks: (req as ServerRequest).fileMarks ?? null });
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
});
