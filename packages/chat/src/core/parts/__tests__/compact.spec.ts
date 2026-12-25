import { Constants, ContentTypes } from 'librechat-data-provider';
import type { StoredContentPart } from 'librechat-data-provider';
import type { PartWithIndex } from '../../content';
import type { CompactPart } from '../compact';
import { groupCompactActivity } from '../compact';

const namedCall = (id: string, name: string, extra: Record<string, unknown> = {}) =>
  ({
    type: ContentTypes.TOOL_CALL,
    [ContentTypes.TOOL_CALL]: { id, name, args: '{}', output: 'ok', ...extra },
  }) as unknown as StoredContentPart;

const toolCall = (id: string) => namedCall(id, 'web_search');

const think = (text: string) =>
  ({ type: ContentTypes.THINK, [ContentTypes.THINK]: text }) as unknown as StoredContentPart;

const text = (value: string, phase?: 'commentary' | 'final_answer') =>
  ({ type: ContentTypes.TEXT, [ContentTypes.TEXT]: value, phase }) as unknown as StoredContentPart;

const label = (value: string) =>
  ({
    type: ContentTypes.ACTIVITY_LABEL,
    [ContentTypes.ACTIVITY_LABEL]: value,
    pending: value.length === 0,
  }) as unknown as StoredContentPart;

const withIndex = (parts: StoredContentPart[]): PartWithIndex[] =>
  parts.map((part, idx) => ({ part, idx }));

const kinds = (groups: CompactPart[]): string[] =>
  groups.map((group) =>
    group.type === 'single'
      ? `single:${group.part.idx}`
      : `activity:${group.parts.map(({ idx }) => idx).join(',')}`,
  );

describe('groupCompactActivity', () => {
  it('treats a dispatcher call as the tool it ran', () => {
    const parts = withIndex([
      namedCall('d1', 'call_tool', { dispatched: { name: 'web_search', args: '{}' } }),
      namedCall('d2', 'call_tool', { dispatched: { name: Constants.SUBAGENT, args: '{}' } }),
    ]);
    expect(kinds(groupCompactActivity(parts))).toEqual(['activity:0', 'single:1']);
  });

  /** The Office Assistant shape: thoughts between every step, notes between steps, a file built
   *  mid-way, and the answer at the end. */
  it('folds a whole turn into one block and leaves the answer outside', () => {
    const parts = withIndex([
      think('planning'),
      namedCall('s1', 'skill'),
      think('reading the template'),
      namedCall('r1', 'read_file'),
      text('Let me build the order.'),
      think('writing'),
      namedCall('c1', 'execute_code'),
      think('checking'),
      namedCall('c2', 'bash_tool'),
      text('Here is your office order.'),
    ]);

    expect(kinds(groupCompactActivity(parts))).toEqual(['activity:0,1,2,3,4,5,6,7,8', 'single:9']);
  });

  it('folds a single step', () => {
    const parts = withIndex([think('one look'), toolCall('t1'), text('Done.')]);

    expect(kinds(groupCompactActivity(parts))).toEqual(['activity:0,1', 'single:2']);
  });

  it('folds a handoff, a background poll and a memory write into the block', () => {
    const parts = withIndex([
      text('I will hand this to the Presentation Assistant.'),
      namedCall('h1', `${Constants.LC_TRANSFER_TO_}office_presentations`),
      namedCall('b1', Constants.CHECK_BACKGROUND_TASK),
      namedCall('m1', 'set_memory'),
      text('Created the deck.'),
    ]);

    expect(kinds(groupCompactActivity(parts))).toEqual(['activity:0,1,2,3', 'single:4']);
  });

  it('keeps a question to the user outside the block', () => {
    const parts = withIndex([
      think('unsure'),
      toolCall('t1'),
      namedCall('q1', 'ask_user_question'),
      toolCall('t2'),
      text('Answer.'),
    ]);

    expect(kinds(groupCompactActivity(parts))).toEqual([
      'activity:0,1',
      'single:2',
      'activity:3',
      'single:4',
    ]);
  });

  it('keeps a subagent run and an image generation as their own cards', () => {
    const parts = withIndex([
      toolCall('t1'),
      namedCall('a1', Constants.SUBAGENT),
      namedCall('i1', 'image_gen_oai'),
      text('Answer.'),
    ]);

    expect(kinds(groupCompactActivity(parts))).toEqual([
      'activity:0',
      'single:1',
      'single:2',
      'single:3',
    ]);
  });

  it('keeps a call that waits for approval outside the block', () => {
    const parts = withIndex([
      toolCall('t1'),
      namedCall('p1', 'delete_file', {
        output: '',
        approval: { status: 'pending', actionId: 'a1' },
      }),
    ]);
    const groups = groupCompactActivity(parts);

    expect(groups[0]).toEqual({ type: 'activity', parts: [parts[0]] });
    expect(groups).toHaveLength(2);
  });

  it('leaves a turn with no steps as it was', () => {
    const parts = withIndex([think('just thinking'), text('Answer.')]);

    expect(kinds(groupCompactActivity(parts))).toEqual(['single:0', 'single:1']);
  });

  it('folds server activity labels into the block and drops a stray one', () => {
    const parts = withIndex([
      think('a'),
      toolCall('t1'),
      label('Searched the web'),
      text('Answer.'),
      label(''),
    ]);

    expect(kinds(groupCompactActivity(parts))).toEqual(['activity:0,1,2', 'single:3']);
  });

  it('keeps commentary after the last step inside the block', () => {
    const parts = withIndex([toolCall('t1'), text('Checking the result.', 'commentary')]);

    expect(kinds(groupCompactActivity(parts))).toEqual(['activity:0,1']);
  });
});
