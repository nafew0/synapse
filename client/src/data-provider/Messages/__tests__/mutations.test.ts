import { createElement } from 'react';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Constants, QueryKeys, dataService } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useEditDraft } from '../mutations';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, editDraft: jest.fn() },
  };
});

const editDraft = dataService.editDraft as jest.MockedFunction<typeof dataService.editDraft>;

const message = (messageId: string, text: string): TMessage =>
  ({ messageId, conversationId: 'convo-1', text, isCreatedByUser: false }) as TMessage;

const savedText = ':::draft{edited="true"}\nDear Madam,\n:::';

const renderWithCache = (conversationId: string) => {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  queryClient.setQueryData<TMessage[]>(
    [QueryKeys.messages, conversationId],
    [message('user-1', 'Write a letter'), message('reply-1', ':::draft\nDear Sir,\n:::')],
  );
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return { queryClient, ...renderHook(() => useEditDraft(), { wrapper }) };
};

const request = { messageId: 'reply-1', index: 0, original: 'Dear Sir,', updated: 'Dear Madam,' };

describe('useEditDraft', () => {
  beforeEach(() => {
    editDraft.mockReset();
  });

  it('writes the saved text into the cached message and leaves the others alone', async () => {
    editDraft.mockResolvedValue({ conversationId: 'convo-1', text: savedText, content: undefined });
    const { queryClient, result } = renderWithCache('convo-1');

    await act(() => result.current.mutateAsync(request));

    expect(editDraft).toHaveBeenCalledWith(request);
    const cached = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, 'convo-1']);
    expect(cached?.map((item) => item.text)).toEqual(['Write a letter', savedText]);
  });

  it('updates a reply still cached under the new conversation key', async () => {
    editDraft.mockResolvedValue({ conversationId: 'convo-1', text: savedText, content: undefined });
    const { queryClient, result } = renderWithCache(Constants.NEW_CONVO as string);

    await act(() => result.current.mutateAsync(request));

    const cached = queryClient.getQueryData<TMessage[]>([
      QueryKeys.messages,
      Constants.NEW_CONVO as string,
    ]);
    expect(cached?.[1].text).toBe(savedText);
  });

  it('leaves the cache unchanged when the server refuses the edit', async () => {
    editDraft.mockRejectedValue(new Error('Draft changed since it was opened'));
    const { queryClient, result } = renderWithCache('convo-1');

    await act(async () => {
      await expect(result.current.mutateAsync(request)).rejects.toThrow('Draft changed');
    });

    const cached = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, 'convo-1']);
    expect(cached?.[1].text).toBe(':::draft\nDear Sir,\n:::');
  });
});
