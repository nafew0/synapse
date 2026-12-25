import { Constants, ContentTypes, Tools, resolveDisplayToolCall } from 'librechat-data-provider';
import type { StoredContentPart, Agents, PartMetadata } from 'librechat-data-provider';
import type { PartWithIndex } from '../content';
import { WEB_READ_TOOL_NAMES, WEB_SEARCH_TOOL_NAMES } from './toolLabels';

export type MilestoneKind =
  | 'skill'
  | 'search'
  | 'page'
  | 'code'
  | 'write'
  | 'read'
  | 'handoff'
  | 'other';

export interface StepCall {
  key: string;
  name: string;
  args: Agents.ToolCall['args'];
  output: string;
  durationMs?: number;
  finished: boolean;
  failed: boolean;
}

export type SubStep =
  | { type: 'thought'; key: string; text: string }
  | { type: 'call'; call: StepCall };

export interface Milestone {
  key: string;
  kind: MilestoneKind;
  calls: StepCall[];
  subs: SubStep[];
  running: boolean;
  failed: boolean;
}

let codeTools: ReadonlySet<string> | undefined;

/** Built on first use: app specs mock librechat-data-provider, so its enums are read lazily. */
function getCodeTools(): ReadonlySet<string> {
  codeTools ??= new Set<string>([
    Tools.execute_code,
    Tools.bash_tool,
    String(Constants.PROGRAMMATIC_TOOL_CALLING),
    String(Constants.BASH_PROGRAMMATIC_TOOL_CALLING),
  ]);
  return codeTools;
}

const WRITE_TOOLS: ReadonlySet<string> = new Set(['create_file', 'edit_file']);
const READ_TOOLS: ReadonlySet<string> = new Set(['read_file', 'file_search', 'retrieval']);
const ERROR_OUTPUT = /^(Error|Error processing tool)/;
const SKILL_FILE = /(^|\/)SKILL\.md$/i;

function kindOf(name: string): MilestoneKind {
  if (name === 'skill') {
    return 'skill';
  }
  if (name === Tools.web_search || WEB_SEARCH_TOOL_NAMES.has(name)) {
    return 'search';
  }
  if (WEB_READ_TOOL_NAMES.has(name)) {
    return 'page';
  }
  if (getCodeTools().has(name)) {
    return 'code';
  }
  if (WRITE_TOOLS.has(name)) {
    return 'write';
  }
  if (READ_TOOLS.has(name)) {
    return 'read';
  }
  if (name.startsWith(Constants.LC_TRANSFER_TO_) || name === Constants.SUBAGENT) {
    return 'handoff';
  }
  return 'other';
}

/** The `path` (or older `file_path`) a file tool call names. */
export function argPath(args: Agents.ToolCall['args']): string {
  const read = (field: string): string => {
    if (args != null && typeof args === 'object') {
      const value = (args as Record<string, unknown>)[field];
      return typeof value === 'string' ? value : '';
    }
    if (typeof args !== 'string') {
      return '';
    }
    const match = args.match(new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    return match ? match[1] : '';
  };
  return read('path') || read('file_path');
}

function toCall(part: StoredContentPart, idx: number): StepCall | null {
  if (part.type !== ContentTypes.TOOL_CALL) {
    return null;
  }
  const toolCall = part[ContentTypes.TOOL_CALL] as
    | (Agents.ToolCall & {
        progress?: number;
        runStepStatus?: PartMetadata['runStepStatus'];
      } & PartMetadata)
    | undefined;
  if (!toolCall) {
    return null;
  }
  /** A dispatcher call reads as the tool it ran. */
  const shown = resolveDisplayToolCall(toolCall);
  const output = typeof toolCall.output === 'string' ? toolCall.output : '';
  const finished = output.length > 0 || toolCall.progress === 1 || toolCall.runStepStatus != null;
  return {
    key: toolCall.id ?? `call-${idx}`,
    name: shown.name ?? '',
    args: shown.args,
    output,
    durationMs: toolCall.runStepDurationMs,
    finished,
    failed:
      toolCall.runStepStatus === 'failed' ||
      ERROR_OUTPUT.test(output) ||
      (toolCall as { backgroundTask?: { cancelled?: boolean } }).backgroundTask?.cancelled === true,
  };
}

function thoughtText(part: StoredContentPart): string {
  if (part.type === ContentTypes.THINK) {
    const think = (part as { think?: unknown }).think;
    return typeof think === 'string' ? think : '';
  }
  if (part.type === ContentTypes.TEXT) {
    const text = (part as { text?: unknown }).text;
    if (typeof text === 'string') {
      return text;
    }
    const value = (text as { value?: unknown } | null)?.value;
    return typeof value === 'string' ? value : '';
  }
  return '';
}

/** A read of a skill's own files belongs to the skill step that loaded it. */
function joinsSkill(call: StepCall, previous: Milestone | undefined): boolean {
  return (
    previous?.kind === 'skill' && call.name === 'read_file' && SKILL_FILE.test(argPath(call.args))
  );
}

/**
 * Turns one turn's activity into milestones: consecutive calls of the same
 * kind merge into one step, and thoughts and notes become hidden sub-steps of
 * the step that follows them (or of the last step, at the end).
 */
export function buildMilestones(parts: PartWithIndex[], live: boolean): Milestone[] {
  const milestones: Milestone[] = [];
  let pending: SubStep[] = [];

  for (const { part, idx } of parts) {
    const call = toCall(part, idx);
    if (call == null) {
      const text = thoughtText(part).trim();
      if (text) {
        pending.push({ type: 'thought', key: `thought-${idx}`, text });
      }
      continue;
    }
    const previous = milestones[milestones.length - 1];
    const kind = kindOf(call.name);
    const merge = previous != null && (previous.kind === kind || joinsSkill(call, previous));
    const target: Milestone = merge
      ? previous
      : { key: call.key, kind, calls: [], subs: [], running: false, failed: false };
    if (!merge) {
      milestones.push(target);
    }
    target.subs.push(...pending, { type: 'call', call });
    pending = [];
    if (!joinsSkill(call, previous) || !merge) {
      target.calls.push(call);
    }
    target.failed = target.failed || call.failed;
  }

  const last = milestones[milestones.length - 1];
  if (last != null && pending.length > 0) {
    last.subs.push(...pending);
  }
  for (const milestone of milestones) {
    milestone.running =
      live && milestone.subs.some((sub) => sub.type === 'call' && !sub.call.finished);
  }
  return milestones;
}
