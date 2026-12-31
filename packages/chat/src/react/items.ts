import { useMemo, useCallback } from 'react';
import { useAtom } from 'jotai';
import type { FileMark } from 'librechat-data-provider';
import {
  pendingMarksByConvoId,
  pendingQuotesByConvoId,
  pendingManualSkillsByConvoId,
} from './composer';

export type ComposerItemKind = 'quote' | 'mark' | 'skill';

/**
 * One piece of context staged for the next submission.
 *
 * Files are deliberately not here: they carry upload progress, previews and
 * their own delete-or-abort semantics, and `FileRow` already renders them as
 * cards. This covers the sources whose whole content is a line of text.
 */
export interface ComposerItem {
  id: string;
  kind: ComposerItemKind;
  label: string;
  /** Full text for the tooltip when `label` is truncated in the chip. */
  title: string;
  remove: () => void;
  /** The staged comment and its position, which the chip and its remove control name. */
  mark?: FileMark;
  number?: number;
}

/**
 * Merges the staged-text sources into a single ordered list in one pass each,
 * so the tray renders one homogeneous list instead of a row per source.
 *
 * `includeQuotes` is false on the endpoints whose client path cannot transmit
 * an excerpt: showing a quote as staged there promises something the send
 * would silently drop. `includeMarks` is on only where the chat's model takes comments on parts of
 * a file.
 */
export default function useComposerItems(
  conversationId: string,
  includeQuotes = true,
  includeMarks = false,
): ComposerItem[] {
  const [quotes, setQuotes] = useAtom(pendingQuotesByConvoId(conversationId));
  const [marks, setMarks] = useAtom(pendingMarksByConvoId(conversationId));
  const [skills, setSkills] = useAtom(pendingManualSkillsByConvoId(conversationId));

  const removeQuoteAt = useCallback(
    (index: number) => setQuotes((prev) => prev.filter((_, i) => i !== index)),
    [setQuotes],
  );
  const removeMarkAt = useCallback(
    (index: number) => setMarks((prev) => prev.filter((_, i) => i !== index)),
    [setMarks],
  );
  const removeSkill = useCallback(
    (name: string) => setSkills((prev) => prev.filter((skill) => skill !== name)),
    [setSkills],
  );

  return useMemo(() => {
    const items: ComposerItem[] = [];

    /* Keyed by content, with the index only breaking ties between two
       identical excerpts: an index in every id rewrote the ids of everything
       after a removal, remounting those chips and dropping focus. */
    const seen = new Map<string, number>();
    for (let i = 0; includeQuotes && i < quotes.length; i++) {
      const text = quotes[i];
      const repeat = seen.get(text) ?? 0;
      seen.set(text, repeat + 1);
      items.push({
        id: `quote:${JSON.stringify([text, repeat])}`,
        kind: 'quote',
        label: text,
        title: text,
        remove: () => removeQuoteAt(i),
      });
    }

    for (let i = 0; includeMarks && i < marks.length; i++) {
      const mark = marks[i];
      items.push({
        id: `mark:${i}`,
        kind: 'mark',
        label: mark.note ?? '',
        title: mark.note ?? '',
        mark,
        number: i + 1,
        remove: () => removeMarkAt(i),
      });
    }

    for (const name of skills) {
      items.push({
        id: `skill:${name}`,
        kind: 'skill',
        label: name,
        title: name,
        remove: () => removeSkill(name),
      });
    }

    return items;
  }, [
    marks,
    quotes,
    skills,
    includeMarks,
    includeQuotes,
    removeMarkAt,
    removeQuoteAt,
    removeSkill,
  ]);
}
