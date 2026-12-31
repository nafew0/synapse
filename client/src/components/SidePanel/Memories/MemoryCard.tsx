import { Chip } from '@librechat/client';
import type { TUserMemory } from 'librechat-data-provider';
import MemoryCardActions from './MemoryCardActions';
import { useLocalize } from '~/hooks';

interface MemoryCardProps {
  memory: TUserMemory;
  hasUpdateAccess: boolean;
}

const formatDate = (dateString: string): string => {
  return new Date(dateString).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

export default function MemoryCard({ memory, hasUpdateAccess }: MemoryCardProps) {
  const localize = useLocalize();

  return (
    <div className="py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-sm font-medium text-text-primary" title={memory.key}>
          {memory.key}
        </span>
        {memory.agentId != null && (
          <Chip className="min-w-0 max-w-[45%]" title={localize('com_ui_memory_agent_badge')}>
            {memory.agentName ?? memory.agentId}
          </Chip>
        )}
        <span className="ml-auto shrink-0 text-xs text-text-secondary">
          {formatDate(memory.updated_at)}
        </span>
        {hasUpdateAccess && <MemoryCardActions memory={memory} />}
      </div>
      {/* Shown in full: saved facts are added to one value, so its end is the newest part. */}
      <p dir="auto" className="mt-1 whitespace-pre-wrap break-words text-sm text-text-primary">
        {memory.value}
      </p>
    </div>
  );
}
