import { HatGlasses } from 'lucide-react';
import { TooltipAnchor } from '@librechat/client';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import useTemporaryChat from '~/hooks/Conversations/useTemporaryChat';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export function TemporaryChat() {
  const localize = useLocalize();
  const { show, isTemporary, isEnforced, toggle } = useTemporaryChat();
  const tooltipDescription = useShortcutHint('toggleTemporaryChat', localize('com_ui_temporary'));
  const ariaKey = useShortcutAriaKey('toggleTemporaryChat');

  if (!show) {
    return null;
  }

  const label = isEnforced ? localize('com_ui_temporary_enforced') : localize('com_ui_temporary');

  return (
    <div className="relative flex flex-wrap items-center gap-2">
      <TooltipAnchor
        description={isEnforced ? label : tooltipDescription}
        render={
          <button
            onClick={toggle}
            aria-label={label}
            aria-pressed={isTemporary}
            aria-disabled={isEnforced}
            aria-keyshortcuts={isEnforced ? undefined : ariaKey}
            className={cn(
              'border-border-light text-text-primary rounded-theme-control duration-theme-fast inline-flex size-9 shrink-0 items-center justify-center border transition-colors ease-out motion-reduce:transition-none',
              isTemporary
                ? 'lc-temp-toggle-on border-transparent'
                : 'bg-presentation hover:bg-surface-active-alt shadow-xs',
              isEnforced && 'cursor-not-allowed',
            )}
          >
            <HatGlasses className="icon-md" aria-hidden="true" />
          </button>
        }
      />
    </div>
  );
}
