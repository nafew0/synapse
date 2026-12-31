import { useCallback } from 'react';
import { useAtom } from 'jotai';
import { MARK_LIMITS } from 'librechat-data-provider';
import { pendingMarksByConvoId } from '@librechat/chat/react';
import type { FileMark } from 'librechat-data-provider';
import { isSamePlace, joinNotes } from '~/utils/marks';

/** The comments on parts of a file that wait to be sent in a conversation, in order. */
export default function usePendingMarks(conversationId: string) {
  const [marks, setMarks] = useAtom(pendingMarksByConvoId(conversationId));

  /**
   * Adds a comment, or replaces the one at `index`. A second comment on the same place joins the
   * first, as the server would do, unless the note gets too long. Comments past the limits are not
   * added.
   */
  const save = useCallback(
    (mark: FileMark, index?: number | null) =>
      setMarks((prev) => {
        if (index != null && index < prev.length) {
          return prev.map((existing, i) => (i === index ? mark : existing));
        }
        const otherFile = prev.length > 0 && prev[0].file_id !== mark.file_id;
        const same = otherFile ? -1 : prev.findIndex((existing) => isSamePlace(existing, mark));
        const note = joinNotes(prev[same]?.note, mark.note);
        if (same >= 0 && note.length <= MARK_LIMITS.note) {
          return prev.map((existing, i) => (i === same ? { ...existing, note } : existing));
        }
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
