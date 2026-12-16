import React from 'react';
import { RecoilRoot } from 'recoil';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';
import Landing from '../Landing';

let mockConversation: Record<string, unknown> | null = null;
let mockAgentsMap: Record<string, any> | undefined;
const mockInterfaceConfig: Record<string, unknown> = {};
let mockModelSpec: Record<string, unknown> | undefined;
/** The startup query's state when a test needs it before the config answers or after it fails. */
let mockStartupQuery: { data?: Record<string, unknown>; isError?: boolean } | undefined;

jest.mock('@react-spring/web', () => ({
  easings: {
    easeOutCubic: jest.fn(),
  },
}));

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    EModelEndpoint: {
      azureOpenAI: 'azureOpenAI',
      openAI: 'openAI',
    },
    resolveLocalizedString: actual.resolveLocalizedString,
  };
});

jest.mock('@librechat/client', () => ({
  BirthdayIcon: () => <span data-testid="birthday-icon" />,
  TooltipAnchor: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  SplitText: ({ text }: { text: string }) => <span>{text}</span>,
  useRemScale: () => 1,
}));

jest.mock('~/Providers', () => ({
  useChatContext: () => ({ conversation: mockConversation }),
  useAgentsMapContext: () => mockAgentsMap,
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockStartupQuery ?? { data: { interface: mockInterfaceConfig } },
  useGetEndpointsQuery: () => ({ data: {} }),
}));

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: undefined }),
  useGreeting: () => 'Welcome',
  useLocalize: () => (key: string) => {
    const translations: Record<string, string> = {
      com_agents_contact: 'Contact',
      com_agents_no_contact_available: 'No contact available',
      com_ui_temporary: 'Temporary Chat',
      com_ui_temporary_description:
        "This chat won't appear in your history and will be deleted automatically.",
    };
    return translations[key] || key;
  },
}));

jest.mock('~/utils', () => ({
  CONFIG_HTML_MEDIA_ATTR: {},
  CONFIG_HTML_MEDIA_TAGS: [],
  cn: (...classes: string[]) => classes.filter(Boolean).join(' '),
  createConfigHtmlSanitizer: () => (html: string) => html,
  getIconEndpoint: ({ endpoint }: { endpoint: string }) => endpoint,
  getModelSpec: () => mockModelSpec,
  getEntity: ({
    endpoint,
    agentsMap,
    agent_id,
  }: {
    endpoint: string;
    agentsMap?: Record<string, any>;
    agent_id?: string;
  }) => {
    if (endpoint === 'agents' && agent_id != null) {
      return { entity: agentsMap?.[agent_id], isAgent: true, isAssistant: false };
    }
    return { entity: undefined, isAgent: false, isAssistant: false };
  },
}));

jest.mock('~/components/Endpoints/ConvoIcon', () => () => <span data-testid="convo-icon" />);

function renderLanding({
  isTemporary = false,
  lang,
}: { isTemporary?: boolean; lang?: string } = {}) {
  return render(
    <RecoilRoot>
      <ChatSettingsContext.Provider value={{ ...defaultChatSettings, isTemporary, lang }}>
        <Landing centerFormOnLanding={false} />
      </ChatSettingsContext.Provider>
    </RecoilRoot>,
  );
}

describe('Landing agent contact', () => {
  beforeEach(() => {
    mockConversation = null;
    mockAgentsMap = undefined;
  });

  it('shows contact for the selected agent from agentsMap', () => {
    mockConversation = {
      endpoint: 'agents',
      agent_id: 'agent-1',
    };
    mockAgentsMap = {
      'agent-1': {
        id: 'agent-1',
        name: 'Portal Remote Agent',
        description: 'Remote Agent Showcase',
        owner_contact: { name: 'Owner User' },
      },
    };

    renderLanding();

    expect(screen.getByText('Portal Remote Agent')).toBeInTheDocument();
    expect(screen.getByText('Remote Agent Showcase')).toBeInTheDocument();
    expect(screen.getByText('Contact:')).toBeInTheDocument();
    expect(screen.getByText('Owner User')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Owner User' })).not.toBeInTheDocument();
  });

  it('renders the email link without inline baseline space beside the contact label', () => {
    mockConversation = {
      endpoint: 'agents',
      agent_id: 'agent-1',
    };
    mockAgentsMap = {
      'agent-1': {
        id: 'agent-1',
        name: 'LibreChat',
        description: 'Contact Danny if you see any errors',
        support_contact: { email: 'messagedaniel@pm.me' },
      },
    };

    renderLanding();

    const link = screen.getByRole('link', { name: 'messagedaniel@pm.me' });
    expect(link).toHaveAttribute('href', 'mailto:messagedaniel@pm.me');
    expect(link).toHaveClass('block');
    expect(link).not.toHaveClass('inline-block');
    expect(screen.getByText('Contact:').parentElement).toHaveClass('items-center');
  });

  it.each([
    ['no contact fields', {}],
    ['a blank support contact', { support_contact: { name: '  ', email: '' } }],
  ])('omits the contact row when the selected agent has %s', (_label, contact) => {
    mockConversation = {
      endpoint: 'agents',
      agent_id: 'agent-1',
    };
    mockAgentsMap = {
      'agent-1': {
        id: 'agent-1',
        name: 'Portal Remote Agent',
        description: 'Remote Agent Showcase',
        ...contact,
      },
    };

    renderLanding();

    expect(screen.getByText('Remote Agent Showcase')).toBeInTheDocument();
    expect(screen.queryByText('Contact:')).not.toBeInTheDocument();
    expect(screen.queryByText('No contact available')).not.toBeInTheDocument();
  });

  it('does not show contact when the selected agent is missing from agentsMap', () => {
    mockConversation = {
      endpoint: 'agents',
      agent_id: 'missing-agent',
      greeting: 'Start chatting',
    };
    mockAgentsMap = {};

    renderLanding();

    expect(screen.queryByText('Contact:')).not.toBeInTheDocument();
    expect(screen.queryByText('No contact available')).not.toBeInTheDocument();
  });
});

describe('Landing in temporary chat', () => {
  beforeEach(() => {
    mockConversation = null;
    mockAgentsMap = undefined;
  });

  /** The mint strip under the header names the mode, so the landing keeps its normal greeting. */
  it('keeps the normal greeting and icon while temporary', () => {
    renderLanding({ isTemporary: true });

    expect(screen.getByText('Welcome')).toBeInTheDocument();
    expect(screen.queryByText('Temporary Chat')).not.toBeInTheDocument();
    expect(screen.getByTestId('convo-icon')).toBeInTheDocument();
  });

  it('keeps the normal greeting when temporary chat is off', () => {
    renderLanding();

    expect(screen.getByText('Welcome')).toBeInTheDocument();
    expect(screen.queryByText('Temporary Chat')).not.toBeInTheDocument();
    expect(screen.getByTestId('convo-icon')).toBeInTheDocument();
  });
});
