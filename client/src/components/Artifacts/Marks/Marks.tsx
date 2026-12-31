import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRecoilValue } from 'recoil';
import { createPortal } from 'react-dom';
import { Button } from '@librechat/client';
import { Highlighter } from 'lucide-react';
import {
  Constants,
  MARK_LIMITS,
  parseMarkLabels,
  isAgentsEndpoint,
  getChangeHighlights,
} from 'librechat-data-provider';
import type { MarkPin, FileMark, MarkRefusal, MarkHighlight } from 'librechat-data-provider';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react';
import type { MutableRefObject } from 'react';
import type { FileVersions } from '~/hooks/Artifacts/useFileVersions';
import type { MarkSelection } from '~/hooks/Artifacts/useMarkChannel';
import type { CommentPlace } from '~/utils/marks';
import type { TranslationKeys } from '~/hooks';
import type { Artifact } from '~/common';
import { getPlace, getPlaceLabel, isCommentKind, isCommentPlace } from '~/utils/marks';
import { useArtifactsContext } from '~/Providers/ArtifactsContext';
import usePendingMarks from '~/hooks/Artifacts/usePendingMarks';
import useAgentRunsCode from '~/hooks/Agents/useAgentRunsCode';
import useMarkChannel from '~/hooks/Artifacts/useMarkChannel';
import { useLocalize } from '~/hooks';
import Comment from './Comment';
import Results from './Results';
import Waiting from './Waiting';
import store from '~/store';
import Undo from './Undo';

type Draft = {
  place: CommentPlace;
  note: string;
  /** Position of the waiting comment being edited; null for a new one. */
  index: number | null;
};

const NO_PINS: MarkPin[] = [];
const NO_HIGHLIGHTS: MarkHighlight[] = [];

const REFUSAL_KEYS: Record<MarkRefusal, TranslationKeys> = {
  several_paragraphs: 'com_ui_mark_refused_several_paragraphs',
  outside_body: 'com_ui_mark_refused_outside_body',
  too_long: 'com_ui_mark_refused_too_long',
};

interface MarksProps {
  artifact: Artifact;
  versions: FileVersions;
  previewRef: MutableRefObject<SandpackPreviewRef | undefined>;
  /** Where in the panel's header the Show changes button goes. */
  headerSlot: HTMLElement | null;
}

/**
 * Lets the user comment on the part of the previewed file they selected, and send one or many such
 * comments; then shows what became of the comments that asked for the version on
 * show. The page offers its Comment button whenever a comment can be made, which is on the current
 * version only. Mount it with the file's id as `key`, so nothing carries over between files, and
 * outside shared conversations only: it sends through the chat's own form.
 */
export default function Marks({ artifact, versions, previewRef, headerSlot }: MarksProps) {
  const localize = useLocalize();
  const fileId = artifact.download?.file_id ?? '';
  const { conversationId } = useArtifactsContext();
  const { marks, save, remove } = usePendingMarks(conversationId ?? Constants.NEW_CONVO);
  const { ready, kinds, selection, refused, send } = useMarkChannel({
    previewRef,
    content: versions.page?.content,
  });

  const endpoint = useRecoilValue(store.effectiveEndpointByIndex(0));
  const agentId = useRecoilValue(store.conversationAgentIdByIndex(0));
  const agentRunsCode = useAgentRunsCode(isAgentsEndpoint(endpoint) ? agentId : null);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [hasCommented, setHasCommented] = useState(false);
  /** The version whose changes the user chose not to have outlined. */
  const [plainVersion, setPlainVersion] = useState<number | null>(null);
  const [focusRequests, setFocusRequests] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const returnFocusRef = useRef<Element | null>(null);
  const handledSelectionRef = useRef<MarkSelection | null>(null);

  const { isOn: isFileOn, page, viewed, shown } = versions;
  const canMark = isFileOn && agentRunsCode && viewed == null && ready && kinds.some(isCommentKind);
  const isMarking = canMark && !versions.isRestoring;
  const isOtherFile = marks.length > 0 && marks[0].file_id !== fileId;
  const fileMarks = useMemo(() => (isOtherFile ? [] : marks), [isOtherFile, marks]);

  const commentLabel = localize('com_ui_mark_comment');
  useEffect(
    () => send({ type: 'mode', on: isMarking, labels: parseMarkLabels({ comment: commentLabel }) }),
    [isMarking, commentLabel, send],
  );

  const draftPlace = canMark && draft != null ? draft.place : null;
  useEffect(() => send({ type: 'draft', mark: draftPlace }), [draftPlace, send]);

  const pins = useMemo<MarkPin[]>(
    () =>
      viewed != null ? NO_PINS : fileMarks.map((mark, index) => ({ number: index + 1, mark })),
    [fileMarks, viewed],
  );
  useEffect(() => send({ type: 'pins', items: pins }), [pins, send]);

  const results = isFileOn && page != null && shown?.marks?.length ? shown.marks : null;
  const highlights = useMemo(
    () => (isFileOn && shown ? getChangeHighlights(shown) : NO_HIGHLIGHTS),
    [isFileOn, shown],
  );
  const showsChanges = highlights.length > 0 && plainVersion !== shown?.version;
  /** Sent for every new page too, since the channel drops the outlines of the last one. */
  useEffect(
    () => send({ type: 'highlight', items: showsChanges ? highlights : NO_HIGHLIGHTS }),
    [page?.content, highlights, showsChanges, send],
  );

  useEffect(() => {
    if (!isMarking || handledSelectionRef.current === selection) {
      return;
    }
    handledSelectionRef.current = selection;
    if (selection == null) {
      setDraft((prev) => (prev?.index == null && prev?.note.trim() === '' ? null : prev));
      return;
    }
    const { mark, commit } = selection;
    if (!commit || !isCommentPlace(mark)) {
      return;
    }
    setDraft((prev) => ({ note: '', index: null, ...prev, place: mark }));
    setFocusRequests((count) => count + 1);
  }, [isMarking, selection]);

  useEffect(() => {
    if (focusRequests === 0) {
      return;
    }
    const { activeElement } = document;
    if (activeElement !== textareaRef.current && activeElement !== document.body) {
      returnFocusRef.current = activeElement;
    }
    textareaRef.current?.focus();
  }, [focusRequests]);

  const focusPreview = useCallback(
    () => previewRef.current?.getClient()?.iframe.focus(),
    [previewRef],
  );

  const closeDraft = useCallback(() => {
    const opener = returnFocusRef.current;
    returnFocusRef.current = null;
    setDraft(null);
    if (opener instanceof HTMLElement && opener.isConnected) {
      opener.focus();
      return;
    }
    focusPreview();
  }, [focusPreview]);

  if (!canMark && !results) {
    return null;
  }

  /**
   * The page scrolls to a waiting comment before a change with the same number, and an unchanged
   * place has no outline at all, so the results' places stand in for the pins while it scrolls.
   */
  const showResult = (index: number) => {
    send({
      type: 'pins',
      items: (results ?? []).map((mark, i) => ({ number: i + 1, mark })),
    });
    send({ type: 'focus', number: index + 1 });
    send({ type: 'pins', items: pins });
  };

  const saveDraft = () => {
    if (!draft) {
      return;
    }
    const mark: FileMark = {
      ...draft.place,
      file_id: fileId,
      note: draft.note.trim(),
      label: getPlaceLabel(draft.place),
    };
    save(mark, draft.index);
    setHasCommented(true);
    closeDraft();
  };

  const editMark = (index: number) => {
    const mark = fileMarks[index];
    if (!mark || !isCommentPlace(mark)) {
      return;
    }
    setDraft({ place: getPlace(mark), note: mark.note ?? '', index });
    setFocusRequests((count) => count + 1);
  };

  const removeMark = (index: number) => {
    remove(index);
    setDraft((prev) => (prev?.index == null ? prev : null));
    focusPreview();
  };

  let blocked: string | undefined;
  if (isOtherFile) {
    blocked = localize('com_ui_mark_other_file');
  } else if (draft?.index == null && fileMarks.length >= MARK_LIMITS.marks) {
    blocked = localize('com_ui_mark_limit', { 0: MARK_LIMITS.marks });
  }

  const isIdle = draft == null && marks.length === 0 && results == null;
  const refusal = isMarking ? refused : null;
  const showsHint = canMark && isIdle && !hasCommented && refusal == null;
  const waiting = canMark && fileMarks.length > 0 ? fileMarks : null;
  const openDraft = canMark ? draft : null;
  const showsToggle = highlights.length > 0 && page != null;

  return (
    <>
      {headerSlot != null &&
        showsToggle &&
        createPortal(
          <Button
            size="sm"
            variant={showsChanges ? 'secondary' : 'ghost'}
            aria-pressed={showsChanges}
            onClick={() => setPlainVersion(showsChanges ? (shown?.version ?? null) : null)}
          >
            <Highlighter size={16} aria-hidden="true" />
            {localize('com_ui_mark_show_changes')}
          </Button>,
          headerSlot,
        )}
      {(openDraft != null ||
        waiting != null ||
        results != null ||
        refusal != null ||
        showsHint) && (
        <div className="border-border-light bg-surface-primary-alt flex max-h-[45%] flex-shrink-0 flex-col gap-3 overflow-y-auto border-t p-3 text-sm">
          {showsHint && (
            <p className="text-text-secondary">
              {localize(kinds.includes('text') ? 'com_ui_mark_hint_text' : 'com_ui_mark_hint')}
            </p>
          )}
          {refusal != null && (
            <p role="alert" className="text-text-primary">
              {localize(REFUSAL_KEYS[refusal.reason], { 0: MARK_LIMITS.text })}
            </p>
          )}
          {openDraft != null && (
            <Comment
              label={getPlaceLabel(openDraft.place)}
              title={openDraft.place.kind === 'text' ? openDraft.place.quote : undefined}
              note={openDraft.note}
              isEdit={openDraft.index != null}
              blocked={blocked}
              textareaRef={textareaRef}
              onChange={(note) => setDraft({ ...openDraft, note })}
              onSave={saveDraft}
              onSent={focusPreview}
              onCancel={closeDraft}
            />
          )}
          {waiting != null && (
            <Waiting
              marks={waiting}
              onShow={(index) => send({ type: 'focus', number: index + 1 })}
              onEdit={editMark}
              onRemove={removeMark}
            />
          )}
          {results != null && shown != null && (
            <Results
              version={shown}
              marks={results}
              onShow={showResult}
              action={
                viewed == null && (
                  <Undo
                    previous={versions.previous}
                    isRestoring={versions.isRestoring}
                    restore={versions.restore}
                  />
                )
              }
            />
          )}
        </div>
      )}
    </>
  );
}
