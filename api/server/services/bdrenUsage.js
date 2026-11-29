const { listUsageByMember, listUsageByModel } = require('./institutionUsage');
const { resolveInstitutionUsageLabels } = require('./usageLabels');

const MAX_MODELS = 200;
const MAX_MEMBERS = 5000;

/**
 * The bdren.ai console's usage tables: the same rows synapse-admin shows an
 * institution admin (labeled models only, no cost), without its paging.
 */
const bdrenUsage = {
  byModel: async ({ tenantId, start, end }) =>
    listUsageByModel({
      tenantId,
      start,
      end,
      limit: MAX_MODELS,
      maxLimit: MAX_MODELS,
      labels: await resolveInstitutionUsageLabels(tenantId),
    }),
  byMember: ({ tenantId, start, end }) =>
    listUsageByMember({
      tenantId,
      start,
      end,
      limit: MAX_MEMBERS,
      maxLimit: MAX_MEMBERS,
      activeOnly: true,
      labels: { restrictToLabeled: true },
    }),
};

module.exports = { bdrenUsage };
