const { reserveMoveSeat, releaseMoveSeat, createMemberMover } = require('@librechat/api');

const recordAuditEntry = (input, options) => require('~/models').recordAuditEntry(input, options);

/**
 * Moves an existing person, with their data, between institutions; each seat change is applied
 * once per move. Its own module so the member service can run a move without loading the bdren.ai
 * provisioner, which places new members through the member service.
 */
const bdrenMover = createMemberMover({
  reserveSeat: reserveMoveSeat,
  releaseSeat: releaseMoveSeat,
  syncMember: (args) => require('~/server/services/tenantAgentAccess').syncTenantMemberSafely(args),
  clearOverrides: (tenantId) =>
    require('~/server/services/Config/app').clearOverrideCache(tenantId),
  recordAuditEntry,
});

module.exports = { bdrenMover, recordAuditEntry };
