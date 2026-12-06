import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import type { PartWithIndex } from '~/components/Chat/Messages/Content/ParallelContent';
import { buildMilestones } from '../milestones';

const call = (id: string, name: string, args: Record<string, unknown> = {}, output = 'ok') =>
  ({
    type: ContentTypes.TOOL_CALL,
    [ContentTypes.TOOL_CALL]: { id, name, args, output },
  }) as unknown as TMessageContentParts;

const think = (text: string) =>
  ({ type: ContentTypes.THINK, [ContentTypes.THINK]: text }) as unknown as TMessageContentParts;

const text = (value: string) =>
  ({ type: ContentTypes.TEXT, [ContentTypes.TEXT]: value }) as unknown as TMessageContentParts;

const withIndex = (parts: TMessageContentParts[]): PartWithIndex[] =>
  parts.map((part, idx) => ({ part, idx }));

describe('buildMilestones', () => {
  it('turns an Office Assistant run into its major steps', () => {
    const milestones = buildMilestones(
      withIndex([
        think('Planning the order'),
        call('s1', 'skill', { skillName: 'official-correspondence' }),
        call('r1', 'read_file', { path: 'official-correspondence/SKILL.md' }),
        call('s2', 'skill', { skillName: 'docx' }),
        think('Looking up the rules'),
        call('w1', 'search_web', { query: 'bdren leave' }),
        call('p1', 'read_web_page', { url: 'https://a.org' }),
        call('p2', 'read_web_page', { url: 'https://b.org' }),
        text('Let me build it.'),
        call('c1', 'bash_tool', { command: 'python build.py' }),
        call('c2', 'execute_code', { code: 'x' }),
        call('f1', 'read_file', { path: '/mnt/data/page-1.png' }),
      ]),
      false,
    );

    expect(milestones.map((m) => [m.kind, m.calls.length, m.subs.length])).toEqual([
      ['skill', 2, 4],
      ['search', 1, 2],
      ['page', 2, 2],
      ['code', 2, 3],
      ['read', 1, 1],
    ]);
  });

  it('keeps thoughts after the last step under that step', () => {
    const [only] = buildMilestones(
      withIndex([call('c1', 'bash_tool'), think('Checking it')]),
      false,
    );
    expect(only.subs.map((sub) => sub.type)).toEqual(['call', 'thought']);
  });

  it('marks the step with an unfinished call as running only while live', () => {
    const parts = withIndex([call('w1', 'search_web', {}, ''), call('c1', 'bash_tool', {}, '')]);
    expect(buildMilestones(parts, true).map((m) => m.running)).toEqual([true, true]);
    expect(buildMilestones(parts, false).map((m) => m.running)).toEqual([false, false]);
  });

  it('flags a step whose call failed', () => {
    const [step] = buildMilestones(
      withIndex([call('c1', 'bash_tool', {}, 'Error processing tool bash_tool: timeout')]),
      false,
    );
    expect(step.failed).toBe(true);
  });
});
