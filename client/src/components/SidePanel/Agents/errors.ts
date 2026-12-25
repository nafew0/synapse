import type { TranslationKeys } from '~/hooks';
import { getErrorMessage, getResponseErrorCode } from '~/utils/errors';

type Localize = (key: TranslationKeys, options?: Record<string, string>) => string;

const MESSAGE_KEYS: Record<string, TranslationKeys> = {
  ACTION_DOMAIN_NOT_ALLOWED: 'com_ui_action_domain_not_allowed',
  ACTION_ADDRESS_NOT_ALLOWED: 'com_ui_action_address_not_allowed',
};

/** The text for a failed Action save: localized for a known code, never the server's own words. */
export function getActionErrorMessage(error: unknown, localize: Localize): string {
  const key = MESSAGE_KEYS[getResponseErrorCode(error) ?? ''];
  if (key) return localize(key);
  return getErrorMessage(error, localize, 'com_ui_update_action_error');
}
