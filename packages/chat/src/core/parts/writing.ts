import type { Agents } from 'librechat-data-provider';
import { parseJsonField } from './parseJsonField';

/** The localization key naming the part of a document or script being written. */
export type WritingPhase =
  | 'com_ui_activity_writing_letterhead'
  | 'com_ui_activity_writing_memo'
  | 'com_ui_activity_writing_title'
  | 'com_ui_activity_writing_heading'
  | 'com_ui_activity_writing_paragraph'
  | 'com_ui_activity_writing_list'
  | 'com_ui_activity_writing_address'
  | 'com_ui_activity_writing_table'
  | 'com_ui_activity_writing_signature'
  | 'com_ui_activity_writing_image'
  | 'com_ui_activity_writing_subject'
  | 'com_ui_activity_writing_distribution'
  | 'com_ui_activity_writing_document'
  | 'com_ui_activity_writing_file'
  | 'com_ui_activity_writing_script';

export interface WritingProgress {
  phase: WritingPhase;
  snippet?: string;
}

/** Only the tail is searched: the newest part is what is being written now. */
const TAIL_CHARS = 4000;
const SNIPPET_CHARS = 90;

const BLOCK_PHASES: Record<string, WritingPhase> = {
  letterhead: 'com_ui_activity_writing_letterhead',
  memo: 'com_ui_activity_writing_memo',
  title: 'com_ui_activity_writing_title',
  heading: 'com_ui_activity_writing_heading',
  paragraph: 'com_ui_activity_writing_paragraph',
  list: 'com_ui_activity_writing_list',
  address: 'com_ui_activity_writing_address',
  table: 'com_ui_activity_writing_table',
  signature: 'com_ui_activity_writing_signature',
  image: 'com_ui_activity_writing_image',
};

/** Keys of the official-correspondence letter spec, which has no typed blocks. */
const KEY_PHASES: Record<string, WritingPhase> = {
  letterhead: 'com_ui_activity_writing_letterhead',
  title: 'com_ui_activity_writing_title',
  number: 'com_ui_activity_writing_memo',
  my_no: 'com_ui_activity_writing_memo',
  file_no: 'com_ui_activity_writing_memo',
  date: 'com_ui_activity_writing_memo',
  to: 'com_ui_activity_writing_address',
  from: 'com_ui_activity_writing_address',
  through: 'com_ui_activity_writing_address',
  subject: 'com_ui_activity_writing_subject',
  body: 'com_ui_activity_writing_paragraph',
  table: 'com_ui_activity_writing_table',
  items: 'com_ui_activity_writing_list',
  signer: 'com_ui_activity_writing_signature',
  signature: 'com_ui_activity_writing_signature',
  enclosures: 'com_ui_activity_writing_distribution',
  distribution: 'com_ui_activity_writing_distribution',
  copies: 'com_ui_activity_writing_distribution',
};

const BLOCK_TYPE = /["']type["']\s*:\s*["']([a-z_]+)["']/g;
const SPEC_KEY = /["']([a-z_]+)["']\s*:/g;
const STRING_VALUE = /(?::|\[|,)\s*(["'])((?:(?!\1)[^\\\n]|\\.){6,})\1/g;
const COMMENT_LINE = /^\s*(?:#|\/\/)\s*(.{6,})$/gm;

function lastMatch(pattern: RegExp, text: string): RegExpExecArray | null {
  let last: RegExpExecArray | null = null;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match != null; match = pattern.exec(text)) {
    last = match;
  }
  return last;
}

/** Prose the reader would recognise: has a space or non-Latin letters, and is not a path. */
function isProse(value: string): boolean {
  return !value.startsWith('/') && (/\s/.test(value) || /[\u0080-\uFFFF]/.test(value));
}

function clip(value: string): string {
  const line = value.replace(/\\n|\s+/g, ' ').trim();
  return line.length > SNIPPET_CHARS ? `${line.slice(0, SNIPPET_CHARS - 1)}…` : line;
}

function lastProse(text: string): string | undefined {
  let found: string | undefined;
  STRING_VALUE.lastIndex = 0;
  for (let match = STRING_VALUE.exec(text); match != null; match = STRING_VALUE.exec(text)) {
    if (isProse(match[2])) {
      found = match[2];
    }
  }
  return found;
}

/** The newest spec part in the text: a typed block, or a known letter-spec key. */
function lastPart(text: string): { phase: WritingPhase; index: number } | null {
  const block = lastMatch(BLOCK_TYPE, text);
  let key: { phase: WritingPhase; index: number } | null = null;
  SPEC_KEY.lastIndex = 0;
  for (let match = SPEC_KEY.exec(text); match != null; match = SPEC_KEY.exec(text)) {
    const phase = KEY_PHASES[match[1]];
    if (phase) {
      key = { phase, index: match.index };
    }
  }
  if (block != null && (key == null || block.index > key.index)) {
    return {
      phase: BLOCK_PHASES[block[1]] ?? 'com_ui_activity_writing_document',
      index: block.index,
    };
  }
  return key;
}

/** The body a tool call is streaming: a command, code, or a file's content. */
function bodyOf(name: string, args: Agents.ToolCall['args']): string {
  if (name === 'create_file' || name === 'edit_file') {
    return parseJsonField(args, 'content') || parseJsonField(args, 'new_text');
  }
  return parseJsonField(args, 'command') || parseJsonField(args, 'code');
}

/**
 * What a tool call that is still being written is about, read from the text
 * streamed so far: the part of a document spec it has reached and that part's
 * latest words, or the latest comment or text of a script. Undefined when there
 * is nothing readable yet.
 */
export function describeWriting(
  name: string,
  args: Agents.ToolCall['args'],
): WritingProgress | undefined {
  const body = bodyOf(name, args);
  if (!body) {
    return undefined;
  }
  const tail = body.slice(-TAIL_CHARS);

  const part = lastPart(tail);
  if (part != null) {
    const snippet = lastProse(tail.slice(part.index));
    return { phase: part.phase, ...(snippet ? { snippet: clip(snippet) } : {}) };
  }

  if (name === 'create_file' || name === 'edit_file') {
    const lines = tail.split('\n').filter((line) => line.trim().length > 0);
    const latest = lines[lines.length - 2] ?? lines[lines.length - 1];
    return {
      phase: 'com_ui_activity_writing_file',
      ...(latest ? { snippet: clip(latest.replace(/^[#>*\-\s]+/, '')) } : {}),
    };
  }

  const comment = lastMatch(COMMENT_LINE, tail)?.[1];
  const snippet = comment ?? lastProse(tail);
  return {
    phase: 'com_ui_activity_writing_script',
    ...(snippet ? { snippet: clip(snippet) } : {}),
  };
}
