import { Button } from '@librechat/client';
import useSendMarks from '~/hooks/Artifacts/useSendMarks';
import { useLocalize } from '~/hooks';

interface ApplyProps {
  count: number;
  /** Called after the comments are sent. */
  onSent?: () => void;
}

/** Sends the waiting comments. */
export default function Apply({ count, onSent }: ApplyProps) {
  const localize = useLocalize();
  const { canSend, sendMarks } = useSendMarks();

  const send = () => {
    sendMarks();
    onSent?.();
  };

  return (
    <Button size="sm" variant="submit" disabled={!canSend} onClick={send}>
      {localize(count === 1 ? 'com_ui_mark_apply' : 'com_ui_mark_apply_all')}
    </Button>
  );
}
