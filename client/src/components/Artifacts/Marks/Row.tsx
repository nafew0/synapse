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
        className="h-auto min-w-0 flex-1 items-start justify-start whitespace-normal px-2 py-1.5 text-left font-normal"
        onClick={onShow}
        title={localize('com_ui_mark_show')}
      >
        <span className="shrink-0 font-medium text-text-primary">{number}</span>
        <span className="min-w-0">
          <span className="block break-words text-xs text-text-secondary" title={title}>
            {label}
          </span>
          <span className="line-clamp-2 break-words text-text-primary">{note}</span>
          {outcome}
        </span>
      </Button>
      {children}
    </li>
  );
}
