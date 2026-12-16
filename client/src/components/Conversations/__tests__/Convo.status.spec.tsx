import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';

let mockIsUnseen = false;
let mockInterface: { conversationIcons?: boolean } | undefined;

jest.mock('@librechat/client', () => ({
  useMediaQuery: () => false,
  useRemScale: () => 1,
  useToastContext: () => ({ showToast: jest.fn() }),
  Spinner: ({ className, size }: { className?: string; size?: string | number }) => (
    <svg data-testid="status-ring" className={className} data-size={size} />
  ),
  Button: ({ children, ...props }: React.ComponentProps<'button'>) => (
    <button {...props}>{children}</button>
  ),
  TooltipAnchor: ({ render: trigger }: { render?: React.ReactElement }) => trigger ?? null,
}));

jest.mock('~/hooks', () => ({
  useProjectsAccess: () => ({ loaded: true, canUse: true, canCreate: true }),
  useLocalize: () => (key: string) => key,
  useNavigateToConvo: () => ({ navigateToConvo: jest.fn() }),
  useShiftKey: () => false,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { sharedLinksEnabled: false, interface: mockInterface } }),
  useUpdateConversationMutation: () => ({ mutateAsync: jest.fn() }),
  usePinConversationMutation: () => ({ mutate: jest.fn() }),
  useProjectName: () => 'Scheduling',
}));

jest.mock('react-router-dom', () => ({
  useParams: () => ({ conversationId: 'other-convo' }),
}));

jest.mock('recoil', () => ({
  useRecoilValue: () => [],
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    conversationIdByIndex: () => 'conversationIdByIndex',
  },
}));

jest.mock('~/utils', () => ({
  cn: (...classes: unknown[]) => classes.filter(Boolean).join(' '),
  logger: { error: jest.fn() },
  setDocumentTitle: jest.fn(),
  isConversationUnseen: () => mockIsUnseen,
  hasRealTitle: (title: string) => !!title && title !== 'New Chat',
}));

jest.mock('../ConvoOptions', () => ({
  ConvoOptions: () => <div data-testid="convo-options" />,
}));

jest.mock('../ConversationEndpointIcon', () => ({
  __esModule: true,
  default: () => <div data-testid="convo-icon" />,
}));

jest.mock('../RenameForm', () => ({
  __esModule: true,
  default: () => <form data-testid="rename-form" />,
}));

import Conversation from '../Convo';

const conversation = {
  conversationId: 'convo-1',
  title: 'Tool Approval UI',
} as TConversation;

const renderRow = (props: { isGenerating?: boolean; convo?: TConversation } = {}) =>
  render(
    <DndProvider backend={HTML5Backend}>
      <Conversation
        conversation={props.convo ?? conversation}
        retainView={jest.fn()}
        toggleNav={jest.fn()}
        isGenerating={props.isGenerating}
        showProjectBadge
      />
    </DndProvider>,
  );

const rowButton = () => screen.getByRole('button', { name: /^com_ui_conversation_label/ });
const unreadDot = (container: HTMLElement) =>
  container.querySelector('span[aria-hidden="true"].bg-status-info');

describe('Conversation row status', () => {
  beforeEach(() => {
    mockIsUnseen = false;
    mockInterface = undefined;
  });

  it('shows the endpoint icon by default and when conversationIcons is true', () => {
    renderRow();
    expect(screen.getByTestId('convo-icon')).toBeInTheDocument();
    cleanup();
    mockInterface = { conversationIcons: true };
    renderRow();
    expect(screen.getByTestId('convo-icon')).toBeInTheDocument();
  });

  it('renders no icon or leading box when conversationIcons is false', () => {
    mockInterface = { conversationIcons: false };
    const { container } = renderRow();

    expect(screen.queryByTestId('convo-icon')).not.toBeInTheDocument();
    expect(container.querySelector('.size-5')).toBeNull();
    expect(screen.getByText('Tool Approval UI')).toBeInTheDocument();
  });

  /* Synapse: a running reply shimmers the title instead of ringing the avatar with a spinner. */
  const titleSpan = () => screen.getByText('Tool Approval UI').parentElement;

  it('keeps the running state and the unread dot when the icon is hidden', () => {
    mockInterface = { conversationIcons: false };
    renderRow({ isGenerating: true });
    expect(screen.queryByTestId('convo-icon')).not.toBeInTheDocument();
    expect(titleSpan()).toHaveClass('lc-title-generating');
    cleanup();

    mockIsUnseen = true;
    const { container } = renderRow();
    expect(unreadDot(container)).not.toBeNull();
    expect(screen.queryByTestId('convo-icon')).not.toBeInTheDocument();
  });

  it('shimmers the title while running and keeps the row menu reachable', () => {
    renderRow({ isGenerating: true });

    expect(titleSpan()).toHaveClass('lc-title-generating');
    expect(screen.queryByTestId('status-ring')).not.toBeInTheDocument();
    expect(rowButton()).toHaveAccessibleName('com_ui_conversation_label, com_ui_generating');
    /* The trailing slot used to hold the spinner in place of the menu, so a running chat
       could not be renamed or archived from the list. */
    fireEvent.contextMenu(screen.getByTestId('convo-item'));
    expect(screen.getByTestId('convo-options')).toBeInTheDocument();
    expect(titleSpan()).toHaveClass('lc-title-generating');
  });

  it('marks an unseen reply on the avatar and in the title weight', () => {
    mockIsUnseen = true;
    const { container } = renderRow();

    const dot = unreadDot(container);
    expect(dot).not.toBeNull();
    expect(rowButton()).toContainElement(dot as HTMLElement);
    expect(rowButton()).toHaveAccessibleName('com_ui_conversation_label, com_ui_unread');
    expect(screen.getByText('Tool Approval UI').parentElement).toHaveClass('font-semibold');
  });

  it('shows only the running state when a chat with an unseen reply runs again', () => {
    mockIsUnseen = true;
    const { container } = renderRow({ isGenerating: true });

    expect(titleSpan()).toHaveClass('lc-title-generating');
    expect(unreadDot(container)).toBeNull();
    expect(rowButton()).toHaveAccessibleName('com_ui_conversation_label, com_ui_generating');
    expect(screen.getByText('Tool Approval UI').parentElement).not.toHaveClass('font-semibold');
  });

  it('draws no status on an idle, read chat', () => {
    const { container } = renderRow();

    expect(screen.queryByTestId('status-ring')).not.toBeInTheDocument();
    expect(unreadDot(container)).toBeNull();
    expect(rowButton()).toHaveAccessibleName('com_ui_conversation_label');
    expect(titleSpan()).not.toHaveClass('lc-title-generating');
  });

  it('names the project of a filed chat listed under Chats', () => {
    renderRow({ convo: { ...conversation, chatProjectId: 'project-1' } as TConversation });

    expect(screen.getByTestId('convo-project-badge')).toHaveAttribute('title', 'com_ui_in_project');
    expect(rowButton()).toHaveAccessibleDescription('com_ui_in_project');
  });
});
