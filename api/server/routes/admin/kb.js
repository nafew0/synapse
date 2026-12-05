const express = require('express');
const multer = require('multer');
const { createAdminKbHandlers, createAdminFormatHandlers } = require('@librechat/api');
const { KbLimits, SystemCapabilities } = require('@librechat/data-schemas');
const { resolveAdminTenant, requireTenant } = require('~/server/middleware/adminTenant');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const { store, index } = require('~/server/services/kb');
const { drafter, formatHooks } = require('~/server/services/formats');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

const router = express.Router();

const handlers = createAdminKbHandlers({
  methods: db,
  store,
  index,
  resolveTenant: requireTenant,
  formats: formatHooks,
});

const formats = createAdminFormatHandlers({
  methods: db,
  store,
  drafter,
  resolveTenant: requireTenant,
});

const singleFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: KbLimits.maxFileBytes, files: 1 },
}).single('file');

/** Turns multer's size error into the same 413 the handlers send. */
const acceptFile = (req, res, next) =>
  singleFile(req, res, (error) => {
    if (error?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Files can be at most 50 MB' });
    }
    if (error) {
      return res.status(400).json({ error: error.message });
    }
    return next();
  });

const canRead = requireCapability(SystemCapabilities.READ_KB);
const canManage = requireCapability(SystemCapabilities.MANAGE_KB);

router.use(requireJwtAuth, requireCapability(SystemCapabilities.ACCESS_ADMIN), resolveAdminTenant);

router.get('/documents', canRead, handlers.list);
router.post('/documents', canManage, acceptFile, resolveAdminTenant, handlers.upload);
router.get('/documents/:documentId/versions', canRead, handlers.versions);
router.post(
  '/documents/:documentId/versions',
  canManage,
  acceptFile,
  resolveAdminTenant,
  handlers.replace,
);
router.patch('/documents/:documentId', canManage, handlers.update);
router.post('/documents/:documentId/retry', canManage, handlers.retry);
router.delete('/documents/:documentId', canManage, handlers.remove);

router.post('/documents/:documentId/format', canManage, formats.create);
router.get('/formats', canRead, formats.list);
router.get('/formats/:formatId', canRead, formats.get);
router.get('/formats/:formatId/assets/:name', canRead, formats.asset);
router.patch('/formats/:formatId', canManage, formats.update);
router.post('/formats/:formatId/approve', canManage, formats.approve);
router.post('/formats/:formatId/redraft', canManage, formats.redraft);
router.delete('/formats/:formatId', canManage, formats.remove);

module.exports = router;
