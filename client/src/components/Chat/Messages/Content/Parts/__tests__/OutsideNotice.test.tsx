import { Tools } from 'librechat-data-provider';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FileVersionInfo, TAttachment, TFile } from 'librechat-data-provider';
import { appFilesHost, FilesHostProvider } from '~/Providers/FilesHostContext';
import { act, fireEvent, render, screen } from 'test/layout-test-utils';
import { ShareContext } from '~/Providers';
import Attachment from '../Attachment';
import store from '~/store';

const mockGetStartupConfig = jest.fn();
const setSwitch = (fileMarks?: boolean) =>
  mockGetStartupConfig.mockResolvedValue({ interface: { fileMarks } });

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, getStartupConfig: () => mockGetStartupConfig() },
  };
});

const version: FileVersionInfo = {
  version: 2,
  messageId: 'reply-2',
  changes: [
    { what: 'value', label: 'Sheet1!F9', outside: true },
    { what: 'value', mark: 1, label: 'Sheet1!B2', outside: false },
  ],
  check: { status: 'done', moreOutside: 2 },
};

function Probe() {
  return <output>{useRecoilValue(store.currentArtifactId)}</output>;
}

async function setup(currentVersion: FileVersionInfo, isSharedConvo = false) {
  const attachment = {
    file_id: 'file-1',
    filename: 'plan.xlsx',
    filepath: '/files/plan.xlsx',
    type: Tools.execute_code,
    messageId: 'reply-2',
    text: '<table></table>',
    textFormat: 'html',
    currentVersion,
  } as Partial<TFile> as TAttachment;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecoilRoot>
        <ShareContext.Provider value={{ isSharedConvo }}>
          <FilesHostProvider host={appFilesHost}>
            <Attachment attachment={attachment} />
          </FilesHostProvider>
          <Probe />
        </ShareContext.Provider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

const notice = () => screen.queryByRole('button', { name: /Also changed/ });

describe("warning on a file's card", () => {
  beforeEach(() => {
    setSwitch(true);
  });

  it('counts the changes outside the comments, and opens the panel without closing it again', async () => {
    await setup(version);
    expect(notice()).toHaveTextContent('Also changed 3 other parts');
    fireEvent.click(notice() as HTMLElement);
    fireEvent.click(notice() as HTMLElement);
    expect(screen.getByText('tool-artifact-file-1')).toBeInTheDocument();
  });

  it.each<[string, FileVersionInfo]>([
    ['another reply made the version', { ...version, messageId: 'reply-3' }],
    ['the reply is not known', { ...version, messageId: undefined }],
    ['only commented parts changed', { ...version, changes: [], check: { status: 'done' } }],
  ])('is absent when %s', async (_, currentVersion) => {
    await setup(currentVersion);
    expect(screen.getByText('plan.xlsx')).toBeInTheDocument();
    expect(notice()).not.toBeInTheDocument();
  });

  it('is absent while the switch is off, and in a shared conversation', async () => {
    await setup(version, true);
    expect(notice()).not.toBeInTheDocument();
    setSwitch(undefined);
    await setup(version);
    expect(notice()).not.toBeInTheDocument();
  });
});
