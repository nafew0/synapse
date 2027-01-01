const cookie = require('cookie');
const { logger, runAsSystem } = require('@librechat/data-schemas');
const {
  createOptionalShareFileAuth,
  clearCloudFrontCookies,
  isTwoFactorEnrollmentRequired,
  needsSsoSession,
  isTokenRetired,
  isEnabled,
} = require('@librechat/api');
const { getUserById, findSession } = require('~/models');
const isBanned = require('~/cache/accountBan');

module.exports = createOptionalShareFileAuth({
  isBanned,
  parseCookie: cookie.parse,
  getUserById,
  findSession,
  runAsSystem,
  clearCloudFrontCookies,
  enrollmentRequired: isTwoFactorEnrollmentRequired,
  tokenRetired: isTokenRetired,
  enabled: isEnabled,
  /** A session that did not come through bdren.ai SSO is treated as anonymous while SSO-only is on. */
  sessionRefused: needsSsoSession,
  warn: (...args) => logger.warn(...args),
});
