import { RecoilRoot } from 'recoil';
import userEvent from '@testing-library/user-event';
import { dataService } from 'librechat-data-provider';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MemoriesResponse } from 'librechat-data-provider';
import SavedMemories from '../SavedMemories';

let mockCanUpdate = true;

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService, getMemories: jest.fn() } };
});

jest.mock('~/hooks', () => ({
  useLocalize: jest.requireActual('~/hooks/useLocalize').default,
  useHasAccess: () => mockCanUpdate,
  useAuthContext: () => ({ user: { role: 'USER' } }),
  useClockFormat: jest.requireActual('~/hooks/useClockFormat').default,
}));

const response = (overrides: Partial<MemoriesResponse> = {}): MemoriesResponse => ({
  memories: [
    { key: 'work_info', value: 'Teaches HSC chemistry', updated_at: '2026-12-30T10:00:00Z' },
    { key: 'interests', value: 'Cricket', updated_at: '2026-12-29T10:00:00Z' },
  ],
  totalTokens: 1700,
  tokenLimit: 2000,
  usagePercentage: 85,
  ...overrides,
});

/** A client of its own per render, so one test's memories never reach the next. */
const createClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const renderMemories = (client = createClient()) =>
  render(
    <QueryClientProvider client={client}>
      <RecoilRoot>
        <SavedMemories />
      </RecoilRoot>
    </QueryClientProvider>,
  );

describe('SavedMemories', () => {
  const getMemories = jest.mocked(dataService.getMemories);

  beforeEach(() => {
    mockCanUpdate = true;
    getMemories.mockReset().mockResolvedValue(response());
  });

  it('lists saved memories with their full text and the usage', async () => {
    renderMemories();
    expect(await screen.findByText('Teaches HSC chemistry')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByTestId('memory-usage-value')).toHaveTextContent('1,700 / 2,000 tokens used');
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(2);
  });

  it('filters by what is typed in the search box', async () => {
    renderMemories();
    await screen.findByText('Cricket');
    await userEvent.type(screen.getByRole('textbox', { name: 'Search memories' }), 'chemistry');
    await waitFor(() => expect(screen.queryByText('Cricket')).not.toBeInTheDocument());
    expect(screen.getByText('Teaches HSC chemistry')).toBeInTheDocument();
  });

  it('says so when there are none', async () => {
    getMemories.mockResolvedValue(response({ memories: [], totalTokens: 0, usagePercentage: 0 }));
    renderMemories();
    expect(await screen.findByText('No memories yet')).toBeInTheDocument();
  });

  it('shows an error instead of an empty list, and loads again on Retry', async () => {
    getMemories.mockRejectedValueOnce(new Error('offline'));
    renderMemories();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your memories");
    expect(screen.queryByText('No memories yet')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Cricket')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a memory saved since the list was last open', async () => {
    const client = createClient();
    const { unmount } = renderMemories(client);
    await screen.findByText('Cricket');
    unmount();

    const saved = { key: 'personal_info', value: 'Lives in Khulna', updated_at: '2026-12-31' };
    getMemories.mockResolvedValue(response({ memories: [saved] }));
    renderMemories(client);
    expect(await screen.findByText('Lives in Khulna')).toBeInTheDocument();
  });

  it('offers no changes without permission', async () => {
    mockCanUpdate = false;
    renderMemories();
    await screen.findByText('Cricket');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create Memory' })).not.toBeInTheDocument();
  });
});
