/**
 * @jest-environment jsdom
 */
import React from 'react';
import { ContentTypes } from 'librechat-data-provider';
import { render, screen, fireEvent } from '@testing-library/react';
import type { StoredContentPart } from 'librechat-data-provider';
import ActivityPanel from '../ActivityPanel';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize:
    () =>
    (key: string, values?: Record<string, string | number>): string => {
      const strings: Record<string, string> = {
        com_ui_activity_working: 'Working',
        com_ui_activity_done: 'Done',
        com_ui_activity_n_steps: `${values?.[0]} steps`,
        com_ui_activity_one_step: '1 step',
        com_ui_activity_loaded: `Loaded ${values?.[0]}`,
        com_ui_activity_ran_code: 'Ran code',
        com_ui_activity_runs: `${values?.[0]} runs`,
        com_ui_activity_running_code: 'Running code',
        com_ui_web_searched: 'Searched the web',
        com_ui_web_search_sources: `${values?.count} sources`,
        com_ui_read_file: `Read ${values?.[0]}`,
        com_ui_thinking: 'Thinking...',
      };
      return strings[key] ?? key;
    },
}));

jest.mock('../Attachment', () => ({
  AttachmentGroup: () => <div data-testid="attachments" />,
}));

const call = (id: string, name: string, args: Record<string, unknown> = {}, output = 'ok') =>
  ({
    type: ContentTypes.TOOL_CALL,
    [ContentTypes.TOOL_CALL]: { id, name, args, output, runStepDurationMs: 4000 },
  }) as unknown as StoredContentPart;

const think = (text: string) =>
  ({ type: ContentTypes.THINK, [ContentTypes.THINK]: text }) as unknown as StoredContentPart;

const searchOutput =
  '1. Leave rules\nURL: https://bdren.net.bd/a\n\n2. Format\nURL: https://bdren.net.bd/b';

const parts = [
  think('**Planning the order**'),
  call('s1', 'skill', { skillName: 'official-correspondence' }),
  call('s2', 'skill', { skillName: 'docx' }),
  call('w1', 'search_web', { query: 'leave' }, searchOutput),
  call('c1', 'bash_tool', { command: 'python build.py', intent: 'Building the office order' }),
].map((part, idx) => ({ part, idx }));

describe('ActivityPanel', () => {
  it('shows the major steps with the skills used, sub-steps hidden', () => {
    render(<ActivityPanel parts={parts} isSubmitting={false} isLast={false} />);

    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText(/3 steps · official-correspondence, docx/)).toBeInTheDocument();
    expect(screen.getByText('Loaded official-correspondence, docx')).toBeInTheDocument();
    expect(screen.getByText('Searched the web')).toBeInTheDocument();
    expect(screen.getByText('· 2 sources')).toBeInTheDocument();
    expect(screen.getByText('Building the office order')).toBeInTheDocument();
    expect(screen.queryByText('Planning the order')).not.toBeInTheDocument();
  });

  it('opens a step to show its thoughts and calls', () => {
    render(<ActivityPanel parts={parts} isSubmitting={false} isLast={false} />);

    fireEvent.click(screen.getByRole('button', { name: /Loaded official-correspondence, docx/ }));

    expect(screen.getByText('Planning the order')).toBeInTheDocument();
    expect(screen.getByText('Loaded official-correspondence · 4s')).toBeInTheDocument();
  });

  it('folds the whole panel to its header', () => {
    render(<ActivityPanel parts={parts} isSubmitting={false} isLast={false} />);

    fireEvent.click(screen.getByRole('button', { name: /Done/ }));

    expect(screen.queryByText('Searched the web')).not.toBeInTheDocument();
  });

  it('says it is working and names the running step', () => {
    const running = [
      ...parts.slice(0, 4),
      {
        part: call('c1', 'bash_tool', { command: 'x', intent: 'Building the office order' }, ''),
        idx: 4,
      },
    ];
    render(<ActivityPanel parts={running} isSubmitting={true} isLast={true} />);

    expect(screen.getByText(/^com_ui_activity_status_\w+…$/)).toBeInTheDocument();
    expect(screen.getByText('Building the office order')).toBeInTheDocument();
  });

  it('shows the newest finished thought while the model thinks between steps', () => {
    const thinking = [
      ...parts,
      {
        part: think('The order is built. Now I should check the page layout. Then the sig'),
        idx: 5,
      },
    ];
    render(<ActivityPanel parts={thinking} isSubmitting={true} isLast={true} />);

    expect(screen.getByText('Thinking...')).toBeInTheDocument();
    expect(screen.getByText('Now I should check the page layout.')).toBeInTheDocument();
  });

  it('shows what a long command is writing before the model has labelled it', () => {
    const partial = `{"command": ${JSON.stringify(
      'cat > spec.json <<EOF\n{"blocks": [{"type": "signature", "intro": "By order of the Registrar"',
    ).slice(0, -1)}`;
    const writing = [
      ...parts.slice(0, 4),
      {
        part: {
          type: ContentTypes.TOOL_CALL,
          [ContentTypes.TOOL_CALL]: { id: 'c1', name: 'bash_tool', args: partial, output: '' },
        } as unknown as StoredContentPart,
        idx: 4,
      },
    ];
    render(<ActivityPanel parts={writing} isSubmitting={true} isLast={true} />);

    expect(screen.getByText('com_ui_activity_writing_signature')).toBeInTheDocument();
    expect(screen.getByText('“By order of the Registrar”')).toBeInTheDocument();
  });
});
