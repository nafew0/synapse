const {
  deferCodeFiles,
  getStorageSource,
  createImageSaver,
  createPageRecorder,
  isDeferredCodeFile,
  getStorageMetadata,
  createFileAuthoringDeps,
  createFileAuthoringTool,
} = require('@librechat/api');
const { Constants } = require('librechat-data-provider');
const { getFileStrategy } = require('~/server/utils/getFileStrategy');
const { copyDeferredFile, uploadToSandbox } = require('./Code/process');
const { getStrategyFunctions } = require('./strategies');
const { getRetentionExpiry } = require('./retention');
const db = require('~/models');

/** @param {NodeJS.ReadableStream} stream */
const streamToBuffer = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

/**
 * Writes bytes through the deployment's storage strategy: images where uploaded images go (served
 * for inline display), anything else under `uploads`.
 *
 * @param {ServerRequest} req
 * @param {{ isImage: boolean }} options
 */
const storeBufferFor =
  (req, { isImage }) =>
  async ({ fileName, buffer }) => {
    const source = getFileStrategy(req.config, { isImage });
    const { saveBuffer } = getStrategyFunctions(source);
    const filepath = await saveBuffer({
      userId: req.user.id,
      buffer,
      fileName,
      ...(isImage ? {} : { basePath: 'uploads' }),
      tenantId: req.user.tenantId,
    });
    return { ...getStorageMetadata({ filepath, source }), filepath, source };
  };

/**
 * Creates one of the chat-model file tools (`read_attachment`, `save_file`, `patch_file`) for
 * this request. They read and write Synapse's own file storage only; nothing reaches the sandbox.
 *
 * @param {string} toolName
 * @param {ServerRequest} req
 */
function createChatFileTool(toolName, req) {
  const requestFileIds = (req.body?.files ?? []).map((file) => file.file_id).filter(Boolean);
  const deps = createFileAuthoringDeps({
    userId: req.user.id,
    tenantId: req.user.tenantId,
    conversationId: req.body?.conversationId,
    requestFileIds,
    getConvoFiles: db.getConvoFiles,
    getFiles: db.getFiles,
    createFile: db.createFile,
    readStored: async (file) => {
      const { getDownloadStream } = getStrategyFunctions(getStorageSource(file));
      if (!getDownloadStream) {
        return null;
      }
      return streamToBuffer(await getDownloadStream(req, file.filepath));
    },
    storeBuffer: storeBufferFor(req, { isImage: false }),
    getRetention: () => getRetentionExpiry(req),
  });
  return createFileAuthoringTool(toolName, deps);
}

/** Names taken per request, shared by every `webpage_reader` built for it (one per tool step). */
const takenNamesByRequest = new WeakMap();

/**
 * The lower-cased names of this conversation's files and this request's attachments, loaded once
 * per request; saved images add theirs.
 *
 * @param {ServerRequest} req
 * @returns {() => Promise<Set<string>>}
 */
const takenNamesFor = (req) => () => {
  const cached = takenNamesByRequest.get(req);
  if (cached) {
    return cached;
  }
  const conversationId = req.body?.conversationId;
  const attached = (req.body?.files ?? []).map((file) => file.filename);
  const loading = (
    conversationId && conversationId !== 'new'
      ? db.getFiles({ user: req.user.id, conversationId }, null, { filename: 1 })
      : Promise.resolve([])
  )
    .catch(() => [])
    .then((files) => {
      const names = [...(files ?? []).map((file) => file.filename), ...attached];
      return new Set(names.filter(Boolean).map((name) => name.toLowerCase()));
    });
  takenNamesByRequest.set(req, loading);
  return loading;
};

/**
 * Saves images `webpage_reader` downloads as chat files of this request's user and conversation.
 * With a sandbox (`codeExecution`, only when the assistant has `execute_code`), each image also
 * waits for the next code call of this run, which copies it to `/mnt/data` (`deferCodeFiles`);
 * later turns find it through the reply's attachments like any attached image.
 *
 * @param {ServerRequest} req
 * @param {{ baseUrl?: string; executionProfile: string }} [codeExecution]
 */
function createWebImageSaver(req, codeExecution) {
  const save = createImageSaver({
    userId: req.user.id,
    tenantId: req.user.tenantId,
    conversationId: req.body?.conversationId,
    createFile: db.createFile,
    storeBuffer: storeBufferFor(req, { isImage: true }),
    getRetention: () => getRetentionExpiry(req),
    takenNames: takenNamesFor(req),
  });
  if (!codeExecution) {
    return save;
  }
  const upload = copyDeferredFile({
    req,
    codeApiBaseUrl: codeExecution.baseUrl,
    executionProfile: codeExecution.executionProfile,
  });
  return async (image) => {
    const saved = await save(image);
    if (isDeferredCodeFile(saved)) {
      deferCodeFiles(req, [saved], upload);
    }
    return saved;
  };
}

/**
 * Leaves the text of the pages `webpage_reader` reads in the sandbox, where the slide builder
 * compares its quotes with them.
 *
 * @param {ServerRequest} req
 * @param {{ baseUrl?: string; executionProfile: string }} codeExecution
 */
const createWebPageRecorder = (req, codeExecution) =>
  createPageRecorder({
    request: req,
    complete: req.body?.parentMessageId === Constants.NO_PARENT && !req.path?.endsWith('/resume'),
    upload: uploadToSandbox({
      req,
      codeApiBaseUrl: codeExecution.baseUrl,
      executionProfile: codeExecution.executionProfile,
    }),
  });

module.exports = { createChatFileTool, createWebImageSaver, createWebPageRecorder };
