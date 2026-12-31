// sort-imports-ignore: the test utils must load `~/data-provider` before the mock copies it
import React from 'react';
import { useForm } from 'react-hook-form';
import { RecoilRoot } from 'recoil';
import { Image } from '@librechat/chat/components';
import { Provider, createStore, useAtomValue } from 'jotai';
import { useComposerItems, pendingMarksByConvoId } from '@librechat/chat/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type {
  FileMark,
  TConversation,
  FileVersionInfo,
  FileVersionMark,
} from 'librechat-data-provider';
import type { ChatFormValues } from '~/common';
import { fireEvent, render, screen, within } from 'test/layout-test-utils';
import { ChatContext, ChatFormProvider, ShareContext } from '~/Providers';
import '../../register';

const CONVO_ID = 'convo-1';
const FILE_ID = 'picture-1';
const HINT = /Drag on the picture to mark an area/;
const mockAsk = jest.fn();
let mockFileMarks: boolean | undefined;

jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({
    data: {
      interface: { fileMarks: mockFileMarks },
      modelSpecs: { list: [{ name: 'image', imageMarks: true }, { name: 'plain' }] },
    },
  }),
}));

let pending: FileMark[] = [];
function Probe() {
  pending = useAtomValue(pendingMarksByConvoId(CONVO_ID));
  const items = useComposerItems(CONVO_ID, true, true);
  return (
    <div data-testid="composer-items">
      {items.map(({ number, label }) => `${number}. ${label}`).join('|')}
    </div>
  );
}

const area = (
  rect: [number, number, number, number],
  note: string,
  file_id = FILE_ID,
): FileMark => ({
  kind: 'area',
  page: 1,
  rect,
  note,
  file_id,
});

interface Setup {
  spec?: string;
  type?: string;
  marks?: FileMark[];
  isShared?: boolean;
  isSubmitting?: boolean;
  hasChat?: boolean;
  isReadOnly?: boolean;
  version?: FileVersionInfo;
  isOpen?: boolean;
}

function App({ spec, type, isShared, isSubmitting, hasChat, isReadOnly, version }: Setup) {
  const methods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  const picture = (
    <ShareContext.Provider value={{ isSharedConvo: isShared }}>
      <Image
        altText="cat.png"
        imagePath="/images/cat.png"
        fileId={FILE_ID}
        type={type}
        currentVersion={version}
      />
    </ShareContext.Provider>
  );
  if (!hasChat) {
    return picture;
  }
  const chat = {
    ask: mockAsk,
    index: 0,
    isSubmitting,
    files: new Map(),
    getMessages: () => [],
    setMessages: jest.fn(),
    conversation: {
      conversationId: CONVO_ID,
      endpoint: EModelEndpoint.custom,
      spec,
      ...(isReadOnly && { subagentThread: {} }),
    } as TConversation,
  } as unknown as React.ContextType<typeof ChatContext>;
  return (
    <ChatContext.Provider value={chat}>
      <ChatFormProvider {...methods}>
        {picture}
        <Probe />
      </ChatFormProvider>
    </ChatContext.Provider>
  );
}

function setup({ marks = [], isOpen = true, ...props }: Setup = {}) {
  const jotaiStore = createStore();
  jotaiStore.set(pendingMarksByConvoId(CONVO_ID), marks);
  render(
    <RecoilRoot>
      <Provider store={jotaiStore}>
        <App spec="image" type="image/png" hasChat {...props} />
      </Provider>
    </RecoilRoot>,
  );
  if (isOpen) {
    fireEvent.click(screen.getByRole('button', { name: 'View cat.png in dialog' }));
  }
}

/** The picture is 200 by 100 on screen, at 100, 50. */
const picture = () => within(screen.getByRole('dialog')).getByRole('img');
const placePicture = (left = 100, top = 50, width = 200, height = 100) =>
  jest
    .spyOn(picture(), 'getBoundingClientRect')
    .mockReturnValue({ left, top, width, height } as DOMRect);

/** jsdom's pointer events carry no coordinates, so a mouse event under the same name stands in. */
const firePointer = (target: Element | Window, type: string, init: MouseEventInit = {}) =>
  fireEvent(target, new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));

function drag(from: [number, number], to: [number, number], init: MouseEventInit = {}) {
  firePointer(picture(), 'pointerdown', { clientX: from[0], clientY: from[1], ...init });
  firePointer(window, 'pointermove', { clientX: to[0], clientY: to[1], ...init });
  firePointer(window, 'pointerup', { clientX: to[0], clientY: to[1], ...init });
}

const areas = () => screen.queryAllByTestId('mark-area');
const comment = () => screen.queryByRole('button', { name: 'Comment' });
const box = () => screen.getByRole('textbox');

function addComment(from: [number, number], to: [number, number], note: string) {
  drag(from, to);
  fireEvent.click(comment() as HTMLElement);
  fireEvent.change(box(), { target: { value: note } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
}

const { fetch } = global;
beforeAll(() => {
  /** The dialog asks for the size of the picture; no test here needs the answer. */
  global.fetch = Object.assign(
    jest.fn(() => new Promise<Response>(() => undefined)),
    { preconnect: jest.fn() },
  );
});
afterAll(() => {
  global.fetch = fetch;
});

describe('marking areas of a picture', () => {
  beforeEach(() => {
    localStorage.clear();
    mockAsk.mockReset();
    mockFileMarks = true;
  });

  it.each<[string, Setup, boolean?]>([
    ['the switch is off', {}, false],
    ['the spec does not take marks', { spec: 'plain' }],
    ['the chat has no spec', { spec: undefined }],
    ['the conversation is shared', { isShared: true }],
    ['there is no chat, as in search results', { hasChat: false }],
    ['the conversation is read only', { isReadOnly: true }],
    ['a reply is being written', { isSubmitting: true }],
    ['the picture is a vector one', { type: 'image/svg+xml' }],
  ])('is off when %s', (_, options, fileMarks = true) => {
    mockFileMarks = fileMarks;
    setup(options);
    placePicture();
    drag([120, 60], [220, 110]);
    expect(areas()).toHaveLength(0);
    expect(comment()).not.toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Comment on the whole picture' }),
    ).not.toBeInTheDocument();
  });

  it('turns a drag into a box, a comment and a numbered chip', () => {
    setup();
    placePicture();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    drag([220, 110], [120, 60]);
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(comment()).toHaveFocus();
    fireEvent.click(comment() as HTMLElement);

    expect(screen.getByLabelText('Change for Area 1')).toBe(box());
    expect(box()).toHaveFocus();
    fireEvent.change(box(), { target: { value: ' Make it red ' } });
    fireEvent.keyDown(box(), { key: 'Enter' });

    expect(pending).toEqual([area([0.1, 0.1, 0.5, 0.5], 'Make it red')]);
    expect(areas()).toHaveLength(1);
    expect(areas()[0]).toHaveTextContent('1');
    expect(screen.getByTestId('composer-items')).toHaveTextContent('1. Make it red');
    expect(screen.getByRole('heading', { name: 'Changes (1)' })).toBeInTheDocument();
  });

  it('keeps the box inside the picture', () => {
    setup();
    placePicture();
    addComment([200, 100], [900, 900], 'Corner');
    expect(pending[0]).toMatchObject({ rect: [0.5, 0.5, 0.5, 0.5] });
  });

  it('ignores a box that is too small, and drops an uncommented one for it', () => {
    setup();
    placePicture();
    drag([120, 60], [123, 110]);
    expect(areas()).toHaveLength(0);
    drag([120, 60], [220, 110]);
    expect(areas()).toHaveLength(1);
    drag([150, 80], [151, 81]);
    expect(areas()).toHaveLength(0);
  });

  it('pans when zoomed in, and draws with Shift from where the picture then is', () => {
    setup();
    fireEvent.doubleClick(picture());
    placePicture(0, 0, 400, 200);
    drag([100, 50], [200, 150]);
    expect(areas()).toHaveLength(0);
    drag([100, 50], [200, 150], { shiftKey: true });
    fireEvent.click(comment() as HTMLElement);
    fireEvent.change(box(), { target: { value: 'Zoomed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(pending[0]).toMatchObject({ rect: [0.25, 0.25, 0.25, 0.5] });
  });

  it('stays open on Escape and a background click while a box is open', () => {
    setup();
    placePicture();
    const dialog = screen.getByRole('dialog');
    drag([120, 60], [220, 110]);
    firePointer(dialog, 'pointerdown');
    fireEvent.click(dialog);
    expect(areas()).toHaveLength(1);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(areas()).toHaveLength(0);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not take the end of a drag off the picture for a background click', () => {
    setup();
    placePicture();
    const dialog = screen.getByRole('dialog');
    drag([299, 100], [600, 100]);
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    firePointer(dialog, 'pointerdown');
    fireEvent.click(dialog);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('comments on the whole picture without a mouse', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Comment on the whole picture' }));
    fireEvent.change(box(), { target: { value: 'Brighter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(pending).toEqual([area([0, 0, 1, 1], 'Brighter')]);
  });

  it('edits, removes and sends waiting comments', () => {
    setup({ marks: [area([0, 0, 0.5, 0.5], 'One'), area([0.5, 0, 0.5, 0.5], 'Two')] });
    fireEvent.click(screen.getByRole('button', { name: 'Edit comment 2' }));
    expect(box()).toHaveValue('Two');
    fireEvent.change(box(), { target: { value: 'Second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(pending[1]).toMatchObject({ note: 'Second', rect: [0.5, 0, 0.5, 0.5] });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        (button) => button.getAttribute('aria-label') === 'Remove comment 1',
      ) as HTMLElement,
    );
    expect(pending).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends at once with Send now and closes the dialog', () => {
    setup();
    placePicture();
    drag([120, 60], [220, 110]);
    fireEvent.click(comment() as HTMLElement);
    fireEvent.change(box(), { target: { value: 'Red' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(pending).toHaveLength(1);
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says so when comments on another file are waiting', () => {
    setup({ marks: [area([0, 0, 1, 1], 'Other', 'picture-2')] });
    placePicture();
    expect(areas()).toHaveLength(0);
    drag([120, 60], [220, 110]);
    fireEvent.click(comment() as HTMLElement);
    expect(screen.getByRole('alert')).toHaveTextContent(/Comments on another file are waiting/);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('results of an edited picture', () => {
  const mark = (result: 'done' | 'unchanged', label: string): FileVersionMark => ({
    kind: 'area',
    page: 1,
    rect: [0, 0, 0.5, 0.5],
    label,
    note: `Note ${label}`,
    result,
  });
  const version: FileVersionInfo = {
    version: 1,
    messageId: 'reply-1',
    marks: [mark('done', 'Area 1'), mark('unchanged', 'Area 2')],
    changes: [],
    check: { status: 'done' },
  };
  const outside: FileVersionInfo = {
    ...version,
    changes: [{ what: 'picture', label: 'picture', outside: true }],
  };
  const skipped: FileVersionInfo = { ...version, check: { status: 'skipped', reason: 'failed' } };

  beforeEach(() => {
    localStorage.clear();
    mockFileMarks = true;
  });

  it.each<[string, FileVersionInfo, RegExp]>([
    ['how many were made', version, /^1 of 2 changes made$/],
    ['one that was made', { ...version, marks: [mark('done', 'Area 1')] }, /^Change made$/],
    ['one that was not', { ...version, marks: [mark('unchanged', 'Area 1')] }, /^No change made$/],
    ['a change elsewhere', outside, /changed other parts of the picture too/],
    ['a skipped check', skipped, /could not be checked/],
  ])('gives one line under the picture on %s, which opens it', (_, current, text) => {
    setup({ version: current, isOpen: false });
    fireEvent.click(screen.getByRole('button', { name: text }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each<[string, Setup, boolean?]>([
    ['the conversation is shared', { isShared: true }],
    ['the switch is off', {}, false],
  ])('shows nothing when %s', (_, options, fileMarks = true) => {
    mockFileMarks = fileMarks;
    setup({ version, ...options });
    expect(areas()).toHaveLength(0);
    expect(screen.queryByText('1 of 2 changes made')).not.toBeInTheDocument();
    expect(screen.queryByText('Note Area 1')).not.toBeInTheDocument();
  });

  it('outlines and lists each comment, and Show changes hides the outlines', () => {
    setup({ version });
    expect(areas()).toHaveLength(2);
    const rows = screen.getAllByTitle('Show in the preview');
    expect(rows[0]).toHaveTextContent('1Area 1Note Area 1Done');
    expect(rows[1]).toHaveTextContent('2Area 2Note Area 2No change made');

    const toggle = screen.getByRole('button', { name: 'Show changes' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(areas()).toHaveLength(0);
    fireEvent.click(rows[1]);
    expect(areas()).toHaveLength(1);
  });

  it('tells in the dialog when the rest of the picture changed', () => {
    setup({ version: outside });
    expect(screen.getByRole('note')).toHaveTextContent(/so the whole picture is new/);
  });

  it('gives no result for a comment when the check was skipped', () => {
    setup({ version: skipped });
    expect(screen.getAllByTitle('Show in the preview')[0]).toHaveTextContent(/Note Area 1$/);
    expect(screen.getByRole('status')).toHaveTextContent(/could not be checked/);
  });

  it('makes way for new boxes on the edited picture', () => {
    setup({ version });
    placePicture();
    drag([120, 60], [220, 110]);
    expect(areas()).toHaveLength(1);
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(areas()).toHaveLength(2);
  });
});
