import React, { useEffect } from 'react';
import { CircleX } from 'lucide-react';
import { Chip } from '@librechat/client';
import { useSearchParams } from 'react-router-dom';
import type { TranslationKeys } from '~/hooks';
import { announceOAuthSettled } from '~/data-provider';
import { oauthErrorKey } from './reason';
import { useLocalize } from '~/hooks';
import Shell from './Shell';

/** Maps the `error` query param to a localization key; unknown values never reach the UI. */
export function getOAuthErrorKey(error: string | null): TranslationKeys {
  return oauthErrorKey(error ?? 'unknown_error');
}

export default function OAuthError() {
  const localize = useLocalize();
  const [searchParams] = useSearchParams();
  const error = searchParams.get('error') || 'unknown_error';
  const serverName = searchParams.get('serverName');
  const flowId = searchParams.get('flow') ?? undefined;

  useEffect(() => {
    /** Ends the watch on this sign-in in the window that started it, which no longer polls. */
    announceOAuthSettled({ outcome: 'failed', flowId, error });
  }, [flowId, error]);

  return (
    <Shell icon={CircleX} tone="error" title={localize('com_ui_oauth_error_title')}>
      {serverName && (
        <Chip tone="surface" className="mb-3">
          <span className="text-text-primary">{serverName}</span>
        </Chip>
      )}
      <p className="text-text-secondary text-sm">{localize(oauthErrorKey(error))}</p>
    </Shell>
  );
}
