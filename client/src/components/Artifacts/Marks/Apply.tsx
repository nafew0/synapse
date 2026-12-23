import { Button } from '@librechat/client';
import useSendMarks from '~/hooks/Artifacts/useSendMarks';
import { useLocalize } from '~/hooks';

/** Sends the waiting comments. */
export default function Apply({ count }: { count: number }) {
  const localize = useLocalize();
  const { canSend, sendMarks } = useSendMarks();

  return (
    <Button size="sm" variant="submit" disabled={!canSend} onClick={sendMarks}>
      {localize(count === 1 ? 'com_ui_mark_apply' : 'com_ui_mark_apply_all')}
    </Button>
  );
}
