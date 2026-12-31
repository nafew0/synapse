import React, { useState } from 'react';
import { RecoilRoot } from 'recoil';
import { useForm } from 'react-hook-form';
import { pendingMarksByConvoId } from '@librechat/chat/react';
import { Provider, createStore, useStore, useAtomValue } from 'jotai';
import { MARK_LIMITS, EModelEndpoint } from 'librechat-data-provider';
import type { FileMark, TConversation, FileVersionInfo } from 'librechat-data-provider';
import type { SandpackPreviewRef } from '@codesandbox/sandpack-react';
import type { MutableRefObject } from 'react';
import type { FileVersions } from '~/hooks/Artifacts/useFileVersions';
import type { Artifact, ChatFormValues } from '~/common';
import { act, fireEvent, render, screen, within } from 'test/layout-test-utils';
import { ArtifactsProvider, ChatContext, ChatFormProvider } from '~/Providers';
import useFileVersions from '~/hooks/Artifacts/useFileVersions';
import Marks from '../Marks';
import store from '~/store';

const CONVO_ID = 'convo-1';
const envelope = { source: 'lc-mark', version: 1 };
const mockAsk = jest.fn();
const mockGetFileVersions = jest.fn();
let mockFileMarks: boolean | undefined;
let mockVersions: Partial<FileVersions> = {};
let mockAgent: { tools?: string[]; can_run_code?: boolean } | undefined;

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, getFileVersions: () => mockGetFileVersions() },
  };
});

jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: { interface: { fileMarks: mockFileMarks } } }),
  useGetAgentByIdQuery: (id?: string | null) => ({
    data: id === 'agent_1' ? mockAgent : undefined,
  }),
}));

const mark = (range: string, note: string, file_id = 'file-1'): FileMark => ({
  kind: 'cells',
  sheet: 'Sheet1',
  range,
  note,
  file_id,
  label: `Sheet1!${range}`,
});

const LONG_QUOTE = 'within 30 days of the date on which the notice was given';
const LONG_LABEL = '“within 30 days of the date on which the…”';
const words = (quote: string, occurrence = 1) => ({
  kind: 'text' as const,
  quote,
  paragraph: `Reply ${quote}.`,
  occurrence,
});

const artifact: Artifact = {
  id: 'tool-artifact-file-1',
  title: 'plan.xlsx',
  content: '<html></html>',
  lastUpdateTime: 1,
  download: { file_id: 'file-1' },
};

let pending: FileMark[] = [];
/** The waiting comments as the chat's own submit reads them. */
let readPending: () => FileMark[] = () => [];

function Probe() {
  const jotaiStore = useStore();
  pending = useAtomValue(pendingMarksByConvoId(CONVO_ID));
  readPending = () => jotaiStore.get(pendingMarksByConvoId(CONVO_ID));
  return null;
}

function Panel({
  previewRef,
  file,
}: {
  previewRef: MutableRefObject<SandpackPreviewRef | undefined>;
  file: Artifact;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const versions = { ...useFileVersions(file, false), ...mockVersions };
  const methods = useForm<ChatFormValues>({ defaultValues: { text: 'Whole file' } });
  const chat = {
    ask: mockAsk,
    index: 0,
    files: new Map(),
    getMessages: () => [],
    setMessages: jest.fn(),
  } as unknown as React.ContextType<typeof ChatContext>;
  return (
    <ChatContext.Provider value={chat}>
      <ChatFormProvider {...methods}>
        <header ref={setSlot} />
        <Marks artifact={file} versions={versions} previewRef={previewRef} headerSlot={slot} />
        <Probe />
      </ChatFormProvider>
    </ChatContext.Provider>
  );
}

function setup({
  marks = [],
  file = artifact,
  isSubmitting = false,
  conversation = {},
  announce = true,
  kinds = ['cells'],
}: {
  marks?: FileMark[];
  file?: Artifact;
  isSubmitting?: boolean;
  conversation?: Partial<TConversation>;
  announce?: boolean;
  kinds?: string[];
} = {}) {
  const iframe = document.body.appendChild(document.createElement('iframe'));
  const page = iframe.contentWindow as Window;
  const posted = jest.spyOn(page, 'postMessage').mockImplementation(() => undefined);
  const previewRef = {
    current: { clientId: 'preview', getClient: () => ({ iframe }) },
  } as unknown as MutableRefObject<SandpackPreviewRef | undefined>;

  const jotaiStore = createStore();
  jotaiStore.set(pendingMarksByConvoId(CONVO_ID), marks);

  const tree = (shownFile: Artifact) => (
    <RecoilRoot
      initializeState={({ set }) => {
        set(store.conversationByIndex(0), {
          conversationId: CONVO_ID,
          endpoint: EModelEndpoint.agents,
          agent_id: 'agent_1',
          ...conversation,
        } as TConversation);
      }}
    >
      <Provider store={jotaiStore}>
        <ArtifactsProvider value={{ isSubmitting, conversationId: CONVO_ID, canUndock: false }}>
          <Panel previewRef={previewRef} file={shownFile} />
        </ArtifactsProvider>
      </Provider>
    </RecoilRoot>
  );
  const { rerender } = render(tree(file));

  const receive = (data: object) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: { ...envelope, ...data }, source: page }),
      );
    });
  const select = (range: string, commit = true) =>
    receive({
      type: 'selection',
      mark: { kind: 'cells', sheet: 'Sheet1', range },
      ...(commit && { commit }),
    });
  const last = (type: string) =>
    posted.mock.calls
      .map(([message]) => message as { type: string })
      .filter((message) => message.type === type)
      .at(-1);
  if (announce) {
    receive({ type: 'ready', kinds });
  }
  return { iframe, posted, receive, select, last, show: (next: Artifact) => rerender(tree(next)) };
}

const box = () => screen.getByRole('textbox');

describe('Marks', () => {
  beforeEach(() => {
    localStorage.clear();
    mockAsk.mockReset();
    mockGetFileVersions.mockResolvedValue({ file_id: 'file-1', current: 1, versions: [] });
    mockFileMarks = true;
    mockVersions = {};
    mockAgent = { can_run_code: true };
  });

  afterEach(() => {
    document.querySelectorAll('iframe').forEach((iframe) => iframe.remove());
  });

  describe('commenting in the page', () => {
    const labels = { comment: 'Comment' };

    it('is on, with the button label, when the file, the page, the agent and the switch allow it', () => {
      const { last } = setup();
      expect(last('mode')).toMatchObject({ on: true, labels });
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('takes the tools of an agent the user can edit', () => {
      mockAgent = { tools: ['execute_code'] };
      const { last } = setup();
      expect(last('mode')).toMatchObject({ on: true });
    });

    it.each<[string, () => Parameters<typeof setup>[0]]>([
      [
        'the switch is off',
        () => {
          mockFileMarks = undefined;
          return {};
        },
      ],
      [
        'the agent cannot run code',
        () => {
          mockAgent = { can_run_code: false };
          return {};
        },
      ],
      [
        'the agent has other tools only',
        () => {
          mockAgent = { tools: ['web_search'] };
          return {};
        },
      ],
      ['the page has not announced itself', () => ({ announce: false })],
      ['the artifact is not a file', () => ({ file: { ...artifact, download: undefined } })],
      [
        'the chat uses a plain model',
        () => ({ conversation: { endpoint: EModelEndpoint.openAI } }),
      ],
      ['the chat has no saved agent', () => ({ conversation: { agent_id: 'ephemeral' } })],
      [
        'an earlier version is on show',
        () => {
          mockVersions = { viewed: { version: 1 } as FileVersions['viewed'] };
          return {};
        },
      ],
      [
        'a version is being put back',
        () => {
          mockVersions = { isRestoring: true };
          return {};
        },
      ],
    ])('is off when %s', (_, arrange) => {
      const { last, select } = setup(arrange());
      expect(last('mode')).toMatchObject({ on: false });
      select('B2');
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('goes off and on again with the conditions, without opening the last box again', () => {
      const { last, select, show } = setup();
      select('B2');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      mockAgent = { can_run_code: false };
      show({ ...artifact });
      expect(last('mode')).toMatchObject({ on: false });

      mockAgent = { can_run_code: true };
      show({ ...artifact });
      expect(last('mode')).toMatchObject({ on: true });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });
  });

  it('shows the hint until the first comment is added', () => {
    const { select } = setup();
    const hint = () => screen.queryByText(/Select cells in the preview, then choose Comment/);
    expect(hint()).toBeInTheDocument();

    select('B2');
    fireEvent.change(box(), { target: { value: 'Bold' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(hint()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(hint()).not.toBeInTheDocument();
  });

  it('opens nothing and keeps focus where it is for a selection alone', () => {
    const { iframe, select, last } = setup();
    iframe.focus();
    select('B2', false);
    select('B2:B9', false);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(iframe).toHaveFocus();
    expect(last('draft')).toMatchObject({ mark: null });
  });

  it('tells the page which part has its box open', () => {
    const { select, last } = setup();
    select('B2:D9');
    expect(last('draft')).toMatchObject({ mark: { sheet: 'Sheet1', range: 'B2:D9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(last('draft')).toMatchObject({ mark: null });
  });

  it('adds a comment on Enter, pins it, and gives focus back to the preview', () => {
    const { iframe, select, last } = setup();
    iframe.focus();
    select('B2:D9');

    expect(screen.getByLabelText('Change for Sheet1!B2:D9')).toBe(box());
    expect(box()).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled();

    fireEvent.change(box(), { target: { value: ' Round these ' } });
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true });
    expect(pending).toEqual([]);
    fireEvent.keyDown(box(), { key: 'Enter' });

    expect(pending).toEqual([mark('B2:D9', 'Round these')]);
    expect(last('pins')).toMatchObject({ items: [{ number: 1, mark: { range: 'B2:D9' } }] });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(iframe).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Changes (1)' })).toBeInTheDocument();
  });

  it('does not take the Enter that ends a typed Bangla word as Add', () => {
    const { select } = setup();
    select('B2');
    fireEvent.change(box(), { target: { value: 'গোল' } });
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true });
    expect(pending).toEqual([]);
  });

  it('keeps typed text when the selection changes, and drops an empty box when it is cleared', () => {
    const { select, receive } = setup();
    select('B2');
    receive({ type: 'cleared' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    select('B2');
    fireEvent.change(box(), { target: { value: 'Bold' } });
    select('B2:B3', false);
    expect(screen.getByLabelText('Change for Sheet1!B2')).toHaveValue('Bold');
    select('B2:B4');
    receive({ type: 'cleared' });
    expect(screen.getByLabelText('Change for Sheet1!B2:B4')).toHaveValue('Bold');
  });

  it('cancels on Escape without letting the panel see the key', () => {
    const { select } = setup();
    const onPanelKey = jest.fn();
    document.body.addEventListener('keydown', onPanelKey);
    select('B2');
    fireEvent.change(box(), { target: { value: 'Bold' } });
    fireEvent.keyDown(box(), { key: 'Escape' });
    document.body.removeEventListener('keydown', onPanelKey);

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(pending).toEqual([]);
    expect(onPanelKey).not.toHaveBeenCalled();
  });

  it('shows how many characters are left near the limit', () => {
    const { select } = setup();
    select('B2');
    expect(box()).toHaveAttribute('maxlength', String(MARK_LIMITS.note));
    fireEvent.change(box(), { target: { value: 'x'.repeat(MARK_LIMITS.note - 10) } });
    expect(screen.getByText('10 characters left')).toBeInTheDocument();
  });

  it('edits, shows and removes a waiting comment', () => {
    const { last } = setup({ marks: [mark('B2', 'Bold'), mark('C3', 'Blue')] });

    fireEvent.click(screen.getByText('Blue'));
    expect(last('focus')).toMatchObject({ number: 2 });

    const edit = screen.getByRole('button', { name: 'Edit comment 2' });
    edit.focus();
    fireEvent.click(edit);
    expect(box()).toHaveValue('Blue');
    fireEvent.change(box(), { target: { value: 'Green' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(pending.map(({ note }) => note)).toEqual(['Bold', 'Green']);
    expect(edit).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(pending.map(({ note }) => note)).toEqual(['Green']);
    expect(last('pins')).toMatchObject({ items: [{ number: 1, mark: { range: 'C3' } }] });
  });

  it('moves a waiting comment being edited to the next part chosen with Comment', () => {
    const { select } = setup({ marks: [mark('B2', 'Bold')] });
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment 1' }));
    select('C3', false);
    expect(screen.getByLabelText('Change for Sheet1!B2')).toBeInTheDocument();
    select('C3');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(pending).toEqual([mark('C3', 'Bold')]);
  });

  it('stops at the limit, though a waiting comment can still be edited', () => {
    const marks = Array.from({ length: MARK_LIMITS.marks }, (_, i) => mark(`A${i + 1}`, `n${i}`));
    const { select } = setup({ marks });
    select('B2');
    expect(screen.getByRole('alert')).toHaveTextContent('up to 20 comments');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment 20' }));
    expect(box()).toHaveValue('n19');
  });

  it('refuses a second file while comments on another one wait', () => {
    const { select, last } = setup({ marks: [mark('B2', 'Bold', 'file-2')] });
    expect(last('pins')).toMatchObject({ items: [] });
    expect(screen.queryByRole('heading', { name: /Changes/ })).not.toBeInTheDocument();

    select('B2');
    expect(screen.getByRole('alert')).toHaveTextContent('Comments on another file are waiting');
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send now' })).not.toBeInTheDocument();
  });

  it('sends with the text in the message box', () => {
    setup({ marks: [mark('B2', 'Bold')] });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(mockAsk.mock.calls[0][0]).toEqual({ text: 'Whole file' });
    expect(mockAsk.mock.calls[0][1].overrideMarks).toBeUndefined();
  });

  it('sends every waiting comment once with Send now, the new one included', () => {
    let sent: FileMark[] = [];
    mockAsk.mockImplementation(() => {
      sent = readPending();
    });
    const { iframe, select } = setup({ marks: [mark('B2', 'Bold')] });
    iframe.focus();
    select('C3');
    fireEvent.change(box(), { target: { value: 'Blue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));

    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(mockAsk.mock.calls[0][0]).toEqual({ text: 'Whole file' });
    expect(sent).toEqual([mark('B2', 'Bold'), mark('C3', 'Blue')]);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(iframe).toHaveFocus();
  });

  it('can add but not send while a reply is running', () => {
    const { select } = setup({ isSubmitting: true });
    select('C3');
    fireEvent.change(box(), { target: { value: 'Blue' } });
    expect(screen.getByRole('button', { name: 'Send now' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(pending).toEqual([mark('C3', 'Blue')]);
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('waits for a running reply before sending', () => {
    setup({ marks: [mark('B2', 'Bold'), mark('C3', 'Blue')], isSubmitting: true });
    expect(screen.getByRole('button', { name: 'Apply all' })).toBeDisabled();
  });

  it('shows page text as text', () => {
    const { receive } = setup();
    receive({
      type: 'selection',
      mark: { kind: 'cells', sheet: '<img src=x>', range: 'A1' },
      commit: true,
    });
    const comment = screen.getByTestId('mark-comment');
    expect(within(comment).getByText('Change for <img src=x>!A1')).toBeInTheDocument();
    expect(comment.querySelector('img')).toBeNull();
  });

  describe('in a Word page', () => {
    const setupWord = (options: Parameters<typeof setup>[0] = {}) => {
      const tools = setup({ ...options, kinds: ['text'] });
      const pick = (place: object, commit = true) =>
        tools.receive({ type: 'selection', mark: place, commit });
      return { ...tools, pick };
    };
    const add = (note: string) => {
      fireEvent.change(box(), { target: { value: note } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    };

    it('asks for text rather than cells', () => {
      const { last } = setupWord();
      expect(last('mode')).toMatchObject({ on: true });
      expect(screen.getByText(/^Select text in the preview/)).toBeInTheDocument();
      expect(screen.queryByText(/Select cells/)).not.toBeInTheDocument();
    });

    it('names the part by its quote, cut short with the whole of it at hand', () => {
      const { pick, last } = setupWord();
      pick(words(LONG_QUOTE));
      expect(last('draft')).toMatchObject({ mark: words(LONG_QUOTE) });
      const label = screen.getByText(`Change for ${LONG_LABEL}`);
      expect(label).toHaveAttribute('title', LONG_QUOTE);
      expect(screen.getByLabelText(`Change for ${LONG_LABEL}`)).toBe(box());

      add('Say 45 days');
      expect(pending).toEqual([
        { ...words(LONG_QUOTE), file_id: 'file-1', note: 'Say 45 days', label: LONG_LABEL },
      ]);
      expect(last('pins')).toMatchObject({ items: [{ number: 1, mark: words(LONG_QUOTE) }] });
      expect(screen.getByText(LONG_LABEL)).toHaveAttribute('title', LONG_QUOTE);
    });

    it('edits a waiting comment without sending its note to the page as part of the place', () => {
      const { pick, last } = setupWord();
      pick(words('30 days'));
      add('45');
      fireEvent.click(screen.getByRole('button', { name: 'Edit comment 1' }));
      expect(box()).toHaveValue('45');
      expect((last('draft') as unknown as { mark: object }).mark).toEqual(words('30 days'));
    });

    it('joins a second comment on the same words of the same paragraph to the first', () => {
      const { pick } = setupWord();
      pick(words('30 days'));
      add('Make it 45');
      pick({ ...words('30\u00a0days'), paragraph: ' Reply 30  days.' });
      add('Bold');
      pick(words('30 days', 2));
      add('Red');
      expect(pending.map(({ note }) => note)).toEqual(['Make it 45\nBold', 'Red']);
    });

    it.each([
      ['several_paragraphs', 'Select text inside one paragraph to comment on it.'],
      ['outside_body', /^Headers, footers and notes cannot be commented on/],
      ['too_long', /Select up to 1500 characters/],
    ])('says why a selection was refused as %s, until the next one', (reason, message) => {
      const { receive, pick } = setupWord();
      receive({ type: 'refused', reason });
      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

      receive({ type: 'cleared' });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      receive({ type: 'refused', reason });
      pick(words('30 days'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(box()).toBeInTheDocument();
    });

    it('keeps typed text when a later selection is refused', () => {
      const { receive, pick } = setupWord();
      pick(words('30 days'));
      fireEvent.change(box(), { target: { value: 'Make it 45' } });
      receive({ type: 'refused', reason: 'several_paragraphs' });
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(box()).toHaveValue('Make it 45');
    });

    it('sends the changed paragraphs to the page with Show changes', () => {
      const changed = { ...words(LONG_QUOTE), quote: 'Reply now.', paragraph: 'Reply now.' };
      const edited: FileVersionInfo = {
        version: 2,
        messageId: 'reply-2',
        marks: [{ ...words(LONG_QUOTE), label: LONG_LABEL, note: 'Shorter', result: 'done' }],
        changes: [
          { what: 'text', mark: 1, label: '“Reply now.”', outside: false, locator: changed },
          { what: 'removed', label: '“Old clause”', outside: true },
        ],
        check: { status: 'done' },
      };
      const { last } = setupWord({ file: { ...artifact, currentVersion: edited } });
      expect(last('highlight')).toMatchObject({ items: [{ number: 1, mark: changed }] });
      expect(screen.getByText(LONG_LABEL)).toHaveAttribute('title', LONG_QUOTE);
      expect(screen.getByRole('region', { name: 'Also changed' })).toHaveTextContent(
        'Part removed“Old clause”',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Show changes' }));
      expect(last('highlight')).toMatchObject({ items: [] });
    });
  });

  describe('after an edit', () => {
    const cells = (range: string) => ({ kind: 'cells' as const, sheet: 'Sheet1', range });
    const edited: FileVersionInfo = {
      version: 2,
      messageId: 'reply-2',
      marks: [
        { ...cells('B2'), label: 'Sheet1!B2', note: 'Bold', result: 'done' },
        { ...cells('C3'), label: 'Sheet1!C3', note: 'Blue', result: 'unchanged' },
      ],
      changes: [
        { what: 'look', mark: 1, label: 'Sheet1!B2', outside: false, locator: cells('B2') },
        { what: 'value', label: 'Sheet1!F9', outside: true, locator: cells('F9') },
      ],
      check: { status: 'done' },
    };
    const editedFile = { ...artifact, content: '<html>2</html>', currentVersion: edited };
    const outlines = [{ number: 1, mark: cells('B2') }, { mark: cells('F9') }];
    const changesToggle = () => screen.queryByRole('button', { name: 'Show changes' });

    it('outlines the changes at first, and removes and restores them with the toggle', () => {
      const { last } = setup({ file: editedFile });
      expect(changesToggle()).toHaveAttribute('aria-pressed', 'true');
      expect(last('highlight')).toMatchObject({ items: outlines });

      fireEvent.click(changesToggle() as HTMLElement);
      expect(changesToggle()).toHaveAttribute('aria-pressed', 'false');
      expect(last('highlight')).toMatchObject({ items: [] });

      fireEvent.click(changesToggle() as HTMLElement);
      expect(last('highlight')).toMatchObject({ items: outlines });
    });

    it('keeps waiting comments and pins them on the page of a new version, beside its outlines', () => {
      const { show, posted, receive, last } = setup({ marks: [mark('D4', 'Round')] });
      expect(changesToggle()).not.toBeInTheDocument();

      show(editedFile);
      posted.mockClear();
      receive({ type: 'ready', kinds: ['cells'] });

      expect(last('pins')).toMatchObject({ items: [{ number: 1, mark: { range: 'D4' } }] });
      expect(last('highlight')).toMatchObject({ items: outlines });
      expect(screen.getByText('Round')).toBeInTheDocument();
    });

    it('outlines the changes again when a newer version arrives after the toggle was off', () => {
      const { show, last } = setup({ file: editedFile });
      fireEvent.click(changesToggle() as HTMLElement);
      show({
        ...editedFile,
        content: '<html>3</html>',
        currentVersion: { ...edited, version: 3, messageId: 'reply-3' },
      });
      expect(last('highlight')).toMatchObject({ items: outlines });
    });

    it('scrolls to a result rather than to a waiting comment with the same number', () => {
      const { posted } = setup({ file: editedFile, marks: [mark('D4', 'Round')] });
      posted.mockClear();
      fireEvent.click(screen.getByText('Blue'));
      expect(posted.mock.calls.map(([message]) => message)).toMatchObject([
        { type: 'pins', items: [{ mark: { range: 'B2' } }, { mark: { range: 'C3' } }] },
        { type: 'focus', number: 2 },
        { type: 'pins', items: [{ number: 1, mark: { range: 'D4' } }] },
      ]);
    });

    it('stays when the chosen agent cannot run code, with commenting off', () => {
      mockAgent = { can_run_code: false };
      const { last } = setup({ file: editedFile });
      expect(last('mode')).toMatchObject({ on: false });
      expect(changesToggle()).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Also changed' })).toBeInTheDocument();
    });

    it('is absent while the switch is off, and for an edit without comments', () => {
      mockFileMarks = undefined;
      const { show } = setup({ file: editedFile });
      expect(changesToggle()).not.toBeInTheDocument();
      expect(screen.queryByText('Also changed')).not.toBeInTheDocument();

      mockFileMarks = true;
      show({ ...artifact, currentVersion: { version: 2, messageId: 'reply-2' } });
      expect(changesToggle()).not.toBeInTheDocument();
      expect(screen.queryByText('Your comments on this version')).not.toBeInTheDocument();
    });
  });
});
