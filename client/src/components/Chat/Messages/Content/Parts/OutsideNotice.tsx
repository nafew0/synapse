import { AlertTriangle } from 'lucide-react';
import { useShareContext } from '~/Providers/ShareContext';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';

interface OutsideNoticeProps {
  count: number;
  onOpen: () => void;
}

/** Tells the user on a file's card that the reply changed more of the file than they marked. */
export default function OutsideNotice({ count, onOpen }: OutsideNoticeProps) {
  const localize = useLocalize();
  const isShared = useShareContext().isSharedConvo === true;
  const { data: startupConfig } = useGetStartupConfig({ enabled: !isShared });

  if (startupConfig?.interface?.fileMarks !== true || isShared) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      title={localize('com_ui_artifact_click')}
      className="mb-2 inline-flex items-center gap-1.5 rounded-lg border border-status-warning-border bg-status-warning-subtle px-2 py-1 text-left text-xs text-status-warning focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-heavy"
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {count === 1
        ? localize('com_ui_mark_also_changed_one')
        : localize('com_ui_mark_also_changed_count', { 0: count })}
    </button>
  );
}
