import { RecoilRoot } from 'recoil';
import { ContentTypes } from 'librechat-data-provider';
import { render, screen } from '@testing-library/react';
import type { TMessage, TMessageContentParts } from 'librechat-data-provider';
import SearchContent from '../SearchContent';

jest.mock('../Part', () => ({
  __esModule: true,
  default: ({ part }: { part: TMessageContentParts }) => (
    <div data-testid={`part-${part.type}`}>{JSON.stringify(part)}</div>
  ),
}));

const message = {
  messageId: 'message-1',
  conversationId: 'conversation-1',
  isCreatedByUser: false,
  text: '',
  content: [
    { type: ContentTypes.THINK, think: 'Working it out' },
    { type: ContentTypes.TEXT, text: 'The answer is 42.' },
  ],
} as TMessage;

const renderContent = (props: { hideReasoning?: boolean } = {}) =>
  render(
    <RecoilRoot>
      <SearchContent message={message} {...props} />
    </RecoilRoot>,
  );

describe('SearchContent', () => {
  it('leaves out the thoughts on the search page and keeps the answer', () => {
    renderContent({ hideReasoning: true });

    expect(screen.queryByTestId('part-think')).not.toBeInTheDocument();
    expect(screen.getByText(/The answer is 42\./)).toBeInTheDocument();
  });

  it('keeps the thoughts elsewhere, such as in shared chats', () => {
    renderContent();

    expect(screen.getByTestId('part-think')).toBeInTheDocument();
    expect(screen.getByText(/The answer is 42\./)).toBeInTheDocument();
  });
});
