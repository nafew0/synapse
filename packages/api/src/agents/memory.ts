import { randomUUID } from 'crypto';
/** Memories */
import { z } from 'zod';
import { logger } from '@librechat/data-schemas';
import { tool } from '@librechat/agents/langchain/tools';
import { Run, Providers, GraphEvents } from '@librechat/agents';
import { AIMessage, HumanMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import {
  Tools,
  MemoryScope,
  MemoryAccess,
  Permissions,
  EModelEndpoint,
  PermissionTypes,
  isValidMemoryKey,
  AgentCapabilities,
  hasActivePiiPatterns,
  stripAgentIdSuffix,
  omitsSamplingParameters,
  MEMORY_KEY_ERROR_MESSAGE,
} from 'librechat-data-provider';
import type {
  MessageContentComplex,
  OpenAIClientOptions,
  StreamEventData,
  ToolEndCallback,
  LCToolRegistry,
  EventHandler,
  ToolEndData,
  RunConfig,
  LLMConfig,
  LCTool,
} from '@librechat/agents';
import type {
  IRole,
  ObjectId,
  MemoryMethods,
  IUser,
  FormattedMemoriesResult,
  AppConfig,
} from '@librechat/data-schemas';
import type { Agent, TAttachment, FiltersConfig, MemoryArtifact } from 'librechat-data-provider';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { Response as ServerResponse } from 'express';
import type { UsageMetadata } from '~/stream/interfaces/IJobStore';
import type { TurnConversationRequest } from '~/conversations/save';
import type { TurnToolApproval } from '~/agents/hitl/unattended';
import type { LangfuseTraceContext } from '~/langfuse/identity';
import type { ContextAgent } from './systemParts';
import type { MemoryReader } from './chat/state';
import type { TurnCaller } from '~/agents/scope';
import type { RunLLMConfig } from '~/types';
import { resolveConfigHeaders, createSafeUser, getSafeErrorMetadata, writeGuarded } from '~/utils';
import { buildUnattendedApprovalHooks, canRunUnattended } from '~/agents/hitl/unattended';
import { contentFilterModelBoundBlockResponse } from '~/middleware/contentFilter';
import { extractMemoryContent } from '~/protection/adapters/submissions';
import { assertModelBoundContent } from '~/middleware/modelBoundContent';
import { MEMORY_EXAMPLES, dropExampleFacts, getUserWords, splitSentences } from './examples';
import { GenerationJobManager } from '~/stream/GenerationJobManager';
import { getTemporalAgentInstructions } from './contextUpdates';
import { isTemporaryTurn } from '~/conversations/retention';
import { skipBlockedEndpoint } from '~/endpoints/address';
import { buildLangfuseConfig } from '~/langfuse/config';
import { inspectContent } from '~/protection/runtime';
import { checkAccess } from '~/middleware/access';
import { ContextPartKeys } from './systemParts';
import { countTokens } from '~/utils/tokenizer';
import { isMemoryEnabled } from '~/memory';

type RequiredMemoryMethods = Pick<
  MemoryMethods,
  'setMemory' | 'deleteMemory' | 'getFormattedMemories' | 'getUserMemories'
>;

type ToolEndMetadata = Record<string, unknown> & {
  run_id?: string;
  thread_id?: string;
};

type SanitizedMemoryLLMConfig = Omit<Partial<LLMConfig>, 'apiKey'> & { apiKey?: string };

export interface MemoryConfig {
  validKeys?: string[];
  instructions?: string;
  llmConfig?: Partial<LLMConfig>;
  tokenLimit?: number;
}

/**
 * Extracts the resolved custom instructions for a memory agent after `initializeAgent`.
 * Instructions with temporal special variables are moved out of `agent.instructions` into
 * `dynamicToolContextMap` (with `stableContext`) or `contextParts.temporal` (without it),
 * so reading only those sources recovers the custom prompt without pulling unrelated
 * `additional_instructions` parts into memory runs.
 */
export function getMemoryAgentInstructions(
  agent:
    | Pick<ContextAgent, 'instructions' | 'contextParts' | 'dynamicToolContextMap'>
    | null
    | undefined,
): string | undefined {
  if (!agent) {
    return undefined;
  }
  const instructions =
    typeof agent.instructions === 'string' && agent.instructions !== ''
      ? agent.instructions
      : undefined;
  const temporalPart = agent.contextParts?.[ContextPartKeys.temporal];
  const temporal =
    getTemporalAgentInstructions(agent.dynamicToolContextMap) ??
    (typeof temporalPart === 'string' && temporalPart !== '' ? temporalPart : undefined);

  if (temporal && instructions) {
    return `${temporal}\n\n${instructions}`;
  }
  return instructions ?? temporal;
}

const SAMPLING_PARAM_KEYS = ['temperature', 'topP', 'topK', 'top_p', 'top_k'] as const;

function stripSamplingParams(
  config: Record<string, unknown>,
  nestedKey?: 'additionalModelRequestFields' | 'invocationKwargs',
): void {
  for (const key of SAMPLING_PARAM_KEYS) {
    delete config[key];
  }

  if (nestedKey == null) {
    return;
  }

  const nested = config[nestedKey];
  if (nested == null || typeof nested !== 'object' || Array.isArray(nested)) {
    return;
  }

  const record = nested as Record<string, unknown>;
  if (!SAMPLING_PARAM_KEYS.some((key) => key in record)) {
    return;
  }

  const cleaned = { ...record };
  for (const key of SAMPLING_PARAM_KEYS) {
    delete cleaned[key];
  }

  if (Object.keys(cleaned).length > 0) {
    config[nestedKey] = cleaned;
  } else {
    delete config[nestedKey];
  }
}

function normalizeMemoryLLMConfig(llmConfig?: Partial<LLMConfig>): SanitizedMemoryLLMConfig {
  const config = { ...(llmConfig ?? {}) } as Record<string, unknown>;
  if (typeof config.apiKey !== 'string') {
    delete config.apiKey;
  }
  return config as SanitizedMemoryLLMConfig;
}

/**
 * Links memory extraction to the reply's abort signal for as long as the reply
 * runs. `completeJob` also aborts that signal on successful completion, so call
 * `detach` once the reply settles or slow extractions get cancelled.
 */
export function linkMemoryAbort(replySignal: AbortSignal): {
  signal: AbortSignal;
  detach: () => void;
} {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (replySignal.aborted) {
    stop();
  } else {
    replySignal.addEventListener('abort', stop, { once: true });
  }
  return {
    signal: controller.signal,
    detach: () => replySignal.removeEventListener('abort', stop),
  };
}

/** The worked examples as chat turns: user message, tool calls and results, then a short close. */
export function memoryExampleTurns(): BaseMessage[] {
  return MEMORY_EXAMPLES.flatMap(({ message, facts }, exampleIndex) => {
    const user = new HumanMessage(`# Current Chat:\n\nHuman: ${message}`);
    if (facts.length === 0) {
      return [user, new AIMessage('NONE')];
    }
    const calls = facts.map(({ key, value }, factIndex) => ({
      id: `memory_example_${exampleIndex}_${factIndex}`,
      name: SET_MEMORY_TOOL_NAME,
      args: { key, value },
      type: 'tool_call' as const,
    }));
    return [
      user,
      new AIMessage({ content: '', tool_calls: calls }),
      ...calls.map(
        (call) =>
          new ToolMessage({
            tool_call_id: call.id,
            name: SET_MEMORY_TOOL_NAME,
            content: `Memory set for key "${call.args.key}"`,
          }),
      ),
      new AIMessage('Saved.'),
    ];
  });
}

const MEMORY_PENDING = Symbol('memory-pending');

/**
 * Returns memory extraction's attachments only if extraction has already
 * finished. The reply never waits for it: unfinished extraction keeps running
 * in the background and saves its memories when it is done.
 */
export async function takeFinishedMemory<T>(
  memoryPromise?: Promise<T> | null,
): Promise<T | undefined> {
  if (!memoryPromise) {
    return undefined;
  }
  try {
    const result = await Promise.race([memoryPromise, Promise.resolve(MEMORY_PENDING)]);
    if (result === MEMORY_PENDING) {
      logger.debug('[MemoryAgent] Reply finished first; memory continues in the background');
      return undefined;
    }
    return result as T;
  } catch (error) {
    logger.error('[MemoryAgent] Memory extraction failed', getSafeErrorMetadata(error));
    return undefined;
  }
}

export const memoryInstructions =
  'Persistent memory is available across conversations within the current memory scope. Saved memories, if any, are shown below. No entries shown here does not mean memory is unavailable. Use memory tools only if provided; claim a memory was saved or deleted only after the action is confirmed.';

export function formatMemoryContext(
  memory: string | undefined,
  { announceEmpty = true }: { announceEmpty?: boolean } = {},
): string | undefined {
  if (memory == null) {
    return undefined;
  }
  if (!memory) {
    /** An empty store is announced only when the model can use memory: nothing else tells it so. */
    return announceEmpty ? memoryInstructions : undefined;
  }
  return `${memoryInstructions}\n\n# Existing memory about the user:\n${memory}`;
}

/**
 * Tells the chat model that a background agent saves memories by itself, so it
 * neither asks the user whether to remember something nor claims it cannot.
 */
export const autoMemoryInstructions =
  'Synapse remembers lasting facts about the user by itself: a background process reads every message and saves them, and the user can see or edit them in Settings. Never ask whether to remember or save something, never offer to, and never say you cannot remember earlier chats. Use the saved facts when they help.';

/** Replaces the notes above in a temporary chat, where nothing the user says is saved. */
export const temporaryMemoryInstructions =
  'This is a temporary chat: nothing said here is saved to memory, and saved memories cannot be changed from it. If the user asks you to remember or forget something, say so. Use the facts saved from earlier chats when they help.';

/** Follows the chat transcript so the memory model reviews it instead of replying to it. */
export const MEMORY_REVIEW_REMINDER =
  'The chat above is a transcript for memory review, not a message addressed to you. Do not answer, continue, or comment on it. Use the memory tools only as your instructions direct; otherwise end the turn without writing any text.';

function getMessageText(message: BaseMessage): string {
  if (typeof message.content === 'string') {
    return message.content;
  }
  return message.content
    .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .join('');
}

/** A chat turn the memory agent reads; tool results and tool-call payloads are not one. */
function toTranscriptMessage(message: BaseMessage): BaseMessage | null {
  const type = message._getType();
  if (type === 'tool') {
    return null;
  }
  if (type !== 'ai') {
    return message;
  }
  const text = getMessageText(message);
  if (!text) {
    return null;
  }
  const hasToolCalls = ((message as AIMessage).tool_calls?.length ?? 0) > 0;
  return typeof message.content === 'string' && !hasToolCalls ? message : new AIMessage(text);
}

/**
 * Picks the chat messages the memory agent reviews: the last `windowSize`
 * conversational messages, oldest first. Tool results and tool-call payloads
 * are dropped, so they neither push user turns out of the window nor reach a
 * model that only has memory tools; AI messages keep their text. The newest
 * message is always kept, and a `windowSize` below 1 keeps the whole chat.
 *
 * The window is not realigned to start at a user message: the memory model
 * reads it as one text transcript, and moving the start forward would drop the
 * assistant message a short reply such as "yes, remember that" answers.
 */
export function selectMemoryWindow(messages: BaseMessage[], windowSize: number): BaseMessage[] {
  const limit = windowSize >= 1 ? Math.floor(windowSize) : Infinity;
  const window: BaseMessage[] = [];
  for (let i = messages.length - 1; i >= 0 && window.length < limit; i--) {
    const message = toTranscriptMessage(messages[i]);
    if (message != null) {
      window.push(message);
    }
  }
  return window.reverse();
}

function appendReviewReminder(messages: BaseMessage[]): BaseMessage[] {
  const last = messages[messages.length - 1];
  if (last == null || last._getType() !== 'human' || typeof last.content !== 'string') {
    return messages;
  }
  return [
    ...messages.slice(0, -1),
    new HumanMessage(`${last.content}\n\n${MEMORY_REVIEW_REMINDER}`),
  ];
}

export const SET_MEMORY_TOOL_NAME = 'set_memory';
export const DELETE_MEMORY_TOOL_NAME = 'delete_memory';

/** Maximum memory key length, matching the REST memory routes. */
const MEMORY_KEY_CHAR_LIMIT = 1000;

const SET_MEMORY_DESCRIPTION =
  'Saves a fact about the user. The fact is added to what is already saved under the key; nothing saved there is lost.';
const SET_MEMORY_VALUE_DESCRIPTION =
  'One complete sentence with the new fact. With replace, the full new value for the key.';
const SET_MEMORY_REPLACE_DESCRIPTION =
  'Only when a saved fact under this key is no longer true (a new job, a corrected name). The value then replaces the whole key, so include everything still true.';
const SET_MEMORY_KEY_DESCRIPTION =
  'The key identifier for this memory. To update an existing memory, use its key exactly as it is stored. A new key must only contain lowercase letters, numbers, and underscores.';
const DELETE_MEMORY_DESCRIPTION =
  'Deletes specific memory data about the user using the provided key. For updating existing memories, use the `set_memory` tool instead';

const getDefaultInstructions = (
  validKeys?: string[],
  tokenLimit?: number,
) => `Use the \`set_memory\` tool to save important information about the user, but ONLY when the user has requested you to remember something.

The \`delete_memory\` tool should only be used in two scenarios:
  1. When the user explicitly asks to forget or remove specific information
  2. When updating existing memories, use the \`set_memory\` tool instead of deleting and re-adding the memory.

1. ONLY use memory tools when the user requests memory actions with phrases like:
   - "Remember [that] [I]..."
   - "Don't forget [that] [I]..."
   - "Please remember..."
   - "Store this..."
   - "Forget [that] [I]..."
   - "Delete the memory about..."

2. NEVER store information just because the user mentioned it in conversation.

3. NEVER use memory tools when the user asks you to use other tools or invoke tools in general.

4. Memory tools are ONLY for memory requests, not for general tool usage.

5. If the user doesn't ask you to remember or forget something, DO NOT use any memory tools.

${validKeys && validKeys.length > 0 ? `\nVALID KEYS: ${validKeys.join(', ')}` : ''}

${tokenLimit ? `\nTOKEN LIMIT: Maximum ${tokenLimit} tokens across all memory values.` : ''}

When in doubt, and the user hasn't asked to remember or forget anything, END THE TURN IMMEDIATELY.`;

type MemoryArtifactRecord = Record<Tools.memory, MemoryArtifact>;

/**
 * Running view of one memory partition, shared by the set and delete tools
 * and compaction so every write measures limits against current values.
 */
export interface MemoryLedger {
  totalTokens: number;
  tokensByKey: Map<string, number>;
  valuesByKey: Map<string, string>;
  /** Runs changes one at a time, in call order. */
  queue<T>(change: () => Promise<T>): Promise<T>;
}

type StoredMemories = Pick<
  FormattedMemoriesResult,
  'totalTokens' | 'tokenCountsByKey' | 'valuesByKey'
>;

export function createMemoryLedger({
  totalTokens = 0,
  tokenCountsByKey,
  valuesByKey,
}: {
  totalTokens?: number;
  tokenCountsByKey?: ReadonlyMap<string, number>;
  valuesByKey?: ReadonlyMap<string, string>;
} = {}): MemoryLedger {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    totalTokens,
    tokensByKey: new Map(tokenCountsByKey),
    valuesByKey: new Map(valuesByKey),
    queue(change) {
      const result = chain.then(change, change);
      /** Keep the chain alive so the next change runs even if this one threw. */
      chain = result.catch(() => undefined);
      return result;
    },
  };
}

/** Brings a ledger in line with the store. A key deleted earlier stays known, holding nothing. */
function refreshLedger(ledger: MemoryLedger, stored: StoredMemories): void {
  ledger.totalTokens = stored.totalTokens ?? 0;
  for (const known of ledger.tokensByKey.keys()) {
    ledger.tokensByKey.set(known, 0);
  }
  for (const [key, count] of stored.tokenCountsByKey ?? []) {
    ledger.tokensByKey.set(key, count);
  }
  ledger.valuesByKey = new Map(stored.valuesByKey);
}

const normalizeFact = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\s.,;:!?।"'()]+/g, ' ')
    .trim();

/**
 * Adds a new fact to a key's saved value instead of replacing it. A fact
 * already present is not repeated, and a value that already contains the saved
 * one (the model rewrote the whole key) is taken as is.
 */
export function mergeMemoryValue(existing: string | undefined, incoming: string): string {
  const base = (existing ?? '').trim();
  const addition = incoming.trim();
  if (!base) {
    return addition;
  }
  if (!addition) {
    return base;
  }
  const normalizedBase = normalizeFact(base);
  const normalizedAddition = normalizeFact(addition);
  if (normalizedBase.includes(normalizedAddition)) {
    return base;
  }
  if (normalizedAddition.includes(normalizedBase)) {
    return addition;
  }
  const separator = /[.!?।]$/.test(base) ? ' ' : '. ';
  return `${base}${separator}${addition}`;
}

const limitErrorArtifact = (
  errorType: 'already_exceeded' | 'would_exceed',
  overBy: number,
  totalTokens: number,
  tokenLimit: number,
  baseTotalTokens: number,
): MemoryArtifactRecord => ({
  [Tools.memory]: {
    key: 'system',
    type: 'error',
    value: JSON.stringify({ errorType, tokenCount: Math.abs(overBy), totalTokens, tokenLimit }),
    tokenCount: baseTotalTokens,
  },
});

/**
 * Creates a memory tool instance with user context. A write adds the fact to
 * what the key already holds; `replace` overwrites the key. When a write would
 * pass `tokenLimit`, `compact` (if given) shortens the saved memories first.
 * With `userWords`, text copied from a worked example is never saved.
 */
export const createMemoryTool = ({
  userId,
  agentId,
  setMemory,
  validKeys,
  charLimit,
  tokenLimit,
  totalTokens = 0,
  tokenCountsByKey,
  valuesByKey,
  compact,
  readStored,
  filters,
  userWords,
  onWrite,
  ledger = createMemoryLedger({ totalTokens, tokenCountsByKey, valuesByKey }),
}: {
  userId: string | ObjectId;
  /** Agent partition to write to; omit for the shared personal pool */
  agentId?: string;
  setMemory: MemoryMethods['setMemory'];
  validKeys?: string[];
  charLimit?: number;
  tokenLimit?: number;
  totalTokens?: number;
  tokenCountsByKey?: ReadonlyMap<string, number>;
  valuesByKey?: ReadonlyMap<string, string>;
  compact?: () => Promise<boolean>;
  /** Reads the stored memories again before each write, for tools whose `ledger` does not
   *  see every change to the partition. */
  readStored?: () => Promise<StoredMemories>;
  filters?: FiltersConfig;
  /** What the user wrote; pass it when the model was shown {@link memoryExampleTurns} */
  userWords?: string;
  onWrite?: () => void;
  /** Writes are queued here so calls run in parallel can't each pass the limit
   *  check against the same total and collectively exceed `tokenLimit`. Shared with
   *  the delete tool and compaction; built from the seeds above when omitted. */
  ledger?: MemoryLedger;
}): DynamicStructuredTool => {
  const write = async (
    key: string,
    value: string,
    replace: boolean,
    canCompact: boolean,
    signal?: AbortSignal,
  ): Promise<[string, MemoryArtifactRecord?]> => {
    const existing = ledger.valuesByKey.get(key);
    const nextValue = replace ? value.trim() : mergeMemoryValue(existing, value);
    if (existing != null && nextValue === existing.trim()) {
      return [`Already saved under "${key}"`, undefined];
    }
    if (charLimit && nextValue.length > charLimit) {
      if (canCompact && compact && (await compact())) {
        return write(key, value, replace, false, signal);
      }
      return [`Value exceeds maximum length of ${charLimit} characters.`, undefined];
    }

    const tokenCount = await countTokens(nextValue);
    /** Total excluding this key's current value: a write replaces it. */
    const baseTotalTokens = ledger.totalTokens - (ledger.tokensByKey.get(key) ?? 0);
    const newTotalTokens = baseTotalTokens + tokenCount;
    if (tokenLimit && newTotalTokens > tokenLimit) {
      if (canCompact && compact && (await compact())) {
        return write(key, value, replace, false, signal);
      }
      const alreadyOver = tokenLimit - baseTotalTokens <= 0;
      return alreadyOver
        ? [
            'Memory storage exceeded. Cannot save new memories.',
            limitErrorArtifact(
              'already_exceeded',
              tokenLimit - baseTotalTokens,
              baseTotalTokens,
              tokenLimit,
              baseTotalTokens,
            ),
          ]
        : [
            'Memory storage would exceed limit. Cannot save this memory.',
            limitErrorArtifact(
              'would_exceed',
              tokenLimit - newTotalTokens,
              newTotalTokens,
              tokenLimit,
              baseTotalTokens,
            ),
          ];
    }

    /** A Stop rejects the call but leaves this function running. */
    if (signal?.aborted) {
      return ['Stopped before the memory was saved.', undefined];
    }
    const result = await setMemory({ userId, key, value: nextValue, tokenCount, agentId });
    if (!result.ok) {
      logger.warn(`Failed to set memory for key "${key}" for user "${userId}"`);
      return [`Failed to set memory for key "${key}"`, undefined];
    }
    ledger.totalTokens = newTotalTokens;
    ledger.tokensByKey.set(key, tokenCount);
    ledger.valuesByKey.set(key, nextValue);
    onWrite?.();
    logger.debug(`Memory set for key "${key}" (${tokenCount} tokens) for user "${userId}"`);
    const artifact: MemoryArtifactRecord = {
      [Tools.memory]: {
        key,
        value: nextValue,
        tokenCount,
        type: 'update',
        ...(agentId ? { agentId } : {}),
      },
    };
    return [`Memory set for key "${key}" (${tokenCount} tokens)`, artifact];
  };

  return tool(
    async ({ key, value, replace }, config) => {
      const run = async (): Promise<[string, MemoryArtifactRecord?]> => {
        try {
          /** Mirror the REST memory routes' size guards so inline writes can't
           *  persist values the normal memory UI/API would reject. */
          if (key.length > MEMORY_KEY_CHAR_LIMIT) {
            return [
              `Key exceeds maximum length of ${MEMORY_KEY_CHAR_LIMIT} characters.`,
              undefined,
            ];
          }

          const finding =
            filters == null
              ? null
              : inspectContent(extractMemoryContent({ key, value }), { filters });
          if (finding != null) {
            return [JSON.stringify(contentFilterModelBoundBlockResponse(finding)), undefined];
          }

          const trimmedKey = key.trim();
          if (validKeys && validKeys.length > 0) {
            if (!validKeys.includes(trimmedKey)) {
              logger.warn('Memory Agent rejected an invalid memory key', {
                keyLength: trimmedKey.length,
                allowedKeyCount: validKeys.length,
              });
              return [
                `Invalid key "${trimmedKey}". Must be one of: ${validKeys.join(', ')}`,
                undefined,
              ];
            }
          }
          if (readStored) {
            refreshLedger(ledger, await readStored());
          }
          if (
            /** The format only binds new keys: a memory stored before the rule keeps its key,
             *  as it does on the REST routes. */
            !validKeys?.length &&
            !isValidMemoryKey(trimmedKey) &&
            !ledger.tokensByKey.has(trimmedKey)
          ) {
            logger.warn('Memory Agent rejected an invalid memory key format', {
              keyLength: trimmedKey.length,
            });
            return [`Invalid key "${trimmedKey}". ${MEMORY_KEY_ERROR_MESSAGE}`, undefined];
          }

          const fact =
            userWords == null
              ? value
              : dropExampleFacts(value, userWords, [...ledger.valuesByKey.values()].join('\n'));
          if (fact === value) {
            return await write(trimmedKey, value, replace === true, true, config?.signal);
          }
          logger.warn('Memory Agent refused a prompt example', { keyLength: trimmedKey.length });
          if (!fact) {
            return ['Not saved: this repeats an example, not something the user said', undefined];
          }
          /** Never as a replace: the model mistook the example for the user's facts, so what it
           *  wanted to overwrite is likely still true. Facts it restated are not added twice. */
          const saved = normalizeFact(ledger.valuesByKey.get(trimmedKey) ?? '');
          const added = splitSentences(fact).filter(
            (sentence) => !saved.includes(normalizeFact(sentence)),
          );
          return await write(trimmedKey, added.join(' '), false, true, config?.signal);
        } catch (error) {
          logger.error('Memory Agent failed to set memory', getSafeErrorMetadata(error));
          return [`Error setting memory for key "${key.trim()}"`, undefined];
        }
      };

      return ledger.queue(run);
    },
    {
      name: SET_MEMORY_TOOL_NAME,
      description: SET_MEMORY_DESCRIPTION,
      responseFormat: 'content_and_artifact',
      schema: z.object({
        key: z
          .string()
          .describe(
            validKeys && validKeys.length > 0
              ? `The key of the memory value. Must be one of: ${validKeys.join(', ')}`
              : SET_MEMORY_KEY_DESCRIPTION,
          ),
        value: z.string().describe(SET_MEMORY_VALUE_DESCRIPTION),
        replace: z.boolean().optional().describe(SET_MEMORY_REPLACE_DESCRIPTION),
      }),
    },
  );
};

/**
 * Creates a delete memory tool instance with user context
 */
export const createDeleteMemoryTool = ({
  userId,
  agentId,
  deleteMemory,
  validKeys,
  onWrite,
  ledger = createMemoryLedger(),
}: {
  userId: string | ObjectId;
  /** Agent partition to delete from; omit for the shared personal pool */
  agentId?: string;
  deleteMemory: MemoryMethods['deleteMemory'];
  validKeys?: string[];
  onWrite?: () => void;
  /** Shared with the set tool, so a delete frees its tokens for later writes */
  ledger?: MemoryLedger;
}): DynamicStructuredTool => {
  return tool(
    async ({ key }, config) => {
      const trimmedKey = key.trim();
      const run = async (): Promise<[string, Record<Tools.memory, MemoryArtifact>?]> => {
        try {
          if (validKeys && validKeys.length > 0 && !validKeys.includes(trimmedKey)) {
            logger.warn(
              `Memory Agent failed to delete memory: Invalid key "${trimmedKey}". Must be one of: ${validKeys.join(
                ', ',
              )}`,
            );
            return [
              `Invalid key "${trimmedKey}". Must be one of: ${validKeys.join(', ')}`,
              undefined,
            ];
          }

          const artifact: Record<Tools.memory, MemoryArtifact> = {
            [Tools.memory]: {
              key: trimmedKey,
              type: 'delete',
              ...(agentId ? { agentId } : {}),
            },
          };

          /** A Stop rejects the call but leaves this function running. */
          if (config?.signal?.aborted) {
            return ['Stopped before the memory was deleted.', undefined];
          }
          const result = await deleteMemory({ userId, key: trimmedKey, agentId });
          if (result.ok) {
            const freed = ledger.tokensByKey.get(trimmedKey);
            if (freed != null) {
              ledger.totalTokens -= freed;
              /** The key stays known, so it can be written again under its stored name. */
              ledger.tokensByKey.set(trimmedKey, 0);
            }
            ledger.valuesByKey.delete(trimmedKey);
            onWrite?.();
            logger.debug(`Memory deleted for key "${trimmedKey}" for user "${userId}"`);
            return [`Memory deleted for key "${trimmedKey}"`, artifact];
          }
          logger.warn(`Failed to delete memory for key "${trimmedKey}" for user "${userId}"`);
          return [`Failed to delete memory for key "${trimmedKey}"`, undefined];
        } catch (error) {
          logger.error('Memory Agent failed to delete memory', getSafeErrorMetadata(error));
          return [`Error deleting memory for key "${trimmedKey}"`, undefined];
        }
      };
      return ledger.queue(run);
    },
    {
      name: DELETE_MEMORY_TOOL_NAME,
      description: DELETE_MEMORY_DESCRIPTION,
      responseFormat: 'content_and_artifact',
      schema: z.object({
        key: z
          .string()
          .describe(
            validKeys && validKeys.length > 0
              ? `The key of the memory to delete. Must be one of: ${validKeys.join(', ')}`
              : 'The key identifier of the memory to delete',
          ),
      }),
    },
  );
};
/**
 * Strict usage guard appended to the agent's instructions when the inline
 * memory tools are registered, preserving the memory-agent's explicit-request
 * behavior so the model never stores facts it merely observed.
 */
export const memoryToolUsageGuard = `Only use the \`set_memory\` and \`delete_memory\` tools when the user explicitly asks you to remember, update, or forget something (e.g. "remember that...", "don't forget...", "forget..."). Never store information merely because the user mentioned it in conversation.`;

/**
 * LLM-facing definitions for the inline memory tool pair, used by the
 * event-driven (definitions-only) loader. The `memory` capability string on
 * an agent's `tools` array expands into this pair at initialize time via
 * {@link registerMemoryTools}; the runtime instances created in the tool
 * service enforce `validKeys`/`tokenLimit` and emit memory artifacts.
 * `validKeys` is surfaced in the key descriptions so the model is told the
 * allowed keys up front, matching the runtime `createMemoryTool` schema.
 */
export function getMemoryToolDefinitions(validKeys?: string[]): LCTool[] {
  const hasValidKeys = Array.isArray(validKeys) && validKeys.length > 0;
  return [
    {
      name: SET_MEMORY_TOOL_NAME,
      description: SET_MEMORY_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          key: {
            type: 'string',
            description: hasValidKeys
              ? `The key of the memory value. Must be one of: ${validKeys!.join(', ')}`
              : SET_MEMORY_KEY_DESCRIPTION,
          },
          value: {
            type: 'string',
            description: SET_MEMORY_VALUE_DESCRIPTION,
          },
          replace: {
            type: 'boolean',
            description: SET_MEMORY_REPLACE_DESCRIPTION,
          },
        },
        required: ['key', 'value'],
      },
    },
    {
      name: DELETE_MEMORY_TOOL_NAME,
      description: DELETE_MEMORY_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          key: {
            type: 'string',
            description: hasValidKeys
              ? `The key of the memory to delete. Must be one of: ${validKeys!.join(', ')}`
              : 'The key identifier of the memory to delete',
          },
        },
        required: ['key'],
      },
    },
  ] as LCTool[];
}

/**
 * Idempotently registers the inline memory tool pair (`set_memory` +
 * `delete_memory`) into the run's tool registry and tool-definition list.
 * Mirrors `registerCodeExecutionTools`: the `memory` capability string stays
 * as the `agent.tools` trigger marker and expands into this pair here so the
 * definitions-only loader surfaces both tools to the LLM.
 */
export function registerMemoryTools({
  toolRegistry,
  toolDefinitions,
  validKeys,
}: {
  toolRegistry?: LCToolRegistry;
  toolDefinitions?: LCTool[];
  validKeys?: string[];
}): { toolDefinitions: LCTool[]; registered: string[]; toolNames: string[] } {
  const memoryToolDefinitions = getMemoryToolDefinitions(validKeys);
  const toolNames = memoryToolDefinitions.map((def) => def.name);
  const inputDefinitions = toolDefinitions ?? [];
  const newDefs: LCTool[] = [];
  const registered: string[] = [];

  for (const def of memoryToolDefinitions) {
    const inRegistry = toolRegistry?.has(def.name) === true;
    const inDefs = inputDefinitions.some((d) => d.name === def.name);
    if (inRegistry || inDefs) {
      continue;
    }
    toolRegistry?.set(def.name, def);
    newDefs.push(def);
    registered.push(def.name);
  }

  if (newDefs.length === 0) {
    return { toolDefinitions: inputDefinitions, registered, toolNames };
  }
  return { toolDefinitions: [...inputDefinitions, ...newDefs], registered, toolNames };
}

type GetRoleByName = (
  roleName: string,
  fieldsToSelect?: string | string[],
) => Promise<IRole | null>;

type InlineMemoryAgent =
  | {
      id?: string;
      tools?: unknown[];
      memoryToolsRegistered?: boolean;
      memory_scope?: MemoryScope;
      memory_access?: MemoryAccess | null;
    }
  | null
  | undefined;

/**
 * Resolves the memory partition an agent reads/writes: its persisted id when
 * the agent opted into isolated memory (`memory_scope: 'agent'`), otherwise
 * `undefined` for the shared personal pool. Runtime ids carry a `____N`
 * suffix in added-conversation paths, so the suffix is stripped to keep the
 * partition stable across single- and multi-agent runs. Ephemeral agents
 * never carry `memory_scope`, so they always resolve to the shared pool.
 */
export function getMemoryAgentId(agent: InlineMemoryAgent): string | undefined {
  if (agent?.memory_scope === MemoryScope.agent && typeof agent.id === 'string' && agent.id) {
    return stripAgentIdSuffix(agent.id);
  }
  return undefined;
}

/**
 * Whether an agent carries the inline memory tools. Prefers the LibreChat-only
 * `memoryToolsRegistered` flag set by `initializeAgent`, falling back to the raw
 * `memory` capability marker on `tools`. This works for both the raw agent and
 * the initialized config that may be held in the tool-execution context, and
 * never matches an MCP tool that merely shares the `set_memory`/`delete_memory`
 * name (that name only collides at the tool level, not the capability marker).
 */
export function agentHasInlineMemoryTools(agent: InlineMemoryAgent): boolean {
  if (!agent || agent.memory_access === MemoryAccess.none) {
    return false;
  }
  /** An initialized config carries an explicit boolean: honor it so an agent
   *  whose registration was denied (`false`) is not treated as memory-enabled
   *  just because the raw `memory` marker survives in `tools`. Fall back to the
   *  marker only for the raw agent, where the flag is absent. */
  if (typeof agent.memoryToolsRegistered === 'boolean') {
    return agent.memoryToolsRegistered;
  }
  return (agent.tools ?? []).some(
    (entry) =>
      (typeof entry === 'string' ? entry : (entry as { name?: string })?.name) === Tools.memory,
  );
}

/** What the first agent of a run may do when its owner has chosen nothing. */
const UNSET_ACCESS: Record<MemoryReader, 'read' | 'none'> = { person: 'read', key: 'none' };

export interface MemoryRun {
  /** Whether the agent is the first one of the run. */
  first?: boolean;
  /** Whether the automatic memory step is on (`isMemoryAgentEnabled`): every agent then reads. */
  extracts?: boolean;
  reader: MemoryReader;
}

/**
 * What an agent may do with the person's memories in this run. Asked after the person's opt-out,
 * their role, the deployment and the request, which it cannot overrule. `edit` also shows the keys of memories.
 */
export function getMemoryAccess(
  agent: InlineMemoryAgent,
  { first = false, extracts = false, reader }: MemoryRun,
): 'edit' | 'read' | 'none' {
  if (agent?.memory_access === MemoryAccess.none) return 'none';
  if (agentHasInlineMemoryTools(agent)) return 'edit';
  if (agent?.memory_access === MemoryAccess.read) return 'read';
  return first || extracts ? UNSET_ACCESS[reader] : 'none';
}

/**
 * Request-scoped cache so that multiple memory-enabled agents in one run (and
 * the run's memory context load) share a single `getFormattedMemories` call
 * per partition instead of each re-fetching the same memories.
 */
const requestMemoriesCache = new WeakMap<object, Map<string, Promise<FormattedMemoriesResult>>>();

export function getRequestMemories({
  req,
  userId,
  agentId,
  getFormattedMemories,
}: {
  req: object;
  userId: string | ObjectId;
  /** Agent partition; omit for the shared personal pool */
  agentId?: string;
  getFormattedMemories: MemoryMethods['getFormattedMemories'];
}): Promise<FormattedMemoriesResult> {
  let partitions = requestMemoriesCache.get(req);
  if (!partitions) {
    partitions = new Map();
    requestMemoriesCache.set(req, partitions);
  }
  const partitionKey = agentId ?? '';
  const cached = partitions.get(partitionKey);
  if (cached) {
    return cached;
  }
  const read = getFormattedMemories({ userId, agentId });
  partitions.set(partitionKey, read);
  /** A failed read is shared by the callers already waiting on it, never kept for later ones. */
  const forget = () => {
    if (partitions.get(partitionKey) === read) {
      partitions.delete(partitionKey);
    }
  };
  read.then((result) => {
    if (result.readFailed) {
      forget();
    }
  }, forget);
  return read;
}

/** What a turn may read from memory, or `undefined` when it cannot be loaded, which is logged. */
export async function loadRequestMemories(
  params: Parameters<typeof getRequestMemories>[0],
): Promise<Pick<FormattedMemoriesResult, 'withKeys' | 'withoutKeys' | 'valuesByKey'> | undefined> {
  try {
    const { withKeys, withoutKeys, valuesByKey } = await getRequestMemories(params);
    return { withKeys, withoutKeys, valuesByKey };
  } catch (error) {
    logger.error('[memory] Error loading memories', getSafeErrorMetadata(error));
    return undefined;
  }
}

/**
 * The memory agent once `initializing` settles. When its endpoint's stored address is refused the
 * agent records nothing, and the turn still reads what is stored.
 */
export async function resolveMemoryAgent<T>(
  initializing: Promise<T>,
  params: Parameters<typeof getRequestMemories>[0],
): Promise<{ agent: T } | { memories: Awaited<ReturnType<typeof loadRequestMemories>> }> {
  const agent = await skipBlockedEndpoint(initializing);
  return agent == null ? { memories: await loadRequestMemories(params) } : { agent };
}

/** One queue per request partition, so the inline memory tools of a turn change it in turn
 *  even though each tool round builds its own instances. */
const requestMemoryLedgers = new WeakMap<object, Map<string, MemoryLedger>>();

function getRequestMemoryLedger(req: object, agentId = ''): MemoryLedger {
  const partitions = requestMemoryLedgers.get(req) ?? new Map<string, MemoryLedger>();
  requestMemoryLedgers.set(req, partitions);
  const ledger = partitions.get(agentId) ?? createMemoryLedger();
  partitions.set(agentId, ledger);
  return ledger;
}

/**
 * Drops the cached memories for a request partition so the next
 * {@link getRequestMemories} re-fetches. Inline `set_memory`/`delete_memory`
 * writes call this on success so a later tool round in the same response is
 * seeded with the post-write usage total instead of a stale pre-write one.
 */
export function invalidateRequestMemories(req: object, agentId?: string): void {
  requestMemoriesCache.get(req)?.delete(agentId ?? '');
}

/** Memory tools check whether the turn is temporary, which reads the conversation and the body. */
type MemoryCaller = TurnCaller & TurnConversationRequest;

/**
 * Re-checks the run-level memory gate at tool-execution time: the chat is not temporary, the agents
 * `memory` capability is enabled, memory is configured, the user hasn't opted
 * out, and the user holds the required (write) permissions. The event-driven
 * executor loads tools by requested name, so this must be re-verified rather
 * than trusted from registration time.
 */
export async function isMemoryToolAllowed({
  req,
  writePermissions = [],
  getRoleByName,
}: {
  req: MemoryCaller;
  writePermissions?: Permissions[];
  getRoleByName: GetRoleByName;
}): Promise<boolean> {
  /** Temporary turns never change stored memories, whichever agent asks. */
  if (isTemporaryTurn(req)) {
    return false;
  }
  const agentsCapabilities = req?.config?.endpoints?.[EModelEndpoint.agents]?.capabilities;
  if (
    !Array.isArray(agentsCapabilities) ||
    !agentsCapabilities.includes(AgentCapabilities.memory)
  ) {
    return false;
  }
  if (!isMemoryEnabled(req?.config?.memory)) {
    return false;
  }
  if (!req?.user || req.user.personalization?.memories === false) {
    return false;
  }
  try {
    return await checkAccess({
      user: req.user,
      permissionType: PermissionTypes.MEMORIES,
      permissions: [Permissions.USE, ...writePermissions],
      getRoleByName,
    });
  } catch (error) {
    logger.error('[memory] Memory permission check failed', getSafeErrorMetadata(error));
    return false;
  }
}

/**
 * Builds an inline memory tool instance for the event-driven executor, applying
 * the full opt-in + permission + config gate. Returns `null` when the call is
 * not permitted (e.g. a hallucinated/undeclared call, missing write permission,
 * or a disabled capability), so the executor drops the tool.
 */
export async function buildInlineMemoryTool({
  toolName,
  req,
  agent,
  userId,
  memoryMethods,
  getRoleByName,
}: {
  toolName: string;
  req: MemoryCaller;
  agent: InlineMemoryAgent;
  userId: string | ObjectId;
  memoryMethods: Pick<MemoryMethods, 'setMemory' | 'deleteMemory' | 'getFormattedMemories'>;
  getRoleByName: GetRoleByName;
}): Promise<DynamicStructuredTool | null> {
  if (!agentHasInlineMemoryTools(agent)) {
    return null;
  }

  const memoryConfig = req?.config?.memory;
  const validKeys = memoryConfig?.validKeys as string[] | undefined;
  const memoryAgentId = getMemoryAgentId(agent);

  if (toolName === DELETE_MEMORY_TOOL_NAME) {
    const allowed = await isMemoryToolAllowed({
      req,
      writePermissions: [Permissions.UPDATE],
      getRoleByName,
    });
    if (!allowed) {
      return null;
    }
    return createDeleteMemoryTool({
      userId,
      agentId: memoryAgentId,
      deleteMemory: memoryMethods.deleteMemory,
      validKeys,
      onWrite: () => invalidateRequestMemories(req, memoryAgentId),
      ledger: getRequestMemoryLedger(req, memoryAgentId),
    });
  }

  const allowed = await isMemoryToolAllowed({
    req,
    writePermissions: [Permissions.CREATE, Permissions.UPDATE],
    getRoleByName,
  });
  if (!allowed) {
    return null;
  }

  const charLimit = memoryConfig?.charLimit as number | undefined;
  const tokenLimit = memoryConfig?.tokenLimit as number | undefined;
  const load = () =>
    getRequestMemories({
      req,
      userId,
      agentId: memoryAgentId,
      getFormattedMemories: memoryMethods.getFormattedMemories,
    });
  /** Reported as a failed write: "invalid key" would have the model save a second entry, a new
   *  fact would replace what is saved, and without the usage total the limit cannot be checked. */
  const readStored = async () => {
    const formatted = await load();
    if (formatted.readFailed) {
      throw new Error('Stored memories could not be read');
    }
    return formatted;
  };
  const ledger = getRequestMemoryLedger(req, memoryAgentId);
  if (tokenLimit) {
    try {
      const formatted = await load();
      /** A formatted read failure has no trustworthy usage total. */
      if (formatted.readFailed) {
        return null;
      }
      /** A key deleted later in the turn stays known under its stored name. */
      for (const [key, count] of formatted.tokenCountsByKey ?? []) {
        if (!ledger.tokensByKey.has(key)) {
          ledger.tokensByKey.set(key, count);
        }
      }
    } catch (error) {
      logger.error(
        '[memory] Failed to load memory token count for set_memory',
        getSafeErrorMetadata(error),
      );
      /** Fail closed: without the current usage total a configured tokenLimit
       *  could be silently bypassed. */
      return null;
    }
  }

  return createMemoryTool({
    userId,
    agentId: memoryAgentId,
    setMemory: memoryMethods.setMemory,
    validKeys,
    charLimit,
    tokenLimit,
    ledger,
    readStored,
    filters: req.config?.filters,
    onWrite: () => invalidateRequestMemories(req, memoryAgentId),
  });
}

export class BasicToolEndHandler implements EventHandler {
  private callback?: ToolEndCallback;
  constructor(callback?: ToolEndCallback) {
    this.callback = callback;
  }

  handle(
    event: string,
    data: StreamEventData | undefined,
    metadata?: Record<string, unknown>,
  ): void {
    if (!metadata) {
      console.warn(`Graph or metadata not found in ${event} event`);
      return;
    }
    const toolEndData = data as ToolEndData | undefined;
    if (!toolEndData?.output) {
      console.warn('No output found in tool_end event');
      return;
    }
    this.callback?.(toolEndData, metadata);
  }
}

/** Collects token usage from the memory run so the caller can record it. */
const createMemoryUsageHandler = (
  collectedUsage: UsageMetadata[],
  runId: string,
  llmConfig?: Partial<LLMConfig>,
): EventHandler => ({
  handle: (_event, data, metadata) => {
    const usage = (data as { output?: { usage_metadata?: UsageMetadata } } | undefined)?.output
      ?.usage_metadata;
    if (!usage) {
      return;
    }
    const model = metadata?.ls_model_name ?? (llmConfig as { model?: string } | undefined)?.model;
    collectedUsage.push({
      ...usage,
      runId,
      ...(typeof model === 'string' ? { model } : {}),
      ...(llmConfig?.provider ? { provider: llmConfig.provider } : {}),
    });
  },
});

/** Model settings for memory runs: never streamed, no retries, provider quirks applied. */
function buildMemoryLLMConfig({
  llmConfig,
  user,
  tenantId,
  primaryAgent,
  conversationId,
  messageId,
}: {
  llmConfig?: Partial<LLMConfig>;
  user?: IUser;
  tenantId?: string;
  primaryAgent?: Partial<Agent>;
  conversationId: string;
  messageId: string;
}): LLMConfig {
  const defaultLLMConfig: LLMConfig = {
    provider: Providers.OPENAI,
    model: 'gpt-4.1-mini',
    temperature: 0.4,
    streaming: false,
    disableStreaming: true,
  };

  const finalLLMConfig = {
    ...defaultLLMConfig,
    ...normalizeMemoryLLMConfig(llmConfig),
    maxRetries: 0,
    /**
     * Ensure streaming is always disabled for memory processing
     */
    streaming: false,
    disableStreaming: true,
  } as LLMConfig;

  // Handle GPT-5+ models
  if ('model' in finalLLMConfig && /\bgpt-[5-9](?:\.\d+)?\b/i.test(finalLLMConfig.model ?? '')) {
    // Remove temperature for GPT-5+ models
    delete finalLLMConfig.temperature;

    // Move maxTokens to modelKwargs for GPT-5+ models
    if ('maxTokens' in finalLLMConfig && finalLLMConfig.maxTokens != null) {
      const modelKwargs = (finalLLMConfig as OpenAIClientOptions).modelKwargs ?? {};
      const paramName =
        (finalLLMConfig as OpenAIClientOptions).useResponsesApi === true
          ? 'max_output_tokens'
          : 'max_completion_tokens';
      modelKwargs[paramName] = finalLLMConfig.maxTokens;
      delete finalLLMConfig.maxTokens;
      (finalLLMConfig as OpenAIClientOptions).modelKwargs = modelKwargs;
    }
  }

  const bedrockConfig = finalLLMConfig as {
    additionalModelRequestFields?: { thinking?: unknown };
    temperature?: number;
  };
  if (
    llmConfig?.provider === Providers.BEDROCK &&
    bedrockConfig.additionalModelRequestFields?.thinking != null &&
    bedrockConfig.temperature != null
  ) {
    (finalLLMConfig as unknown as Record<string, unknown>).temperature = 1;
  }

  const anthropicConfig = finalLLMConfig as {
    thinking?: { type?: string };
  };
  if (
    llmConfig?.provider === Providers.ANTHROPIC &&
    (anthropicConfig.thinking?.type === 'enabled' || anthropicConfig.thinking?.type === 'adaptive')
  ) {
    stripSamplingParams(finalLLMConfig as Record<string, unknown>, 'invocationKwargs');
  }

  /** Claude models that reject sampling parameters answer 400 to the default temperature. */
  const memoryModel = (finalLLMConfig as { model?: unknown }).model;
  if (
    (llmConfig?.provider === Providers.ANTHROPIC || llmConfig?.provider === Providers.BEDROCK) &&
    typeof memoryModel === 'string' &&
    omitsSamplingParameters(memoryModel)
  ) {
    stripSamplingParams(
      finalLLMConfig as Record<string, unknown>,
      llmConfig.provider === Providers.BEDROCK
        ? 'additionalModelRequestFields'
        : 'invocationKwargs',
    );
  }

  /**
   * Resolve request-based headers across provider-specific carriers (OpenAI
   * `configuration.defaultHeaders`, native Anthropic `clientOptions.defaultHeaders`)
   * so gateway-fronted built-in providers receive resolved metadata/auth headers
   * on memory extraction too. Native Google headers are resolved at init.
   */
  resolveConfigHeaders({
    llmConfig: finalLLMConfig as unknown as RunLLMConfig,
    user: user ? createSafeUser(user) : undefined,
    tenantId,
    body: { conversationId, messageId },
    agent: primaryAgent,
  });
  return finalLLMConfig;
}

/** Saved memories are compacted once they pass this share of `tokenLimit`… */
const MEMORY_COMPACT_AT = 0.8;
/** …down to about this share, leaving room for new facts. */
const MEMORY_COMPACT_TARGET = 0.5;

const compactPrompt = (profile: string, targetTokens: number): string =>
  `You tidy a user's saved profile so it stays short. Below is the profile as a JSON object: each key holds facts about the user, oldest first.

Rewrite every key:
- keep every lasting fact; never add or invent facts;
- merge facts that say the same thing;
- when a later fact replaces an earlier one (a new job, a new age), keep only the later one;
- write short plain sentences without gendered pronouns, and keep names exactly as written.

Keep the same keys. Keep the whole profile under about ${targetTokens} tokens.
Reply with only the JSON object.

${profile}`;

function contentText(content: MessageContentComplex[] | string | undefined): string {
  if (typeof content === 'string') {
    return content;
  }
  return (content ?? [])
    .map((part) =>
      typeof part === 'object' && part != null && 'text' in part && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('');
}

/** Reads the model's rewritten profile, keeping only keys it already had. */
export function parseCompactedMemories(
  text: string,
  current: ReadonlyMap<string, string>,
): Map<string, string> | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }
  const rewritten = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed)) {
    if (current.has(key) && typeof value === 'string' && value.trim()) {
      rewritten.set(key, value.trim());
    }
  }
  return rewritten.size > 0 ? rewritten : undefined;
}

/**
 * Asks the memory model to shorten the saved memories and writes the result
 * when it is smaller. Keys the model leaves out are kept as they are.
 * @returns whether anything was rewritten
 */
export async function compactMemories({
  ledger,
  userId,
  agentId,
  setMemory,
  tokenLimit,
  conversationId,
  llmConfig,
  provider,
  customHandlers,
  langfuse,
  signal,
}: {
  ledger: MemoryLedger;
  userId: string | ObjectId;
  agentId?: string;
  setMemory: MemoryMethods['setMemory'];
  tokenLimit: number;
  conversationId: string;
  llmConfig: LLMConfig;
  provider?: string;
  customHandlers?: Record<string, EventHandler>;
  /** Tracing settings from `buildLangfuseConfig`; a run without them traces on raw env keys */
  langfuse?: RunConfig['langfuse'];
  signal?: AbortSignal;
}): Promise<boolean> {
  if (ledger.valuesByKey.size === 0 || signal?.aborted) {
    return false;
  }
  const before = ledger.totalTokens;
  try {
    const profile = JSON.stringify(Object.fromEntries(ledger.valuesByKey), null, 2);
    const run = await Run.create({
      runId: `memory-compact-${Date.now()}`,
      graphConfig: { type: 'standard', llmConfig, tools: [] },
      customHandlers,
      returnContent: true,
      ...(langfuse ? { langfuse } : {}),
    });
    const config = {
      runName: 'MemoryCompact',
      configurable: { user_id: userId, thread_id: conversationId, provider },
      streamMode: 'values',
      recursionLimit: 3,
      version: 'v2',
      ...(signal ? { signal } : {}),
    } as const;
    const content = await run.processStream(
      {
        messages: [
          new HumanMessage(compactPrompt(profile, Math.floor(tokenLimit * MEMORY_COMPACT_TARGET))),
        ],
      },
      config,
    );
    const rewritten = parseCompactedMemories(contentText(content), ledger.valuesByKey);
    if (!rewritten) {
      logger.warn('[MemoryAgent] Compaction returned no usable profile', { userId });
      return false;
    }
    const counts = new Map(
      await Promise.all(
        [...rewritten].map(async ([key, value]) => [key, await countTokens(value)] as const),
      ),
    );
    const after = [...ledger.tokensByKey].reduce(
      (total, [key, tokens]) => total + (counts.get(key) ?? tokens),
      0,
    );
    if (after >= before) {
      logger.warn('[MemoryAgent] Compaction did not shorten memories', { userId, before, after });
      return false;
    }
    for (const [key, value] of rewritten) {
      if (value === ledger.valuesByKey.get(key)) {
        continue;
      }
      const tokenCount = counts.get(key) ?? (await countTokens(value));
      const result = await setMemory({ userId, key, value, tokenCount, agentId });
      if (!result.ok) {
        continue;
      }
      ledger.totalTokens += tokenCount - (ledger.tokensByKey.get(key) ?? 0);
      ledger.tokensByKey.set(key, tokenCount);
      ledger.valuesByKey.set(key, value);
    }
    logger.info('[MemoryAgent] Compacted memories', {
      userId,
      before,
      after: ledger.totalTokens,
    });
    return ledger.totalTokens < before;
  } catch (error) {
    if (!signal?.aborted) {
      logger.error('[MemoryAgent] Memory compaction failed', {
        userId,
        ...getSafeErrorMetadata(error),
      });
    }
    return false;
  }
}

export async function processMemory({
  res,
  userId,
  agentId,
  setMemory,
  deleteMemory,
  messages,
  inspectionMessages,
  privateTextTokens,
  signal,
  collectedUsage,
  memory,
  memoryEntries,
  messageId,
  conversationId,
  validKeys,
  instructions,
  llmConfig,
  tokenLimit,
  totalTokens = 0,
  tokenCountsByKey,
  valuesByKey,
  filters,
  streamId = null,
  jobCreatedAt,
  user,
  primaryAgent,
  tenantId,
  appConfig,
  isTemporary,
  traceContext,
  approval = { policy: appConfig?.endpoints?.[EModelEndpoint.agents]?.toolApproval },
}: {
  res: ServerResponse;
  setMemory: MemoryMethods['setMemory'];
  deleteMemory: MemoryMethods['deleteMemory'];
  userId: string | ObjectId;
  /** Agent partition; omit for the shared personal pool */
  agentId?: string;
  primaryAgent?: Partial<Agent>;
  memory: string;
  messageId: string;
  conversationId: string;
  messages: BaseMessage[];
  inspectionMessages?: BaseMessage[];
  privateTextTokens?: ReadonlySet<string>;
  /** Cancels extraction when the user stops the reply */
  signal?: AbortSignal;
  /** Receives the token usage of each model call in the memory run */
  collectedUsage?: UsageMetadata[];
  validKeys?: string[];
  instructions: string;
  /** Canonical rows preserve key/value granularity for field-scoped policy. */
  memoryEntries?: readonly {
    key?: string;
    value?: string;
    summary?: string;
  }[];
  tokenLimit?: number;
  totalTokens?: number;
  tokenCountsByKey?: ReadonlyMap<string, number>;
  valuesByKey?: ReadonlyMap<string, string>;
  filters?: FiltersConfig;
  llmConfig?: Partial<LLMConfig>;
  streamId?: string | null;
  jobCreatedAt?: number;
  user?: IUser;
  tenantId?: string;
  appConfig?: AppConfig;
  isTemporary?: boolean;
  traceContext?: LangfuseTraceContext;
  /** The chat turn's tool-approval rules; defaults to the endpoint policy. */
  approval?: TurnToolApproval;
}): Promise<(TAttachment | null)[] | undefined> {
  try {
    signal?.throwIfAborted();
    const submittedMessages = (inspectionMessages ?? messages).filter(
      (message) => message._getType() !== 'ai',
    );
    let memories = memoryEntries ?? [];
    if (memoryEntries == null && memory) {
      /**
       * Direct callers may only have the formatted context. Inspect it
       * conservatively under every field so field selection cannot turn
       * missing canonical provenance into a bypass.
       */
      memories = [{ key: memory, value: memory, summary: memory }];
    }
    assertModelBoundContent({
      filters,
      privateTextTokens,
      submittedMessages,
      agents: [{ instructions, model_parameters: llmConfig }],
      memories,
    });

    const finalLLMConfig = buildMemoryLLMConfig({
      llmConfig,
      user,
      tenantId,
      primaryAgent,
      conversationId,
      messageId,
    });
    const langfuse = {
      ...buildLangfuseConfig({
        appConfig,
        runId: messageId,
        agentId: primaryAgent?.id,
        tenantId: tenantId ?? user?.tenantId,
        isTemporary,
        user,
        traceContext: {
          ...traceContext,
          conversationId: traceContext?.conversationId ?? conversationId,
          provider: traceContext?.provider ?? finalLLMConfig.provider,
          model: traceContext?.model ?? finalLLMConfig.model,
        },
      }),
      // Share response sampling, but not its feedback trace ID. Keep runId for attachments.
      deterministicTraceId: false,
    };
    const usageHandlersFor = (runId: string): Record<string, EventHandler> =>
      collectedUsage
        ? {
            [GraphEvents.CHAT_MODEL_END]: createMemoryUsageHandler(
              collectedUsage,
              runId,
              llmConfig,
            ),
          }
        : {};
    const ledger = createMemoryLedger({ totalTokens, tokenCountsByKey, valuesByKey });
    /** Compaction rewrites memories, so it needs the same leave as `set_memory`. */
    const canCompact = canRunUnattended(approval.policy, SET_MEMORY_TOOL_NAME);
    const compact =
      tokenLimit && canCompact
        ? () =>
            compactMemories({
              ledger,
              userId,
              agentId,
              setMemory,
              tokenLimit,
              conversationId,
              llmConfig: finalLLMConfig,
              provider: llmConfig?.provider,
              customHandlers: usageHandlersFor(randomUUID()),
              langfuse,
              signal,
            })
        : undefined;

    /** Nobody can be asked here, so a change that needs approval is left to the chat agent. */
    const tools = [
      createMemoryTool({
        userId,
        agentId,
        tokenLimit,
        setMemory,
        validKeys,
        ledger,
        compact,
        filters,
        userWords: messages
          .filter((message) => message._getType() === 'human')
          .map((message) => getUserWords(getMessageText(message)))
          .join('\n'),
      }),
      createDeleteMemoryTool({
        userId,
        agentId,
        validKeys,
        deleteMemory,
        ledger,
      }),
    ].filter(({ name }) => canRunUnattended(approval.policy, name));
    if (tools.length === 0) {
      logger.debug('[MemoryAgent] Skipped: tool approval covers every memory tool');
      return [];
    }
    const hooks = buildUnattendedApprovalHooks({
      approval,
      context: {
        userId: user?.id ?? String(userId),
        conversationId,
        tenantId: tenantId ?? user?.tenantId,
        appConfig,
      },
      agentId: primaryAgent?.id,
      toolNames: tools.map(({ name }) => name),
    });

    const currentMemoryTokens = totalTokens;

    let memoryStatus = `# Existing memory:\n${memory ?? 'No existing memories'}`;

    if (tokenLimit) {
      const remainingTokens = Math.max(tokenLimit - currentMemoryTokens, 0);
      memoryStatus = `# Memory Status:
Current memory usage: ${currentMemoryTokens} tokens
Token limit: ${tokenLimit} tokens
Remaining capacity: ${remainingTokens} tokens

# Existing memory:
${memory ?? 'No existing memories'}`;
    }

    const artifactPromises: Promise<TAttachment | null>[] = [];
    const memoryCallback = createMemoryCallback({
      res,
      artifactPromises,
      streamId,
      jobCreatedAt,
    });
    const customHandlers = {
      [GraphEvents.TOOL_END]: new BasicToolEndHandler(memoryCallback),
      ...usageHandlersFor(randomUUID()),
    };

    /**
     * For Bedrock provider, include instructions in the user message instead of as a system prompt.
     * Bedrock's Converse API requires conversations to start with a user message, not a system message.
     * Other providers can use the standard system prompt approach.
     */
    const isBedrock = llmConfig?.provider === Providers.BEDROCK;

    let graphInstructions: string | undefined = instructions;
    let graphAdditionalInstructions: string | undefined = memoryStatus;
    /** Worked examples come first as earlier turns, then the chat under review. */
    const reviewMessages = [...memoryExampleTurns(), ...appendReviewReminder(messages)];
    let processedMessages = reviewMessages;

    if (isBedrock) {
      const combinedInstructions = [instructions, memoryStatus].filter(Boolean).join('\n\n');

      if (reviewMessages.length > 0) {
        const firstMessage = reviewMessages[0];
        const originalContent =
          typeof firstMessage.content === 'string' ? firstMessage.content : '';

        if (typeof firstMessage.content !== 'string') {
          logger.warn(
            'Bedrock memory processing: First message has non-string content, using empty string',
          );
        }

        const bedrockUserMessage = new HumanMessage(
          `${combinedInstructions}\n\n${originalContent}`,
        );
        processedMessages = [bedrockUserMessage, ...reviewMessages.slice(1)];
      } else {
        processedMessages = [new HumanMessage(combinedInstructions)];
      }

      graphInstructions = undefined;
      graphAdditionalInstructions = undefined;
    }

    const run = await Run.create({
      runId: messageId,
      graphConfig: {
        type: 'standard',
        llmConfig: finalLLMConfig,
        tools,
        instructions: graphInstructions,
        additional_instructions: graphAdditionalInstructions,
        toolEnd: true,
      },
      customHandlers,
      hooks,
      returnContent: true,
      langfuse,
    });

    signal?.throwIfAborted();
    const config = {
      ...(signal != null && { signal }),
      runName: 'MemoryRun',
      configurable: {
        user_id: userId,
        thread_id: conversationId,
        provider: llmConfig?.provider,
      },
      streamMode: 'values',
      recursionLimit: 3,
      version: 'v2',
    } as const;

    const inputs = {
      messages: processedMessages,
    };
    const content = await run.processStream(inputs, config);
    if (content) {
      logger.debug('[MemoryAgent] Processed successfully', {
        userId,
        conversationId,
        messageId,
        provider: llmConfig?.provider,
      });
    } else {
      logger.debug('[MemoryAgent] Returned no content', { userId, conversationId, messageId });
    }
    const attachments = await Promise.all(artifactPromises);
    if (compact && !signal?.aborted && ledger.totalTokens > tokenLimit! * MEMORY_COMPACT_AT) {
      await compact();
    }
    return attachments;
  } catch (error) {
    if (signal?.aborted) {
      logger.debug('[MemoryAgent] Stopped with the reply', { userId, conversationId, messageId });
      return;
    }
    logger.error(
      `[MemoryAgent] Failed to process memory | userId: ${userId} | conversationId: ${conversationId} | messageId: ${messageId}`,
      getSafeErrorMetadata(error),
    );
  }
}

export async function createMemoryProcessor({
  res,
  userId,
  agentId,
  messageId,
  memoryMethods,
  conversationId,
  req,
  config = {},
  filters,
  streamId = null,
  jobCreatedAt,
  user,
  primaryAgent,
  tenantId,
  appConfig,
  isTemporary,
  traceContext,
}: {
  res: ServerResponse;
  messageId: string;
  conversationId: string;
  userId: string | ObjectId;
  /** Agent partition; omit for the shared personal pool */
  agentId?: string;
  /** The primary agent whose turn triggered extraction — see {@link processMemory}. */
  primaryAgent?: Partial<Agent>;
  memoryMethods: RequiredMemoryMethods;
  /** Reuses the request-scoped formatted snapshot for the chat context. */
  req?: object;
  config?: MemoryConfig;
  filters?: FiltersConfig;
  streamId?: string | null;
  jobCreatedAt?: number;
  user?: IUser;
  tenantId?: string;
  appConfig?: AppConfig;
  isTemporary?: boolean;
  traceContext?: LangfuseTraceContext;
}): Promise<
  | [undefined, undefined]
  /** A temporary turn reads the memory context but gets no processor, so it writes nothing. */
  | [string, undefined]
  | [
      string,
      (
        messages: BaseMessage[],
        inspectionMessages?: BaseMessage[],
        privateTextTokens?: ReadonlySet<string>,
        signal?: AbortSignal,
        approval?: TurnToolApproval,
        collectedUsage?: UsageMetadata[],
      ) => Promise<(TAttachment | null)[] | undefined>,
    ]
> {
  const { validKeys, instructions, llmConfig, tokenLimit } = config;
  const finalInstructions = instructions || getDefaultInstructions(validKeys, tokenLimit);

  const [formatted, memoryEntries] = await Promise.all([
    (req
      ? getRequestMemories({
          req,
          userId,
          agentId,
          getFormattedMemories: memoryMethods.getFormattedMemories,
        })
      : memoryMethods.getFormattedMemories({ userId, agentId })
    ).catch((error) => {
      logger.error('[memory] Error loading automatic memory context', getSafeErrorMetadata(error));
      return undefined;
    }),
    isTemporary !== true && hasActivePiiPatterns(filters?.memories?.pii)
      ? memoryMethods.getUserMemories({ userId, agentId })
      : Promise.resolve(undefined),
  ]);
  /** Without the current memory snapshot we cannot safely seed token limits
   *  or assert that no previous memories exist. Skip extraction for this turn. */
  if (!formatted || formatted.readFailed) {
    return [undefined, undefined];
  }
  const { withKeys, withoutKeys, totalTokens, tokenCountsByKey, valuesByKey } = formatted;
  if (isTemporary === true) {
    return [withoutKeys, undefined];
  }

  return [
    withoutKeys,
    async function (
      messages: BaseMessage[],
      inspectionMessages?: BaseMessage[],
      privateTextTokens?: ReadonlySet<string>,
      signal?: AbortSignal,
      approval?: TurnToolApproval,
      /** Receives the token usage of each model call in the memory run, for the usage log */
      collectedUsage?: UsageMetadata[],
    ): Promise<(TAttachment | null)[] | undefined> {
      try {
        return await processMemory({
          res,
          userId,
          agentId,
          messages,
          inspectionMessages,
          privateTextTokens,
          signal,
          collectedUsage,
          validKeys,
          llmConfig,
          messageId,
          tokenLimit,
          streamId,
          jobCreatedAt,
          conversationId,
          memory: withKeys,
          memoryEntries,
          totalTokens: totalTokens || 0,
          tokenCountsByKey,
          valuesByKey,
          filters,
          instructions: finalInstructions,
          setMemory: memoryMethods.setMemory,
          deleteMemory: memoryMethods.deleteMemory,
          user,
          primaryAgent,
          tenantId,
          appConfig,
          isTemporary,
          traceContext,
          approval,
        });
      } catch (error) {
        logger.error('Memory Agent failed to process memory', getSafeErrorMetadata(error));
      }
    },
  ];
}

async function handleMemoryArtifact({
  res,
  data,
  metadata,
  streamId = null,
  jobCreatedAt,
}: {
  res: ServerResponse;
  data: ToolEndData;
  metadata?: ToolEndMetadata;
  streamId?: string | null;
  jobCreatedAt?: number;
}) {
  const output = data?.output as ToolMessage | undefined;
  if (!output) {
    return null;
  }

  if (!output.artifact) {
    return null;
  }

  const memoryArtifact = output.artifact[Tools.memory] as MemoryArtifact | undefined;
  if (!memoryArtifact) {
    return null;
  }

  const attachment: Partial<TAttachment> = {
    type: Tools.memory,
    toolCallId: output.tool_call_id,
    messageId: metadata?.run_id ?? '',
    conversationId: metadata?.thread_id ?? '',
    [Tools.memory]: memoryArtifact,
  };
  if (!res.headersSent) {
    return attachment;
  }
  if (streamId) {
    GenerationJobManager.emitChunk(
      streamId,
      { event: 'attachment', data: attachment },
      { expectedCreatedAt: jobCreatedAt },
    );
  } else {
    writeGuarded(res, `event: attachment\ndata: ${JSON.stringify(attachment)}\n\n`);
  }
  return attachment;
}

/**
 * Creates a memory callback for handling memory artifacts
 * @param params - The parameters object
 * @param params.res - The server response object
 * @param params.artifactPromises - Array to collect artifact promises
 * @param params.streamId - The stream ID for resumable mode, or null for standard mode
 * @param params.jobCreatedAt - The generation epoch that owns emitted artifacts
 * @returns The memory callback function
 */
export function createMemoryCallback({
  res,
  artifactPromises,
  streamId = null,
  jobCreatedAt,
}: {
  res: ServerResponse;
  artifactPromises: Promise<Partial<TAttachment> | null>[];
  streamId?: string | null;
  jobCreatedAt?: number;
}): ToolEndCallback {
  return async (data: ToolEndData, metadata?: Record<string, unknown>) => {
    const output = data?.output as ToolMessage | undefined;
    const memoryArtifact = output?.artifact?.[Tools.memory] as MemoryArtifact;
    if (memoryArtifact == null) {
      return;
    }
    artifactPromises.push(
      handleMemoryArtifact({ res, data, metadata, streamId, jobCreatedAt }).catch((error) => {
        logger.error('Error processing memory artifact content:', getSafeErrorMetadata(error));
        return null;
      }),
    );
  };
}
