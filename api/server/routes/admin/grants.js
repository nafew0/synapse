const express = require('express');
const {
  createAdminGrantsHandlers,
  getCachedPrincipals,
  isAuditFailClosed,
} = require('@librechat/api');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { requireCapability } = require('~/server/middleware/roles/capabilities');
const configMiddleware = require('~/server/middleware/config/app');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');
const { ensurePlatformSuperadminForUser } = require('~/server/services/platformAdmin');

const router = express.Router();

const requireAdminAccess = requireCapability(SystemCapabilities.ACCESS_ADMIN);
const requireAuditLogRead = requireCapability(SystemCapabilities.READ_AUDIT_LOG);
const requireManageRoles = requireCapability(SystemCapabilities.MANAGE_ROLES);
const requirePlatformSuperadmin = require('~/server/middleware/platformAdmin');

const handlers = createAdminGrantsHandlers({
  listGrants: db.listGrants,
  countGrants: db.countGrants,
  getCapabilitiesForPrincipal: db.getCapabilitiesForPrincipal,
  getCapabilitiesForPrincipals: db.getCapabilitiesForPrincipals,
  grantCapability: db.grantCapability,
  revokeCapability: db.revokeCapability,
  getUserPrincipals: db.getUserPrincipals,
  hasCapabilityForPrincipals: db.hasCapabilityForPrincipals,
  getHeldCapabilities: db.getHeldCapabilities,
  getCachedPrincipals,
  checkRoleExists: async (name) => (await db.getPartitionRole(name)) != null,
  recordAuditEntry: db.recordAuditEntry,
  auditFailClosed: isAuditFailClosed(),
  lease: {
    acquireResourceLock: db.acquireResourceLock,
    renewResourceLock: db.renewResourceLock,
    releaseResourceLock: db.releaseResourceLock,
  },
});

router.use(requireJwtAuth, requireAdminAccess);

router.get('/effective', async (req, res) => {
  try {
    const platformState = await ensurePlatformSuperadminForUser(req.user);
    if (platformState.isPlatformSuperadmin) {
      return res.status(200).json({ capabilities: Object.values(SystemCapabilities) });
    }
  } catch (_error) {
    return res.status(500).json({ error: 'Failed to get effective capabilities' });
  }

  return handlers.getEffectiveCapabilities(req, res);
});
router.get('/', requireAuditLogRead, requirePlatformSuperadmin, handlers.listGrants);
router.get(
  '/:principalType/:principalId',
  requireAuditLogRead,
  requirePlatformSuperadmin,
  handlers.getPrincipalGrants,
);
/** Only the mutations read `permissions.lease*` from the loaded config. */
router.post(
  '/',
  requireManageRoles,
  requirePlatformSuperadmin,
  configMiddleware,
  handlers.assignGrant,
);
/** Callers should encodeURIComponent the capability for client compatibility (e.g. manage%3Aconfigs%3Aendpoints). */
router.delete(
  '/:principalType/:principalId/:capability',
  requireManageRoles,
  requirePlatformSuperadmin,
  configMiddleware,
  handlers.revokeGrant,
);

module.exports = router;
