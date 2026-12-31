import { RecoilRoot } from 'recoil';
import { Tools } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  TFile,
  TAttachment,
  TFilePreview,
  TFileVersion,
  FileVersionInfo,
} from 'librechat-data-provider';
import type { Artifact } from '~/common';
import { AttachmentGroup } from '~/components/Chat/Messages/Content/Parts/Attachment';
import { act, fireEvent, render, screen, within } from 'test/layout-test-utils';
import { appFilesHost, FilesHostProvider } from '~/Providers/FilesHostContext';
import { ArtifactsProvider, EditorProvider, ShareContext } from '~/Providers';
import { useAttachments } from '~/hooks';
import Artifacts from '../../Artifacts';
import store from '~/store';
import '~/Providers/MessagesHostContext';

const mockVersions = jest.fn();
const mockVersionPreview = jest.fn();
const mockRestore = jest.fn();
const mockPreview = jest.fn();
let mockFileMarks: boolean | undefined;

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getStartupConfig: async () => ({ interface: { fileMarks: mockFileMarks } }),
      getFileVersions: (id: string) => mockVersions(id),
      getFileVersionPreview: (id: string, version: number) => mockVersionPreview(id, version),
      restoreFileVersion: (request: object) => mockRestore(request),
      getFilePreview: (id: string) => mockPreview(id),
    },
  };
});

/** Sandpack cannot run in jsdom; the page's HTML is shown as text instead. */
jest.mock('../../ArtifactTabs', () => ({
  __esModule: true,
  default: ({ artifact, readOnly }: { artifact: Artifact; readOnly?: boolean }) => (
    <div data-testid="page" data-type={artifact.type} data-readonly={readOnly}>
      {artifact.content}
    </div>
  ),
}));

const FILE_ID = 'file-1';
const FILE_ARTIFACT = `tool-artifact-${FILE_ID}`;
const place = { kind: 'cells' as const, sheet: 'Sheet1', range: 'B2' };

const edited: FileVersionInfo = {
  version: 2,
  messageId: 'reply-2',
  createdAt: '2026-12-20T10:00:00.000Z',
  marks: [{ ...place, label: 'Sheet1!B2', note: 'Bold', result: 'done' }],
  changes: [{ what: 'value', label: 'Sheet1!F9', outside: true }],
  check: { status: 'done' },
};
const first: FileVersionInfo = {
  version: 1,
  messageId: 'reply-1',
  createdAt: '2026-12-19T10:00:00.000Z',
};

const listOf = (...versions: FileVersionInfo[]) => ({
  file_id: FILE_ID,
  current: versions[0].version,
  versions: versions.map((version): TFileVersion => ({ ...version, bytes: 10 })),
});

const pageOf = (text: string): TFilePreview => ({
  file_id: FILE_ID,
  status: 'ready',
  text,
  textFormat: 'html',
});

const attachments = [
  {
    file_id: FILE_ID,
    filename: 'plan.xlsx',
    filepath: '/files/plan.xlsx',
    type: Tools.execute_code,
    messageId: 'reply-2',
    toolCallId: 'call-1',
    status: 'ready',
    text: 'second page',
    textFormat: 'html',
    currentVersion: edited,
  } as Partial<TFile> as TAttachment,
];

const codeArtifact = (id: string, time: number): Artifact => ({
  id,
  type: 'text/html',
  title: id,
  content: `${id} page`,
  lastUpdateTime: time,
});

function Reply() {
  const { attachments: shown } = useAttachments({ messageId: 'reply-2', attachments });
  return <AttachmentGroup attachments={shown} />;
}

/** Lets the switch and the list of versions load, so that what is absent is absent for good. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

async function setup({
  code = [],
  open = FILE_ARTIFACT,
  isShared = false,
  isSubmitting = false,
}: { code?: Artifact[]; open?: string; isShared?: boolean; isSubmitting?: boolean } = {}) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RecoilRoot
        initializeState={({ set }) => {
          set(
            store.artifactsState,
            Object.fromEntries(code.map((artifact) => [artifact.id, artifact])),
          );
          set(store.currentArtifactId, open);
        }}
      >
        <ShareContext.Provider value={{ isSharedConvo: isShared }}>
          <EditorProvider>
            <ArtifactsProvider
              value={{
                isSubmitting,
                latestMessageId: null,
                latestMessageText: '',
                conversationId: 'convo-1',
                canUndock: false,
              }}
            >
              <main>
                <FilesHostProvider host={appFilesHost}>
                  <Reply />
                </FilesHostProvider>
              </main>
              <Artifacts />
            </ArtifactsProvider>
          </EditorProvider>
        </ShareContext.Provider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
  await screen.findByTestId('page');
  if (open === FILE_ARTIFACT && screen.queryByText('second page') == null) {
    fireEvent.click(screen.getByRole('button', { name: /^plan\.xlsx/ }));
    await screen.findByText('second page');
  }
  await settle();
}

const button = (name: string) => screen.findByRole('button', { name });
const openMenu = async () => {
  fireEvent.click(await button('Change Version'));
  return within(await screen.findByRole('menu')).getAllByRole('menuitem');
};
const pick = async (name: RegExp) => {
  await openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};
const failWith = (status?: number) =>
  Object.assign(new Error('refused'), { isAxiosError: true, response: status && { status } });

describe('file versions in the panel', () => {
  beforeEach(() => {
    mockFileMarks = true;
    mockVersions.mockResolvedValue(listOf(edited, first));
    mockVersionPreview.mockResolvedValue(pageOf('first page'));
    mockRestore.mockReset();
    mockPreview.mockReset();
  });

  describe('menu', () => {
    it("lists the file's versions, newest first", async () => {
      mockVersions.mockResolvedValue(
        listOf({ ...first, version: 3, restoredFrom: 1 }, edited, first),
      );
      await setup();
      const items = await openMenu();
      expect(items).toHaveLength(3);
      expect(items[0]).toHaveTextContent(/^Version 3 · Current · Restored from version 1 · .*2026/);
      expect(items[1]).toHaveTextContent(/^Version 2 · .*2026/);
      expect(items[2]).toHaveTextContent(/^Version 1 · .*2026/);
    });

    it('keeps the list of artifacts for code artifacts', async () => {
      await setup({ code: [codeArtifact('one', 5), codeArtifact('two', 6)], open: 'one' });
      const items = await openMenu();
      expect(items.map((item) => item.textContent)).toEqual([
        'Version 1',
        'Version 2',
        'Version 3',
      ]);
      expect(mockVersions).not.toHaveBeenCalled();
      fireEvent.click(items[2]);
      expect(await screen.findByText('two page')).toBeInTheDocument();
    });

    it('keeps the list of artifacts for a file with one version', async () => {
      mockVersions.mockResolvedValue(listOf(first));
      await setup({ code: [codeArtifact('one', 5)] });
      expect(mockVersions).toHaveBeenCalled();
      expect((await openMenu()).map((item) => item.textContent)).toEqual([
        'Version 1',
        'Version 2',
      ]);
    });

    it.each<[string, boolean]>([
      ['the switch is off', false],
      ['the conversation is shared', true],
    ])('changes nothing when %s', async (_, isShared) => {
      mockFileMarks = isShared;
      await setup({ code: [codeArtifact('one', 5)], isShared });
      expect((await openMenu()).map((item) => item.textContent)).toEqual([
        'Version 1',
        'Version 2',
      ]);
      expect(mockVersions).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
      expect(screen.queryByText(/Also changed/)).not.toBeInTheDocument();
    });
  });

  describe('viewing an earlier version', () => {
    it('shows a waiting state, then the page, and goes back to the current one', async () => {
      let resolve: (page: TFilePreview) => void = () => undefined;
      mockVersionPreview.mockReturnValue(new Promise((done) => (resolve = done)));
      await setup();
      await pick(/^Version 1/);

      expect(await screen.findByText('Opening this version…')).toBeInTheDocument();
      expect(screen.getByText(/You are viewing version 1/)).toBeInTheDocument();
      expect(screen.queryByTestId('page')).not.toBeInTheDocument();

      resolve(pageOf('first page'));
      expect(await screen.findByText('first page')).toHaveAttribute('data-readonly', 'true');
      expect(mockVersionPreview).toHaveBeenCalledWith(FILE_ID, 1);
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Download artifact' })).not.toBeInTheDocument();

      fireEvent.click(await button('Back to current'));
      expect(await screen.findByText('second page')).toBeInTheDocument();
      expect(screen.queryByText(/You are viewing/)).not.toBeInTheDocument();
    });

    it('never puts text the server did not mark as HTML in the page as HTML', async () => {
      mockVersionPreview.mockResolvedValue({ ...pageOf('<b>raw</b>'), textFormat: 'text' });
      await setup();
      await pick(/^Version 1/);
      expect(await screen.findByText('<b>raw</b>')).toHaveAttribute('data-type', 'text/plain');
    });

    it.each<[string, () => void]>([
      ['the request fails', () => mockVersionPreview.mockRejectedValueOnce(failWith(500))],
      [
        'the page cannot be made',
        () => mockVersionPreview.mockResolvedValueOnce({ file_id: FILE_ID, status: 'failed' }),
      ],
    ])('says so when %s, and can try again', async (_, arrange) => {
      arrange();
      await setup();
      await pick(/^Version 1/);
      expect(await screen.findByRole('alert')).toHaveTextContent("This version can't be shown.");
      fireEvent.click(await button('Try again'));
      expect(await screen.findByText('first page')).toBeInTheDocument();
    });
  });

  describe('putting a version back', () => {
    const restored = { ...first, version: 3, restoredFrom: 1 };

    const arrangeRestore = () => {
      let finish: (page: TFilePreview) => void = () => undefined;
      mockRestore.mockImplementation(async () => {
        mockVersions.mockResolvedValue(listOf(restored, edited, first));
        return { file_id: FILE_ID, status: 'pending', version: 3, bytes: 10 };
      });
      mockPreview.mockReturnValue(new Promise((done) => (finish = done)));
      return (page: Partial<TFilePreview>) =>
        finish({ file_id: FILE_ID, status: 'ready', currentVersion: restored, ...page });
    };

    it('undoes the edit: waits for the page, then shows it on the panel and the card', async () => {
      const finish = arrangeRestore();
      await setup();
      expect(await screen.findByText('Also changed 1 other part')).toBeInTheDocument();
      fireEvent.click(await button('Undo'));

      expect(await screen.findByText('Putting this version back…')).toBeInTheDocument();
      expect(mockRestore).toHaveBeenCalledWith({ file_id: FILE_ID, version: 1 });
      expect(screen.queryByText('second page')).not.toBeInTheDocument();
      expect(within(screen.getByRole('main')).getByText('Preparing preview…')).toBeInTheDocument();

      finish(pageOf('first page'));
      expect(await screen.findByText('first page')).toBeInTheDocument();
      expect(screen.getByText(/Version 1 was put back/)).toBeInTheDocument();
      expect(screen.queryByText(/Also changed/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
      expect((await openMenu())[0]).toHaveTextContent(/^Version 3 · Current · Restored/);
    });

    it('restores the version on show from the banner', async () => {
      const finish = arrangeRestore();
      await setup();
      await pick(/^Version 1/);
      fireEvent.click(await button('Restore this version'));
      expect(await screen.findByText('Putting this version back…')).toBeInTheDocument();
      expect(mockRestore).toHaveBeenCalledWith({ file_id: FILE_ID, version: 1 });

      finish(pageOf('first page'));
      expect(await screen.findByText('first page')).toHaveAttribute('data-readonly', 'false');
      expect(screen.queryByText(/You are viewing/)).not.toBeInTheDocument();
    });

    it('says when the restored version has no page', async () => {
      const finish = arrangeRestore();
      await setup();
      fireEvent.click(await button('Undo'));
      await screen.findByText('Putting this version back…');
      finish({ status: 'failed' });
      expect(await screen.findByText(/its preview can't be shown/)).toBeInTheDocument();
    });

    it.each<[string, number | undefined, RegExp]>([
      ['another owner', 403, /Only the owner/],
      ['a version that is gone', 404, /no longer available/],
      ['the current version', 409, /already the current version/],
      ['a server error', 500, /could not be put back/],
      ['no connection', undefined, /could not be put back/],
    ])('explains a refusal: %s', async (_, status, text) => {
      mockRestore.mockRejectedValue(failWith(status));
      await setup();
      fireEvent.click(await button('Undo'));
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(screen.getByText('second page')).toBeInTheDocument();
      expect(await button('Undo')).toBeEnabled();
    });

    it('offers no Undo without an earlier version', async () => {
      mockVersions.mockResolvedValue(listOf(edited));
      await setup();
      expect(mockVersions).toHaveBeenCalled();
      expect(await screen.findByText('Your comments on this version')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    });

    it('does not undo past an edit whose page is not on show yet', async () => {
      mockVersions.mockResolvedValue(listOf({ version: 3, messageId: 'reply-3' }, edited, first));
      await setup();
      await button('Change Version');
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    });

    it('waits for a running reply', async () => {
      await setup({ isSubmitting: true });
      expect(await button('Undo')).toBeDisabled();
    });
  });
});
