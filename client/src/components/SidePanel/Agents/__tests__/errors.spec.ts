import { AxiosError, AxiosHeaders } from 'axios';
import type { TranslationKeys } from '~/hooks';
import { getActionErrorMessage } from '../errors';

const localize = (key: TranslationKeys): string => `localized:${key}`;

function refuse(data: { code?: string; message: string }): AxiosError {
  const config = { headers: new AxiosHeaders() };
  const response = { data, config, status: 400, statusText: 'Bad Request', headers: {} };
  return new AxiosError(data.message, 'ERR_BAD_REQUEST', config, null, response);
}

describe('getActionErrorMessage', () => {
  it.each([
    ['ACTION_DOMAIN_NOT_ALLOWED', 'com_ui_action_domain_not_allowed'],
    ['ACTION_ADDRESS_NOT_ALLOWED', 'com_ui_action_address_not_allowed'],
  ])('localizes %s', (code, key) => {
    expect(getActionErrorMessage(refuse({ code, message: 'English text' }), localize)).toBe(
      `localized:${key}`,
    );
  });

  it('answers any other failure with the general text, never the server message', () => {
    expect(getActionErrorMessage(refuse({ message: 'connect 10.0.0.4:8000' }), localize)).toBe(
      'localized:com_ui_update_action_error',
    );
    expect(getActionErrorMessage(undefined, localize)).toBe('localized:com_ui_update_action_error');
  });
});
