import { Progress } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const WARNING_PERCENT = 80;

const TONE_TEXT = {
  default: 'text-text-primary',
  warning: 'text-status-warning',
  error: 'text-status-error',
} as const;

const toneOf = (percent: number): keyof typeof TONE_TEXT => {
  if (percent >= 100) {
    return 'error';
  }
  return percent >= WARNING_PERCENT ? 'warning' : 'default';
};

interface MemoryUsageProps {
  percentage: number;
  tokenLimit: number;
  totalTokens: number;
}

/** How much of the memory allowance is used: the count against the limit, and a thin bar. */
export default function MemoryUsage({ percentage, tokenLimit, totalTokens }: MemoryUsageProps) {
  const localize = useLocalize();
  const percent = Number.isFinite(percentage) ? Math.max(0, percentage) : 0;
  const tone = toneOf(percent);

  return (
    <div role="group" aria-label={localize('com_ui_usage')} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="text-text-secondary">{localize('com_ui_usage')}</span>
        <span className={cn('tabular-nums', TONE_TEXT[tone])} data-testid="memory-usage-value">
          {localize('com_ui_memory_tokens_used', {
            0: totalTokens.toLocaleString(),
            1: tokenLimit.toLocaleString(),
          })}
        </span>
      </div>
      <Progress
        value={Math.min(percent, 100)}
        aria-label={localize('com_ui_usage')}
        variant={tone}
        className="h-1.5"
      />
    </div>
  );
}
