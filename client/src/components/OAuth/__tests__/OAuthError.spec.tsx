import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import OAuthError, { getOAuthErrorKey } from '../OAuthError';

const mockAnnounce = jest.fn();

jest.mock('~/data-provider', () => ({
  announceOAuthSettled: (settlement: unknown) => mockAnnounce(settlement),
  useGetStartupConfig: () => ({ data: { appTitle: 'LibreChat' }, isError: false }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <OAuthError />
    </MemoryRouter>,
  );

describe('getOAuthErrorKey', () => {
  it.each([
    ['missing_code', 'com_ui_oauth_error_missing_code'],
    ['missing_state', 'com_ui_oauth_error_missing_state'],
    ['invalid_state', 'com_ui_oauth_error_invalid_state'],
    ['callback_failed', 'com_ui_oauth_error_callback_failed'],
    ['slack_stale_install', 'com_ui_slack_workspaces_restart'],
    ['token_exchange_failed_at_provider', 'com_ui_oauth_error_generic'],
    ['toString', 'com_ui_oauth_error_generic'],
    [null, 'com_ui_oauth_error_generic'],
  ])('maps %s to %s', (error, key) => {
    expect(getOAuthErrorKey(error)).toBe(key);
  });
});

describe('OAuthError', () => {
  beforeEach(() => mockAnnounce.mockReset());

  it('announces the failed sign-in with the flow it names', () => {
    renderAt('/oauth/error?error=callback_failed&flow=flow-a');
    expect(mockAnnounce).toHaveBeenCalledTimes(1);
    expect(mockAnnounce).toHaveBeenCalledWith({ outcome: 'failed', flowId: 'flow-a' });
  });

  it('announces a failure without a flow when the redirect names none', () => {
    renderAt('/oauth/error?error=invalid_state');
    expect(mockAnnounce).toHaveBeenCalledWith({ outcome: 'failed', flowId: undefined });
  });

  it('maps a known error code to its message', () => {
    renderAt('/oauth/error?error=invalid_state');
    expect(screen.getByRole('heading', { name: 'com_ui_oauth_error_title' })).toBeInTheDocument();
    expect(screen.getByText('com_ui_oauth_error_invalid_state')).toBeInTheDocument();
  });

  it('never renders the raw error query parameter', () => {
    renderAt('/oauth/error?error=invalid_client_secret_for_provider');
    expect(screen.getByText('com_ui_oauth_error_generic')).toBeInTheDocument();
    expect(screen.queryByText(/invalid_client_secret/i)).not.toBeInTheDocument();
  });
});
