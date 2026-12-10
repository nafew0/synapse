import { useState } from 'react';
import {
  Label,
  Button,
  Spinner,
  OGDialog,
  OGDialogContent,
  TextareaAutosize,
} from '@librechat/client';
import {
  SKILL_BUILDER_MAX_EXAMPLES,
  SKILL_BUILDER_PROMPT_MAX_LENGTH,
  SKILL_BUILDER_FEEDBACK_MAX_LENGTH,
} from 'librechat-data-provider';
import type { TSkillDraft, TGenerateSkillDraft } from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useGenerateSkillDraftMutation } from '~/data-provider';
import useErrorToast from '~/hooks/useErrorToast';
import { useLocalize } from '~/hooks';

interface GenerateSkillDialogProps {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  /** Called with the accepted draft; the caller opens the create dialog pre-filled with it. */
  onAccept: (draft: TSkillDraft) => void;
}

const textareaClassName =
  'w-full resize-none rounded-xl border border-border-medium bg-transparent px-3 py-2 text-sm text-text-primary placeholder:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary disabled:cursor-not-allowed disabled:opacity-50';

function toExamples(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, SKILL_BUILDER_MAX_EXAMPLES);
}

/**
 * Skills → + → Generate with AI. Step one takes a description of the skill;
 * step two shows the model's draft, which the user can revise with feedback
 * before handing it to the create dialog. Nothing is saved here.
 */
export default function GenerateSkillDialog({
  isOpen,
  setIsOpen,
  onAccept,
}: GenerateSkillDialogProps) {
  const localize = useLocalize();
  const showErrorToast = useErrorToast();
  const [prompt, setPrompt] = useState('');
  const [examples, setExamples] = useState('');
  const [feedback, setFeedback] = useState('');
  const [draft, setDraft] = useState<TSkillDraft | null>(null);

  const generate = useGenerateSkillDraftMutation({
    onSuccess: (result) => {
      setDraft(result);
      setFeedback('');
    },
    onError: (error: unknown) => showErrorToast(error, 'com_ui_skill_generate_error'),
  });
  const isBusy = generate.isLoading;

  const reset = () => {
    setPrompt('');
    setExamples('');
    setFeedback('');
    setDraft(null);
    generate.reset();
  };

  const handleOpenChange = (open: boolean) => {
    if (!open && isBusy) {
      return;
    }
    setIsOpen(open);
    if (!open) {
      reset();
    }
  };

  const request = (revision?: Pick<TGenerateSkillDraft, 'draft' | 'feedback'>) => {
    if (isBusy || !prompt.trim()) {
      return;
    }
    const list = toExamples(examples);
    generate.mutate({
      prompt: prompt.trim(),
      ...(list.length > 0 && { examples: list }),
      ...revision,
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!draft) {
      request();
      return;
    }
    if (feedback.trim()) {
      request({ draft, feedback: feedback.trim() });
      return;
    }
    onAccept(draft);
    setIsOpen(false);
    reset();
  };

  const busyLabel = (
    <span className="flex items-center gap-2">
      <Spinner className="size-4" aria-hidden="true" />
      {localize('com_ui_skill_generating')}
    </span>
  );

  return (
    <OGDialog open={isOpen} onOpenChange={handleOpenChange}>
      <OGDialogContent className="w-11/12 max-w-3xl overflow-hidden" showCloseButton={false}>
        <form
          onSubmit={handleSubmit}
          aria-busy={isBusy}
          className="flex max-h-[80vh] min-w-0 flex-col gap-3 overflow-hidden p-1 sm:gap-4 sm:p-2"
        >
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-bold text-text-primary">
              {localize('com_ui_skill_generate_title')}
            </h2>
            <p className="text-sm text-text-secondary">{localize('com_ui_skill_generate_desc')}</p>
          </div>

          {!draft && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor="generate-skill-prompt"
                  className="text-sm font-medium text-text-secondary"
                >
                  {localize('com_ui_skill_generate_prompt')}
                </Label>
                <TextareaAutosize
                  id="generate-skill-prompt"
                  aria-label={localize('com_ui_skill_generate_prompt')}
                  minRows={4}
                  maxRows={10}
                  value={prompt}
                  disabled={isBusy}
                  maxLength={SKILL_BUILDER_PROMPT_MAX_LENGTH}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={localize('com_ui_skill_generate_placeholder')}
                  className={textareaClassName}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor="generate-skill-examples"
                  className="text-sm font-medium text-text-secondary"
                >
                  {localize('com_ui_skill_generate_examples')}{' '}
                  <span className="font-normal">{localize('com_ui_optional')}</span>
                </Label>
                <TextareaAutosize
                  id="generate-skill-examples"
                  aria-label={localize('com_ui_skill_generate_examples')}
                  minRows={2}
                  maxRows={5}
                  value={examples}
                  disabled={isBusy}
                  onChange={(event) => setExamples(event.target.value)}
                  placeholder={localize('com_ui_skill_generate_examples_placeholder')}
                  className={textareaClassName}
                />
              </div>
            </>
          )}

          {draft && (
            <>
              <section
                aria-label={localize('com_ui_skill_generate_draft')}
                className="flex min-h-0 flex-col gap-2 overflow-y-auto rounded-xl border border-border-light bg-surface-secondary p-3"
              >
                <p className="font-mono text-sm font-semibold text-text-primary">{draft.name}</p>
                <p className="text-sm text-text-secondary">{draft.description}</p>
                <pre className="whitespace-pre-wrap break-words font-mono text-xs text-text-primary">
                  {draft.body}
                </pre>
              </section>
              <div className="flex flex-col gap-1.5">
                <Label
                  htmlFor="generate-skill-feedback"
                  className="text-sm font-medium text-text-secondary"
                >
                  {localize('com_ui_skill_generate_feedback')}{' '}
                  <span className="font-normal">{localize('com_ui_optional')}</span>
                </Label>
                <TextareaAutosize
                  id="generate-skill-feedback"
                  aria-label={localize('com_ui_skill_generate_feedback')}
                  minRows={2}
                  maxRows={4}
                  value={feedback}
                  disabled={isBusy}
                  maxLength={SKILL_BUILDER_FEEDBACK_MAX_LENGTH}
                  onChange={(event) => setFeedback(event.target.value)}
                  placeholder={localize('com_ui_skill_generate_feedback_placeholder')}
                  className={textareaClassName}
                />
              </div>
            </>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            {draft ? (
              <Button
                type="button"
                variant="outline"
                disabled={isBusy}
                onClick={() => setDraft(null)}
              >
                {localize('com_ui_back')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={isBusy}
                onClick={() => handleOpenChange(false)}
              >
                {localize('com_ui_cancel')}
              </Button>
            )}
            <Button type="submit" variant="submit" disabled={isBusy || !prompt.trim()}>
              {isBusy && busyLabel}
              {!isBusy && !draft && localize('com_ui_skill_generate_submit')}
              {!isBusy && draft && feedback.trim() && localize('com_ui_skill_generate_refine')}
              {!isBusy && draft && !feedback.trim() && localize('com_ui_skill_generate_use')}
            </Button>
          </div>
        </form>
      </OGDialogContent>
    </OGDialog>
  );
}
