import { Button } from '@librechat/client';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';

interface RowProps {
  number: number;
  label?: string;
  /** The whole of a shortened label. */
  title?: string;
  note?: string;
  onShow: () => void;
  /** Shown under the comment, inside the button that shows its place. */
  outcome?: ReactNode;
  /** Buttons at the end of the row. */
  children?: ReactNode;
}

/** One comment on the file; clicking it shows its place in the preview. */
export default function Row({ number, label, title, note, onShow, outcome, children }: RowProps) {
  const localize = useLocalize();

  return (
    <li className="flex items-start gap-1">
      <Button
        variant="ghost"
        size="nav-row"
        className="min-w-0 flex-1 items-start"
        onClick={onShow}
        title={localize('com_ui_mark_show')}
      >
        <span className="text-text-primary shrink-0 font-medium">{number}</span>
        <span className="min-w-0">
          <span className="text-text-secondary block text-xs break-words" title={title}>
            {label}
          </span>
          <span className="text-text-primary line-clamp-2 break-words">{note}</span>
          {outcome}
        </span>
      </Button>
      {children}
    </li>
  );
}
