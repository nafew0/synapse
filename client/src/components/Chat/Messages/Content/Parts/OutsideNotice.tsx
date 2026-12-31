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
      className="border-status-warning-border bg-status-warning-subtle text-status-warning focus-visible:ring-border-heavy mb-2 inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-left text-xs focus-visible:ring-2 focus-visible:outline-none"
    >
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      {count === 1
        ? localize('com_ui_mark_also_changed_single')
        : localize('com_ui_mark_also_changed_count', { 0: count })}
    </button>
  );
}
