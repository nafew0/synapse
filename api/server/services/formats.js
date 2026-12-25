const { randomUUID } = require('crypto');
const {
  deferCodeFiles,
  createFormatLoader,
  createFormatDrafter,
  createKbFormatHooks,
  forgetInstitutionFormats,
  resolveDraftModelOptions,
} = require('@librechat/api');
const { copyDeferredFile } = require('./Files/Code/process');
const { store } = require('./kb');
const db = require('~/models');

const drafter = createFormatDrafter({
  methods: db,
  store,
  model: resolveDraftModelOptions(),
  onChange: forgetInstitutionFormats,
});

/** Lets a knowledge base upload marked "use as format" become a format. */
const formatHooks = createKbFormatHooks({ methods: db, store, drafter });

const loadFormat = createFormatLoader({ methods: db, store });

/**
 * Queues a format's files for the next code call of this request, like attached images
 * (`deferCodeFiles`): the call copies them to /mnt/data from the bytes held here. Records that
 * are not chat files fall through to the usual copy from storage.
 *
 * @param {ServerRequest} req
 * @param {Array<{ filename: string; buffer: Buffer; mimeType: string }>} files
 * @param {import("@librechat/api").CodeExecutionContext} codeExecution
 */
function stageFormatFiles(req, files, codeExecution) {
  const bytes = new Map();
  const records = files.map((file) => {
    const file_id = `format-${randomUUID()}`;
    bytes.set(file_id, file.buffer);
    return { file_id, filename: file.filename, type: file.mimeType, bytes: file.buffer.length };
  });
  const copy = copyDeferredFile({
    req,
    codeApiBaseUrl: codeExecution.baseUrl,
    executionProfile: codeExecution.executionProfile,
    executionRouteKey: codeExecution.executionRouteKey,
    bridgeWorkerId: codeExecution.bridgeWorkerId,
  });
  deferCodeFiles(req, records, (file, given) => copy(file, given ?? bytes.get(file.file_id)));
  return true;
}

module.exports = { drafter, formatHooks, loadFormat, stageFormatFiles };
