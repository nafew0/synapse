import { atom } from 'jotai';
import { atomFamily } from 'jotai/utils';
import { Constants, LocalStorageKeys, fileMarksSchema } from 'librechat-data-provider';
import type { PrimitiveAtom, SetStateAction, WritableAtom, createStore } from 'jotai';
import type { FileMark, TMessage } from 'librechat-data-provider';
import type { Family } from './steer/family';

/** Unsaved split panes share the sentinel conversation id, so include the pane
 * index until a durable id exists. Saved conversations keep their stable id. */
export const getReasoningStateKey = (
  conversationId: string | null | undefined,
  index: string | number,
): string =>
  conversationId == null || conversationId === '' || conversationId === Constants.NEW_CONVO
    ? `${Constants.NEW_CONVO}:${index}`
    : conversationId;

/** One-shot reasoning selection owned by the composer for its next full turn. */
export const pendingReasoningOverrideFamily: Family<
  TMessage['reasoningOverride'],
  PrimitiveAtom<TMessage['reasoningOverride']>
> = atomFamily((_conversationId: string) => atom<TMessage['reasoningOverride']>(undefined));

/**
 * Per-conversation queue of skill names the user invoked manually via the
 * `$` popover for the next submission. Structured channel that the submit
 * pipeline (`useChatFunctions.ask`) drains and pins onto the user message's
 * `manualSkills` field (also echoed at the top of the payload for the
 * runtime resolver), then resets to `[]`. Compose-time chips above the
 * textarea read this atom directly so users see (and can dismiss) their
 * current selection before hitting send.
 */
export const pendingManualSkillsByConvoId: Family<string[]> = atomFamily(
  (_conversationId: string) => atom<string[]>([]),
);

/**
 * Per-conversation queue of verbatim excerpts the user quoted via the
 * "Add to chat" selection popup for the next submission. The submit pipeline
 * (`useChatFunctions.ask`) drains this onto the user message's `quotes` field
 * (which the backend merges into the model-facing text and persists for the
 * `MessageQuotes` UI), then resets to `[]`. Compose-time chips above the
 * textarea read this atom directly so users can see and dismiss each quote
 * before sending.
 */
export const pendingQuotesByConvoId: Family<string[]> = atomFamily((_conversationId: string) =>
  atom<string[]>([]),
);

/** Comments saved by an earlier visit; anything unreadable or over the limits is dropped. */
function readPendingMarks(key: string): FileMark[] {
  try {
    const parsed = fileMarksSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? '[]'));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** Storage may be full or blocked; the comments then last until the page is closed. */
function savePendingMarks(key: string, marks: FileMark[]): void {
  try {
    if (marks.length === 0) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(marks));
  } catch {
    return;
  }
}

type PendingMarksAtom = WritableAtom<FileMark[], [SetStateAction<FileMark[]>], void>;

/**
 * Per-conversation comments on parts of a file, waiting to be sent. The submit pipeline moves them
 * onto the user message's `marks` field, as with quotes. They are written one at a time while
 * reading a file, so unlike quotes they are also kept in localStorage and survive a reload.
 */
export const pendingMarksByConvoId: Family<FileMark[], PendingMarksAtom> = atomFamily(
  (conversationId: string): PendingMarksAtom => {
    const key = `${LocalStorageKeys.PENDING_MARKS}${conversationId}`;
    const marksAtom = atom<FileMark[]>(readPendingMarks(key));
    return atom(
      (get) => get(marksAtom),
      (get, set, update: SetStateAction<FileMark[]>) => {
        const marks = typeof update === 'function' ? update(get(marksAtom)) : update;
        set(marksAtom, marks);
        savePendingMarks(key, marks);
      },
    );
  },
);

/** Release every staged reasoning selection except the `keep` keys. A selection
 * survives navigation by design, so members of conversations no longer on
 * screen still hold one; clearing only the mounted panes would carry them
 * across a sign-out. */
export const clearPendingReasoningOverrides = (
  jotaiStore: ReturnType<typeof createStore>,
  keep: ReadonlySet<string> = new Set(),
): void => {
  for (const key of Array.from(pendingReasoningOverrideFamily.getParams())) {
    if (keep.has(key)) {
      continue;
    }
    jotaiStore.set(pendingReasoningOverrideFamily(key), undefined);
    pendingReasoningOverrideFamily.remove(key);
  }
};

/** Release every staged quote, file comment and manual skill pick except under the `keep`
 * keys. Like a reasoning selection, they survive navigation, so conversations
 * no longer on screen still hold some; clearing only the mounted panes would
 * carry them across a sign-out. */
export const clearPendingComposerContext = (
  jotaiStore: ReturnType<typeof createStore>,
  keep: ReadonlySet<string> = new Set(),
): void => {
  for (const family of [pendingQuotesByConvoId, pendingManualSkillsByConvoId]) {
    for (const key of Array.from(family.getParams())) {
      if (keep.has(key)) {
        continue;
      }
      jotaiStore.set(family(key), []);
      family.remove(key);
    }
  }
  for (const key of Array.from(pendingMarksByConvoId.getParams())) {
    if (keep.has(key)) {
      continue;
    }
    jotaiStore.set(pendingMarksByConvoId(key), []);
    pendingMarksByConvoId.remove(key);
  }
};
