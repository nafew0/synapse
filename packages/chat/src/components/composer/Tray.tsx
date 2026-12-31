import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquareText, TextQuote } from 'lucide-react';
import { cn, SectionIcons, useLocalize, useMediaQuery } from '@librechat/client';
import type { Dispatch, MemoExoticComponent, SetStateAction } from 'react';
import type { FileMapSetter } from '../../react/files';
import type { ComposerItem } from '../../react/items';
import type { ExtendedFile } from '../../core/files';
import type { FileRowProps } from './files/FileRow';
import { getFullLabel, getMarkLabel } from '../../core/marks';
import FileRow from './files/FileRow';
import Chip from './bar/Chip';

const KIND_REMOVE_KEY = {
  quote: 'com_ui_remove_quote',
  mark: 'com_ui_mark_remove',
  skill: 'com_ui_remove_skill',
} as const;

const getKindIcon = (kind: ComposerItem['kind']) => {
  if (kind === 'skill') {
    return SectionIcons.skills;
  }
  return kind === 'mark' ? MessageSquareText : TextQuote;
};

/** A file comment's chip names the part of the file it is on before what was asked. */
const getChipText = (
  { label, title, mark, number = 1 }: ComposerItem,
  localize: ReturnType<typeof useLocalize>,
): Pick<ComposerItem, 'label' | 'title'> => {
  if (!mark) {
    return { label, title };
  }
  const place = getMarkLabel(mark, number, localize);
  const withNote = (name?: string) => [name, mark.note].filter(Boolean).join(': ');
  return {
    label: `${number}. ${withNote(place)}`,
    title: withNote(getFullLabel(mark) ?? place),
  };
};

/** Bounded fallback so an exiting chip row always unmounts when `transitionend` cannot fire (jsdom, background tab). */
const CLOSE_FALLBACK_MS = 260;

/** `inert` as an attribute: React 18's types do not declare it. */
const INERT: Record<string, string> = { inert: '' };

type ChipRowPhase = 'closed' | 'entering' | 'open' | 'closing';

interface ItemChipProps {
  item: ComposerItem;
  exiting?: boolean;
  animateEnter?: boolean;
  onRemove: () => void;
}

function ItemChip({
  item,
  exiting = false,
  animateEnter = false,
  onRemove,
}: ItemChipProps): React.JSX.Element {
  const localize = useLocalize();
  const Icon = getKindIcon(item.kind);
  const { label, title } = getChipText(item, localize);

  return (
    <Chip
      label={label}
      title={title}
      icon={<Icon className="h-4 w-4" aria-hidden="true" />}
      onRemove={onRemove}
      removeLabel={localize(KIND_REMOVE_KEY[item.kind], { 0: item.number ?? '' })}
      data-composer-chip-enter={animateEnter ? 'true' : undefined}
      data-testid={exiting ? undefined : `composer-chip-${item.kind}`}
    />
  );
}

export interface TrayProps {
  items: ComposerItem[];
  /** Staged uploads, rendered by `FileRow` with their own delete semantics. */
  files: Map<string, ExtendedFile>;
  setFiles: FileMapSetter;
  setFilesLoading: Dispatch<SetStateAction<boolean>>;
  /** Stops a part-done upload; the host owns the upload stack. */
  abortUpload?: (fileId?: string) => void;
  index: number;
  isPastedTextFile: (file: ExtendedFile) => boolean;
  isPasteActionPending: (file: ExtendedFile) => boolean;
  onEditPastedText: (file: ExtendedFile) => void;
  onMovePastedTextInline: (file: ExtendedFile) => void;
  /** Guarded focus restore after the last staged quote or file comment is dismissed. */
  focusComposer?: () => void;
  /** Host drawing for staged files; see `FileRow`'s `renderFile`. */
  renderFile?: FileRowProps['renderFile'];
  /** Resets chip-row transition state immediately when switching conversations. */
  resetKey?: string;
}

/**
 * The composer's staged-context region: file cards first, then the quote,
 * file comment and manual-skill pills. Queued and failed-steer rows live elsewhere (the Queue
 * rail and the thread, respectively).
 *
 * Files keep `FileRow` rather than being flattened into pills: the card is
 * where an image preview opens full size, where upload progress and the storage
 * source are drawn, and where aborting a part-done upload differs from deleting
 * a finished one.
 */
function Tray({
  items,
  files,
  setFiles,
  setFilesLoading,
  abortUpload,
  index,
  isPastedTextFile,
  isPasteActionPending,
  onEditPastedText,
  onMovePastedTextInline,
  focusComposer,
  renderFile,
  resetKey,
}: TrayProps): React.JSX.Element | null {
  const localize = useLocalize();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const focusTargetRef = useRef<{ kind: ComposerItem['kind']; index: number } | null>(null);
  const chipListRef = useRef<HTMLDivElement>(null);
  const collapseRef = useRef<HTMLDivElement>(null);

  const hasFiles = files.size > 0;
  const hasItems = items.length > 0;

  const [phase, setPhase] = useState<ChipRowPhase>(() => (hasItems ? 'open' : 'closed'));
  const [exitingItems, setExitingItems] = useState<ComposerItem[]>([]);
  const [lastNonEmptyItems, setLastNonEmptyItems] = useState<ComposerItem[]>(items);
  const [prevHasItems, setPrevHasItems] = useState(hasItems);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const [animateChips, setAnimateChips] = useState(false);

  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    setPrevHasItems(hasItems);
    setExitingItems([]);
    setLastNonEmptyItems(items);
    setPhase(hasItems ? 'open' : 'closed');
    setAnimateChips(false);
  } else if (hasItems !== prevHasItems) {
    setPrevHasItems(hasItems);
    if (hasItems) {
      setExitingItems([]);
      setLastNonEmptyItems(items);
      setAnimateChips(!reducedMotion);
      if (reducedMotion || phase === 'closing') {
        setPhase('open');
      } else {
        setPhase('entering');
      }
    } else if (reducedMotion || phase === 'entering' || phase === 'closed') {
      setExitingItems([]);
      setPhase('closed');
    } else {
      setExitingItems(lastNonEmptyItems);
      setPhase('closing');
    }
  } else if (reducedMotion && (phase === 'entering' || phase === 'closing')) {
    setExitingItems([]);
    setPhase(hasItems ? 'open' : 'closed');
  } else if (hasItems && items !== lastNonEmptyItems) {
    setLastNonEmptyItems(items);
    if (!animateChips && !reducedMotion) {
      setAnimateChips(true);
    }
  }

  useEffect(() => {
    if (phase !== 'entering') {
      return;
    }
    let innerFrame = 0;
    const outerFrame = requestAnimationFrame(() => {
      innerFrame = requestAnimationFrame(() => setPhase('open'));
    });
    return () => {
      cancelAnimationFrame(outerFrame);
      if (innerFrame !== 0) {
        cancelAnimationFrame(innerFrame);
      }
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== 'closing') {
      return;
    }
    const element = collapseRef.current;
    const finish = () => {
      setExitingItems([]);
      setPhase('closed');
    };
    const handleEnd = (event: TransitionEvent) => {
      if (!element || event.target !== element || event.propertyName !== 'grid-template-rows') {
        return;
      }
      if (element.getBoundingClientRect().height > 1) {
        return;
      }
      finish();
    };
    element?.addEventListener('transitionend', handleEnd);
    const timer = window.setTimeout(finish, CLOSE_FALLBACK_MS);
    return () => {
      element?.removeEventListener('transitionend', handleEnd);
      window.clearTimeout(timer);
    };
  }, [phase]);

  useEffect(() => {
    const target = focusTargetRef.current;
    if (target == null) {
      return;
    }
    focusTargetRef.current = null;
    const buttons = chipListRef.current?.querySelectorAll<HTMLButtonElement>(
      `[data-testid="composer-chip-${target.kind}"] button`,
    );
    if (buttons?.length) {
      buttons[Math.min(target.index, buttons.length - 1)].focus();
    }
  }, [items]);

  const removeItem = useCallback(
    (item: ComposerItem) => {
      if (item.kind === 'skill') {
        item.remove();
        return;
      }
      const siblings = items.filter((candidate) => candidate.kind === item.kind);
      const index = siblings.findIndex((candidate) => candidate.id === item.id);
      item.remove();
      /* Every one is its own chip, so focus moves to a remaining one's remove
         control and only returns to the composer once the last one is gone. */
      if (siblings.length <= 1) {
        focusComposer?.();
        return;
      }
      focusTargetRef.current = { kind: item.kind, index };
    },
    [items, focusComposer],
  );

  const isClosing = phase === 'closing';
  const showChips = phase !== 'closed';
  const visibleItems = hasItems ? items : exitingItems;

  if (!hasFiles && !showChips) {
    return null;
  }

  return (
    <div data-testid="composer-tray" className={cn('flex flex-col px-2', hasFiles && 'pt-2')}>
      <FileRow
        files={files}
        setFiles={setFiles}
        abortUpload={abortUpload}
        setFilesLoading={setFilesLoading}
        index={index}
        isPastedTextFile={isPastedTextFile}
        isPasteActionPending={isPasteActionPending}
        onEditPastedText={onEditPastedText}
        onMovePastedTextInline={onMovePastedTextInline}
        renderFile={renderFile}
      />
      {showChips && (
        <div
          ref={collapseRef}
          data-composer-tray-chips={phase}
          aria-hidden={isClosing || undefined}
          {...(isClosing ? INERT : undefined)}
        >
          <div className="min-h-0 min-w-0 overflow-clip">
            <div
              ref={chipListRef}
              role={isClosing ? undefined : 'list'}
              aria-label={isClosing ? undefined : localize('com_ui_composer_staged_context')}
              className={cn('flex flex-wrap gap-1.5', hasFiles ? 'pt-1.5' : 'pt-2')}
            >
              {visibleItems.map((item) => (
                <ItemChip
                  key={item.id}
                  item={item}
                  exiting={isClosing}
                  animateEnter={animateChips && !isClosing}
                  onRemove={() => removeItem(item)}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const MemoTray: MemoExoticComponent<typeof Tray> = memo(Tray);

export default MemoTray;
