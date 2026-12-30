import { useId } from 'react';
import { Button } from '@librechat/client';
import { Pencil, Trash2 } from 'lucide-react';
import type { FileMark } from 'librechat-data-provider';
import { getFullLabel, getMarkLabel } from '~/utils/marks';
import { useLocalize } from '~/hooks';
import Apply from './Apply';
import Row from './Row';

interface WaitingProps {
  marks: FileMark[];
  onShow: (index: number) => void;
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
  /** Called after the comments are sent from here. */
  onSent?: () => void;
}

/** The comments waiting to be sent, numbered as their outlines in the preview are. */
export default function Waiting({ marks, onShow, onEdit, onRemove, onSent }: WaitingProps) {
  const localize = useLocalize();
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-medium text-text-primary">
          {localize('com_ui_mark_changes', { 0: marks.length })}
        </h2>
        <Apply count={marks.length} onSent={onSent} />
      </div>
      <ol className="flex flex-col gap-1">
        {marks.map((mark, index) => (
          <Row
            key={`${index}-${mark.label}`}
            number={index + 1}
            label={getMarkLabel(mark, index + 1, localize)}
            title={getFullLabel(mark)}
            note={mark.note}
            onShow={() => onShow(index)}
          >
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => onEdit(index)}
              aria-label={localize('com_ui_mark_edit', { 0: index + 1 })}
            >
              <Pencil size={14} aria-hidden="true" />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => onRemove(index)}
              aria-label={localize('com_ui_mark_remove', { 0: index + 1 })}
            >
              <Trash2 size={14} aria-hidden="true" />
            </Button>
          </Row>
        ))}
      </ol>
    </section>
  );
}
