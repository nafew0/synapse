import React from 'react';
import { RecoilRoot } from 'recoil';
import { ContentTypes } from 'librechat-data-provider';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TAttachment, TMessageContentParts } from 'librechat-data-provider';
import ContentParts from '../ContentParts';

const mockToolDetails = jest.fn(() => true);

jest.mock('~/hooks/Config/useToolDetails', () => ({
  __esModule: true,
  default: () => mockToolDetails(),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string | number, string>) => {
    if (key === 'com_ui_used_n_tools') {
      return `Used ${values?.[0]} tools`;
    }
    return key;
  },
  useExpandCollapse: (isExpanded: boolean) => ({
    style: { display: 'grid', gridTemplateRows: isExpanded ? '1fr' : '0fr' },
    ref: { current: null },
  }),
  useLazyCollapseBody: jest.requireActual('~/hooks/Messages/useLazyCollapseBody').default,
  useProgress: (initial: number) => (initial >= 1 ? 1 : initial),
  scheduleMessageContentLayoutReconcile: jest.fn(() => jest.fn()),
}));

jest.mock('~/hooks/MCP', () => {
  const mcpServerNames: string[] = [];
  return {
    useMCPIconMap: () => new Map(),
    useMCPServerNames: () => mcpServerNames,
  };
});

jest.mock('../ToolOutput', () => ({
  StackedToolIcons: () => <span data-testid="stacked-icons" />,
  getMCPServerName: () => '',
  ToolIcon: () => <span data-testid="tool-icon" />,
  getToolIconType: () => 'mcp',
  isError: () => false,
}));

jest.mock('../ToolCallInfo', () => ({
  __esModule: true,
  default: () => <div data-testid="tool-call-info" />,
}));

jest.mock('../ProgressText', () => ({
  __esModule: true,
  default: ({ onClick, finishedText }: { onClick?: () => void; finishedText?: string }) => (
    <div data-testid="progress-text" onClick={onClick}>
      {finishedText}
    </div>
  ),
}));

jest.mock('lucide-react', () => ({
  ChevronDown: () => <span>{'chevron'}</span>,
  TriangleAlert: () => <span>{'alert'}</span>,
  Users: () => <span>{'users'}</span>,
  LoaderCircle: () => <span>{'loader'}</span>,
  ChevronRight: () => <span>{'chevron'}</span>,
  CircleCheck: () => <span>{'check'}</span>,
}));

jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: React.ComponentProps<'button'> & { variant?: string; size?: string }) => (
    <button {...props}>{children}</button>
  ),
}));

jest.mock('../Parts', () => ({
  AttachmentGroup: ({ attachments }: { attachments?: TAttachment[] }) => (
    <div data-testid="attachment-group" data-count={attachments?.length ?? 0} />
  ),
  ExecuteCode: () => <div data-testid="execute-code" />,
  ImageGen: () => <div data-testid="image-gen" />,
  AgentUpdate: () => <div data-testid="agent-update" />,
  EmptyText: () => <div data-testid="empty-text" />,
  Reasoning: () => <div data-testid="reasoning" />,
  Summary: () => <div data-testid="summary" />,
  Text: ({ text }: { text?: string }) => <div data-testid="text">{text}</div>,
}));

jest.mock('../MemoryArtifacts', () => ({
  __esModule: true,
  default: () => <div data-testid="memory-artifacts" />,
}));

jest.mock('../WebSearch', () => ({
  __esModule: true,
  default: () => <div data-testid="web-search" />,
}));

jest.mock('../RetrievalCall', () => ({
  __esModule: true,
  default: () => <div data-testid="retrieval-call" />,
}));

jest.mock('../AgentHandoff', () => ({
  __esModule: true,
  default: () => <div data-testid="agent-handoff" />,
}));

jest.mock('../CodeAnalyze', () => ({
  __esModule: true,
  default: () => <div data-testid="code-analyze" />,
}));

jest.mock('../Image', () => ({
  __esModule: true,
  default: () => <div data-testid="image" />,
}));

jest.mock('../Container', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

jest.mock('~/utils', () => {
  const actual = jest.requireActual('~/utils');
  return {
    ...actual,
    cn: (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' '),
    logger: { error: jest.fn() },
  };
});

const MCP_DELIMITER = '_mcp_';

const makeMcpToolCall = (id: string, hasOutput = true): TMessageContentParts =>
  ({
    type: ContentTypes.TOOL_CALL,
    [ContentTypes.TOOL_CALL]: {
      id,
      name: `getTinyImage${MCP_DELIMITER}Everything`,
      args: '{}',
      output: hasOutput ? 'image_returned' : '',
    },
  }) as unknown as TMessageContentParts;

const makeMcpToolCallWithoutId = (name: string, hasOutput = true): TMessageContentParts =>
  ({
    type: ContentTypes.TOOL_CALL,
    [ContentTypes.TOOL_CALL]: {
      name: `${name}${MCP_DELIMITER}Everything`,
      args: '{}',
      output: hasOutput ? 'image_returned' : '',
    },
  }) as unknown as TMessageContentParts;

const makeTextPart = (text: string): TMessageContentParts =>
  ({ type: ContentTypes.TEXT, text }) as unknown as TMessageContentParts;

const imageAttachment = (toolCallId: string, name = 'tiny.png'): TAttachment =>
  ({
    filename: name,
    filepath: `/files/${name}`,
    width: 16,
    height: 16,
    messageId: 'm1',
    toolCallId,
    conversationId: 'c1',
  }) as unknown as TAttachment;

const renderContentParts = (props: React.ComponentProps<typeof ContentParts>) =>
  render(
    <RecoilRoot>
      <ContentParts {...props} />
    </RecoilRoot>,
  );

describe('ContentParts integration: MCP image hoist and grouping', () => {
  const baseProps = {
    messageId: 'msg1',
    isCreatedByUser: false,
    isLast: true,
    isSubmitting: false,
    isLatestMessage: true,
  };

  it('groups 2+ MCP tool calls and hoists their attachments outside the collapsible', () => {
    const content = [makeMcpToolCall('t1'), makeMcpToolCall('t2')];
    const attachments = [imageAttachment('t1', 'a.png'), imageAttachment('t2', 'b.png')];

    renderContentParts({
      ...baseProps,
      content,
      attachments,
    });

    const groups = screen.getAllByTestId('attachment-group');
    // One AttachmentGroup hoisted at the group level — inner ToolCalls skip rendering theirs.
    expect(groups).toHaveLength(1);
    expect(groups[0].getAttribute('data-count')).toBe('2');
  });

  it('does not group a single tool call — image renders inline (no hoist)', () => {
    const content = [makeMcpToolCall('t1')];
    const attachments = [imageAttachment('t1', 'a.png')];

    renderContentParts({
      ...baseProps,
      content,
      attachments,
    });

    // Single tool call: AttachmentGroup is rendered by ToolCall, not hoisted.
    const groups = screen.queryAllByTestId('attachment-group');
    expect(groups).toHaveLength(1);
    expect(groups[0].getAttribute('data-count')).toBe('1');
    // No tool group label.
    expect(screen.queryByText(/Used .* tools/)).not.toBeInTheDocument();
  });

  it('hoists attachments from all parts in the group, even mixed image and non-image', () => {
    const fileAtt: TAttachment = {
      filename: 'doc.pdf',
      filepath: '/files/doc.pdf',
      messageId: 'm1',
      toolCallId: 't2',
      conversationId: 'c1',
    } as unknown as TAttachment;

    const content = [makeMcpToolCall('t1'), makeMcpToolCall('t2')];
    const attachments = [imageAttachment('t1', 'a.png'), fileAtt];

    renderContentParts({
      ...baseProps,
      content,
      attachments,
    });

    const groups = screen.getAllByTestId('attachment-group');
    expect(groups).toHaveLength(1);
    // Both image and file are in the hoisted group.
    expect(groups[0].getAttribute('data-count')).toBe('2');
  });

  it('renders no AttachmentGroup when grouped tool calls have no attachments', () => {
    const content = [makeMcpToolCall('t1'), makeMcpToolCall('t2')];

    renderContentParts({
      ...baseProps,
      content,
      attachments: [],
    });

    expect(screen.queryByTestId('attachment-group')).not.toBeInTheDocument();
  });

  it('keeps a manually expanded completed tool group open when its content index shifts', () => {
    const content = [makeMcpToolCall('t1'), makeMcpToolCall('t2')];
    const nextContent = [makeTextPart('streamed preface'), ...content];

    const { rerender } = render(
      <RecoilRoot>
        <ContentParts {...baseProps} content={content} />
      </RecoilRoot>,
    );

    const toggle = screen.getByRole('button', { name: 'Used 2 tools' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <RecoilRoot>
        <ContentParts {...baseProps} content={nextContent} />
      </RecoilRoot>,
    );

    expect(screen.getByRole('button', { name: 'Used 2 tools' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('keeps a running tool group open when the reader expands it and a tool before completion', () => {
    const runningContent = [makeMcpToolCall('t1', false), makeMcpToolCall('t2', false)];
    const completedContent = [makeMcpToolCall('t1'), makeMcpToolCall('t2')];

    const { rerender } = render(
      <RecoilRoot>
        <ContentParts {...baseProps} isSubmitting isLatestMessage content={runningContent} />
      </RecoilRoot>,
    );

    const toggle = screen.getByRole('button', { name: 'Used 2 tools' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getAllByTestId('progress-text')[0]);

    rerender(
      <RecoilRoot>
        <ContentParts
          {...baseProps}
          isSubmitting={false}
          isLatestMessage
          content={completedContent}
        />
      </RecoilRoot>,
    );

    expect(screen.getByRole('button', { name: 'Used 2 tools' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('does not reuse fallback-index expansion state across message ids', () => {
    const content = [makeMcpToolCallWithoutId('first'), makeMcpToolCallWithoutId('second')];

    const { rerender } = render(
      <RecoilRoot>
        <ContentParts {...baseProps} messageId="msg1" content={content} />
      </RecoilRoot>,
    );

    const toggle = screen.getByRole('button', { name: 'Used 2 tools' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <RecoilRoot>
        <ContentParts {...baseProps} messageId="msg2" content={content} />
      </RecoilRoot>,
    );

    expect(screen.getByRole('button', { name: 'Used 2 tools' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('keeps id-backed expansion state across transient message id changes', () => {
    const content = [makeMcpToolCall('t1'), makeMcpToolCall('t2')];

    const { rerender } = render(
      <RecoilRoot>
        <ContentParts {...baseProps} messageId="placeholder-msg" content={content} />
      </RecoilRoot>,
    );

    const toggle = screen.getByRole('button', { name: 'Used 2 tools' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    rerender(
      <RecoilRoot>
        <ContentParts {...baseProps} messageId="server-msg" content={content} />
      </RecoilRoot>,
    );

    expect(screen.getByRole('button', { name: 'Used 2 tools' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});

describe('ContentParts integration: compact activity', () => {
  const baseProps = {
    messageId: 'msg-compact',
    isCreatedByUser: false,
    isLast: true,
    isSubmitting: false,
    isLatestMessage: true,
  };

  afterEach(() => mockToolDetails.mockReturnValue(true));

  it('shows the steps in one panel, notes hidden, answer visible', () => {
    mockToolDetails.mockReturnValue(false);
    const think = (text: string) =>
      ({ type: ContentTypes.THINK, [ContentTypes.THINK]: text }) as unknown as TMessageContentParts;
    const content = [
      think('planning the order'),
      makeMcpToolCall('t1'),
      makeTextPart('Let me check the template.'),
      think('checking'),
      makeMcpToolCall('t2'),
      makeTextPart('Here is your office order.'),
    ];

    renderContentParts({ ...baseProps, content });

    expect(screen.getByRole('button', { expanded: true })).toHaveTextContent(
      'com_ui_activity_done',
    );
    expect(screen.getAllByRole('button', { expanded: false })).toHaveLength(1);
    expect(screen.getByText('Here is your office order.')).toBeInTheDocument();
    expect(screen.queryByText('Let me check the template.')).not.toBeInTheDocument();
    expect(screen.queryByText('planning the order')).not.toBeInTheDocument();
  });
});
