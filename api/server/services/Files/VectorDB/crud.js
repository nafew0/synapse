const axios = require('axios');
const {
  sanitizeFilename,
  getEmbeddingBilling,
  recordEmbeddingCharge,
  generateShortLivedToken,
  createVectorFileDeleter,
  createVectorFileUploader,
} = require('@librechat/api');

const deleteVectors = (req, file) =>
  createVectorFileDeleter({
    baseUrl: process.env.RAG_API_URL,
    httpClient: axios,
    generateToken: generateShortLivedToken,
    ownershipTrackingStart: req.config?.fileConfig?.vectorOwnershipTrackingStart,
    namespaceConcurrency: req.config?.fileConfig?.vectorDeletionConcurrency,
  })(req, file);

/**
 * Uploads a file to the configured Vector database and records the embedding charge.
 *
 * The returned filename is sanitized because this one wins: `processAgentFileUpload` and
 * `processFileUpload` both overwrite the storage strategy's filename with whatever comes back
 * from here. Returning the raw `originalname` undoes `createSanitizedUploadWrapper` and leaves
 * the record's filename spelled differently from the sandbox copy, which is uploaded under
 * `sanitizeFilename(originalname)`; the sandbox's echo of that input then comes back under its
 * real name as a second ref for one stored object, which codeapi rejects as conflicting
 * destinations.
 */
const uploadVectors = async (params) => {
  const { tokens, ...result } = await createVectorFileUploader({
    baseUrl: process.env.RAG_API_URL,
    httpClient: axios,
    generateToken: generateShortLivedToken,
  })(params);

  const { req, file, file_id } = params;
  const billing = getEmbeddingBilling(req);
  if (billing) {
    /* The RAG API embeds the file, so its token count is not known here unless it says so; the
     * file's size in characters is an upper bound for text and close enough at $0.15 per 1M. */
    await recordEmbeddingCharge({
      ...billing,
      phase: 'index',
      jobId: file_id,
      fileId: file_id,
      tokens,
      chars: file.size,
    });
  }

  return { ...result, filename: sanitizeFilename(file.originalname) };
};

module.exports = {
  deleteVectors,
  uploadVectors,
};
