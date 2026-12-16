const os = require('node:os');
const path = require('node:path');
const axios = require('axios');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { RagEmbeddingError, isDefinitiveFileStorageFailure } = require('@librechat/api');
const { uploadVectors } = require('./crud');

let directory;
let params;
const previousUrl = process.env.RAG_API_URL;

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'rag-wiring-'));
  const filepath = path.join(directory, 'notes.txt');
  await writeFile(filepath, 'notes');
  params = {
    req: { user: { id: 'user' } },
    file: { path: filepath, originalname: 'notes.txt', mimetype: 'text/plain', size: 5 },
    file_id: 'file',
  };
  process.env.RAG_API_URL = 'http://rag.test';
});

afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.RAG_API_URL;
  else process.env.RAG_API_URL = previousUrl;
  await rm(directory, { recursive: true, force: true });
});

it('wires a successful embedding through the real package export', async () => {
  jest.spyOn(axios, 'post').mockResolvedValueOnce({
    status: 200,
    data: { status: true, known_type: true, file_id: 'file' },
  });
  await expect(uploadVectors(params)).resolves.toMatchObject({ embedded: true, bytes: 5 });
});

it('preserves the refusal type across the CommonJS package boundary', async () => {
  jest.spyOn(axios, 'post').mockResolvedValueOnce({
    status: 200,
    data: {
      status: false,
      file_id: 'file',
      error: { code: 'RAG_EMBEDDING_REFUSED', side_effects: 'none' },
    },
  });
  const error = await uploadVectors(params).catch((error) => error);
  expect(error).toBeInstanceOf(RagEmbeddingError);
  expect(isDefinitiveFileStorageFailure(error)).toBe(true);
});

it('does not promote legacy refusal flags to proof of remote absence', async () => {
  jest.spyOn(axios, 'post').mockResolvedValueOnce({
    status: 200,
    data: { status: false, known_type: false, message: 'private-document' },
  });
  const error = await uploadVectors(params).catch((error) => error);
  expect(error.code).toBe('RAG_EMBEDDING_OUTCOME_UNKNOWN');
  expect(isDefinitiveFileStorageFailure(error)).toBe(false);
  expect(String(error)).not.toContain('private-document');
});

describe('uploaded filename', () => {
  const embed = (fileId) =>
    jest.spyOn(axios, 'post').mockResolvedValueOnce({
      status: 200,
      data: { status: true, known_type: true, file_id: fileId },
    });

  /**
   * `processAgentFileUpload` and `processFileUpload` both overwrite the storage strategy's
   * sanitized filename with whatever comes back from here, so a raw `originalname` becomes the
   * record's filename — spelled differently from the sandbox copy, which is uploaded under
   * `sanitizeFilename(originalname)`. The model is then handed `/mnt/data/<spaced name>` for a
   * file mounted under the underscored one, and the sandbox's echo of that input arrives as a
   * second ref for one stored object, which codeapi rejects as conflicting destinations.
   */
  it('returns the sanitized filename, not the raw one', async () => {
    embed('file-1');
    const result = await uploadVectors({
      ...params,
      file_id: 'file-1',
      file: { ...params.file, originalname: '527. Dr. Md. Tarikat Islam- Office Order.pdf' },
    });

    expect(result.filename).toBe('527._Dr._Md._Tarikat_Islam-_Office_Order.pdf');
  });

  it('leaves an already-safe filename alone', async () => {
    embed('file-2');
    const result = await uploadVectors({ ...params, file_id: 'file-2' });

    expect(result.filename).toBe('notes.txt');
  });
});
