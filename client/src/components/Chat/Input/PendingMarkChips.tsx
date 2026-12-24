import { memo } from 'react';
import { X } from 'lucide-react';
import usePendingMarks from '~/hooks/Artifacts/usePendingMarks';
import { getFullLabel, getMarkLabel } from '~/utils/marks';
import { CHIP_CLASS, REMOVE_BTN_CLASS } from './chip';
import { useLocalize } from '~/hooks';

/** One chip per comment on a part of a file that goes with the next message. */
function PendingMarkChips({ conversationId }: { conversationId: string }) {
  const localize = useLocalize();
  const { marks, remove } = usePendingMarks(conversationId);

  if (marks.length === 0) {
    return null;
  }

  return (
    <ul
      className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto px-2 pt-2"
      aria-label={localize('com_ui_marks_queued')}
      data-testid="pending-mark-chips"
    >
      {marks.map((mark, index) => (
        <li key={`${index}-${mark.label}`} className={CHIP_CLASS}>
          <span className="shrink-0 font-medium text-text-primary">{index + 1}</span>
          <span className="max-w-[8rem] shrink-0 truncate" title={getFullLabel(mark)}>
            {getMarkLabel(mark, index + 1, localize)}
          </span>
          <span className="max-w-[12rem] truncate text-text-primary" title={mark.note}>
            {mark.note}
          </span>
          <button
            type="button"
            aria-label={localize('com_ui_mark_remove', { 0: index + 1 })}
            onClick={() => remove(index)}
            className={REMOVE_BTN_CLASS}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

export default memo(PendingMarkChips);
