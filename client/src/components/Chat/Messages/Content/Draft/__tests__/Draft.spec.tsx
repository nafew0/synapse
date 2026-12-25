import React from 'react';
import { AxiosError } from 'axios';
import { RecoilRoot } from 'recoil';
import { ContentTypes, dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import type { AxiosResponse } from 'axios';
import { MessageContext } from '~/Providers';
import { numberDrafts } from '../number';
import Markdown from '../../Markdown';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService, editDraft: jest.fn() } };
});

let mockStored: TMessage[] = [];

jest.mock('~/Providers', () => ({
  ...jest.requireActual('~/Providers'),
  useOptionalMessagesOperations: () => ({
    ask: () => undefined,
    regenerate: () => undefined,
    handleContinue: () => undefined,
    setMessages: () => undefined,
    getMessages: () => mockStored,
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const editDraft = dataService.editDraft as jest.MockedFunction<typeof dataService.editDraft>;

const intro = 'Here is the application you asked for.';
const letter = [
  intro,
  '',
  ':::draft{kind="application" title="Leave application"}',
  'To',
  'The Head of Department',
  '',
  'I need **three days** of leave.',
  ':::',
  '',
  'Tell me if the dates change.',
].join('\n');

let stored: TMessage;

const renderReply = (
  content: string,
  context: Partial<React.ContextType<typeof MessageContext>> = {},
) => {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <RecoilRoot>
      <QueryClientProvider client={queryClient}>
        <MessageContext.Provider value={{ messageId: 'reply-1', isExpanded: false, ...context }}>
          <Markdown content={content} isLatestMessage={false} />
        </MessageContext.Provider>
      </QueryClientProvider>
    </RecoilRoot>,
  );
};

const card = (name: string) => screen.getByRole('region', { name });

beforeEach(() => {
  editDraft.mockReset();
  stored = {
    messageId: 'reply-1',
    conversationId: 'convo-1',
    isCreatedByUser: false,
    text: '',
    content: [{ type: 'text', text: letter }],
  } as TMessage;
  mockStored = [stored];
});

describe('numberDrafts', () => {
  it('tags each opening line with its ordinal and leaves other text alone', () => {
    const text = ':::draft{title="A"}\none\n:::\n\nmiddle\n\n:::draft\ntwo\n:::';
    expect(numberDrafts(text).content).toBe(
      ':::draft{title="A" n="0"}\none\n:::\n\nmiddle\n\n:::draft{n="1"}\ntwo\n:::',
    );
    expect(numberDrafts('No drafts here.').content).toBe('No drafts here.');
  });
});

describe('Draft card', () => {
  it('renders the draft as a card with its title, rendered body and actions', () => {
    renderReply(letter);

    const draft = card('Leave application');
    expect(within(draft).getByText('three days').tagName).toBe('STRONG');
    expect(within(draft).getByRole('button', { name: 'com_ui_copy' })).toBeInTheDocument();
    expect(within(draft).getByRole('button', { name: 'com_ui_edit' })).toBeInTheDocument();
    expect(within(draft).queryByText('com_ui_draft_edited')).not.toBeInTheDocument();
    expect(screen.getByText(intro)).toBeInTheDocument();
    expect(screen.queryByText(/n="0"/)).not.toBeInTheDocument();
  });

  it('labels a draft with no title by its kind and shows an email subject', () => {
    renderReply(':::draft{kind="email" subject="Delivery date"}\nDear Mr. Rahman,\n:::');

    const draft = card('com_ui_draft_email');
    expect(within(draft).getByText('Delivery date')).toBeInTheDocument();
  });

  it('shows the Edited label on a draft the user changed', () => {
    renderReply(':::draft{title="Notice" edited="true"}\nOffice closed on Friday.\n:::');

    expect(within(card('Notice')).getByText('com_ui_draft_edited')).toBeInTheDocument();
  });

  it('edits the raw text in place and saves it as the message-wide draft index', async () => {
    const earlier = ':::draft{title="Earlier"}\nFirst draft\n:::';
    stored.content = [
      { type: ContentTypes.TEXT, text: earlier },
      { type: 'tool_call' } as never,
      { type: ContentTypes.TEXT, text: letter },
    ];
    editDraft.mockResolvedValue({ conversationId: 'convo-1', text: '', content: [] });
    renderReply(letter);

    fireEvent.click(within(card('Leave application')).getByRole('button', { name: 'com_ui_edit' }));
    const box = screen.getByRole('textbox');
    expect(box).toHaveValue('To\nThe Head of Department\n\nI need **three days** of leave.');

    fireEvent.change(box, { target: { value: 'To\nThe Registrar\n\nI need two days of leave.' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    await waitFor(() =>
      expect(editDraft).toHaveBeenCalledWith({
        messageId: 'reply-1',
        index: 1,
        original: 'To\nThe Head of Department\n\nI need **three days** of leave.',
        updated: 'To\nThe Registrar\n\nI need two days of leave.',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
  });

  it('keeps the text and explains when the draft changed on the server', async () => {
    editDraft.mockRejectedValue(
      new AxiosError('Conflict', '409', undefined, undefined, {
        status: 409,
        data: { error: 'Draft changed since it was opened' },
      } as AxiosResponse),
    );
    renderReply(letter);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New text' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));

    expect(await screen.findByText('com_ui_draft_error_changed')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('New text');
  });

  it('refuses a blank or ::: body before calling the server', () => {
    renderReply(letter);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    expect(screen.getByText('com_ui_draft_error_empty')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hi\n:::\nmore' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    expect(screen.getByText('com_ui_draft_error_marker')).toBeInTheDocument();
    expect(editDraft).not.toHaveBeenCalled();
  });

  it('cancels with Escape and restores the rendered draft', () => {
    renderReply(letter);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(card('Leave application')).getByText('three days')).toBeInTheDocument();
  });

  it('offers no Edit while the draft is still streaming', () => {
    renderReply(`${intro}\n\n:::draft{title="Leave application"}\nTo\nThe Head`, {
      isSubmitting: true,
      isLatestMessage: true,
    });

    const draft = card('Leave application');
    expect(within(draft).queryByRole('button', { name: 'com_ui_edit' })).not.toBeInTheDocument();
    expect(within(draft).getByRole('button', { name: 'com_ui_copy' })).toBeDisabled();
  });

  it('copies the subject and the rendered text as plain text and HTML', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { write, writeText } });
    const blobs: Record<string, string> = {};
    (global as { ClipboardItem?: unknown }).ClipboardItem = class {
      constructor(items: Record<string, Blob>) {
        Object.keys(items).forEach((type) => (blobs[type] = type));
      }
    };
    renderReply(':::draft{kind="email" subject="Delivery date"}\nDear **Mr. Rahman**,\n:::');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_copy' }));
    });

    expect(write).toHaveBeenCalledTimes(1);
    expect(Object.keys(blobs).sort()).toEqual(['text/html', 'text/plain']);
    expect(await screen.findByRole('button', { name: 'com_ui_copied' })).toBeInTheDocument();
    delete (global as { ClipboardItem?: unknown }).ClipboardItem;
  });

  it('falls back to plain text where the browser cannot write HTML', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderReply(':::draft{kind="email" subject="Delivery date"}\nDear Mr. Rahman,\n:::');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_copy' }));
    });

    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^Subject: Delivery date\n\n/));
  });
});
