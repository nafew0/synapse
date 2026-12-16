/**
 * The discovered OpenID configuration, held apart from the login strategy so services that only
 * need it (such as the Graph API client) do not load the strategy and everything it signs users
 * into.
 * @typedef {import('openid-client').Configuration} Configuration
 */

/** @type {Configuration | null} */
let openidConfig = null;

/** @param {Configuration} config */
function setOpenIdConfig(config) {
  openidConfig = config;
}

/**
 * @function getOpenIdConfig
 * @description Returns the OpenID client instance.
 * @throws {Error} If the OpenID client is not initialized.
 * @returns {Configuration}
 */
function getOpenIdConfig() {
  if (!openidConfig) {
    throw new Error('OpenID client is not initialized. Please call setupOpenId first.');
  }
  return openidConfig;
}

module.exports = { setOpenIdConfig, getOpenIdConfig };
