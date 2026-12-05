const {
  getStorageSource,
  createImageSaver,
  getStorageMetadata,
  createFileAuthoringDeps,
  createFileAuthoringTool,
} = require('@librechat/api');
const { getFileStrategy } = require('~/server/utils/getFileStrategy');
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

/**
 * Saves images `webpage_reader` downloads as chat files of this request's user and conversation.
 *
 * @param {ServerRequest} req
 */
function createWebImageSaver(req) {
  return createImageSaver({
    userId: req.user.id,
    tenantId: req.user.tenantId,
    conversationId: req.body?.conversationId,
    createFile: db.createFile,
    storeBuffer: storeBufferFor(req, { isImage: true }),
    getRetention: () => getRetentionExpiry(req),
  });
}

module.exports = { createChatFileTool, createWebImageSaver };
