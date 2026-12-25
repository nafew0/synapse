import { Constants, ContentTypes, resolveDisplayToolCall } from 'librechat-data-provider';
import type { StoredContentPart, Agents } from 'librechat-data-provider';
import type { PartWithIndex } from '../content';
import { hasPendingApprovalInPart, hasPendingAuthInPart } from '../pending';
import { AGENT_STYLE_TOOLS } from './routing';
import { ASK_USER_QUESTION } from '../ask';

/** One reply's content as the compact view draws it: a part on its own, or a folded block. */
export type CompactPart =
  | { type: 'single'; part: PartWithIndex }
  | { type: 'activity'; parts: PartWithIndex[] };

function toolCallName(part: StoredContentPart): string | undefined {
  if (part.type !== ContentTypes.TOOL_CALL) {
    return undefined;
  }
  const toolCall = part[ContentTypes.TOOL_CALL] as Agents.ToolCall | undefined;
  return toolCall && resolveDisplayToolCall(toolCall).name;
}

/**
 * A tool call that keeps its own card instead of folding into the block: a question for the user,
 * a call waiting for the user's approval or sign-in, a subagent run, whose card carries its controls
 * (open, stop) and its own transcript, and an image generation, whose card is the picture.
 */
function keepsOwnCard(part: StoredContentPart): boolean {
  const name = toolCallName(part) ?? '';
  return (
    name === ASK_USER_QUESTION ||
    name === Constants.SUBAGENT ||
    AGENT_STYLE_TOOLS.has(name) ||
    hasPendingApprovalInPart(part) ||
    hasPendingAuthInPart(part)
  );
}

/** A step a compact block folds away: any other tool call, handoffs included. */
export function isActivityStep(part: StoredContentPart): boolean {
  return part.type === ContentTypes.TOOL_CALL && !keepsOwnCard(part);
}

function lastActivityStep(parts: PartWithIndex[]): number {
  for (let i = parts.length - 1; i >= 0; i--) {
    if (isActivityStep(parts[i].part)) {
      return i;
    }
  }
  return -1;
}

/** Whether a part joins the block it sits in: a step, a thought, a note between steps or a label. */
function joinsBlock(part: StoredContentPart, position: number, lastStep: number): boolean {
  if (isActivityStep(part)) {
    return true;
  }
  if (part.type === ContentTypes.THINK || part.type === ContentTypes.ACTIVITY_LABEL) {
    return true;
  }
  if (part.type !== ContentTypes.TEXT) {
    return false;
  }
  return (part as { phase?: string }).phase === 'commentary' || position < lastStep;
}

/**
 * Folds a turn's thinking, tool steps, handoffs and in-between notes into one block, as Claude and
 * ChatGPT do. Text after the last step is the answer and stays outside, as do questions for the
 * user, calls waiting for approval, subagent runs and every other kind of part (images, errors,
 * summaries, steers, agent changes). A run of thoughts with no step in it is not a block: a reply
 * that only thought before answering shows its thinking as before.
 */
export function groupCompactActivity(parts: PartWithIndex[]): CompactPart[] {
  const result: CompactPart[] = [];
  const lastStep = lastActivityStep(parts);
  let block: PartWithIndex[] = [];

  const flush = () => {
    if (block.some(({ part }) => isActivityStep(part))) {
      result.push({ type: 'activity', parts: block });
    } else {
      for (const item of block) {
        if (item.part.type !== ContentTypes.ACTIVITY_LABEL) {
          result.push({ type: 'single', part: item });
        }
      }
    }
    block = [];
  };

  for (let position = 0; position < parts.length; position++) {
    const item = parts[position];
    if (item.part != null && joinsBlock(item.part, position, lastStep)) {
      block.push(item);
      continue;
    }
    flush();
    result.push({ type: 'single', part: item });
  }
  flush();
  return result;
}
