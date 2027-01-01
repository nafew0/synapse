import { HatGlasses } from 'lucide-react';
import { Button, TooltipAnchor } from '@librechat/client';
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
          <Button
            type="button"
            size="icon"
            variant="header-action"
            onClick={toggle}
            aria-label={label}
            aria-pressed={isTemporary}
            data-active={isTemporary || undefined}
            aria-disabled={isEnforced}
            aria-keyshortcuts={isEnforced ? undefined : ariaKey}
            className={cn(
              'size-9 shrink-0',
              isTemporary && 'lc-temp-toggle-on',
              isEnforced && 'cursor-not-allowed',
            )}
          >
            <HatGlasses className="size-4" aria-hidden="true" />
          </Button>
        }
      />
    </div>
  );
}
