import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { RecoilRoot, useRecoilState } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { EventSubmission, FileMark, TMessage } from 'librechat-data-provider';
import type { TResData } from '~/common';
import { markStreamStartFailedMetadata } from '~/utils';
import useEventHandlers from '../useEventHandlers';
import store from '~/store';

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'token', user: null }),
}));

const CONVO_ID = 'conversation-1';
const mark = (note: string): FileMark => ({
  kind: 'cells',
  file_id: 'file-1',
  sheet: 'Sheet1',
  range: 'B2',
  note,
});

const rejected = {
  text: JSON.stringify({ code: 'invalid_file_mark', reason: 'range_not_found' }),
  metadata: markStreamStartFailedMetadata(),
} as unknown as TResData;

const submission = (overrides: Partial<EventSubmission> = {}) =>
  ({
    messages: [],
    conversation: { conversationId: CONVO_ID },
    userMessage: {
      messageId: 'user-1',
      conversationId: CONVO_ID,
      text: '',
      marks: [mark('Bold')],
    },
    initialResponse: {
      messageId: 'user-1_',
      parentMessageId: 'user-1',
      conversationId: CONVO_ID,
      isCreatedByUser: false,
      sender: 'Assistant',
      text: '',
    },
    ...overrides,
  }) as unknown as EventSubmission;

function setup(waiting: FileMark[] = []) {
  const setMessages = jest.fn<void, [TMessage[]]>();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <RecoilRoot
          initializeState={({ set }) => {
            if (waiting.length > 0) {
              set(store.pendingMarksByConvoId(CONVO_ID), waiting);
            }
          }}
        >
          {children}
        </RecoilRoot>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { result } = renderHook(
    () => ({
      handlers: useEventHandlers({
        setMessages,
        getMessages: () => [],
        setCompleted: jest.fn(),
        setIsSubmitting: jest.fn(),
        setShowStopButton: jest.fn(),
      }),
      waiting: useRecoilState(store.pendingMarksByConvoId(CONVO_ID))[0],
    }),
    { wrapper },
  );
  const fail = (data: TResData, sent = submission()) =>
    act(() => result.current.handlers.errorHandler({ data, submission: sent }));
  return { result, fail, setMessages };
}

describe('comments on a file whose message was refused', () => {
  beforeEach(() => localStorage.clear());

  it('wait again, so they can be fixed and sent', () => {
    const { result, fail, setMessages } = setup();
    fail(rejected);
    expect(result.current.waiting).toEqual([mark('Bold')]);
    expect(setMessages).toHaveBeenCalled();
  });

  it('do not replace newer ones', () => {
    const { result, fail } = setup([mark('Newer')]);
    fail(rejected);
    expect(result.current.waiting).toEqual([mark('Newer')]);
  });

  it('do not come back when the reply had started, or when a saved message was replayed', () => {
    const { result, fail } = setup();
    fail({ text: 'The model failed' } as unknown as TResData);
    fail(rejected, submission({ isRegenerate: true }));
    expect(result.current.waiting).toEqual([]);
  });
});
