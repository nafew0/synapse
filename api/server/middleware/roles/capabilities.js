const { generateCapabilityCheck, capabilityContextMiddleware } = require('@librechat/api');
const {
  getUserPrincipals,
  hasAnyConfigReadAccess,
  hasCapabilityForPrincipals,
  getHeldCapabilities: getHeldCapabilitiesForPrincipals,
} = require('~/models');
const { ensurePlatformSuperadminForUser } = require('~/server/services/platformAdmin');

const {
  hasCapability,
  requireCapability,
  hasConfigCapability,
  getHeldCapabilities,
  hasAnyConfigReadAccess: checkAnyConfigReadAccess,
  getReadableConfigSections,
} = generateCapabilityCheck({
  getUserPrincipals,
  hasAnyConfigReadAccess,
  hasCapabilityForPrincipals,
  getHeldCapabilities: getHeldCapabilitiesForPrincipals,
  isPlatformSuperadmin: async (user) => {
    const result = await ensurePlatformSuperadminForUser(user);
    return result.isPlatformSuperadmin === true;
  },
});

module.exports = {
  hasCapability,
  requireCapability,
  hasConfigCapability,
  getHeldCapabilities,
  capabilityContextMiddleware,
  hasAnyConfigReadAccess: checkAnyConfigReadAccess,
  getReadableConfigSections,
};
