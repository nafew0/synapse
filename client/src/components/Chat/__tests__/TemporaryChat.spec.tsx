import React from 'react';
import { RecoilRoot } from 'recoil';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { TConversation } from 'librechat-data-provider';
import ChatSettingsProvider from '~/routes/ChatSettings';
import { TemporaryChat } from '../TemporaryChat';
import store from '~/store';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  TooltipAnchor: ({ render: renderProp }: { render: React.ReactNode }) => <>{renderProp}</>,
}));

jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutHint: (_id: string, label: string) => label,
  useShortcutAriaKey: () => undefined,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => (key === 'com_ui_temporary' ? 'Temporary Chat' : key),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: undefined }),
}));

let mockRetentionMode: string | undefined;

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: { retentionMode: mockRetentionMode } } }),
}));

beforeEach(() => {
  mockRetentionMode = undefined;
});

function renderChat(
  ui: React.ReactElement,
  { isTemporary, conversation }: { isTemporary: boolean; conversation?: Partial<TConversation> },
) {
  return render(
    <RecoilRoot
      initializeState={({ set }) => {
        set(store.isTemporary, isTemporary);
        if (conversation) {
          set(store.conversationByIndex(0), conversation as TConversation);
        }
      }}
    >
      <ChatSettingsProvider>{ui}</ChatSettingsProvider>
    </RecoilRoot>,
  );
}

describe('TemporaryChat', () => {
  it('offers the toggle on a chat that has not started', () => {
    renderChat(<TemporaryChat />, { isTemporary: false });

    const toggle = screen.getByRole('button', { name: 'Temporary Chat' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('marks the toggle pressed while temporary mode is on', () => {
    renderChat(<TemporaryChat />, { isTemporary: true });

    expect(screen.getByRole('button', { name: 'Temporary Chat' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('locks the toggle on when the administrator enforces temporary chats', () => {
    mockRetentionMode = 'ephemeral';
    renderChat(<TemporaryChat />, { isTemporary: false });

    const toggle = screen.getByRole('button', { name: 'com_ui_temporary_enforced' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(toggle).not.toHaveAttribute('aria-keyshortcuts');
  });

  it('keeps the toggle on after a click under enforced temporary chats', async () => {
    mockRetentionMode = 'ephemeral';
    renderChat(<TemporaryChat />, { isTemporary: false });

    const toggle = screen.getByRole('button', { name: 'com_ui_temporary_enforced' });
    await userEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it('retires the toggle once the conversation has started', () => {
    renderChat(<TemporaryChat />, {
      isTemporary: true,
      conversation: { conversationId: 'convo-1' },
    });

    expect(screen.queryByRole('button', { name: 'Temporary Chat' })).not.toBeInTheDocument();
  });
});
