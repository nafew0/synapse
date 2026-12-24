import { Check, Info, Minus } from 'lucide-react';
import type { FileVersionInfo } from 'librechat-data-provider';
import type { LucideIcon } from 'lucide-react';
import type { LocalizeFunction } from '~/common';
import { SKIP_KEYS } from '~/components/Artifacts/Marks/keys';
import useImageMarks from '~/hooks/Artifacts/useImageMarks';
import { countOutsideChanges } from '~/utils/versions';
import { useLocalize } from '~/hooks';

function getOutcome(
  version: FileVersionInfo,
  localize: LocalizeFunction,
): { text: string; Icon: LucideIcon } {
  const { marks = [], check } = version;
  if (countOutsideChanges(version) > 0) {
    return { text: localize('com_ui_mark_changed_picture'), Icon: Info };
  }
  if (check?.status === 'pending') {
    return { text: localize('com_ui_mark_checking'), Icon: Info };
  }
  if (check?.status !== 'done') {
    return { text: localize(SKIP_KEYS[check?.reason ?? 'failed']), Icon: Info };
  }
  const made = marks.filter(({ result }) => result === 'done').length;
  const Icon = made === 0 ? Minus : Check;
  if (marks.length === 1) {
    return { text: localize(made === 1 ? 'com_ui_mark_made_one' : 'com_ui_mark_unchanged'), Icon };
  }
  return { text: localize('com_ui_mark_made_count', { 0: made, 1: marks.length }), Icon };
}

interface OutcomeProps {
  version: FileVersionInfo;
  /** Opens the picture, where each comment has its own result. */
  onOpen: () => void;
}

/** One line under a picture on what became of the comments that asked for it. */
export default function Outcome({ version, onOpen }: OutcomeProps) {
  const localize = useLocalize();
  const { isOn } = useImageMarks();

  if (!isOn) {
    return null;
  }

  const { text, Icon } = getOutcome(version, localize);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      className="mt-1 flex max-w-lg items-start gap-1.5 rounded text-left text-xs text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-text-primary"
    >
      <Icon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
      {text}
    </button>
  );
}
