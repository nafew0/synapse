const {
  getStorageMetadata,
  handleListVersions,
  handleRestoreVersion,
  handleVersionPreview,
  settleVersionCheck,
  areFileMarksOn,
  refreshPreview,
} = require('@librechat/api');
const { renderPreview, startPreview } = require('./Code/process');
const { getStrategyFunctions } = require('./strategies');
const db = require('~/models');

/**
 * The version handlers of `@librechat/api` wired to this server's storage and models. Each takes
 * a request that passed `fileAccess` and resolves to `{ status, body }`.
 *
 * @param {ServerRequest} req
 */
const toVersionRequest = (req) => ({
  req,
  file: req.fileAccess.file,
  version: req.params.version,
});

const listVersions = (req) =>
  handleListVersions(toVersionRequest(req), { getFileVersions: db.getFileVersions });

const restoreVersion = (req) =>
  handleRestoreVersion(toVersionRequest(req), {
    startPreview,
    getStorageMetadata,
    getStrategyFunctions,
    updateFile: db.updateFile,
    getFileVersions: db.getFileVersions,
    pushFileVersion: db.pushFileVersion,
  });

const previewVersion = (req) =>
  handleVersionPreview(toVersionRequest(req), {
    renderPreview,
    getStrategyFunctions,
    getFileVersions: db.getFileVersions,
  });

/** The record behind a preview request, `pending` when its stored page is being rendered anew. */
const refreshStoredPreview = (req, file) =>
  refreshPreview({ req, file }, { startPreview, getStrategyFunctions, updateFile: db.updateFile });

/** `{ currentVersion }` for a preview response, or nothing while file marks are off. */
const getPreviewVersion = (req, { status, currentVersion }) =>
  areFileMarksOn(req) && currentVersion
    ? { currentVersion: settleVersionCheck(currentVersion, status === 'pending') }
    : {};

module.exports = {
  listVersions,
  restoreVersion,
  previewVersion,
  getPreviewVersion,
  refreshStoredPreview,
};
