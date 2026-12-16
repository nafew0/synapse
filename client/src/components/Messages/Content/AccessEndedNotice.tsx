import { useEffect } from 'react';
import { Lock } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { ErrorTypes, QueryKeys } from 'librechat-data-provider';
import type { TUser } from 'librechat-data-provider';
import { extractJson } from '~/utils/json';
import { useLocalize } from '~/hooks';

/** The institution's own message from a `chat_access_ended` refusal, or `undefined` for any other text. */
export function parseAccessEnded(text: string): { info?: string } | undefined {
  const json = extractJson(text);
  if (!json) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(json);
    if (parsed?.type !== ErrorTypes.CHAT_ACCESS_ENDED) {
      return undefined;
    }
    return typeof parsed.info === 'string' && parsed.info.trim() ? { info: parsed.info } : {};
  } catch {
    return undefined;
  }
}

/**
 * Ended access is an account state, not a failure: nothing to retry or report, so it sits on the
 * normal surface with the institution's own words, set by a platform admin, as plain text.
 */
export default function AccessEndedNotice({ info }: { info?: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();

  /** A refusal can arrive mid-session, before the user record knew; refresh it so the composer docks. */
  useEffect(() => {
    const user = queryClient.getQueryData<TUser>([QueryKeys.user]);
    if (user != null && user.chatAccess?.ended !== true) {
      void queryClient.invalidateQueries([QueryKeys.user]);
    }
  }, [queryClient]);

  return (
    <div className="border-border-light bg-surface-primary flex gap-3.5 rounded-xl border px-4 py-4 sm:gap-4 sm:px-5">
      <div className="bg-status-warning-subtle flex size-8 flex-none items-center justify-center rounded-lg sm:size-10 sm:rounded-xl">
        <Lock className="text-status-warning size-[18px] sm:size-5" aria-hidden={true} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-text-primary text-1sm mb-1 font-semibold sm:text-base">
          {localize('com_error_access_ended_title')}
        </p>
        <p className="text-text-secondary sm:text-1sm text-sm leading-relaxed whitespace-pre-line">
          {info ?? localize('com_error_access_ended')}
        </p>
      </div>
    </div>
  );
}
