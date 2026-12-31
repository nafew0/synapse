import React from 'react';
import { RecoilRoot } from 'recoil';
import { MemoryRouter } from 'react-router-dom';
import { act, renderHook } from '@testing-library/react';
import { Provider, createStore, useAtomValue } from 'jotai';
import { pendingMarksByConvoId } from '@librechat/chat/react';
import { Constants, EModelEndpoint } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  FileMark,
  TMessage,
  TSubmission,
  TConversation,
  TStartupConfig,
} from 'librechat-data-provider';
import { startupConfigKey } from '~/data-provider';
import useChatFunctions from '../useChatFunctions';

jest.mock('~/hooks/AuthContext', () => ({
  ...jest.requireActual('~/hooks/AuthContext'),
  useAuthContext: () => ({ user: null }),
}));
/** Which targets are ready has its own suite, `target.spec.tsx`. */
jest.mock('../ask/guards', () => ({
  ...jest.requireActual('../ask/guards'),
  isTargetReady: () => true,
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: null }),
}));

const CONVO_ID = 'conversation-1';
const mark = (note?: string): FileMark => ({
  kind: 'cells',
  file_id: 'file-1',
  sheet: 'Sheet1',
  range: 'B2',
  ...(note != null && { note }),
});

const areaMark: FileMark = {
  kind: 'area',
  file_id: 'picture-1',
  page: 1,
  rect: [0.1, 0.1, 0.5, 0.5],
  note: 'Red',
};

function setup({
  waiting = [mark('Bold')],
  messages = [] as TMessage[],
  endpoint = EModelEndpoint.agents,
  fileMarks = true,
  spec,
}: {
  waiting?: FileMark[];
  messages?: TMessage[];
  endpoint?: EModelEndpoint;
  fileMarks?: boolean;
  spec?: string;
} = {}) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(startupConfigKey(true), {
    interface: { fileMarks },
    modelSpecs: { list: [{ name: 'image', imageMarks: true }, { name: 'plain' }] },
  } as unknown as TStartupConfig);
  const setSubmission = jest.fn();
  const jotaiStore = createStore();
  jotaiStore.set(pendingMarksByConvoId(CONVO_ID), waiting);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <RecoilRoot>
          <Provider store={jotaiStore}>{children}</Provider>
        </RecoilRoot>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const { result } = renderHook(
    () => ({
      chat: useChatFunctions({
        isSubmitting: false,
        getLatestMessage: () => messages.at(-1) ?? null,
        conversation: {
          conversationId: CONVO_ID,
          endpoint,
          agent_id: 'agent_1',
          spec,
        } as TConversation,
        getMessages: () => messages,
        setMessages: jest.fn(),
        setSubmission,
        setConversation: jest.fn(),
      }),
      waiting: useAtomValue(pendingMarksByConvoId(CONVO_ID)),
    }),
    { wrapper },
  );
  const sent = () => setSubmission.mock.calls.at(-1)?.[0] as TSubmission | undefined;
  return { result, sent };
}

describe('sending comments on parts of a file', () => {
  beforeEach(() => localStorage.clear());

  it('sends them without any text and empties the waiting list', () => {
    const { result, sent } = setup();
    act(() => {
      expect(result.current.chat.ask({ text: '' })).not.toBe(false);
    });
    expect(sent()?.userMessage.marks).toEqual([mark('Bold')]);
    expect(result.current.waiting).toEqual([]);
  });

  it('refuses an empty message whose marks say nothing, and keeps them', () => {
    const { result, sent } = setup({ waiting: [mark()] });
    act(() => {
      expect(result.current.chat.ask({ text: ' ' })).toBe(false);
    });
    expect(sent()).toBeUndefined();
    expect(result.current.waiting).toEqual([mark()]);
  });

  it.each([
    ['the switch is off', { fileMarks: false }],
    ['the chat uses a plain model', { endpoint: EModelEndpoint.openAI }],
  ])('leaves them waiting when %s', (_, options) => {
    const { result, sent } = setup(options);
    act(() => {
      result.current.chat.ask({ text: 'Hello' });
    });
    expect(sent()?.userMessage.marks).toBeUndefined();
    expect(result.current.waiting).toEqual([mark('Bold')]);
  });

  it('sends areas of a picture to an image model that is not an agent', () => {
    const { result, sent } = setup({
      waiting: [areaMark],
      endpoint: EModelEndpoint.custom,
      spec: 'image',
    });
    act(() => {
      expect(result.current.chat.ask({ text: '' })).not.toBe(false);
    });
    expect(sent()?.userMessage.marks).toEqual([areaMark]);
    expect(result.current.waiting).toEqual([]);
  });

  it.each<[string, Parameters<typeof setup>[0]]>([
    ['areas, when the model takes none', { waiting: [areaMark], spec: 'plain' }],
    ['areas, when the switch is off', { waiting: [areaMark], spec: 'image', fileMarks: false }],
    ['cells, when an image model answers', { endpoint: EModelEndpoint.custom, spec: 'image' }],
  ])('leaves waiting: %s', (_, options) => {
    const { result, sent } = setup(options);
    act(() => {
      result.current.chat.ask({ text: 'Hello' });
    });
    expect(sent()?.userMessage.marks).toBeUndefined();
    expect(result.current.waiting).toHaveLength(1);
  });

  it('leaves them waiting when the caller gives its own list, as queued messages do', () => {
    const { result, sent } = setup();
    act(() => {
      result.current.chat.ask({ text: 'queued' }, { overrideMarks: [] });
    });
    expect(sent()?.userMessage.marks).toBeUndefined();
    expect(result.current.waiting).toEqual([mark('Bold')]);
  });

  it('sends the saved ones again on regenerate, not the waiting ones', () => {
    const user = {
      messageId: 'user-1',
      parentMessageId: Constants.NO_PARENT as string,
      conversationId: CONVO_ID,
      isCreatedByUser: true,
      text: '',
      marks: [mark('Blue')],
    } as TMessage;
    const reply = {
      messageId: 'reply-1',
      parentMessageId: 'user-1',
      conversationId: CONVO_ID,
      isCreatedByUser: false,
      text: 'Done',
    } as TMessage;
    const { result, sent } = setup({ messages: [user, reply] });
    act(() => result.current.chat.regenerate(reply));
    expect(sent()?.userMessage.marks).toEqual([mark('Blue')]);
    expect(result.current.waiting).toEqual([mark('Bold')]);
  });
});
