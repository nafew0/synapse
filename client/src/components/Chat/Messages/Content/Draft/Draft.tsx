import { useCallback, useEffect, useRef, useState } from 'react';
import { useRecoilValue } from 'recoil';
import { Check, Copy, FileText, Mail, Megaphone, Pencil, ScrollText, Send } from 'lucide-react';
import { Button, TextareaAutosize } from '@librechat/client';
import { findMessageDrafts, getDraftBody, getDraftBodyError } from 'librechat-data-provider';
import type { DraftBodyError, DraftKind } from 'librechat-data-provider';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import { useMessageContext, useOptionalMessagesOperations } from '~/Providers';
import { cn, getResponseStatus } from '~/utils';
import { useEditDraft } from '~/data-provider';
import { useDraftBlock } from './context';
import { useLocalize } from '~/hooks';
import { copyDraft } from './copy';
import store from '~/store';

type DraftProps = {
  ordinal?: string;
  children?: ReactNode;
};

type SaveError = DraftBodyError | 'changed' | 'failed';

const KIND_LABELS: Record<DraftKind, TranslationKeys> = {
  letter: 'com_ui_draft_letter',
  email: 'com_ui_draft_email',
  application: 'com_ui_draft_application',
  notice: 'com_ui_draft_notice',
  post: 'com_ui_draft_post',
  other: 'com_ui_draft',
};

const KIND_ICONS: Record<DraftKind, LucideIcon> = {
  letter: ScrollText,
  email: Mail,
  application: FileText,
  notice: Megaphone,
  post: Send,
  other: FileText,
};

const SAVE_ERRORS: Record<SaveError, TranslationKeys> = {
  empty: 'com_ui_draft_error_empty',
  marker: 'com_ui_draft_error_marker',
  changed: 'com_ui_draft_error_changed',
  failed: 'com_ui_draft_error_failed',
};

const COPIED_MS = 2000;

const toOrdinal = (value?: string): number | null => {
  const ordinal = Number(value);
  return value != null && value !== '' && Number.isInteger(ordinal) ? ordinal : null;
};

const toSaveError = (error: unknown): SaveError => {
  const status = getResponseStatus(error);
  if (status === 409) {
    return 'changed';
  }
  const reason = (error as { response?: { data?: { reason?: unknown } } })?.response?.data?.reason;
  return status === 422 && (reason === 'empty' || reason === 'marker') ? reason : 'failed';
};

/**
 * A draft the model wrote for the user to send elsewhere: a letter, an email, a notice. Shows
 * the rendered text with Copy, and Edit in place while the reply is settled and the message
 * is the user's own. A save marks the draft edited on the server, which shows here as a label.
 */
export default function Draft({ ordinal, children }: DraftProps) {
  const localize = useLocalize();
  const isRTL = useRecoilValue(store.chatDirection).toLowerCase() === 'rtl';
  const { messageId, isSubmitting = false, isLatestMessage = false } = useMessageContext();
  const { getMessages } = useOptionalMessagesOperations();
  const source = useDraftBlock(toOrdinal(ordinal));
  const editDraft = useEditDraft();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);

  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editing || !editor) {
      return;
    }
    editor.focus();
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }, [editing]);

  const block = source?.block;
  const attributes = block?.attributes;
  const kind = attributes?.kind ?? 'other';
  const Icon = KIND_ICONS[kind];
  const heading = attributes?.title ?? localize(KIND_LABELS[kind]);
  const body = source && block ? getDraftBody(source.text, block) : '';
  const streaming = isSubmitting && isLatestMessage;
  const ownMessage = getMessages()?.some(
    (item) => item.messageId === messageId && item.isCreatedByUser !== true,
  );
  const canEdit = source != null && block?.closed === true && !streaming && ownMessage === true;

  const startEditing = useCallback(() => {
    setText(body);
    setError(null);
    setEditing(true);
  }, [body]);

  const cancel = useCallback(() => {
    setEditing(false);
    setError(null);
  }, []);

  const save = useCallback(() => {
    if (!source || !block) {
      return;
    }
    const invalid = getDraftBodyError(text);
    if (invalid) {
      setError(invalid);
      return;
    }
    const message = getMessages()?.find((item) => item.messageId === messageId);
    const index = message
      ? findMessageDrafts(message).findIndex(
          (draft) => draft.text === source.text && draft.start === block.start,
        )
      : -1;
    if (index === -1) {
      setError('changed');
      return;
    }
    editDraft.mutate(
      { messageId, index, original: body, updated: text },
      {
        onSuccess: () => setEditing(false),
        onError: (saveError) => setError(toSaveError(saveError)),
      },
    );
  }, [block, body, editDraft, getMessages, messageId, source, text]);

  const copy = useCallback(async () => {
    if (!bodyRef.current) {
      return;
    }
    await copyDraft(bodyRef.current, attributes?.subject);
    setCopied(true);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }, [attributes?.subject]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
        return;
      }
      if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        save();
      }
    },
    [cancel, save],
  );

  return (
    <section
      aria-label={heading}
      className="my-4 overflow-hidden rounded-xl border border-border-medium bg-surface-primary-alt"
    >
      <header className="not-prose flex items-center justify-between gap-2 border-b border-border-light px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
          <span className="truncate text-sm font-medium text-text-primary">{heading}</span>
          {attributes?.edited === true && (
            <span className="shrink-0 rounded-full bg-surface-tertiary px-2 py-0.5 text-xs text-text-secondary">
              {localize('com_ui_draft_edited')}
            </span>
          )}
        </div>
        {!editing && (
          <div className="flex shrink-0 items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => void copy()} disabled={streaming}>
              {copied ? (
                <Check className="size-4" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )}
              <span>{localize(copied ? 'com_ui_copied' : 'com_ui_copy')}</span>
            </Button>
            {canEdit && (
              <Button size="sm" variant="ghost" onClick={startEditing}>
                <Pencil className="size-4" aria-hidden="true" />
                <span>{localize('com_ui_edit')}</span>
              </Button>
            )}
          </div>
        )}
      </header>

      {attributes?.subject && (
        <p className="not-prose border-b border-border-light px-4 py-2 text-sm text-text-primary">
          <span className="text-text-secondary">{localize('com_ui_draft_subject')}: </span>
          {attributes.subject}
        </p>
      )}

      {editing ? (
        <div className="not-prose flex flex-col gap-2 p-3">
          <TextareaAutosize
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setError(null);
            }}
            onKeyDown={handleKeyDown}
            aria-label={`${localize('com_ui_edit')}: ${heading}`}
            aria-keyshortcuts="Control+S Meta+S Escape"
            disabled={editDraft.isLoading}
            ref={editorRef}
            minRows={4}
            dir={isRTL ? 'rtl' : 'ltr'}
            className={cn(
              'max-h-[65vh] w-full resize-y rounded-lg border border-border-medium',
              'bg-surface-tertiary-alt px-3 py-2 text-sm text-text-primary',
              'focus-visible:outline-none disabled:opacity-50',
              isRTL ? 'text-right' : 'text-left',
            )}
          />
          <footer className="flex flex-wrap items-center justify-between gap-2">
            <span
              role="status"
              aria-live="polite"
              className="min-w-0 flex-1 text-xs text-text-secondary"
            >
              {error ? localize(SAVE_ERRORS[error]) : ''}
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={cancel} disabled={editDraft.isLoading}>
                {localize('com_ui_cancel')}
              </Button>
              <Button
                size="sm"
                variant="submit"
                onClick={save}
                disabled={editDraft.isLoading || text === body}
              >
                {localize(editDraft.isLoading ? 'com_ui_saving' : 'com_ui_save')}
              </Button>
            </div>
          </footer>
        </div>
      ) : (
        <div ref={bodyRef} className="px-4 py-1">
          {children}
        </div>
      )}
    </section>
  );
}
