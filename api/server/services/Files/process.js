const fs = require('fs');
const path = require('path');
const mime = require('mime');
const { v4 } = require('uuid');
const {
  isUUID,
  Tools,
  megabyte,
  Constants,
  FileContext,
  isArchiveType,
  FileSources,
  EToolResources,
  mergeCodeEnvRef,
  mergeFileConfig,
  AgentCapabilities,
  checkOpenAIStorage,
  AUTO_TOOL_RESOURCE,
  removeNullishValues,
  isEphemeralAgentId,
  stripAgentIdSuffix,
  defaultAutoPreparation,
  isPermissiveMimeConfig,
  documentParserMimeTypes,
  getEndpointFileConfig,
  resolveUploadLLMDeliveryPath,
  isNativelyReadableText,
  resolveUploadDestination,
  resolveSandboxFilename,
  canToolResourceConsume,
  isMessageFileUpload,
  isResponsesApiUpload,
  isSpeechProviderConfigured,
  getCustomEndpointProvider,
} = require('librechat-data-provider');
const { logger, runAsSystem } = require('@librechat/data-schemas');
const { createServiceMeter } = require('~/server/services/serviceMeter');
const {
  sanitizeFilename,
  generatedImageNames,
  getSafeErrorMetadata,
  isMissingStorageError,
  createDeleteFileWithSecondaryStorage,
  finalizeFileDeletion,
  parseText,
  isTextType,
  parseTextNative,
  UploadStage,
  countTokens,
  DeliveryMethod,
  FileCategory,
  categorizeFile,
  planPreparation,
  recordOcrCharge,
  ocrRequestKey,
  shouldEscalateToOcr,
  processTextWithTokenLimit,
  processAudioFile,
  extractInspectableFileText,
  assertExtractedTextInspectable,
  getFileExtractionLogDetails,
  resolveUploadFallbackText,
  MAX_STORED_EXTRACTED_TEXT_BYTES,
  inspectContent,
  extractFileContent,
  hasActiveFileFieldPolicy,
  sendUploadSuccess,
  getStorageSource,
  getStorageMetadata,
  contentFilterBlockResponse,
  sweepExpiredFiles: sweepExpiredFilesWithDeps,
  createRecordExists,
  createStoredUploadDelete,
  withStoredUploadCleanup,
  recordAgentUpload,
  resolveAgentUploadBasePath,
  shouldConvertAgentUploadImage,
  startFileSweeps,
  resolveToolRoleGrants,
  createCodeApiRateLimitBudget,
  getCodeApiUploadOptions,
  createOCRAuthLoader,
  withCodeApiUploadRecovery,
  failUnresolvedFile,
  isLeader,
  abortOnClose,
} = require('@librechat/api');
const { resizeAndConvert, resizeImageBuffer } = require('~/server/services/Files/images');
const { loadAuthValues } = require('~/server/services/Tools/credentials');
const { getUserPluginAuthValue } = require('~/server/services/PluginService');
const loadOCRAuthValues = createOCRAuthLoader({ env: process.env, getUserPluginAuthValue });
const { getFileStrategy } = require('~/server/utils/getFileStrategy');
const { checkCapability } = require('~/server/services/Config');
const { LB_QueueAsyncCall } = require('~/server/utils/queue');
const { getRetentionExpiry, getAgentFileRetentionExpiry } = require('./retention');
const { getStrategyFunctions } = require('./strategies');
const { STTService } = require('./Audio/STTService');
const db = require('~/models');
const { getFileStorage } = require('~/server/services/Files/operations');

/** Unstructured's per-page price, used when `documentOcr` is not configured for the recogniser. */
const DEFAULT_OCR_PRICE_PER_PAGE_USD = 0.015;

/**
 * Creates a modular file upload wrapper that ensures filename sanitization
 * across all storage strategies. This prevents storage-specific implementations
 * from having to handle sanitization individually.
 *
 * @param {Function} uploadFunction - The storage strategy's upload function
 * @returns {Function} - Wrapped upload function with sanitization
 */
const createSanitizedUploadWrapper = (uploadFunction) => {
  return async (params) => {
    const { req, file, file_id, ...restParams } = params;

    // Create a modified file object with sanitized original name
    // This ensures consistent filename handling across all storage strategies
    const sanitizedFile = {
      ...file,
      originalname: sanitizeFilename(file.originalname),
    };

    return uploadFunction({ req, file: sanitizedFile, file_id, ...restParams });
  };
};

/**
 * Enqueues the delete operation to the leaky bucket queue if necessary, or adds it directly to promises.
 *
 * @param {object} params - The passed parameters.
 * @param {ServerRequest} params.req - The express request object.
 * @param {MongoFile} params.file - The file object to delete.
 * @param {Function} params.deleteFile - The delete file function.
 * @param {Promise[]} params.promises - The array of promises to await.
 * @param {Set<string>} params.resolvedFileIds - File IDs whose storage delete succeeded.
 * @param {Set<string>} params.failedFileIds - File IDs whose storage delete failed.
 */
function enqueueDeleteOperation({
  req,
  file,
  deleteFile,
  promises,
  resolvedFileIds,
  failedFileIds,
}) {
  if (checkOpenAIStorage(file.source)) {
    // Enqueue to leaky bucket
    promises.push(
      new Promise((resolve, reject) => {
        LB_QueueAsyncCall(
          () => deleteFile(req, file),
          [],
          (err, result) => {
            if (err) {
              if (isMissingStorageError(err)) {
                resolvedFileIds.add(file.file_id);
                logger.warn('File storage was already missing during delete', err);
                resolve(result);
                return;
              }
              failedFileIds.add(file.file_id);
              logger.error('Error deleting archived provider file', getSafeErrorMetadata(err));
              reject(err);
            } else {
              resolvedFileIds.add(file.file_id);
              resolve(result);
            }
          },
        );
      }),
    );
  } else {
    // Add directly to promises
    promises.push(
      deleteFile(req, file)
        .then(() => resolvedFileIds.add(file.file_id))
        .catch((err) => {
          if (isMissingStorageError(err)) {
            resolvedFileIds.add(file.file_id);
            logger.warn('File storage was already missing during delete', err);
            return;
          }
          failedFileIds.add(file.file_id);
          logger.error('Error deleting file', err);
          return Promise.reject(err);
        }),
    );
  }
}

const getDeleteMethod = ({ source, deletionMethods }) => {
  if (deletionMethods[source]) {
    return deletionMethods[source];
  }

  const { deleteFile } = getStrategyFunctions(source);
  if (!deleteFile) {
    throw new Error(`Delete function not implemented for ${source}`);
  }

  deletionMethods[source] = deleteFile;
  return deleteFile;
};

const resolveUploadDeleteFile = (source) =>
  createStoredUploadDelete({
    source,
    getDeleteFile: (src) => getStrategyFunctions(src).deleteFile,
  });

// TODO: refactor as currently only image files can be deleted this way
// as other filetypes will not reside in public path
/**
 * Deletes a list of files from the server filesystem and the database.
 *
 * @param {Object} params - The params object.
 * @param {MongoFile[]} params.files - The file objects to delete.
 * @param {ServerRequest} params.req - The express request object.
 * @param {DeleteFilesBody} params.req.body - The request body.
 * @param {string} [params.req.body.agent_id] - The agent ID if file uploaded is associated to an agent.
 *
 * @returns {Promise<{ deletedFileIds: string[], failedFileIds: string[] }>}
 * @throws {Error} When storage deletion cannot be scheduled or file metadata cleanup fails.
 */
const processDeleteRequest = async ({ req, files }) => {
  const resolvedFileIds = new Set();
  const failedFileIds = new Set();
  const deletionMethods = {};
  const promises = [];

  for (const file of files) {
    const source = getStorageSource(file);

    if (source === FileSources.text) {
      resolvedFileIds.add(file.file_id);
      continue;
    }

    const deleteFile = getDeleteMethod({ source, deletionMethods });
    enqueueDeleteOperation({
      req,
      file,
      deleteFile: createDeleteFileWithSecondaryStorage({
        source,
        deleteFile,
        getDeleteFile: (src) => getDeleteMethod({ source: src, deletionMethods }),
        clearFileEmbeddings: db.clearFileEmbeddings,
        isFileStorageClean: db.isFileStorageClean,
        fileStorage: getFileStorage(),
        logger,
      }),
      promises,
      resolvedFileIds,
      failedFileIds,
    });
  }

  await Promise.allSettled(promises);
  return finalizeFileDeletion(
    {
      deletedFileIds: [...resolvedFileIds],
      failedFileIds: [...failedFileIds],
      files,
      userId: req.user.id,
    },
    {
      deleteFiles: db.deleteFiles,
      removeAgentResourceFilesFromAllAgents: db.removeAgentResourceFilesFromAllAgents,
      logger,
    },
  );
};

/**
 * Deletes expired file storage before removing the corresponding File records.
 *
 * Mongo TTL indexes delete only the metadata document, so file retention uses
 * this application sweep for records with `expiredAt` instead.
 *
 * @param {object} params
 * @param {AppConfig} params.appConfig
 * @param {number} [params.limit]
 * @param {() => Promise<AppConfig>} [params.loadAppConfig]
 * @returns {Promise<{ scanned: number, deleted: number, failed: number }>}
 */
async function sweepExpiredFiles(options = {}) {
  return sweepExpiredFilesWithDeps(options, {
    getExpiredFiles: db.getExpiredFiles,
    processDeleteRequest,
    incrementFileDeletionAttempts: db.incrementFileDeletionAttempts,
    deferExpiredFile: db.deferExpiredFile,
    releaseHeldFiles: db.releaseHeldFiles,
    logger,
  });
}

function startExpiredFileSweep(options = {}) {
  return startFileSweeps(options, {
    claimTrashedFile: db.claimTrashedFile,
    retryTrashedFile: db.retryTrashedFile,
    processDeleteRequest,
    sweepExpiredFiles,
    runAsSystem,
    isLeader,
    logger,
  });
}

const fileRecordExists = (stored) => createRecordExists((id) => db.findFileById(id))(stored);

/**
 * Processes a file URL using a specified file handling strategy. This function accepts a strategy name,
 * fetches the corresponding file processing functions (for saving and retrieving file URLs), and then
 * executes these functions in sequence. It first saves the file using the provided URL and then retrieves
 * the URL of the saved file. If any error occurs during this process, it logs the error and throws an
 * exception with an appropriate message.
 *
 * @param {Object} params - The parameters object.
 * @param {FileSources} params.fileStrategy - The file handling strategy to use.
 * Must be a value from the `FileSources` enum, which defines different file
 * handling strategies (like saving to Firebase, local storage, etc.).
 * @param {string} params.userId - The user's unique identifier. Used for creating user-specific paths or
 * references in the file handling process.
 * @param {string} params.URL - The URL of the file to be processed.
 * @param {string} params.fileName - The name that will be used to save the file (including extension)
 * @param {string} params.basePath - The base path or directory where the file will be saved or retrieved from.
 * @param {FileContext} params.context - The context of the file (e.g., 'avatar', 'image_generation', etc.)
 * @param {string} [params.tenantId] - Optional tenant identifier for tenant-prefixed storage paths.
 * @param {ServerRequest} [params.req] - Request context used to apply data retention metadata.
 * @returns {Promise<MongoFile>} A promise that resolves to the DB representation (MongoFile)
 *  of the processed file. It throws an error if the file processing fails at any stage.
 */
const processFileURL = async ({
  fileStrategy,
  userId,
  URL,
  fileName,
  basePath,
  context,
  tenantId,
  req,
}) => {
  const retentionExpiryPromise = getRetentionExpiry(req);
  const { saveURL, getFileURL, deleteByPath } = getStrategyFunctions(fileStrategy);
  try {
    const savedFile = await saveURL({ userId, URL, fileName, basePath, tenantId });
    if (!savedFile) {
      throw new Error(`Strategy "${fileStrategy}" did not save "${fileName}"`);
    }

    const {
      bytes = 0,
      type = '',
      dimensions = {},
    } = typeof savedFile === 'string' ? {} : savedFile;
    const fallbackFileName =
      fileStrategy === FileSources.local || fileStrategy === FileSources.firebase
        ? `${userId}/${fileName}`
        : fileName;
    const filepath =
      typeof savedFile === 'string'
        ? savedFile
        : (savedFile.filepath ??
          (await getFileURL({ userId, fileName: fallbackFileName, basePath, tenantId })));
    if (!filepath) {
      await failUnresolvedFile({
        source: fileStrategy,
        remove: deleteByPath,
        userId,
        fileName,
        basePath,
      });
    }
    const storageMetadata = getStorageMetadata({
      filepath,
      source: fileStrategy,
      storageKey: typeof savedFile === 'string' ? undefined : savedFile.storageKey,
      storageRegion: typeof savedFile === 'string' ? undefined : savedFile.storageRegion,
    });

    const file_id = v4();
    const storedCleanup = {
      /* Strategies validate ownership against the request user, which the callers' optional
       * request may not carry. */
      req: req ?? { user: { id: userId, tenantId } },
      logger,
      recordExists: fileRecordExists,
      resolveDeleteFile: () => getStrategyFunctions(fileStrategy).deleteFile,
      stored: {
        file_id,
        filepath,
        user: userId,
        tenantId,
        source: fileStrategy,
        storageKey: typeof savedFile === 'string' ? undefined : savedFile.storageKey,
        storageRegion: typeof savedFile === 'string' ? undefined : savedFile.storageRegion,
      },
    };
    return await withStoredUploadCleanup(
      { ...storedCleanup, trackWrite: true },
      async (beginWrite) => {
        const retentionExpiry = await retentionExpiryPromise;
        beginWrite();
        return db.createFile(
          {
            user: userId,
            file_id,
            bytes,
            filepath,
            ...storageMetadata,
            filename: fileName,
            source: fileStrategy,
            type,
            context,
            ...retentionExpiry,
            tenantId,
            width: dimensions.width,
            height: dimensions.height,
          },
          true,
        );
      },
    );
  } catch (error) {
    logger.error(`Error while processing the image with ${fileStrategy}:`, error);
    throw new Error(`Failed to process the image with ${fileStrategy}. ${error.message}`);
  }
};

/**
 * Applies the current strategy for image uploads.
 * Saves file metadata to the database with an expiry TTL.
 *
 * @param {Object} params - The parameters object.
 * @param {ServerRequest} params.req - The Express request object.
 * @param {Express.Response} [params.res] - The Express response object.
 * @param {ImageMetadata} params.metadata - Additional metadata for the file.
 * @param {boolean} params.returnFile - Return the converted file's metadata without persisting it, for a caller that creates its own record.
 * @param {import('@librechat/api').UploadSseStream | null} [params.sseStream] - Active upload SSE stream, if enabled.
 * @returns {Promise<void>}
 */
const processImageFile = async ({ req, res, metadata, returnFile = false, sseStream }) => {
  const retentionExpiryPromise = getRetentionExpiry(req);
  const { file } = req;
  const appConfig = req.config;
  const source = getFileStrategy(appConfig, { isImage: true });
  const { handleImageUpload } = getStrategyFunctions(source);
  const { file_id, temp_file_id, endpoint } = metadata;
  const fileConfig = mergeFileConfig(appConfig?.fileConfig);
  /* The route resolved the agent's provider before validating, so the same endpoint
   * governs delivery routing here. */
  const configEndpoint = metadata.effectiveEndpoint ?? endpoint;
  const endpointConfig = getEndpointFileConfig({ fileConfig, endpoint: configEndpoint });
  const llmDeliveryPath = resolveUploadLLMDeliveryPath({
    mimeType: file.mimetype,
    endpointConfig,
    fileConfig,
    endpoint: configEndpoint,
    endpointProvider: getCustomEndpointProvider(appConfig?.endpoints?.custom, configEndpoint),
    useResponsesApi: isResponsesApiUpload(metadata.useResponsesApi ?? req.body?.useResponsesApi),
    sttConfigured: isSpeechProviderConfigured(appConfig?.speech?.stt),
  });

  /* A chat image is copied to the sandbox only when a call needs it there (`deferCodeFiles`). */
  const { filepath, bytes, width, height, storageKey, storageRegion } = await handleImageUpload({
    req,
    file,
    file_id,
    endpoint,
  });
  const storageMetadata = getStorageMetadata({ filepath, source, storageKey, storageRegion });
  /* The object is stored before its record exists, so a failure past this point has to remove
   * it, or no retention or erasure pass can ever find it. */
  const storedCleanup = {
    req,
    logger,
    recordExists: fileRecordExists,
    resolveDeleteFile: () => getStrategyFunctions(source).deleteFile,
    stored: { file_id, filepath, source, storageKey, storageRegion },
  };
  const retentionExpiry = await withStoredUploadCleanup(
    { ...storedCleanup, trackWrite: true },
    () => retentionExpiryPromise,
  );

  const fileInfo = {
    user: req.user.id,
    file_id,
    temp_file_id,
    bytes,
    filepath,
    ...storageMetadata,
    filename: file.originalname,
    context: FileContext.message_attachment,
    source,
    type: `image/${appConfig.imageOutputType}`,
    ...retentionExpiry,
    width,
    height,
    tenantId: req.user.tenantId,
    llmDeliveryPath,
    /* The image route persists through here directly, so the choice has to be recorded
     * on this path too. Absent, a later turn substitutes its own endpoint's mode. */
    metadata: {
      destinationChosen:
        endpointConfig?.legacyFileUploadUX === true || metadata.tool_resource != null,
      ...(`image/${appConfig.imageOutputType}` !== file.mimetype
        ? { routingMimeType: file.mimetype }
        : {}),
    },
  };

  /* Callers asking for the file are converting an image for a record of their own, under
   * a different id. Persisting here would leave that row referenced by nothing while the
   * converted object it points at is the one they go on to use. */
  if (returnFile) {
    return fileInfo;
  }

  const result = await withStoredUploadCleanup(storedCleanup, () => db.createFile(fileInfo, true));
  sendUploadSuccess(res, sseStream, 'File uploaded and processed successfully', result);
};

/**
 * Applies the current strategy for image uploads and
 * returns minimal file metadata, without saving to the database.
 *
 * @param {Object} params - The parameters object.
 * @param {ServerRequest} params.req - The Express request object.
 * @param {FileContext} params.context - The context of the file (e.g., 'avatar', 'image_generation', etc.)
 * @param {boolean} [params.resize=true] - Whether to resize and convert the image to target format. Default is `true`.
 * @param {{ buffer: Buffer, width: number, height: number, bytes: number, filename: string, type: string, file_id: string }} [params.metadata] - Required metadata for the file if resize is false.
 * @returns {Promise<{ filepath: string, filename: string, source: string, type: string}>}
 */
const uploadImageBuffer = async ({ req, context, metadata = {}, resize = true }) => {
  const retentionExpiryPromise = getRetentionExpiry(req);
  const appConfig = req.config;
  const source = getFileStrategy(appConfig, { isImage: true });
  const { saveBuffer } = getStrategyFunctions(source);
  let { buffer, width, height, bytes, filename, file_id, type } = metadata;
  if (resize) {
    file_id = v4();
    type = `image/${appConfig.imageOutputType}`;
    ({ buffer, width, height, bytes } = await resizeAndConvert({
      inputBuffer: buffer,
      desiredFormat: appConfig.imageOutputType,
    }));
    filename = `${path.basename(req.file.originalname, path.extname(req.file.originalname))}.${
      appConfig.imageOutputType
    }`;
  }
  const fileName = `${file_id}-${filename}`;
  const filepath = await saveBuffer({
    userId: req.user.id,
    fileName,
    buffer,
    tenantId: req.user.tenantId,
  });
  const storageMetadata = getStorageMetadata({ filepath, source });
  const storedCleanup = {
    req,
    logger,
    recordExists: fileRecordExists,
    resolveDeleteFile: () => getStrategyFunctions(source).deleteFile,
    stored: { file_id, filepath, source, ...storageMetadata },
  };
  return await withStoredUploadCleanup(
    { ...storedCleanup, trackWrite: true },
    async (beginWrite) => {
      const retentionExpiry = await retentionExpiryPromise;
      beginWrite();
      return db.createFile(
        {
          user: req.user.id,
          file_id,
          bytes,
          filepath,
          ...storageMetadata,
          filename,
          context,
          source,
          type,
          width,
          ...retentionExpiry,
          height,
          tenantId: req.user.tenantId,
        },
        true,
      );
    },
  );
};

/** Whether the free built-in parser can open this type without a paid OCR call. */
const isDocumentParserType = (mimetype) =>
  documentParserMimeTypes.some((regex) => regex.test(mimetype));

/**
 * Copies an upload into the code interpreter's file store and returns the `codeEnvRef` metadata
 * that points at it. Chat attachments bucket per user, agent setup files per agent.
 *
 * @param {object} params
 * @param {ServerRequest} params.req
 * @param {Express.Multer.File} params.file
 * @param {string} [params.agent_id]
 * @param {boolean} params.messageAttachment
 * @returns {Promise<object>} `metadata` carrying the structured `codeEnvRef`.
 */
const uploadToCodeEnvironment = async ({ req, file, agent_id, messageAttachment }) => {
  const { handleFileUpload: uploadCodeEnvFile } = getStrategyFunctions(FileSources.execute_code);
  const stream = fs.createReadStream(file.path);
  /** A read stream that fails to open emits `error` with no listener attached, which takes the
   * process down instead of failing this one upload. The uploader surfaces the real failure. */
  stream.once('error', (err) => {
    logger.error(
      `[processAgentFileUpload] Could not read "${file.originalname}" for the code sandbox:`,
      err,
    );
  });
  /* Resource identity for codeapi's sessionKey:
   * - chat attachments (messageAttachment=true): `kind: 'user'`, codeapi
   *   buckets under `<tenant>:user:<authContext.userId>` regardless of `id`.
   * - agent setup files (messageAttachment=false): `kind: 'agent'`, shared
   *   per agent identity. `id` carries the agent id. */
  const codeKind = messageAttachment === true ? 'user' : 'agent';
  const codeId = messageAttachment === true ? req.user.id : agent_id;
  /* Upload under the same sanitized filename LC stores in its DB
   * (`fileInfo.filename` below uses `sanitizeFilename(originalname)`).
   * Codeapi/file_server use this as the on-disk name in the sandbox
   * — `/mnt/data/<filename>` — and `primeFiles`'s `toolContext` text
   * + `_injected_files.name` both reference `file.filename`. Sending
   * the unsanitized `file.originalname` here makes the sandbox path
   * (with spaces / special chars) drift from what LC tells the model
   * is available, causing FileNotFoundError on the first reference. */
  const sandboxFilename = resolveSandboxFilename(
    sanitizeFilename(file.originalname),
    file.mimetype,
  );
  const uploaded = await uploadCodeEnvFile({
    req,
    stream,
    filename: sandboxFilename,
    kind: codeKind,
    id: codeId,
  });
  /* Persist under the structured `codeEnvRef` shape — the only key the
   * post-cutover schema (`metadata.codeEnvRef`) and downstream readers
   * (`primeFiles`, `getCodeFilesByIds`, `categorizeFileForToolResources`,
   * controller filtering) accept. Storing under the legacy
   * `fileIdentifier` key would be silently dropped by mongoose strict
   * mode and the file would lose its sandbox reference on subsequent
   * priming turns. */
  return mergeCodeEnvRef(undefined, {
    kind: codeKind,
    id: codeId,
    storage_session_id: uploaded.storage_session_id,
    file_id: uploaded.file_id,
    executionProfile: 'default',
    provisionedAt: Date.now(),
  });
};

/**
 * Extracts a document's text, free parser first. OCR bills per page, so it runs only when the
 * parser found nothing, or so little text per page that the file reads as a scan. This reverses
 * the historical order, where a configured OCR ran on every matching file.
 *
 * @param {object} params
 * @param {ServerRequest} params.req
 * @param {Express.Multer.File} params.file
 * @param {boolean} params.ocrAvailable - A configured OCR service may be used for this file.
 * @param {number} params.ocrMinCharsPerPage
 * @param {() => void} [params.onRecognize] - Called just before the OCR request goes out.
 * @param {string} [params.fileId] - The file the text is for; keys the page charge so a retry records once.
 * @param {(scan: import('librechat-data-provider').FilePageScan) => void} [params.onClassify] - Gets
 *   the per-page verdicts. A callback because a fully scanned PDF has no text to return them with.
 * @param {import('express').Response} [params.res] - When given, a client disconnect cancels OCR
 *   and rejects, so a cancelled upload neither falls back nor persists.
 * @param {(error: unknown) => { fileLabel: string, errorMetadata: unknown }} [params.logDetails] -
 *   Names the file and error in logs; content-protected uploads log neither the filename nor the
 *   raw error.
 * @returns {Promise<{ text: string, bytes: number, filepath?: string, pages?: number, ocrApplied: boolean } | undefined>}
 */
const readDocumentText = async ({
  req,
  file,
  ocrAvailable,
  ocrMinCharsPerPage,
  onRecognize,
  onClassify,
  fileId,
  res,
  logDetails = (error) => ({ fileLabel: `"${file.originalname}"`, errorMetadata: error }),
}) => {
  let parsed;
  let scan;
  if (isDocumentParserType(file.mimetype)) {
    try {
      const { handleFileUpload } = getStrategyFunctions(FileSources.document_parser);
      parsed = await handleFileUpload({ req, file, loadAuthValues, ocrMinCharsPerPage });
      scan = parsed?.scan;
    } catch (err) {
      scan = err?.scan;
      const { fileLabel, errorMetadata } = logDetails(err);
      logger.warn(
        `[processAgentFileUpload] Document parser found no text in ${fileLabel}:`,
        errorMetadata,
      );
    }
  }
  if (scan) {
    onClassify?.(scan);
  }

  const readsAsScan = shouldEscalateToOcr({
    text: parsed?.text,
    pageCount: parsed?.pages,
    ocrMinCharsPerPage,
  });

  const ocrStrategy = req.config?.ocr?.strategy ?? FileSources.document_parser;
  const wouldRepeatTheParser = ocrStrategy === FileSources.document_parser && parsed != null;

  if (!ocrAvailable || !readsAsScan || wouldRepeatTheParser) {
    return parsed ? { ...parsed, ocrApplied: false } : undefined;
  }

  const pricePerPageUsd =
    req.config?.documentOcr?.pricePerPageUsd ?? DEFAULT_OCR_PRICE_PER_PAGE_USD;
  const meter =
    ocrStrategy !== FileSources.document_parser ? await createServiceMeter(req.user) : null;
  const estimatedCredits = Math.round(
    Math.max(parsed?.pages ?? 1, 1) * pricePerPageUsd * 1_000_000,
  );
  if (meter && !(await meter.canAfford(estimatedCredits))) {
    logger.warn(
      `[processAgentFileUpload] OCR skipped for "${file.originalname}": allowance used up`,
    );
    return parsed ? { ...parsed, ocrApplied: false } : undefined;
  }

  const signal = res ? abortOnClose(res) : undefined;
  signal?.throwIfAborted();
  onRecognize?.();
  try {
    const { handleFileUpload } = getStrategyFunctions(ocrStrategy);
    const recognized = await handleFileUpload({
      req,
      file,
      loadAuthValues,
      loadOCRAuthValues,
      signal,
    });
    signal?.throwIfAborted();
    if (recognized?.text?.trim()) {
      const applied = ocrStrategy !== FileSources.document_parser;
      if (applied && fileId && req.user?.id) {
        await recordOcrCharge({
          user: req.user.id,
          tenantId: req.user.tenantId,
          fileId,
          pages: recognized.pages ?? 0,
          pricePerPageUsd,
          modelKey: `upload/${ocrStrategy}`,
          conversationId: req.body?.conversationId,
        });
        await meter?.charge(
          ocrRequestKey(req.user.id, fileId),
          Math.round((recognized.pages ?? 0) * pricePerPageUsd * 1_000_000),
          'ocr',
        );
      }
      return { ...recognized, ocrApplied: applied };
    }
  } catch (err) {
    signal?.throwIfAborted();
    const { fileLabel, errorMetadata } = logDetails(err);
    logger.error(
      `[processAgentFileUpload] Text recognition failed for ${fileLabel}:`,
      errorMetadata,
    );
  }

  return parsed ? { ...parsed, ocrApplied: false } : undefined;
};

/**
 * Resolves the text for a `context` upload: document extraction, speech-to-text, or a text parse,
 * in the order the file's type and the admin's configuration allow.
 *
 * @returns {Promise<{ text: string, bytes: number, filepath?: string, type?: string, ocrApplied: boolean, pages?: number }>}
 */
const resolveContextExtraction = async ({
  req,
  res,
  file,
  metadata,
  appConfig,
  onRecognize,
  onClassify,
  logDetails,
}) => {
  const fileConfig = mergeFileConfig(appConfig.fileConfig);
  const { file_id } = metadata;

  const isOcrConfigured =
    appConfig?.ocr != null &&
    fileConfig.checkType(file.mimetype, fileConfig.ocr?.supportedMimeTypes || []);

  if (isOcrConfigured && !(await checkCapability(req, AgentCapabilities.ocr))) {
    throw new Error('OCR capability is not enabled for Agents');
  }

  const isDocumentParserEligible = isDocumentParserType(file.mimetype);

  /**
   * When an admin narrows `fileConfig.text.supportedMimeTypes` to a non-permissive allowlist that
   * includes a document type and a RAG API is configured, honor that intent by sending the file to
   * RAG `/text` instead of the built-in document parser. The permissive default catch-all is
   * excluded via `isPermissiveMimeConfig`, so RAG deployments that never customized text handling
   * keep the built-in parser introduced in #11900.
   */
  const shouldUseConfiguredText =
    !!process.env.RAG_API_URL &&
    isDocumentParserEligible &&
    !isPermissiveMimeConfig(fileConfig.text?.supportedMimeTypes) &&
    fileConfig.checkType(file.mimetype, fileConfig.text?.supportedMimeTypes || []);

  const shouldExtractDocument =
    isOcrConfigured || (!shouldUseConfiguredText && isDocumentParserEligible);

  const autoConfig = fileConfig.autoPreparation ?? defaultAutoPreparation;

  if (shouldExtractDocument) {
    const extracted = await readDocumentText({
      req,
      file,
      ocrAvailable: isOcrConfigured,
      ocrMinCharsPerPage: autoConfig.ocrMinCharsPerPage,
      onRecognize,
      onClassify,
      fileId: file_id,
      res,
      logDetails,
    });
    if (extracted) {
      return extracted;
    }
    throw new Error(
      `Unable to extract text from "${file.originalname}". The document may be image-based and requires an OCR service to process.`,
    );
  }

  const shouldUseSTT = fileConfig.checkType(
    file.mimetype,
    fileConfig.stt?.supportedMimeTypes || [],
  );

  if (shouldUseSTT) {
    const sttService = await STTService.getInstance();
    const { text, bytes } = await processAudioFile({ req, file, sttService });
    return { text, bytes, ocrApplied: false, transcript: true };
  }

  const shouldUseText = fileConfig.checkType(
    file.mimetype,
    fileConfig.text?.supportedMimeTypes || [],
  );

  if (!shouldUseText) {
    throw new Error(`File type ${file.mimetype} is not supported for text parsing.`);
  }

  /**
   * A document type the admin routed to configured text extraction: prefer RAG `/text`, but fall
   * back to the built-in document parser (not raw native text) when RAG is unavailable, so a
   * transient outage doesn't degrade a docx/pdf to unreadable bytes. Only the RAG extraction is
   * inside the fallback catch: a downstream persistence failure (size guard, DB, agent-resource
   * mutation) must surface as itself, not trigger a second extraction attempt.
   */
  if (shouldUseConfiguredText) {
    try {
      const configuredText = await parseText({ req, file, file_id, allowNativeFallback: false });
      return {
        text: configuredText.text,
        bytes: configuredText.bytes,
        type: file.mimetype,
        ocrApplied: false,
      };
    } catch (err) {
      logger.warn(
        `[processAgentFileUpload] Configured RAG text extraction unavailable for "${file.originalname}", using built-in document parser:`,
        err,
      );
      const documentText = await readDocumentText({
        req,
        file,
        ocrAvailable: isOcrConfigured,
        ocrMinCharsPerPage: autoConfig.ocrMinCharsPerPage,
        onRecognize,
        res,
        logDetails,
      });
      if (!documentText) {
        throw new Error(
          `Unable to extract text from "${file.originalname}". RAG text extraction was unavailable and the built-in parser produced no result.`,
        );
      }
      return documentText;
    }
  }

  /* Native decoding is meaningful only for types that are already text; anything else needs a
   * real extractor, and its absence surfaces as an error rather than as mojibake. */
  const { text, bytes } = await parseText({
    req,
    file,
    file_id,
    allowNativeFallback: isNativelyReadableText(file.mimetype),
  });
  return { text, bytes, type: file.mimetype, ocrApplied: false };
};

/**
 * Persists extracted text as a file record. Shared by the `context` branch and by automatic
 * preparation, which additionally records how the file was prepared so the attachment chip and
 * the conversation's full-text budget can read it back.
 *
 * @returns {Promise<MongoFile>} The created file record.
 */
const persistExtractedText = async ({
  req,
  file,
  metadata,
  messageAttachment,
  tool_resource,
  agent_id,
  text,
  bytes,
  filepath,
  type = 'text/plain',
  source = FileSources.text,
  embedded,
  fileMetadata,
  storageMetadata,
}) => {
  const { file_id, temp_file_id = null, conversationId } = metadata;
  const textBytes = Buffer.byteLength(text, 'utf8');
  if (textBytes > MAX_STORED_EXTRACTED_TEXT_BYTES) {
    throw new Error(
      `Extracted text from "${file.originalname}" exceeds the ${MAX_STORED_EXTRACTED_TEXT_BYTES / megabyte}MB storage limit (${Math.round(textBytes / megabyte)}MB). Try a shorter document.`,
    );
  }
  const retentionExpiry = await getAgentFileRetentionExpiry({
    req,
    messageAttachment,
    tool_resource,
  });
  const fileInfo = {
    ...removeNullishValues({
      text,
      bytes,
      file_id,
      temp_file_id,
      user: req.user.id,
      type,
      filepath: filepath ?? file.path,
      source,
      embedded,
      metadata: fileMetadata,
      ...storageMetadata,
      /* The sanitized name, matching `createSanitizedUploadWrapper` and the sandbox copy, which
       * `uploadToCodeEnvironment` uploads as `sanitizeFilename(originalname)`. This record's
       * filename is what `primeFiles` tells the model is on disk (`/mnt/data/<filename>`) and
       * what it sends as the injected ref's name, so the raw `originalname` hands the model a
       * path that does not exist and makes the sandbox's echo of that input look like a second
       * file — which codeapi rejects as conflicting destinations. */
      filename: sanitizeFilename(file.originalname),
      conversationId: messageAttachment ? conversationId : undefined,
      model: messageAttachment ? undefined : req.body.model,
      context: messageAttachment ? FileContext.message_attachment : FileContext.agents,
      tenantId: req.user.tenantId,
      llmDeliveryPath: source === FileSources.text ? 'text' : undefined,
    }),
    ...retentionExpiry,
  };

  if (!messageAttachment && tool_resource) {
    await db.addAgentResourceFile({
      file_id,
      agent_id,
      tool_resource,
      updatingUserId: req?.user?.id,
    });
  }

  return db.createFile(fileInfo, true);
};

/**
 * Full-text tokens this conversation has already committed. Later documents switch to retrieval
 * once the shared budget is spent, so a handful of individually small files cannot become a large
 * payload re-sent on every turn.
 *
 * @returns {Promise<number>}
 */
const getConversationTextTokens = async ({ req, conversationId }) => {
  if (!conversationId || conversationId === Constants.NEW_CONVO) {
    return 0;
  }
  try {
    const files = await db.getFiles(
      {
        user: req.user.id,
        conversationId,
        'metadata.preparation.contextTokens': { $gt: 0 },
      },
      null,
      { metadata: 1 },
    );
    return (files ?? []).reduce(
      (total, record) => total + (record.metadata?.preparation?.contextTokens ?? 0),
      0,
    );
  } catch (err) {
    logger.warn('[processAgentFileUpload] Could not read the conversation text budget:', err);
    return 0;
  }
};

/**
 * Sends the file to the vector store. When Synapse has already extracted text, that text is what
 * gets embedded: the RAG API has no OCR of its own, so a scan would otherwise index as nothing.
 * Either way it is embedded under the same `file_id`, so citations and deletion keep working.
 *
 * @returns {Promise<{ embedded: boolean, filename?: string }>}
 */
const embedForSearch = async ({ req, file, file_id, entity_id, text, storageMetadata }) => {
  const { uploadVectors } = require('./VectorDB/crud');
  if (!text) {
    return await uploadVectors({ req, file, file_id, entity_id, storageMetadata });
  }

  const textPath = `${file.path}.extracted.txt`;
  await fs.promises.writeFile(textPath, text, 'utf8');
  try {
    return await uploadVectors({
      req,
      file: {
        ...file,
        path: textPath,
        mimetype: 'text/plain',
        size: Buffer.byteLength(text, 'utf8'),
        originalname: `${path.parse(file.originalname).name}.txt`,
      },
      file_id,
      entity_id,
      storageMetadata,
    });
  } finally {
    await fs.promises.unlink(textPath).catch(() => undefined);
  }
};

/**
 * Registers a sandbox copy as an agent resource. Chat attachments need no registration — the file
 * is categorized from its own `codeEnvRef` on every turn — but a file saved to an agent does.
 */
const registerSandboxResource = async ({
  req,
  agent_id,
  metadata,
  messageAttachment,
  sandboxRef,
}) => {
  if (messageAttachment || !sandboxRef || !agent_id) {
    return;
  }
  await db.addAgentResourceFile({
    file_id: metadata.file_id,
    agent_id,
    tool_resource: EToolResources.execute_code,
    updatingUserId: req?.user?.id,
  });
};

/**
 * Copies the uploaded original out of the multer temp directory into the configured file
 * storage. The temp copy is deleted once the upload request ends, so anything that must read the
 * original later (re-uploading an expired sandbox copy, downloading it) needs this one.
 *
 * @returns {Promise<{ source: string, storageResult: object, storageMetadata: object }>}
 */
const storeOriginal = async ({ req, file, file_id, entity_id }) => {
  const source = getFileStrategy(req.config, { isImage: false });
  const { handleFileUpload } = getStrategyFunctions(source);
  const sanitizedUploadFn = createSanitizedUploadWrapper(handleFileUpload);
  const storageResult = await sanitizedUploadFn({
    req,
    file,
    file_id,
    basePath: 'uploads',
    entity_id,
  });
  const storageMetadata = getStorageMetadata({
    filepath: storageResult.filepath,
    source,
    storageKey: storageResult.storageKey,
    storageRegion: storageResult.storageRegion,
  });
  return { source, storageResult, storageMetadata };
};

/**
 * Stores the original bytes and creates the record for a prepared file that keeps its own format:
 * a searchable document or a spreadsheet in the sandbox. One record can hold several roles at
 * once — a sandbox reference for editing, the vector-store flag for search, and a short preview
 * the model reads in the conversation.
 *
 * @returns {Promise<MongoFile>} The created file record.
 */
const persistPreparedFile = async ({
  req,
  file,
  metadata,
  messageAttachment,
  agent_id,
  entity_id,
  tool_resource,
  previewText,
  searchable,
  searchText,
  sandboxRef,
  preparation,
}) => {
  const { file_id, temp_file_id = null, conversationId } = metadata;
  const { source, storageResult, storageMetadata } = await storeOriginal({
    req,
    file,
    file_id,
    entity_id,
  });

  /* The upload's own name, never the one the vector store reports back. Search embeds the
   * extracted text as `<name>.txt`, and that name used to replace this one — so a searched
   * `paper.docx` was announced to the model as `/mnt/data/paper.txt`, a path that does not exist
   * beside the sandbox copy mounted as `paper.docx`, and the specialist concluded the file had
   * never arrived. */
  const embedded = searchable
    ? (
        await embedForSearch({
          req,
          file,
          file_id,
          entity_id,
          text: searchText,
          storageMetadata,
        })
      )?.embedded
    : undefined;

  if (!messageAttachment && tool_resource) {
    await db.addAgentResourceFile({
      file_id,
      agent_id,
      tool_resource,
      updatingUserId: req?.user?.id,
    });
  }

  const retentionExpiry = await getAgentFileRetentionExpiry({
    req,
    messageAttachment,
    tool_resource,
  });

  const fileInfo = {
    ...removeNullishValues({
      user: req.user.id,
      file_id,
      temp_file_id,
      bytes: storageResult.bytes,
      filepath: storageResult.filepath,
      ...storageMetadata,
      filename: storageResult.filename ?? sanitizeFilename(file.originalname),
      conversationId: messageAttachment ? conversationId : undefined,
      context: messageAttachment ? FileContext.message_attachment : FileContext.agents,
      model: messageAttachment ? undefined : req.body.model,
      metadata: {
        ...sandboxRef,
        ...(embedded && entity_id != null ? { embeddedEntities: [entity_id] } : {}),
        preparation,
      },
      text: previewText,
      type: file.mimetype,
      embedded,
      source,
      tenantId: req.user.tenantId,
    }),
    ...retentionExpiry,
  };

  return db.createFile(fileInfo, true);
};

/**
 * Extracts whatever text the upload can give up, in the order that costs least: speech-to-text
 * for audio, the free document parser (escalating to OCR only for scans) for documents, and a
 * plain text parse for everything else. Returns `undefined` when the file has no readable text,
 * which is a valid outcome — the caller then falls back on a route that does not need any.
 *
 * @returns {Promise<{ text: string, bytes: number, filepath?: string, type?: string, pages?: number, ocrApplied: boolean } | undefined>}
 */
const extractPreparedText = async ({
  req,
  file,
  metadata,
  fileConfig,
  availability,
  autoConfig,
  category,
  sseStream,
  onClassify,
}) => {
  if (category === FileCategory.audio) {
    if (!fileConfig.checkType(file.mimetype, fileConfig.stt?.supportedMimeTypes || [])) {
      return undefined;
    }
    const sttService = await STTService.getInstance();
    const { text, bytes } = await processAudioFile({ req, file, sttService });
    return { text, bytes, ocrApplied: false };
  }

  if (isDocumentParserType(file.mimetype) || availability.ocr) {
    const extracted = await readDocumentText({
      req,
      file,
      ocrAvailable: availability.ocr,
      ocrMinCharsPerPage: autoConfig.ocrMinCharsPerPage,
      onRecognize: () => sseStream?.sendProgress(UploadStage.recognizing),
      onClassify,
      fileId: metadata?.file_id,
    });
    if (extracted?.text?.trim()) {
      return extracted;
    }
  }

  if (isArchiveType(file.mimetype)) {
    return undefined;
  }

  if (!fileConfig.checkType(file.mimetype, fileConfig.text?.supportedMimeTypes || [])) {
    return undefined;
  }

  try {
    /** Plain text and code are read byte for byte: the file tools edit this exact text, and a
     * round trip through the RAG API's extractor can change whitespace such as the final newline. */
    const { text, bytes } = isTextType(file.mimetype)
      ? await parseTextNative(file)
      : await parseText({ req, file, file_id: metadata.file_id });
    return text?.trim() ? { text, bytes, type: file.mimetype, ocrApplied: false } : undefined;
  } catch (err) {
    logger.warn(
      `[processAgentFileUpload] Text extraction found nothing in "${file.originalname}":`,
      err,
    );
    return undefined;
  }
};

/**
 * IDs of the agents a saved agent can hand a conversation to.
 * @param {{ id: string, edges?: Array<{ to?: string | string[] }> }} agent
 * @returns {string[]}
 */
const getHandoffTargetIds = (agent) => {
  const targets = new Set();
  for (const edge of agent.edges ?? []) {
    for (const to of [].concat(edge?.to ?? [])) {
      if (typeof to === 'string' && to !== agent.id) {
        targets.add(to);
      }
    }
  }
  return [...targets];
};

/**
 * The tools this chat's assistant will actually be handed, or `null` when that cannot be
 * determined and preparation should not narrow itself.
 *
 * `checkCapability` answers the deployment-wide question ("is file search enabled for Agents?"),
 * but `ToolService` equips `file_search` and `execute_code` only when they appear in the
 * assistant's own tool list. Preparing a file for a tool the model never receives is worse than
 * not preparing it at all: a long document would be embedded and billed, then be unreadable.
 *
 * An orchestrator receives the request's files and passes them to the specialists it hands off
 * to, so its specialists' tools count as well: a router without `execute_code` must still get a
 * sandbox copy for the Presentation Assistant that edits the deck.
 *
 * @returns {Promise<Set<string> | null>}
 */
const resolveAssistantTools = async ({ req, metadata }) => {
  const { agent_id, spec } = metadata;

  if (agent_id && !isEphemeralAgentId(agent_id)) {
    try {
      const agent = await db.getAgent({ id: stripAgentIdSuffix(agent_id) });
      if (!Array.isArray(agent?.tools)) {
        return null;
      }
      const targetIds = getHandoffTargetIds(agent);
      if (targetIds.length === 0) {
        return new Set(agent.tools);
      }
      const targets = await db.getAgents({ id: { $in: targetIds } });
      return new Set(agent.tools.concat(...targets.map((target) => target.tools ?? [])));
    } catch (err) {
      logger.warn(`[processAgentFileUpload] Could not read tools for agent "${agent_id}":`, err);
      return null;
    }
  }

  /** Ephemeral chats take their tools from the model spec (`loadEphemeralAgent`). */
  const modelSpecs = req.config?.modelSpecs?.list;
  const modelSpec = spec ? modelSpecs?.find((entry) => entry.name === spec) : undefined;
  if (!modelSpec) {
    return null;
  }

  const tools = new Set();
  if (modelSpec.executeCode === true) {
    tools.add(Tools.execute_code);
  }
  if (modelSpec.fileSearch === true) {
    tools.add(Tools.file_search);
  }
  return tools;
};

/**
 * Whether an explicit `execute_code` upload may reach the sandbox. Only an assistant that carries
 * `execute_code` (its agent record, its handoff targets, or its model spec) may send files there.
 * When the assistant cannot be determined, the upload is refused while model specs are enforced,
 * since every legitimate chat then names its spec.
 *
 * @param {{ req: ServerRequest, assistantTools: Set<string> | null }} params
 * @returns {boolean}
 */
const isSandboxUploadAllowed = ({ req, assistantTools }) => {
  if (assistantTools) {
    return assistantTools.has(Tools.execute_code);
  }
  return req.config?.modelSpecs?.enforce !== true;
};

/**
 * Copies an image saved to an assistant's own files into the code sandbox when the assistant has
 * one. A chat image is not copied here: the model sees it, and it reaches the sandbox only when a
 * call needs it there (`deferCodeFiles`). Only assistants whose tools include `execute_code` get
 * the copy, and a failed copy never fails the upload.
 *
 * @param {object} params
 * @param {ServerRequest} params.req
 * @param {Express.Multer.File} params.file
 * @param {FileMetadata} params.metadata
 * @returns {Promise<object | undefined>} `metadata` carrying the `codeEnvRef`, or undefined.
 */
const getImageSandboxMetadata = async ({ req, file, metadata }) => {
  try {
    const [codeExecution, roleGrants, assistantTools] = await Promise.all([
      checkCapability(req, AgentCapabilities.execute_code),
      resolveToolRoleGrants({ req, getRoleByName: db.getRoleByName, context: 'fileUpload' }),
      resolveAssistantTools({ req, metadata }),
    ]);
    if (
      !codeExecution ||
      roleGrants?.runCode !== true ||
      !assistantTools?.has(Tools.execute_code)
    ) {
      return undefined;
    }
    return await uploadToCodeEnvironment({
      req,
      file,
      agent_id: metadata.agent_id,
      messageAttachment: isMessageFileUpload(metadata.message_file),
    });
  } catch (err) {
    logger.warn(
      `[getImageSandboxMetadata] Could not copy "${file.originalname}" to the sandbox:`,
      err,
    );
    return undefined;
  }
};

/**
 * Handles an upload the user attached without choosing a destination. Extraction and delivery are
 * decided here rather than in the composer: the browser knows a file's bytes but not how much text
 * it holds, whether a PDF is a scan, or how much of the conversation's budget is already spent.
 *
 * @param {Object} params - The parameters object.
 * @param {ServerRequest} params.req - The Express request object.
 * @param {Express.Response} params.res - The Express response object.
 * @param {FileMetadata} params.metadata - Additional metadata for the file.
 * @param {import('@librechat/api').UploadSseStream | null} [params.sseStream] - Active upload SSE stream, if enabled.
 * @returns {Promise<void>}
 */
const prepareUploadAutomatically = async ({ req, res, metadata, sseStream }) => {
  const { file } = req;
  const appConfig = req.config;
  const { agent_id } = metadata;
  const messageAttachment = isMessageFileUpload(metadata.message_file);
  const category = categorizeFile(file.mimetype);

  /** Images have nothing to extract and nothing to search: the model simply looks at them. */
  const deliverToProvider = () =>
    processAgentFileUpload({
      req,
      res,
      sseStream,
      metadata: { ...metadata, tool_resource: undefined },
    });

  if (category === FileCategory.image) {
    return await deliverToProvider();
  }

  const fileConfig = mergeFileConfig(appConfig.fileConfig);
  const autoConfig = fileConfig.autoPreparation ?? defaultAutoPreparation;
  const isOcrConfigured =
    appConfig?.ocr != null &&
    fileConfig.checkType(file.mimetype, fileConfig.ocr?.supportedMimeTypes || []);

  const [fullText, fileSearch, codeExecution, ocr, roleGrants, assistantTools] = await Promise.all([
    checkCapability(req, AgentCapabilities.context),
    checkCapability(req, AgentCapabilities.file_search),
    checkCapability(req, AgentCapabilities.execute_code),
    isOcrConfigured ? checkCapability(req, AgentCapabilities.ocr) : Promise.resolve(false),
    resolveToolRoleGrants({ req, getRoleByName: db.getRoleByName, context: 'fileUpload' }),
    resolveAssistantTools({ req, metadata }),
  ]);

  /** Reading text in full needs no tool, so only the tool-backed routes are narrowed. */
  const equipped = (tool) => assistantTools == null || assistantTools.has(tool);

  const availability = {
    fullText,
    search:
      fileSearch &&
      roleGrants?.fileSearch === true &&
      !!process.env.RAG_API_URL &&
      equipped(Tools.file_search),
    sandbox: codeExecution && roleGrants?.runCode === true && equipped(Tools.execute_code),
    ocr: isOcrConfigured && ocr,
  };

  sseStream?.sendProgress(UploadStage.reading);
  let scan;
  const extracted = await extractPreparedText({
    req,
    file,
    metadata,
    fileConfig,
    availability,
    autoConfig,
    category,
    sseStream,
    onClassify: (verdicts) => {
      scan = verdicts;
    },
  });

  const [textTokens, conversationUsedTokens] = await Promise.all([
    extracted?.text ? countTokens(extracted.text) : 0,
    getConversationTextTokens({ req, conversationId: metadata.conversationId }),
  ]);

  const plan = planPreparation({
    mimetype: file.mimetype,
    textTokens,
    conversationUsedTokens,
    availability,
    config: autoConfig,
    ocrApplied: extracted?.ocrApplied === true,
  });

  /* Why a file went where it did. Without this, a document that quietly lands on the wrong
   * route looks identical to one that was routed correctly — the only visible difference is
   * a worse answer several turns later. */
  logger.debug('[processAgentFileUpload] prepared upload', {
    filename: file.originalname,
    mimetype: file.mimetype,
    textTokens,
    conversationUsedTokens,
    availability,
    assistantTools: assistantTools == null ? 'not narrowed' : Array.from(assistantTools),
    spec: metadata.spec ?? null,
    agent_id: agent_id ?? null,
    delivery: plan.delivery,
  });

  if (plan.delivery === DeliveryMethod.provider) {
    return await deliverToProvider();
  }

  const entity_id = messageAttachment === true ? undefined : agent_id;
  const needsSandboxCopy = plan.sandboxCopy || plan.delivery === DeliveryMethod.sandbox;
  const sandboxRef = needsSandboxCopy
    ? await uploadToCodeEnvironment({ req, file, agent_id, messageAttachment })
    : undefined;

  const preparation = {
    delivery: plan.delivery,
    label: plan.label,
    ocrApplied: plan.ocrApplied,
    pageCount: extracted?.pages ?? scan?.pages,
    scan,
  };

  if (plan.delivery === DeliveryMethod.full_text) {
    /** The sandbox copy expires; re-creating it needs the original, not the deleted temp file. */
    const original = sandboxRef
      ? await storeOriginal({ req, file, file_id: metadata.file_id, entity_id })
      : undefined;
    const result = await persistExtractedText({
      req,
      file,
      metadata,
      messageAttachment,
      tool_resource: EToolResources.context,
      agent_id,
      text: extracted.text,
      bytes: extracted.bytes,
      filepath: original?.storageResult.filepath ?? extracted.filepath,
      storageMetadata: original?.storageMetadata,
      type: extracted.type,
      fileMetadata: {
        ...sandboxRef,
        storageSource: original?.source,
        preparation: { ...preparation, contextText: true, contextTokens: textTokens },
      },
    });
    await registerSandboxResource({ req, agent_id, metadata, messageAttachment, sandboxRef });
    sseStream?.sendProgress(UploadStage.ready);
    return sendUploadSuccess(
      res,
      sseStream,
      'Agent file uploaded and processed successfully',
      result,
    );
  }

  const searchable = plan.delivery === DeliveryMethod.search;
  if (searchable) {
    sseStream?.sendProgress(UploadStage.indexing);
  }

  /** A data file the model works on with code still gets a short preview, so it can see the
   * column names and shape before writing a single line. */
  const previewText =
    plan.delivery === DeliveryMethod.sandbox && availability.fullText && extracted?.text
      ? (
          await processTextWithTokenLimit({
            text: extracted.text,
            tokenLimit: autoConfig.previewTokens,
            tokenCountFn: countTokens,
          })
        ).text
      : undefined;

  const result = await persistPreparedFile({
    req,
    file,
    metadata,
    messageAttachment,
    agent_id,
    entity_id,
    tool_resource: plan.toolResource,
    previewText,
    searchable,
    searchText: extracted?.text,
    sandboxRef,
    preparation: {
      ...preparation,
      contextText: previewText != null,
      contextTokens: previewText != null ? Math.min(textTokens, autoConfig.previewTokens) : 0,
    },
  });

  if (plan.delivery === DeliveryMethod.search) {
    await registerSandboxResource({ req, agent_id, metadata, messageAttachment, sandboxRef });
  }

  sseStream?.sendProgress(UploadStage.ready);
  return sendUploadSuccess(
    res,
    sseStream,
    'Agent file uploaded and processed successfully',
    result,
  );
};

/** Reader-facing names for the destinations an upload can be rejected against. */
const TOOL_RESOURCE_LABELS = {
  [EToolResources.execute_code]: 'the code interpreter',
  [EToolResources.file_search]: 'file search',
  [EToolResources.context]: 'text context',
  [EToolResources.image_edit]: 'image editing',
  [EToolResources.ocr]: 'OCR',
};

/** Capability gate for each tool that can consume a file kept off the model path. */
const CONSUMER_CAPABILITIES = [
  [EToolResources.execute_code, AgentCapabilities.execute_code],
  [EToolResources.file_search, AgentCapabilities.file_search],
];

/**
 * Narrows an agent's tools to those this deployment will actually honor. Filing a file
 * under a disabled capability fails the upload on a rule the agent's tool order picked.
 */
const filterEnabledConsumers = async (req, agentTools, roleGrants) => {
  if (!agentTools?.length) {
    return agentTools;
  }
  const candidates = CONSUMER_CAPABILITIES.filter(([resource]) => agentTools.includes(resource));
  if (candidates.length === 0) {
    return agentTools;
  }
  const enabled = await Promise.all(
    candidates.map(([, capability]) => checkCapability(req, capability)),
  );
  const disabled = new Set(
    candidates
      .filter(([resource], index) => {
        if (!enabled[index]) {
          return true;
        }
        if (resource === EToolResources.execute_code) {
          return roleGrants?.runCode === false;
        }
        return resource === EToolResources.file_search && roleGrants?.fileSearch === false;
      })
      .map(([resource]) => resource),
  );
  return disabled.size > 0 ? agentTools.filter((tool) => !disabled.has(tool)) : agentTools;
};

const processAgentFileUpload = async ({ req, res, metadata, sseStream }) => {
  if (metadata.tool_resource === AUTO_TOOL_RESOURCE) {
    return await prepareUploadAutomatically({ req, res, metadata, sseStream });
  }

  const { file } = req;
  const appConfig = req.config;
  const { agent_id, tool_resource, file_id, temp_file_id = null } = metadata;

  let messageAttachment = isMessageFileUpload(metadata.message_file);

  let effectiveToolResource;

  const fileConfig = mergeFileConfig(appConfig?.fileConfig);
  const endpoint = metadata.effectiveEndpoint ?? req.body?.endpoint;
  const endpointConfig = getEndpointFileConfig({ fileConfig, endpoint });

  /* Recorded on the file below, both ways: the endpoint setting can differ on a later
   * turn, but the user's decision about this file does not change with it. An absent
   * marker means a record written before this was tracked, not an inferred destination.
   *
   * A destination is the user's whenever they named one, which the chooser always does
   * and a request naming a tool resource does too. Recording the endpoint mode instead
   * would treat an explicitly sandbox-only upload in unified mode as inferred. */
  const legacyUploadUX = endpointConfig?.legacyFileUploadUX === true;
  const uploadChoiceMetadata = { destinationChosen: legacyUploadUX || tool_resource != null };

  if (agent_id && !tool_resource && !messageAttachment) {
    if (legacyUploadUX) {
      throw new Error('No tool resource provided for agent file upload');
    }
  }

  const llmDeliveryPath = resolveUploadLLMDeliveryPath({
    toolResource: tool_resource,
    mimeType: file.mimetype,
    endpointConfig,
    fileConfig,
    endpoint,
    endpointProvider: getCustomEndpointProvider(appConfig?.endpoints?.custom, endpoint),
    useResponsesApi: isResponsesApiUpload(metadata.useResponsesApi ?? req.body?.useResponsesApi),
    sttConfigured: isSpeechProviderConfigured(appConfig?.speech?.stt),
  });

  /* Destination and acceptability are one decision, made by shared policy rather than
   * rebuilt here. `agentTools` is undefined when no agent record backs the upload. */
  /* Only a permanent agent upload can land on a context resource, so the capability is
   * looked up only there and the common attachment path pays nothing for it. */
  const contextEnabled =
    messageAttachment || agent_id == null
      ? undefined
      : await checkCapability(req, AgentCapabilities.context);
  const hasRoleGatedConsumer =
    tool_resource === EToolResources.execute_code ||
    tool_resource === EToolResources.file_search ||
    metadata.agentTools?.some(
      (tool) => tool === EToolResources.execute_code || tool === EToolResources.file_search,
    );
  const toolRoleGrants = hasRoleGatedConsumer
    ? await resolveToolRoleGrants({
        req,
        getRoleByName: db.getRoleByName,
        context: 'fileUpload',
      })
    : undefined;
  const destination = resolveUploadDestination({
    toolResource: tool_resource,
    deliveryPath: llmDeliveryPath,
    mimeType: file.mimetype,
    agentTools: await filterEnabledConsumers(req, metadata.agentTools, toolRoleGrants),
    hasAgent: agent_id != null,
    isMessageAttachment: messageAttachment,
    /* A message attachment can acquire a file-tool consumer later in the same draft or
     * on a later turn. This deliberately includes saved agents whose persisted tools are
     * empty: skills and per-turn tool selection are not represented by agent.tools.
     * Audio has no deferred file-tool contract and still requires STT. Permanent agent
     * uploads must be filed under a durable resource before returning. */
    allowUnknownMessageConsumer: messageAttachment && !file.mimetype.startsWith('audio/'),
    contextEnabled,
  });

  if (destination.rejection === 'no-consumer') {
    throw new Error(
      `Files of type ${file.mimetype} are not sent to the model here, and this conversation has no agent whose tools could read them. Attach it to an agent with the code interpreter or file search enabled, or upload a supported file type.`,
    );
  }
  if (destination.rejection === 'context-disabled') {
    throw new Error(
      `Files of type ${file.mimetype} are saved to an agent as extracted text, and the context capability is disabled. Enable it for Agents, or attach the file to a message instead.`,
    );
  }
  if (destination.rejection === 'no-agent-resource') {
    throw new Error(
      `Files of type ${file.mimetype} cannot be saved to an agent on their own. Attach the file to a message, or enable the code interpreter or file search so the agent has somewhere to keep it.`,
    );
  }
  effectiveToolResource = destination.toolResource;

  if (effectiveToolResource && !canToolResourceConsume(effectiveToolResource, file.mimetype)) {
    throw new Error(
      `Files of type ${file.mimetype} cannot be read by ${TOOL_RESOURCE_LABELS[effectiveToolResource] ?? effectiveToolResource}.`,
    );
  }

  if (!messageAttachment && !agent_id) {
    throw new Error('No agent ID provided for agent file upload');
  }

  const retentionExpiryPromise = getAgentFileRetentionExpiry({
    req,
    messageAttachment,
    tool_resource: effectiveToolResource,
  });
  const agentFileLink =
    !messageAttachment && effectiveToolResource
      ? {
          file_id,
          agent_id,
          tool_resource: effectiveToolResource,
          updatingUserId: req?.user?.id,
          authorizedAgentObjectId: metadata.authorizedAgentObjectId,
        }
      : undefined;

  const convertImageUpload = shouldConvertAgentUploadImage(file.mimetype, tool_resource);
  let fileInfoMetadata;
  const entity_id = messageAttachment === true ? undefined : agent_id;
  const basePath = resolveAgentUploadBasePath(
    mime.getType(file.originalname),
    file.mimetype,
    tool_resource,
  );
  let shouldUploadToCodeEnv = effectiveToolResource === EToolResources.execute_code;
  if (effectiveToolResource === EToolResources.execute_code) {
    const isCodeEnabled =
      (await checkCapability(req, AgentCapabilities.execute_code)) &&
      toolRoleGrants?.runCode === true;
    if (!isCodeEnabled) {
      throw new Error('Code execution is not enabled for Agents');
    }
    if (tool_resource === EToolResources.execute_code) {
      const assistantTools = await resolveAssistantTools({ req, metadata });
      if (!isSandboxUploadAllowed({ req, assistantTools })) {
        throw new Error('This assistant cannot use the code sandbox');
      }
    }
    /* Only an explicit choice uploads here. A promoted destination has no user decision
     * behind it and the agent's code deployment is resolved per turn, so uploading now
     * would name the default route and be uploaded again at execution, or fail outright
     * where only a stateful deployment exists. Deferred provisioning does it with the
     * route the turn actually runs on. */
    if (tool_resource == null) {
      shouldUploadToCodeEnv = false;
    }
  }

  if (effectiveToolResource === EToolResources.file_search) {
    const isFileSearchEnabled =
      (await checkCapability(req, AgentCapabilities.file_search)) &&
      toolRoleGrants?.fileSearch === true;
    if (!isFileSearchEnabled) {
      throw new Error('File search is not enabled for Agents');
    }
    // Note: File search processing continues to dual storage logic below
  } else if (effectiveToolResource === EToolResources.context) {
    const { file_id, temp_file_id = null } = metadata;
    const getExtractionLogDetails = (error) =>
      getFileExtractionLogDetails({
        filters: appConfig?.filters,
        filename: file.originalname,
        fileId: file_id,
        error,
      });
    const { fileLabel: extractionFileLabel } = getExtractionLogDetails(undefined);

    /**
     * @param {object} params
     * @param {string} params.text
     * @param {boolean} params.isTranscript
     * @return {Promise<void>}
     */
    const createTextFile = async ({ text, isTranscript = false, preparation }) => {
      if (!isTranscript) {
        assertExtractedTextInspectable({
          filters: appConfig?.filters,
          text,
        });
      }
      const textBytes = Buffer.byteLength(text, 'utf8');
      if (textBytes > MAX_STORED_EXTRACTED_TEXT_BYTES) {
        throw new Error(
          `Extracted text from "${file.originalname}" exceeds the ${MAX_STORED_EXTRACTED_TEXT_BYTES / megabyte}MB storage limit (${Math.round(textBytes / megabyte)}MB). Try a shorter document.`,
        );
      }
      if (
        hasActiveFileFieldPolicy(appConfig?.filters, [
          isTranscript ? 'transcript' : 'extracted_text',
        ])
      ) {
        const content = isTranscript ? { transcript: text } : { extractedText: text };
        const finding = inspectContent(extractFileContent(content), {
          filters: appConfig.filters,
        });
        if (finding != null) {
          const blockResponse = contentFilterBlockResponse(finding);
          if (sseStream) {
            sseStream.sendError({
              ...blockResponse,
              code: 400,
              temp_file_id,
              tool_resource,
              display_to_user: true,
            });
          } else {
            res.status(400).json(blockResponse);
          }
          return;
        }
      }
      const isImageFile = file.mimetype.startsWith('image');
      const source = getFileStrategy(appConfig, { isImage: isImageFile });
      const { handleFileUpload } = getStrategyFunctions(source);
      const sanitizedUploadFn = createSanitizedUploadWrapper(handleFileUpload);
      const storageResult = await sanitizedUploadFn({
        req,
        file,
        file_id,
        basePath,
        entity_id,
      });
      const { bytes, filename, filepath, embedded, height, width } = storageResult;
      const storedCleanup = {
        req,
        logger,
        recordExists: fileRecordExists,
        resolveDeleteFile: () => getStrategyFunctions(source).deleteFile,
        stored: {
          file_id,
          filepath,
          source,
          embedded,
          ...getStorageMetadata({
            filepath,
            source,
            storageKey: storageResult.storageKey,
            storageRegion: storageResult.storageRegion,
          }),
        },
      };

      const retentionExpiry = await withStoredUploadCleanup(
        { ...storedCleanup, trackWrite: true },
        () => retentionExpiryPromise,
      );
      const fileInfo = {
        ...removeNullishValues({
          text,
          bytes,
          file_id,
          temp_file_id,
          user: req.user.id,
          type: file.mimetype,
          filepath,
          source,
          filename: filename ?? sanitizeFilename(file.originalname),
          model: messageAttachment ? undefined : req.body.model,
          context: messageAttachment ? FileContext.message_attachment : FileContext.agents,
          tenantId: req.user.tenantId,
          embedded,
          height,
          width,
          llmDeliveryPath: 'text',
        }),
        metadata: preparation ? { ...uploadChoiceMetadata, preparation } : uploadChoiceMetadata,
        ...retentionExpiry,
      };

      const result = await recordAgentUpload({
        cleanup: storedCleanup,
        link: agentFileLink,
        addLink: db.addAgentResourceFile,
        removeLinks: db.removeAgentResourceFiles,
        createRecord: () => db.createFile(fileInfo, true),
      });
      sendUploadSuccess(res, sseStream, 'Agent file uploaded and processed successfully', result);
    };

    /* Free parser first; OCR, which bills per page, only when the parser finds a scan. */
    let scan;
    const extracted = await extractInspectableFileText({
      filters: appConfig?.filters,
      extract: () =>
        resolveContextExtraction({
          req,
          res,
          file,
          metadata,
          appConfig,
          logDetails: getExtractionLogDetails,
          onRecognize: () => sseStream?.sendProgress(UploadStage.recognizing),
          onClassify: (verdicts) => {
            scan = verdicts;
          },
        }),
    });
    if (!extracted?.text) {
      throw new Error(`Unable to extract text from ${extractionFileLabel}.`);
    }
    return await createTextFile({
      text: extracted.text,
      isTranscript: extracted.transcript === true,
      preparation: {
        delivery: DeliveryMethod.full_text,
        ocrApplied: extracted.ocrApplied === true,
        pageCount: extracted.pages,
        scan,
      },
    });
  }

  /* Extracted before storage, which may move the temporary upload the extractors read. */
  const fallbackText = await resolveUploadFallbackText({
    req,
    file,
    fileId: file_id,
    deliveryPath: llmDeliveryPath,
    destinationChosen: uploadChoiceMetadata.destinationChosen,
    isMessageAttachment: messageAttachment,
    endpointConfig,
    filters: appConfig?.filters,
  });

  const isImageFile = file.mimetype.startsWith('image');
  /* An image saved to an assistant's own files reaches its sandbox now; a chat image waits
   * until a call needs it (`deferCodeFiles`). Read from the temporary upload, before storage. */
  if (isImageFile && !messageAttachment && !shouldUploadToCodeEnv) {
    fileInfoMetadata = await getImageSandboxMetadata({ req, file, metadata });
  }

  // Dual storage pattern for RAG files: Storage + Vector DB
  let storageResult, embeddingResult;
  let storedType = file.mimetype;
  const source = getFileStrategy(appConfig, { isImage: isImageFile });

  if (
    effectiveToolResource === EToolResources.file_search &&
    tool_resource === EToolResources.file_search
  ) {
    // FIRST: Upload to Storage for permanent backup (S3/local/etc.)
    const { handleFileUpload } = getStrategyFunctions(source);
    const sanitizedUploadFn = createSanitizedUploadWrapper(handleFileUpload);
    storageResult = await sanitizedUploadFn({
      req,
      file,
      file_id,
      basePath,
      entity_id,
    });

    // SECOND: Upload to Vector DB
    const { uploadVectors } = require('./VectorDB/crud');

    /* Vectors live under the entity that embedded them, and priming asks which namespaces
     * hold them rather than reading the root flag. Omitting it here re-embeds the file on
     * the first search, and aborts that search if RAG is briefly unavailable. */
    fileInfoMetadata = entity_id != null ? { embeddedEntities: [entity_id] } : {};

    embeddingResult = await withStoredUploadCleanup(
      {
        req,
        logger,
        trackWrite: true,
        recordExists: fileRecordExists,
        resolveDeleteFile: () => resolveUploadDeleteFile(source),
        stored: {
          file_id,
          source,
          /* The embed request may commit before its response is lost; deleting is idempotent. */
          embedded: true,
          metadata: fileInfoMetadata,
          filepath: storageResult.filepath,
          ...getStorageMetadata({
            filepath: storageResult.filepath,
            source,
            storageKey: storageResult.storageKey,
            storageRegion: storageResult.storageRegion,
          }),
        },
      },
      () =>
        uploadVectors({
          req,
          file,
          file_id,
          entity_id,
        }),
    );
  } else if (convertImageUpload) {
    /* The conversion is this file's storage step. Uploading the original first left a
     * second object nothing references, and the record's size and dimensions describing
     * bytes that were replaced. Only the storage fields are kept: the record below is
     * built here, and its filename goes through the sanitizer. */
    const converted = await processImageFile({
      req,
      file,
      metadata: { file_id },
      returnFile: true,
    });
    storedType = converted.type ?? storedType;
    storageResult = {
      bytes: converted.bytes,
      filepath: converted.filepath,
      storageKey: converted.storageKey,
      storageRegion: converted.storageRegion,
      height: converted.height,
      width: converted.width,
    };
  } else {
    // Standard single storage for non-RAG files
    const { handleFileUpload } = getStrategyFunctions(source);
    const sanitizedUploadFn = createSanitizedUploadWrapper(handleFileUpload);
    storageResult = await sanitizedUploadFn({
      req,
      file,
      file_id,
      basePath,
      entity_id,
    });
  }

  if (shouldUploadToCodeEnv) {
    const { handleFileUpload: uploadCodeEnvFile } = getStrategyFunctions(FileSources.execute_code);
    const { getDownloadStream } = getStrategyFunctions(source);
    if (!getDownloadStream && source !== FileSources.local) {
      throw new Error(`No download stream available for ${source} storage`);
    }
    /* Upload from the persisted representation. Images have already been converted here,
     * so both the bytes and extension advertised to the sandbox describe the same file. */
    const downloadPath = storageResult.storageKey ?? storageResult.filepath;
    const codeKind = messageAttachment === true ? 'user' : 'agent';
    const codeId = messageAttachment === true ? req.user.id : agent_id;
    const sandboxFilename = resolveSandboxFilename(sanitizeFilename(file.originalname), storedType);
    const uploadOptions = getCodeApiUploadOptions(req, 'default');
    let uploaded;
    try {
      uploaded = await withCodeApiUploadRecovery({
        registry: req.app?.locals?.codeApiUploadRegistry,
        scope: uploadOptions.scope,
        concurrency: uploadOptions.concurrency,
        label: `uploading "${sandboxFilename}" to the code environment`,
        budget: createCodeApiRateLimitBudget(uploadOptions.retryWaitMs),
        onWait: (waitMs) =>
          logger.warn(
            `[processAgentFileUpload] Rate-limited Code API upload; retrying in ${waitMs}ms`,
          ),
        openSource: () =>
          getDownloadStream
            ? getDownloadStream(req, downloadPath)
            : Promise.resolve(fs.createReadStream(file.path)),
        upload: (stream) =>
          uploadCodeEnvFile({
            req,
            stream,
            filename: sandboxFilename,
            kind: codeKind,
            id: codeId,
          }),
      });
    } catch (error) {
      const { deleteFile } = getStrategyFunctions(source);
      if (deleteFile) {
        try {
          await deleteFile(req, {
            file_id,
            filepath: storageResult.filepath,
            storageKey: storageResult.storageKey,
            storageRegion: storageResult.storageRegion,
            source,
          });
        } catch (cleanupError) {
          logger.error('[processAgentFileUpload] Failed to clean up stored file', cleanupError);
        }
      }
      throw error;
    }
    fileInfoMetadata = mergeCodeEnvRef(undefined, {
      kind: codeKind,
      id: codeId,
      storage_session_id: uploaded.storage_session_id,
      file_id: uploaded.file_id,
      executionProfile: 'default',
      provisionedAt: Date.now(),
    });
  }

  let {
    bytes,
    filename,
    filepath: _filepath,
    storageKey: _storageKey,
    storageRegion: _storageRegion,
    height,
    width,
  } = storageResult;
  // For RAG files, use embedding result; for others, use storage result
  let embedded = storageResult.embedded;
  if (
    effectiveToolResource === EToolResources.file_search &&
    tool_resource === EToolResources.file_search
  ) {
    embedded = embeddingResult?.embedded;
    filename = embeddingResult?.filename || filename;
  }

  let filepath = _filepath;
  let storageMetadata = getStorageMetadata({
    filepath,
    source,
    storageKey: _storageKey,
    storageRegion: _storageRegion,
  });

  const storedCleanup = {
    req,
    logger,
    recordExists: fileRecordExists,
    resolveDeleteFile: () => resolveUploadDeleteFile(source),
    stored: { file_id, filepath, source, embedded, metadata: fileInfoMetadata, ...storageMetadata },
  };
  const retentionExpiry = await withStoredUploadCleanup(
    { ...storedCleanup, trackWrite: true },
    () => retentionExpiryPromise,
  );
  const fileInfo = {
    ...removeNullishValues({
      user: req.user.id,
      file_id,
      temp_file_id,
      bytes,
      filepath,
      ...storageMetadata,
      filename: filename ?? sanitizeFilename(file.originalname),
      context: messageAttachment ? FileContext.message_attachment : FileContext.agents,
      model: messageAttachment ? undefined : req.body.model,
      metadata: {
        ...(fileInfoMetadata ?? {}),
        ...uploadChoiceMetadata,
        /* The route was resolved against the upload's own type, and delivery re-resolves
         * it later. Conversion changes `type`, so without this the second answer is drawn
         * from a format the administrator never configured a route for. */
        ...(storedType !== file.mimetype ? { routingMimeType: file.mimetype } : {}),
      },
      type: storedType,
      embedded,
      source,
      height,
      width,
      tenantId: req.user.tenantId,
      llmDeliveryPath,
      text: fallbackText,
    }),
    ...retentionExpiry,
  };

  const result = await recordAgentUpload({
    cleanup: storedCleanup,
    link: agentFileLink,
    addLink: db.addAgentResourceFile,
    removeLinks: db.removeAgentResourceFiles,
    createRecord: () => db.createFile(fileInfo, true),
  });

  sendUploadSuccess(res, sseStream, 'Agent file uploaded and processed successfully', result);
};

/**
 * Converts a base64 string to a buffer.
 * @param {string} base64String
 * @returns {Buffer<ArrayBufferLike>}
 */
function base64ToBuffer(base64String) {
  try {
    const typeMatch = base64String.match(/^data:([A-Za-z-+/]+);base64,/);
    const type = typeMatch ? typeMatch[1] : '';

    const base64Data = base64String.replace(/^data:([A-Za-z-+/]+);base64,/, '');

    if (!base64Data) {
      throw new Error('Invalid base64 string');
    }

    return {
      buffer: Buffer.from(base64Data, 'base64'),
      type,
    };
  } catch (error) {
    throw new Error(`Failed to convert base64 to buffer: ${error.message}`);
  }
}

async function saveBase64Image(
  url,
  { req, file_id: _file_id, filename: _filename, endpoint, context, resolution },
) {
  const retentionExpiryPromise = getRetentionExpiry(req);
  const appConfig = req.config;
  const effectiveResolution = resolution ?? appConfig.fileConfig?.imageGeneration ?? 'high';
  const file_id = _file_id ?? v4();
  const { buffer: inputBuffer, type: declaredType } = base64ToBuffer(url);

  const image = await resizeImageBuffer(inputBuffer, effectiveResolution, endpoint);
  /** Sharp re-encodes what it resizes, so the bytes being saved are not necessarily in the
   * format the data URL declared — an SVG arrives here and is rasterized to PNG. The record has
   * to describe the bytes, because `file.type` is handed to providers verbatim as `media_type`
   * (Anthropic), `inlineData.mimeType` (Google), and the `data:` prefix (OpenAI). */
  const type = image.type ?? declaredType;
  const { filename, key } = generatedImageNames(file_id, _filename, mime.getExtension(type));
  const source = getFileStrategy(appConfig, { isImage: true });
  const { saveBuffer } = getStrategyFunctions(source);
  const filepath = await saveBuffer({
    userId: req.user.id,
    fileName: key,
    buffer: image.buffer,
    tenantId: req.user.tenantId,
  });
  const storageMetadata = getStorageMetadata({ filepath, source });
  const storedCleanup = {
    req,
    logger,
    recordExists: fileRecordExists,
    resolveDeleteFile: () => getStrategyFunctions(source).deleteFile,
    stored: { file_id, filepath, source, ...storageMetadata },
  };
  return await withStoredUploadCleanup(
    { ...storedCleanup, trackWrite: true },
    async (beginWrite) => {
      const retentionExpiry = await retentionExpiryPromise;
      beginWrite();
      return db.createFile(
        {
          type,
          source,
          context,
          file_id,
          filepath,
          ...storageMetadata,
          filename: key,
          originalName: filename,
          user: req.user.id,
          bytes: image.bytes,
          width: image.width,
          ...retentionExpiry,
          height: image.height,
          tenantId: req.user.tenantId,
        },
        true,
      );
    },
  );
}

/**
 * Filters a file based on its size and the endpoint origin.
 *
 * @param {Object} params - The parameters for the function.
 * @param {ServerRequest} params.req - The request object from Express.
 * @param {string} [params.req.endpoint]
 * @param {string} [params.req.file_id]
 * @param {number} [params.req.width]
 * @param {number} [params.req.height]
 * @param {number} [params.req.version]
 * @param {boolean} [params.image] - Whether the file expected is an image.
 * @param {boolean} [params.isAvatar] - Whether the file expected is a user or entity avatar.
 * @returns {void}
 *
 * @throws {Error} If a file exception is caught (invalid file size or type, lack of metadata).
 */
/**
 * @param {object} params
 * @param {ServerRequest} params.req
 * @param {boolean} [params.image]
 * @param {boolean} [params.isAvatar]
 * @param {string} [params.endpoint] Effective endpoint for this upload. Agent uploads
 *   arrive as `agents` but route by the agent's own provider, so validation has to be
 *   told which configuration governs, or it admits files the provider rejects and
 *   rejects files the provider allows.
 */
function filterFile({ req, image, isAvatar, endpoint: endpointOverride }) {
  const { file } = req;
  const {
    endpoint: requestEndpoint,
    endpointType: requestEndpointType,
    file_id,
    width,
    height,
  } = req.body;
  const endpoint = endpointOverride ?? requestEndpoint;
  /* getEndpointFileConfig consults endpointType ahead of endpoint, so a composer upload
   * carrying `agents` would keep the Agents policy and shadow the provider the override
   * names. The override replaces both or neither. */
  const endpointType = endpointOverride != null ? undefined : requestEndpointType;

  if (!file_id && !isAvatar) {
    throw new Error('No file_id provided');
  }

  if (file.size === 0) {
    throw new Error('Empty file uploaded');
  }

  /* parse to validate api call, throws error on fail */
  if (!isAvatar) {
    isUUID.parse(file_id);
  }

  if (!endpoint && !isAvatar) {
    throw new Error('No endpoint provided');
  }

  const appConfig = req.config;
  const fileConfig = mergeFileConfig(appConfig.fileConfig);

  const endpointFileConfig = getEndpointFileConfig({
    endpoint,
    fileConfig,
    endpointType,
  });
  if (isAvatar !== true && endpointFileConfig?.disabled === true) {
    throw new Error(`File uploads are disabled for ${endpoint} endpoint`);
  }
  const fileSizeLimit =
    isAvatar === true ? fileConfig.avatarSizeLimit : endpointFileConfig.fileSizeLimit;

  if (file.size > fileSizeLimit) {
    throw new Error(
      `File size limit of ${fileSizeLimit / megabyte} MB exceeded for ${
        isAvatar ? 'avatar upload' : `${endpoint} endpoint`
      }`,
    );
  }

  const isSupportedMimeType = fileConfig.checkType(
    file.mimetype,
    endpointFileConfig.supportedMimeTypes,
  );

  if (!isSupportedMimeType) {
    throw new Error('Unsupported file type');
  }

  if (!image || isAvatar === true) {
    return;
  }

  if (!width) {
    throw new Error('No width provided');
  }

  if (!height) {
    throw new Error('No height provided');
  }
}

module.exports = {
  filterFile,
  processFileURL,
  saveBase64Image,
  processImageFile,
  uploadImageBuffer,
  sweepExpiredFiles,
  startExpiredFileSweep,
  processDeleteRequest,
  processAgentFileUpload,
};
