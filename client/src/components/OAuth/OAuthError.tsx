import React, { useEffect } from 'react';
import { CircleX } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import type { TranslationKeys } from '~/hooks';
import { announceOAuthSettled } from '~/data-provider';
import { useLocalize } from '~/hooks';
import Shell from './Shell';

const OAUTH_ERROR_KEYS: Record<string, TranslationKeys | undefined> = {
  slack_transactions_unavailable: 'com_ui_channels_transaction_required',
  slack_workspace_in_use: 'com_ui_slack_workspaces_in_use',
  slack_forbidden: 'com_ui_slack_workspaces_admin',
  slack_unsupported_installation: 'com_ui_slack_workspaces_unsupported',
  slack_missing_scopes: 'com_ui_slack_workspaces_scopes',
  slack_workspace_changed: 'com_ui_slack_workspaces_changed',
  slack_stale_install: 'com_ui_slack_workspaces_restart',
  slack_invalid_install: 'com_ui_slack_workspaces_restart',
  missing_code: 'com_ui_oauth_error_missing_code',
  missing_state: 'com_ui_oauth_error_missing_state',
  invalid_state: 'com_ui_oauth_error_invalid_state',
  callback_failed: 'com_ui_oauth_error_callback_failed',
};

/** Maps the `error` query param to a localization key; unknown values never reach the UI. */
export function getOAuthErrorKey(error: string | null): TranslationKeys {
  return (
    (error != null && Object.hasOwn(OAUTH_ERROR_KEYS, error)
      ? OAUTH_ERROR_KEYS[error]
      : undefined) ?? 'com_ui_oauth_error_generic'
  );
}

export default function OAuthError() {
  const localize = useLocalize();
  const [searchParams] = useSearchParams();
  const messageKey = getOAuthErrorKey(searchParams.get('error'));
  const flowId = searchParams.get('flow') ?? undefined;

  useEffect(() => {
    /** Ends the watch on this sign-in in the window that started it, which no longer polls. */
    announceOAuthSettled({ outcome: 'failed', flowId });
  }, [flowId]);

  return (
    <Shell icon={CircleX} tone="error" title={localize('com_ui_oauth_error_title')}>
      <p className="text-text-secondary text-sm">{localize(messageKey)}</p>
    </Shell>
  );
}
