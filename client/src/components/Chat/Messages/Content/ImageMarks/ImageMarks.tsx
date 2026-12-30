import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MARK_LIMITS } from 'librechat-data-provider';
import { Button, TooltipAnchor } from '@librechat/client';
import { Highlighter, MessageSquarePlus } from 'lucide-react';
import type { FileVersionInfo } from 'librechat-data-provider';
import type { RefObject } from 'react';
import type { AreaRect } from '~/hooks/Artifacts/useDrawArea';
import type { MarkingState } from './state';
import { ArtifactsProvider } from '~/Providers/ArtifactsContext';
import usePendingMarks from '~/hooks/Artifacts/usePendingMarks';
import useImageMarks from '~/hooks/Artifacts/useImageMarks';
import Comment from '~/components/Artifacts/Marks/Comment';
import Results from '~/components/Artifacts/Marks/Results';
import Waiting from '~/components/Artifacts/Marks/Waiting';
import useDrawArea from '~/hooks/Artifacts/useDrawArea';
import { useLocalize } from '~/hooks';
import { NOT_MARKING } from './state';
import { cn } from '~/utils';
import Area from './Area';

type Draft = {
  rect: AreaRect;
  note: string;
  /** Position of the waiting comment being edited; null for a new one. */
  index: number | null;
  /** The comment box is open; before that, only the Comment button is shown. */
  isOpen: boolean;
};

type Shown = { list: 'waiting' | 'results'; index: number };

const WHOLE_PICTURE: AreaRect = [0, 0, 1, 1];

interface ImageMarksProps {
  fileId: string;
  type?: string;
  version?: FileVersionInfo;
  zoom: number;
  imageRef: RefObject<HTMLImageElement>;
  containerRef: RefObject<HTMLElement>;
  /** Lies over the picture and moves with it. */
  layerSlot: HTMLElement | null;
  headerSlot: HTMLElement | null;
  resetZoom: () => void;
  onChange: (state: MarkingState) => void;
  onClose: () => void;
}

/**
 * Lets the user draw boxes on the picture in the dialog, comment on them and send the comments;
 * then shows what became of the comments that asked for the picture.
 */
export default function ImageMarks({
  fileId,
  type,
  version,
  zoom,
  imageRef,
  containerRef,
  layerSlot,
  headerSlot,
  resetZoom,
  onChange,
  onClose,
}: ImageMarksProps) {
  const localize = useLocalize();
  const { isOn, canMark, conversationId } = useImageMarks(type);
  const { marks, save, remove } = usePendingMarks(conversationId);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [isPlain, setIsPlain] = useState(false);
  const [hasCommented, setHasCommented] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commentRef = useRef<HTMLButtonElement>(null);

  const isOtherFile = marks.length > 0 && marks[0].file_id !== fileId;
  const waiting = useMemo(
    () => (canMark && !isOtherFile ? marks : []),
    [canMark, isOtherFile, marks],
  );
  const results = isOn && version?.marks?.length ? version.marks : null;

  const handleDraw = useCallback((rect: AreaRect | null) => {
    setShown(null);
    setDraft((prev) => {
      if (rect == null) {
        return prev?.isOpen ? prev : null;
      }
      return { note: '', index: null, isOpen: false, ...prev, rect };
    });
  }, []);
  const drawing = useDrawArea({
    containerRef,
    imageRef,
    isOn: canMark,
    isZoomed: zoom > 1,
    onDraw: handleDraw,
  });

  const openDraft = canMark ? draft : null;
  const hasBox = openDraft != null;
  const isBusy = hasBox || drawing != null;
  const hasPanel = openDraft?.isOpen === true || waiting.length > 0 || results != null;

  useEffect(() => onChange({ canMark, isBusy, hasPanel }), [canMark, isBusy, hasPanel, onChange]);
  useEffect(() => () => onChange(NOT_MARKING), [onChange]);

  const isCommenting = openDraft?.isOpen === true;
  useEffect(() => {
    if (isCommenting) {
      textareaRef.current?.focus();
    }
  }, [isCommenting, draft?.index]);

  /** Focus goes to the Comment button of a new box, so that Enter opens the comment. */
  useEffect(() => {
    if (hasBox && !isCommenting) {
      commentRef.current?.focus({ preventScroll: true });
    }
  }, [hasBox, isCommenting, draft?.rect]);

  useEffect(() => {
    if (!hasBox) {
      return;
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        setDraft(null);
      }
    };
    document.addEventListener('keydown', onEscape);
    return () => document.removeEventListener('keydown', onEscape);
  }, [hasBox]);

  if (!isOn) {
    return null;
  }

  const show = (next: Shown) => {
    setShown(next);
    resetZoom();
  };

  const saveDraft = () => {
    if (!draft) {
      return;
    }
    const { rect, note, index } = draft;
    save({ kind: 'area', page: 1, rect, file_id: fileId, note: note.trim() }, index);
    setHasCommented(true);
    setDraft(null);
  };

  const editMark = (index: number) => {
    const mark = waiting[index];
    if (mark?.kind !== 'area') {
      return;
    }
    setShown(null);
    setDraft({ rect: mark.rect, note: mark.note ?? '', index, isOpen: true });
  };

  const removeMark = (index: number) => {
    remove(index);
    setShown(null);
    setDraft((prev) => (prev?.index == null ? prev : null));
  };

  const commentOnWhole = () => {
    setShown(null);
    setDraft((prev) => ({ note: '', index: null, ...prev, rect: WHOLE_PICTURE, isOpen: true }));
  };

  let blocked: string | undefined;
  if (isOtherFile) {
    blocked = localize('com_ui_mark_other_file');
  } else if (draft?.index == null && marks.length >= MARK_LIMITS.marks) {
    blocked = localize('com_ui_mark_limit', { 0: MARK_LIMITS.marks });
  }

  const isMarking = isBusy || waiting.length > 0;
  const draftNumber = (openDraft?.index ?? waiting.length) + 1;
  const draftRect = drawing ?? openDraft?.rect;
  const showsHint = canMark && !isMarking && marks.length === 0 && !results && !hasCommented;
  const isResultShown = (index: number) => shown?.list === 'results' && shown.index === index;

  const layer = (
    <>
      {results?.map((mark, index) =>
        mark.kind === 'area' && (isResultShown(index) || (!isPlain && !isMarking)) ? (
          <Area
            key={`result-${index}`}
            rect={mark.rect}
            number={index + 1}
            zoom={zoom}
            isDashed={mark.result !== 'done'}
            isFocused={isResultShown(index)}
          />
        ) : null,
      )}
      {waiting.map((mark, index) =>
        mark.kind === 'area' && index !== openDraft?.index ? (
          <Area
            key={`waiting-${index}`}
            rect={mark.rect}
            number={index + 1}
            zoom={zoom}
            isFocused={shown?.list === 'waiting' && shown.index === index}
          />
        ) : null,
      )}
      {draftRect && (
        <Area rect={draftRect} number={draftNumber} zoom={zoom} isFocused={isCommenting}>
          {hasBox && !isCommenting && drawing == null && (
            <Button
              ref={commentRef}
              size="sm"
              variant="ghost"
              className="m-1 bg-black/90 text-white hover:bg-black hover:text-white"
              onClick={() => setDraft((prev) => prev && { ...prev, isOpen: true })}
            >
              {localize('com_ui_mark_comment')}
            </Button>
          )}
        </Area>
      )}
    </>
  );

  const header = (
    <>
      {results && (
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={!isPlain}
          className={cn('text-white hover:bg-white/10 hover:text-white', !isPlain && 'bg-white/10')}
          onClick={() => {
            setShown(null);
            setIsPlain(!isPlain);
          }}
        >
          <Highlighter size={16} aria-hidden="true" />
          {localize('com_ui_mark_show_changes')}
        </Button>
      )}
      {canMark && (
        <TooltipAnchor
          description={localize('com_ui_mark_comment_whole')}
          render={
            <Button
              variant="ghost"
              className="h-10 w-10 p-0 text-white hover:bg-white/10"
              aria-label={localize('com_ui_mark_comment_whole')}
              onClick={commentOnWhole}
            >
              <MessageSquarePlus className="size-5" aria-hidden="true" />
            </Button>
          }
        />
      )}
    </>
  );

  return (
    <>
      {layerSlot && createPortal(layer, layerSlot)}
      {headerSlot && createPortal(header, headerSlot)}
      {showsHint && (
        <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 w-max max-w-[90vw] -translate-x-1/2 rounded-lg bg-black/90 px-3 py-1.5 text-center text-sm text-white [@media(pointer:coarse)]:hidden">
          {localize(zoom > 1 ? 'com_ui_mark_hint_image_zoomed' : 'com_ui_mark_hint_image')}
        </p>
      )}
      {hasPanel && (
        <div className="absolute inset-x-4 bottom-4 z-20 flex max-h-[45%] flex-col gap-3 overflow-y-auto rounded-lg border border-border-light bg-surface-primary p-3 text-sm text-text-primary sm:bottom-auto sm:right-auto sm:top-16 sm:max-h-[calc(100%-5rem)] sm:w-72">
          {(isCommenting || waiting.length > 0) && (
            <ArtifactsProvider>
              {isCommenting && openDraft && (
                <Comment
                  label={localize('com_ui_mark_area', { 0: draftNumber })}
                  note={openDraft.note}
                  isEdit={openDraft.index != null}
                  blocked={blocked}
                  textareaRef={textareaRef}
                  onChange={(note) => setDraft({ ...openDraft, note })}
                  onSave={saveDraft}
                  onSent={onClose}
                  onCancel={() => setDraft(null)}
                />
              )}
              {waiting.length > 0 && (
                <Waiting
                  marks={waiting}
                  onShow={(index) => show({ list: 'waiting', index })}
                  onEdit={editMark}
                  onRemove={removeMark}
                  onSent={onClose}
                />
              )}
            </ArtifactsProvider>
          )}
          {results && version && (
            <Results
              picture
              version={version}
              marks={results}
              onShow={(index) => show({ list: 'results', index })}
            />
          )}
        </div>
      )}
    </>
  );
}
