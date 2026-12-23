import { useId } from 'react';
import { Spinner } from '@librechat/client';
import { Check, Info, Minus } from 'lucide-react';
import type {
  FileVersionInfo,
  FileVersionMark,
  FileVersionCheck,
  FileVersionCheckSkip,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import { getOutsideChanges, isCleanVersion } from '~/utils/versions';
import { getFullLabel } from '~/utils/marks';
import { useLocalize } from '~/hooks';
import Outside from './Outside';
import Row from './Row';

const SKIP_KEYS: Record<FileVersionCheckSkip, TranslationKeys> = {
  too_large: 'com_ui_mark_unchecked_too_large',
  unsupported: 'com_ui_mark_unchecked_unsupported',
  unreadable: 'com_ui_mark_unchecked_unreadable',
  timeout: 'com_ui_mark_unchecked_timeout',
  no_previous: 'com_ui_mark_unchecked_no_previous',
  failed: 'com_ui_mark_unchecked_failed',
};

function Outcome({ result }: Pick<FileVersionMark, 'result'>) {
  const localize = useLocalize();
  if (result === 'done') {
    return (
      <span className="flex items-center gap-1 text-xs text-status-success">
        <Check size={12} aria-hidden="true" />
        {localize('com_ui_mark_done')}
      </span>
    );
  }
  if (result === 'unchanged') {
    return (
      <span className="flex items-center gap-1 text-xs text-text-secondary">
        <Minus size={12} aria-hidden="true" />
        {localize('com_ui_mark_unchanged')}
      </span>
    );
  }
  return null;
}

function getSummary(
  version: FileVersionInfo,
  check: FileVersionCheck | undefined,
): { key: TranslationKeys; icon: ReactNode } | null {
  if (check?.status === 'pending') {
    return { key: 'com_ui_mark_checking', icon: <Spinner size={14} /> };
  }
  if (check?.status !== 'done') {
    return { key: SKIP_KEYS[check?.reason ?? 'failed'], icon: <Info size={14} /> };
  }
  if (isCleanVersion(version)) {
    return { key: 'com_ui_mark_clean', icon: <Check size={14} /> };
  }
  return check.truncated ? { key: 'com_ui_mark_check_partial', icon: <Info size={14} /> } : null;
}

interface ResultsProps {
  version: FileVersionInfo;
  marks: FileVersionMark[];
  onShow: (index: number) => void;
  /** Goes beside the heading. */
  action?: ReactNode;
}

/** What became of each comment that asked for this version, and what else changed. */
export default function Results({ version, marks, onShow, action }: ResultsProps) {
  const localize = useLocalize();
  const headingId = useId();
  const { check } = version;
  const summary = getSummary(version, check);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-medium text-text-primary">
          {localize('com_ui_mark_results')}
        </h2>
        {action}
      </div>
      <Outside {...getOutsideChanges(version)} />
      <ol className="flex flex-col gap-1">
        {marks.map((mark, index) => (
          <Row
            key={`${index}-${mark.label}`}
            number={index + 1}
            label={mark.label}
            title={getFullLabel(mark)}
            note={mark.note}
            onShow={() => onShow(index)}
            outcome={check?.status === 'done' ? <Outcome result={mark.result} /> : undefined}
          />
        ))}
      </ol>
      <p role="status" className="flex items-center gap-1.5 text-text-secondary empty:hidden">
        {summary && (
          <>
            <span className="shrink-0" aria-hidden="true">
              {summary.icon}
            </span>
            {localize(summary.key)}
          </>
        )}
      </p>
    </section>
  );
}
