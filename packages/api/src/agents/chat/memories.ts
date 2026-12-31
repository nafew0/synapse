import { logger } from '@librechat/data-schemas';
import { hasActivePiiPatterns } from 'librechat-data-provider';
import type { FormattedMemoriesResult, MemoryMethods } from '@librechat/data-schemas';
import type { PromptMemoryText } from '~/memory';
import type { MemoryRun } from '../memory';
import type { TurnCaller } from '../scope';
import {
  getMemoryAccess,
  getMemoryAgentId,
  getRequestMemories,
  memoryInstructions,
  formatMemoryContext,
  autoMemoryInstructions,
  temporaryMemoryInstructions,
} from '../memory';
import { isMemoryAgentEnabled, memoryTextForPrompt } from '~/memory';
import { isTemporaryTurn } from '~/conversations/retention';
import { getSafeErrorMetadata } from '~/utils/errors';
import { readMemoryReader } from './state';

type MemoryAgent = Parameters<typeof getMemoryAccess>[0];
type MemoryEntries = Awaited<ReturnType<MemoryMethods['getUserMemories']>>;
type LoadedMemories = Pick<FormattedMemoriesResult, 'withKeys' | 'withoutKeys' | 'valuesByKey'>;

const PARTIAL_MEMORY_NOTE =
  'Only the saved facts that look relevant to this conversation are listed.';

/**
 * The memory text of one agent's instructions. When a memory step follows the turn, the model is
 * told memory saves itself; otherwise `formatMemoryContext` decides, announcing an empty store
 * only to agents that can use memory. A temporary chat is told that nothing in it is saved.
 */
function buildMemoryContext(
  { text, partial, hasSaved }: PromptMemoryText,
  {
    temporary,
    savesItself,
    announceEmpty,
  }: { temporary: boolean; savesItself: boolean; announceEmpty: boolean },
): string | undefined {
  if (temporary && !text && !savesItself) {
    return undefined;
  }
  if (!savesItself && !temporary) {
    const context = formatMemoryContext(text ?? '', { announceEmpty });
    return partial
      ? context?.replace(memoryInstructions, `${memoryInstructions}\n${PARTIAL_MEMORY_NOTE}`)
      : context;
  }
  const notes = temporary ? temporaryMemoryInstructions : autoMemoryInstructions;
  if (text) {
    const scope = partial ? `\n${PARTIAL_MEMORY_NOTE}` : '';
    return `${notes}${scope}\n\n# Existing memory about the user:\n${text}`;
  }
  return hasSaved ? notes : `${notes}\n\nNothing is saved about this user yet.`;
}

/** What one agent of a run is told about the person. */
export interface AgentMemories {
  /** The text for its instructions. */
  context?: string;
  /** What the content filter has to check before a model may see the text. */
  contents: (MemoryEntries[number] | string)[];
}

/**
 * Reads what each agent of a run is told about the person: before its first model call, and again
 * when the run goes on after a pause. `getMemoryAccess` says which agent is told any; one that can
 * change memories also sees their keys.
 */
export function createMemoryReader({
  req,
  primary,
  memories,
  recentMessages,
  allowed = memories != null,
  reader = readMemoryReader(req),
  savesItself = isMemoryAgentEnabled(req.config?.memory),
  getUserMemories,
  getFormattedMemories,
}: {
  req: TurnCaller;
  /** The run's first agent. */
  primary: MemoryAgent;
  /** The ones of the first agent, if they are loaded already. */
  memories?: LoadedMemories;
  /** The person's latest messages, newest last: they pick which saved facts an agent is told.
   *  Without them it is told all of them. */
  recentMessages?: readonly string[];
  /** Whether the person may use memories and has them on. If not, no agent sees any. */
  allowed?: boolean;
  /** Whether the automatic memory step runs after the turn, which the agents are then told. */
  savesItself?: boolean;
} & Partial<Pick<MemoryRun, 'reader'>> &
  Pick<MemoryMethods, 'getUserMemories' | 'getFormattedMemories'>): (
  agent: MemoryAgent,
) => Promise<AgentMemories> {
  const userId = `${req.user?.id}`;
  const primaryId = primary?.id;
  const loaded = getMemoryAgentId(primary);
  const extracts = isMemoryAgentEnabled(req.config?.memory);
  const filtered = hasActivePiiPatterns(req.config?.filters?.memories?.pii);
  const temporary = isTemporaryTurn(req);
  const entries = new Map<string | undefined, Promise<MemoryEntries>>();

  const read = async (agentId?: string): Promise<LoadedMemories | undefined> => {
    if (memories && agentId === loaded) return memories;
    try {
      return await getRequestMemories({ req, userId, agentId, getFormattedMemories });
    } catch (error) {
      logger.error('[AgentClient] Error loading partition memories', getSafeErrorMetadata(error));
      return undefined;
    }
  };

  const readEntries = (agentId?: string): Promise<MemoryEntries> => {
    const pending = entries.get(agentId) ?? getUserMemories({ userId, agentId });
    entries.set(agentId, pending);
    return pending;
  };

  return async (agent) => {
    const access = getMemoryAccess(agent, { first: agent?.id === primaryId, extracts, reader });
    if (!allowed || access === 'none') return { contents: [] };
    const edits = access === 'edit';
    const agentId = getMemoryAgentId(agent);
    const checked = filtered ? readEntries(agentId) : undefined;
    /** Started beside the other read. A failure counts below, where the entries are needed. */
    checked?.catch(() => undefined);
    const found = await read(agentId);
    if (!found) return { contents: [] };
    const contents: AgentMemories['contents'] = checked ? [...(await checked)] : [];
    /** The text itself is checked as well, in case the entries could not be read. */
    if (found.withoutKeys) contents.push(found.withoutKeys);
    return {
      context: buildMemoryContext(
        memoryTextForPrompt({
          keyed: edits,
          recentMessages: recentMessages ?? [],
          memories: recentMessages ? found : { ...found, valuesByKey: undefined },
        }),
        { temporary, savesItself, announceEmpty: edits || extracts },
      ),
      contents,
    };
  };
}

/** Whether the automatic memory step runs after a turn of the run's first agent. */
export function runsMemoryStep(req: TurnCaller, primary: MemoryAgent): boolean {
  const run = { first: true, reader: readMemoryReader(req) };
  return isMemoryAgentEnabled(req.config?.memory) && getMemoryAccess(primary, run) !== 'none';
}

/** The memories one pool showed to the agents of a run. */
export type MemorySnapshot = { scope: string } & Partial<LoadedMemories>;

/**
 * The memories that the agents of a run are told, one entry for each pool. A run that was started
 * by an event goes on only while they are the same.
 */
export async function readMemorySnapshots({
  req,
  agents,
  primary,
  memories,
  getFormattedMemories,
}: {
  req: TurnCaller;
  agents: MemoryAgent[];
  /** The run's first agent. */
  primary: MemoryAgent;
  /** The ones of the first agent; left out when the person may not use memories. */
  memories?: Partial<LoadedMemories>;
} & Pick<MemoryMethods, 'getFormattedMemories'>): Promise<MemorySnapshot[]> {
  if (!memories) return [];
  const userId = `${req.user?.id}`;
  const loaded = getMemoryAgentId(primary);
  const reader = readMemoryReader(req);
  const told = [primary, ...agents].filter(
    (agent) => getMemoryAccess(agent, { first: agent === primary, reader }) !== 'none',
  );
  const pools = [...new Set(told.map((agent) => getMemoryAgentId(agent)))];
  const snapshots = await Promise.all(
    pools.map(async (agentId) => {
      const { withKeys, withoutKeys } =
        agentId === loaded
          ? memories
          : await getRequestMemories({ req, userId, agentId, getFormattedMemories });
      return {
        scope: agentId || 'shared',
        ...(withKeys ? { withKeys } : {}),
        ...(withoutKeys ? { withoutKeys } : {}),
      };
    }),
  );
  return snapshots.sort((left, right) => left.scope.localeCompare(right.scope));
}
