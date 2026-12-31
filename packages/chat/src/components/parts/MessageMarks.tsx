import { memo } from 'react';
import { useLocalize } from '@librechat/client';
import type { NamedExoticComponent, ReactNode } from 'react';
import type { SentMark } from '../../core/marks';
import { getFullLabel, getMarkLabel } from '../../core/marks';

/** The comments on parts of a file that a submitted message carried. */
function MessageMarks({ marks }: { marks?: SentMark[] | null }): ReactNode {
  const localize = useLocalize();

  if (!marks || marks.length === 0) {
    return null;
  }

  return (
    <ol
      className="flex w-full flex-col gap-1.5"
      aria-label={localize('com_ui_marks_sent')}
      data-testid="message-marks"
    >
      {marks.map((mark, index) => {
        const label = getMarkLabel(mark, index + 1, localize);
        return (
          <li
            key={`${index}-${mark.label}`}
            className="border-border-light bg-surface-secondary text-text-secondary flex items-start gap-1.5 rounded-2xl border px-2.5 py-1.5 text-sm"
          >
            <span className="text-text-primary shrink-0 font-medium">{index + 1}</span>
            <span className="min-w-0 break-words">
              {label && (
                <span className="block text-xs" title={getFullLabel(mark)}>
                  {label}
                </span>
              )}
              {mark.note && (
                <span className="text-text-primary block whitespace-pre-wrap">{mark.note}</span>
              )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const MemoizedMessageMarks: NamedExoticComponent<{ marks?: SentMark[] | null }> =
  memo(MessageMarks);

export default MemoizedMessageMarks;
