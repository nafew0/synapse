import { X, RotateCcw, AlertTriangle } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import * as RadixToast from '@radix-ui/react-toast';
import { useToast, useLocalize } from '~/hooks';
import { NotificationSeverity } from '~/common';
import { cn } from '~/utils';

export function Toast(): JSX.Element {
  const localize = useLocalize();
  const { toast, onOpenChange } = useToast();
  const persistent = toast.duration !== undefined && !Number.isFinite(toast.duration);
  const soft = toast.tone === 'soft';
  const softClassName = {
    [NotificationSeverity.INFO]: 'border-status-info-border bg-status-info-subtle',
    [NotificationSeverity.SUCCESS]: 'border-status-success-border bg-status-success-subtle',
    [NotificationSeverity.WARNING]: 'border-status-warning-border bg-status-warning-subtle',
    [NotificationSeverity.ERROR]: 'border-status-error-border bg-status-error-subtle',
  };
  const softIconClassName = {
    [NotificationSeverity.INFO]: 'text-status-info',
    [NotificationSeverity.SUCCESS]: 'text-status-success',
    [NotificationSeverity.WARNING]: 'text-status-warning',
    [NotificationSeverity.ERROR]: 'text-status-error',
  };
  const severityClassName = {
    [NotificationSeverity.INFO]: 'border-status-info-strong bg-status-info-strong',
    [NotificationSeverity.SUCCESS]: 'border-status-success-strong bg-status-success-strong',
    [NotificationSeverity.WARNING]: 'border-status-warning-strong bg-status-warning-strong',
    [NotificationSeverity.ERROR]: 'border-status-error-strong bg-status-error-strong',
  };

  return (
    <RadixToast.Root
      open={toast.open}
      onOpenChange={onOpenChange}
      duration={toast.duration}
      className="toast-root"
      style={{
        height: '74px',
        marginBottom: '0px',
      }}
    >
      <div className="w-full p-1 text-center md:w-auto md:text-justify">
        <div
          className={cn(
            'alert-root pointer-events-auto inline-flex flex-row gap-2 border',
            soft
              ? `items-center rounded-xl py-2 pe-2 ps-3 text-sm text-text-primary shadow-lg ${softClassName[toast.severity]}`
              : `rounded-md px-3 py-2 font-bold text-text-on-status ${severityClassName[toast.severity]}`,
          )}
        >
          {toast.showIcon && soft && (
            <AlertTriangle
              className={cn('icon-sm shrink-0', softIconClassName[toast.severity])}
              aria-hidden="true"
            />
          )}
          {toast.showIcon && !soft && (
            <div className="mt-1 flex-shrink-0 flex-grow-0">
              <svg
                stroke="currentColor"
                fill="none"
                strokeWidth="2"
                viewBox="0 0 24 24"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="icon-sm"
                height="1em"
                width="1em"
                xmlns="http://www.w3.org/2000/svg"
              >
                <polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
          )}
          <RadixToast.Description className="flex-1 justify-center gap-2">
            <div className="whitespace-pre-wrap text-left">{toast.message}</div>
          </RadixToast.Description>
          {toast.action && (
            <RadixToast.Action asChild altText={toast.action.label}>
              <button
                type="button"
                onClick={toast.action.onClick}
                className={cn(
                  'shrink-0 self-center focus:outline-none focus-visible:ring-2',
                  soft
                    ? 'inline-flex items-center gap-1.5 rounded-full border border-border-medium bg-surface-primary px-3 py-1 text-xs font-semibold text-text-primary hover:bg-surface-hover focus-visible:ring-ring-primary'
                    : 'ml-1 rounded border border-current px-2 py-0.5 text-xs font-semibold underline-offset-2 hover:underline focus-visible:ring-current',
                )}
              >
                {soft && <RotateCcw className="size-3.5" aria-hidden="true" />}
                {toast.action.label}
              </button>
            </RadixToast.Action>
          )}
          {(persistent || soft) && (
            <RadixToast.Close
              aria-label={localize('com_ui_close')}
              className="shrink-0 self-center rounded p-0.5 opacity-80 hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-current"
            >
              <X className="icon-sm" aria-hidden="true" />
            </RadixToast.Close>
          )}
        </div>
      </div>
    </RadixToast.Root>
  );
}
