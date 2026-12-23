import { useCallback } from 'react';
import { useRecoilState } from 'recoil';
import { MARK_LIMITS } from 'librechat-data-provider';
import type { FileMark } from 'librechat-data-provider';
import store from '~/store';

/** The comments on parts of a file that wait to be sent in a conversation, in order. */
export default function usePendingMarks(conversationId: string) {
  const [marks, setMarks] = useRecoilState(store.pendingMarksByConvoId(conversationId));

  /** Adds a comment, or replaces the one at `index`. Comments past the limits are not added. */
  const save = useCallback(
    (mark: FileMark, index?: number | null) =>
      setMarks((prev) => {
        if (index != null && index < prev.length) {
          return prev.map((existing, i) => (i === index ? mark : existing));
        }
        const otherFile = prev.length > 0 && prev[0].file_id !== mark.file_id;
        return otherFile || prev.length >= MARK_LIMITS.marks ? prev : [...prev, mark];
      }),
    [setMarks],
  );

  const remove = useCallback(
    (index: number) => setMarks((prev) => prev.filter((_, i) => i !== index)),
    [setMarks],
  );

  return { marks, save, remove };
}
