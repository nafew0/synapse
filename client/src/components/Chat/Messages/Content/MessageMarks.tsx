import { memo } from 'react';
import type { FileMark } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

/** A shared conversation carries only these fields of a mark. */
export type SentMark = Pick<FileMark, 'kind' | 'label' | 'note'>;

/** The comments on parts of a file that a submitted message carried. */
function MessageMarks({ marks }: { marks?: SentMark[] | null }) {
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
      {marks.map((mark, index) => (
        <li
          key={`${index}-${mark.label}`}
          className="flex items-start gap-1.5 rounded-2xl border border-border-light bg-surface-secondary px-2.5 py-1.5 text-sm text-text-secondary"
        >
          <span className="shrink-0 font-medium text-text-primary">{index + 1}</span>
          <span className="min-w-0 break-words">
            {mark.label && <span className="block break-all text-xs">{mark.label}</span>}
            {mark.note && (
              <span className="block whitespace-pre-wrap text-text-primary">{mark.note}</span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

export default memo(MessageMarks);
