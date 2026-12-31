import { useId } from 'react';
import { Spinner } from '@librechat/client';
import { Check, Info, Minus } from 'lucide-react';
import type { FileVersionInfo, FileVersionMark, FileVersionCheck } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import { getOutsideChanges, isCleanVersion } from '~/utils/versions';
import { getFullLabel, getMarkLabel } from '~/utils/marks';
import { useLocalize } from '~/hooks';
import { SKIP_KEYS } from './keys';
import Outside from './Outside';
import Row from './Row';

function Outcome({ result }: Pick<FileVersionMark, 'result'>) {
  const localize = useLocalize();
  if (result === 'done') {
    return (
      <span className="text-status-success flex items-center gap-1 text-xs">
        <Check size={12} aria-hidden="true" />
        {localize('com_ui_mark_done')}
      </span>
    );
  }
  if (result === 'unchanged') {
    return (
      <span className="text-text-secondary flex items-center gap-1 text-xs">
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
  /** The version is a picture, so the texts say picture where they would say file. */
  picture?: boolean;
}

/** What became of each comment that asked for this version, and what else changed. */
export default function Results({ version, marks, onShow, action, picture }: ResultsProps) {
  const localize = useLocalize();
  const headingId = useId();
  const { check } = version;
  const summary = getSummary(version, check);
  const summaryKey =
    picture && summary?.key === 'com_ui_mark_clean' ? 'com_ui_mark_clean_picture' : summary?.key;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-text-primary text-sm font-medium">
          {localize(picture ? 'com_ui_mark_results_picture' : 'com_ui_mark_results')}
        </h2>
        {action}
      </div>
      <Outside {...getOutsideChanges(version)} />
      <ol className="flex flex-col gap-1">
        {marks.map((mark, index) => (
          <Row
            key={`${index}-${mark.label}`}
            number={index + 1}
            label={getMarkLabel(mark, index + 1, localize)}
            title={getFullLabel(mark)}
            note={mark.note}
            onShow={() => onShow(index)}
            outcome={check?.status === 'done' ? <Outcome result={mark.result} /> : undefined}
          />
        ))}
      </ol>
      <p role="status" className="text-text-secondary flex items-center gap-1.5 empty:hidden">
        {summary && summaryKey && (
          <>
            <span className="shrink-0" aria-hidden="true">
              {summary.icon}
            </span>
            {localize(summaryKey)}
          </>
        )}
      </p>
    </section>
  );
}
