import { useCallback } from 'react';
import { ErrorTypes } from 'librechat-data-provider';
import type { TQuotaExceeded } from '~/components/Messages/Content/QuotaNotice';
import { quotaTitleKey } from '~/components/Messages/Content/QuotaNotice';
import { getErrorMessage } from '~/utils/errors';
import { extractJson } from '~/utils/json';
import { useLocalize } from '~/hooks';

/** Error types that are an EXPECTED state rather than a failure. A usage limit is planned
 *  behaviour: the user did nothing wrong and retrying will not help, so destructive red is the
 *  wrong signal. */
const noticeErrorTypes = new Set<string>([ErrorTypes.TOKEN_QUOTA_EXCEEDED, 'TOKEN_QUOTA_EXCEEDED']);

/** The quota envelope's display fields, or `undefined` when `text` is not a quota refusal. */
export function parseQuotaNotice(text: string): TQuotaExceeded | undefined {
  const jsonString = extractJson(text);
  if (!jsonString) {
    return undefined;
  }
  try {
    const json = JSON.parse(jsonString);
    return noticeErrorTypes.has(json?.code ?? json?.type) ? json : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fills the messages host's `useDescribeSavedError`: a saved error in a few readable words for the
 * message navigator. A refusal names the allowance that ran out.
 */
export default function useDescribeSavedError(): (text: string) => string {
  const localize = useLocalize();
  return useCallback(
    (text: string) => {
      const quota = parseQuotaNotice(text);
      return quota ? localize(quotaTitleKey(quota.limitCode)) : getErrorMessage(text, localize);
    },
    [localize],
  );
}
