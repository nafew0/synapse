import { createContext, useContext } from 'react';
import { Loader2 } from 'lucide-react';
import { useLocalize } from '@librechat/client';
import type { Context, JSX, Provider } from 'react';

/** False while the reply that delivered a file is still running, so its download waits for the
 *  final, checked version. Defaults to true, so attachments outside a message are not affected. */
const DeliveryContext: Context<boolean> = createContext(true);

export const DeliveryProvider: Provider<boolean> = DeliveryContext.Provider;

export const useDownloadReady = (): boolean => useContext(DeliveryContext);

/** Holds a row's download slot while the reply runs, keeping the row's shape. */
export function PendingDownload(): JSX.Element {
  const localize = useLocalize();
  const label = localize('com_ui_download_after_reply');
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className="text-text-secondary flex size-5 shrink-0 items-center justify-center"
    >
      <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
    </span>
  );
}

/** A file chip's subtitle while its download waits for the reply to finish. */
export function PendingSubtitle(): JSX.Element {
  const localize = useLocalize();
  const label = localize('com_ui_download_after_reply');
  return (
    <div className="text-text-secondary flex items-center gap-1.5 truncate text-xs" title={label}>
      <Loader2 className="size-3 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </div>
  );
}
