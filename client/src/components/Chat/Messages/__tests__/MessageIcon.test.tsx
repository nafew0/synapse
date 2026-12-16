import { render, screen } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type { MessageIconProps } from '@librechat/chat/react';
import type { Agent } from 'librechat-data-provider';

const packageIconRenders = { current: 0 };

jest.mock('@librechat/chat/react', () => ({
  ...jest.requireActual('@librechat/chat/react'),
  useMessagesHost: () => ({ useEndpointsConfig: () => undefined }),
}));
jest.mock('@librechat/chat/components', () => ({
  MessageIcon: ({ iconData }: MessageIconProps) => {
    packageIconRenders.current += 1;
    return <div data-testid="package-icon" data-model={iconData?.model} />;
  },
}));
jest.mock('~/components/Chat/Menus/Endpoints/components/ModelIcon', () => ({
  getModelBrand: jest.fn((modelId: string) => (modelId.startsWith('openai/') ? 'openai' : null)),
  ModelIcon: ({ modelId }: { modelId: string }) => (
    <div data-testid="model-icon" data-model={modelId} />
  ),
}));

import { officeAssistantAgentId } from '~/components/OfficeAssistantAvatar';
import MessageIcon from '../MessageIcon';

const makeAgent = (overrides?: Partial<Agent>): Agent =>
  ({ id: 'agent_123', name: 'GitHub Agent', ...overrides }) as Agent;

describe('the app MessageIcon', () => {
  beforeEach(() => {
    packageIconRenders.current = 0;
  });

  it('uses the model brand instead of the OpenRouter endpoint fallback', () => {
    render(
      <MessageIcon
        iconData={{
          endpoint: 'OpenRouter',
          model: 'openai/gpt-5.6-luna',
          iconURL: 'OpenRouter',
          isCreatedByUser: false,
        }}
      />,
    );

    expect(screen.getByTestId('model-icon')).toHaveAttribute('data-model', 'openai/gpt-5.6-luna');
    expect(screen.queryByTestId('package-icon')).not.toBeInTheDocument();
  });

  it('hands a model with no brand to the chat package icon', () => {
    render(
      <MessageIcon
        iconData={{ endpoint: 'OpenRouter', model: 'mistral/large', isCreatedByUser: false }}
      />,
    );

    expect(screen.getByTestId('package-icon')).toHaveAttribute('data-model', 'mistral/large');
  });

  it('draws the Office Assistant avatar, not the package icon, for its replies', () => {
    render(
      <MessageIcon
        iconData={{ endpoint: EModelEndpoint.agents, model: officeAssistantAgentId }}
        agent={makeAgent({ id: officeAssistantAgentId, name: 'Office Assistant' })}
      />,
    );

    expect(screen.queryByTestId('package-icon')).not.toBeInTheDocument();
  });

  it('re-renders when the agent ID changes because it decides the Office Assistant avatar', () => {
    const iconData = { endpoint: EModelEndpoint.agents, model: 'agent_123' };
    const { rerender } = render(<MessageIcon iconData={iconData} agent={makeAgent()} />);
    packageIconRenders.current = 0;

    rerender(<MessageIcon iconData={iconData} agent={makeAgent({ id: 'agent_456' })} />);

    expect(packageIconRenders.current).toBe(1);
  });

  it('re-renders when an agent arrives with no display fields', () => {
    const iconData = { endpoint: EModelEndpoint.agents, model: 'agent_123' };
    const { rerender } = render(<MessageIcon iconData={iconData} />);
    packageIconRenders.current = 0;

    rerender(<MessageIcon iconData={iconData} agent={makeAgent({ name: undefined })} />);

    expect(packageIconRenders.current).toBe(1);
  });
});
