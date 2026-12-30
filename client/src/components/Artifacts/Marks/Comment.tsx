import { useEffect, useId, useRef } from 'react';
import { Button, Textarea } from '@librechat/client';
import { MARK_LIMITS } from 'librechat-data-provider';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import useSendMarks from '~/hooks/Artifacts/useSendMarks';
import { useLocalize } from '~/hooks';

/** The number of characters left is shown from here down. */
const REMAINING_SHOWN_FROM = 50;

interface CommentProps {
  /** The marked part, such as `Sheet1!B2:D9`. */
  label: string;
  /** The whole of a shortened label. */
  title?: string;
  note: string;
  /** The comment is already waiting and is being changed. */
  isEdit: boolean;
  /** Why this part cannot be commented on now; shown in place of the text box. */
  blocked?: string;
  textareaRef: RefObject<HTMLTextAreaElement>;
  onChange: (note: string) => void;
  /** Keeps the comment, to be sent with the others. */
  onSave: () => void;
  /** Called after the comment is kept and every waiting one is sent. */
  onSent: () => void;
  onCancel: () => void;
}

/** The box where the user says what should change in the part they selected. */
export default function Comment({
  label,
  title,
  note,
  isEdit,
  blocked,
  textareaRef,
  onChange,
  onSave,
  onSent,
  onCancel,
}: CommentProps) {
  const localize = useLocalize();
  const id = useId();
  const { canSend, sendMarks } = useSendMarks();
  const boxRef = useRef<HTMLDivElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  /** A native listener, because the mobile panel closes itself on Escape with one further up. */
  useEffect(() => {
    const box = boxRef.current;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCancelRef.current();
    };
    box?.addEventListener('keydown', onEscape);
    return () => box?.removeEventListener('keydown', onEscape);
  }, []);

  const canSave = blocked == null && note.trim().length > 0;
  const remaining = MARK_LIMITS.note - note.length;

  const sendNow = () => {
    onSave();
    sendMarks();
    onSent();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    if (canSave) {
      onSave();
    }
  };

  return (
    <div ref={boxRef} className="flex flex-col gap-2" data-testid="mark-comment">
      <label
        htmlFor={id}
        title={title}
        className="break-words text-sm text-text-secondary"
        aria-live="polite"
      >
        {localize('com_ui_mark_note_label', { 0: label })}
      </label>
      {blocked == null ? (
        <Textarea
          id={id}
          ref={textareaRef}
          value={note}
          maxLength={MARK_LIMITS.note}
          placeholder={localize('com_ui_mark_note_placeholder')}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      ) : (
        <p role="alert" className="text-sm text-text-primary">
          {blocked}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {blocked == null && remaining <= REMAINING_SHOWN_FROM && (
          <span role="status" className="mr-auto text-xs text-text-secondary">
            {localize('com_ui_mark_remaining', { 0: remaining })}
          </span>
        )}
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {localize('com_ui_cancel')}
        </Button>
        {blocked == null && (
          <>
            <Button size="sm" variant="secondary" onClick={onSave} disabled={!canSave}>
              {localize(isEdit ? 'com_ui_save' : 'com_ui_add')}
            </Button>
            <Button size="sm" variant="submit" onClick={sendNow} disabled={!canSave || !canSend}>
              {localize('com_ui_send_now')}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
