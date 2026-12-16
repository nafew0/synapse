import React from 'react';
import { RecoilRoot } from 'recoil';
import { Provider, createStore } from 'jotai';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { TBanner } from 'librechat-data-provider';
import type { TAuthContext } from '~/common';
import { AuthContext } from '~/hooks/AuthContext';
import { Banner } from '../Banner';

const mockGetBanner = jest.fn();
const mockMarkBannerSeen = jest.fn();
const mockDismissBanner = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getBanner: () => mockGetBanner(),
      markBannerSeen: (bannerId: string) => mockMarkBannerSeen(bannerId),
      dismissBanner: (bannerId: string) => mockDismissBanner(bannerId),
    },
  };
});

const baseBanner: TBanner = {
  bannerId: 'gemini-38',
  app: 'chat',
  type: 'banner',
  title: 'Gemini 3.8 Flash is here',
  message: 'Faster answers at a <b>lower</b> cost.',
  category: 'feature',
  display: 'once',
  linkLabel: 'Try it',
  linkUrl: '/c/new',
  displayFrom: '2026-09-10T00:00:00.000Z',
  displayTo: null,
  createdAt: '2026-09-10T00:00:00.000Z',
  updatedAt: '2026-09-10T00:00:00.000Z',
  isPublic: true,
  persistable: false,
};

const signedIn: Partial<TAuthContext> = {
  isAuthenticated: true,
  user: { id: 'user-1' } as TAuthContext['user'],
};
const anonymous: Partial<TAuthContext> = { isAuthenticated: false, user: undefined };

function renderBanner(
  auth: Partial<TAuthContext> | null,
  onHeightChange?: (height: number) => void,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const banner = <Banner onHeightChange={onHeightChange} />;
  const ui = (
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <Provider store={createStore()}>
          <MemoryRouter>
            {auth === null ? (
              banner
            ) : (
              <AuthContext.Provider value={auth as TAuthContext}>{banner}</AuthContext.Provider>
            )}
          </MemoryRouter>
        </Provider>
      </RecoilRoot>
    </QueryClientProvider>
  );
  return render(ui);
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  mockMarkBannerSeen.mockResolvedValue(undefined);
  mockDismissBanner.mockResolvedValue(undefined);
});

describe('Banner without an AuthContextProvider', () => {
  /** The startup routes (`/register`, `/forgot-password`, `/reset-password`) mount this
   *  outside the provider; reading the context must not throw there. */
  it('renders the banner and treats the visitor as anonymous', async () => {
    mockGetBanner.mockResolvedValue(baseBanner);
    renderBanner(null);

    await screen.findByRole('region', { name: 'Announcement' });
    await waitFor(() => expect(localStorage.getItem('hideBannerHint')).toContain('gemini-38'));
    expect(mockMarkBannerSeen).not.toHaveBeenCalled();
  });
});

describe('Banner (bar)', () => {
  it('renders nothing when there is no active banner', async () => {
    mockGetBanner.mockResolvedValue(null);
    const { container } = renderBanner(signedIn);
    await waitFor(() => expect(mockGetBanner).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('renders the category chip, title, sanitized message and link', async () => {
    mockGetBanner.mockResolvedValue(baseBanner);
    renderBanner(signedIn);

    const region = await screen.findByRole('region', { name: 'Announcement' });
    expect(region).toHaveTextContent('New');
    expect(screen.getByText('Gemini 3.8 Flash is here')).toBeInTheDocument();
    expect(region.querySelector('b')).toHaveTextContent('lower');
    expect(screen.getByRole('link', { name: 'Try it' })).toHaveAttribute('href', '/c/new');
  });

  it('marks an external link as opening in a new tab', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, linkUrl: 'https://status.example.org' });
    renderBanner(signedIn);

    const link = await screen.findByRole('link', { name: 'Try it (opens in a new tab)' });
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('shows when maintenance ends, from the end of its schedule', async () => {
    mockGetBanner.mockResolvedValue({
      ...baseBanner,
      category: 'maintenance',
      displayTo: '2031-03-05T19:00:00.000Z',
    });
    renderBanner(signedIn);

    const region = await screen.findByRole('region', { name: 'Announcement' });
    expect(region).toHaveTextContent('Maintenance');
    expect(region).toHaveTextContent(/Until .*2031|Until .*Mar/);
  });

  it('shows when an outage started, with a live dot instead of an icon', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, category: 'outage' });
    renderBanner(signedIn);

    const region = await screen.findByRole('region', { name: 'Announcement' });
    expect(region).toHaveTextContent(/Since /);
    expect(region.querySelector('.lc-banner-live')).toBeInTheDocument();
    expect(region.querySelector('.lc-banner-icon')).not.toBeInTheDocument();
  });

  it('leaves out the time when maintenance has no end date', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, category: 'maintenance', displayTo: null });
    renderBanner(signedIn);

    const region = await screen.findByRole('region', { name: 'Announcement' });
    expect(region).not.toHaveTextContent('Until');
  });

  it('records a signed-in view of a once banner exactly once and keeps it visible', async () => {
    mockGetBanner.mockResolvedValue(baseBanner);
    renderBanner(signedIn);

    await screen.findByRole('region', { name: 'Announcement' });
    await waitFor(() => expect(mockMarkBannerSeen).toHaveBeenCalledTimes(1));
    expect(mockMarkBannerSeen).toHaveBeenCalledWith('gemini-38');
    expect(screen.getByRole('region', { name: 'Announcement' })).toBeInTheDocument();
  });

  it('does not record a view for until_dismissed banners, and dismissing hides it', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, display: 'until_dismissed' });
    const onHeightChange = jest.fn();
    renderBanner(signedIn, onHeightChange);

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss announcement' }));

    await waitFor(() => expect(mockDismissBanner).toHaveBeenCalledWith('gemini-38'));
    expect(mockMarkBannerSeen).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Announcement' })).not.toBeInTheDocument();
    expect(onHeightChange).toHaveBeenLastCalledWith(0);
  });

  it('has no dismiss button for always banners', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, category: 'outage', display: 'always' });
    renderBanner(signedIn);

    const region = await screen.findByRole('region', { name: 'Announcement' });
    expect(region).toHaveTextContent('Outage');
    expect(screen.queryByRole('button', { name: 'Dismiss announcement' })).not.toBeInTheDocument();
  });

  it('shows a once banner to an anonymous visitor on one visit only', async () => {
    mockGetBanner.mockResolvedValue(baseBanner);
    const first = renderBanner(anonymous);
    await screen.findByRole('region', { name: 'Announcement' });
    await waitFor(() => expect(localStorage.getItem('hideBannerHint')).toContain('gemini-38'));
    expect(mockMarkBannerSeen).not.toHaveBeenCalled();
    first.unmount();

    renderBanner(anonymous);
    await waitFor(() => expect(mockGetBanner).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('region', { name: 'Announcement' })).not.toBeInTheDocument();
  });

  it('closing it as one account does not hide it from the next account on this browser', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, display: 'until_dismissed' });
    const first = renderBanner(signedIn);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss announcement' }));
    await waitFor(() => expect(mockDismissBanner).toHaveBeenCalledWith('gemini-38'));
    expect(localStorage.getItem('hideBannerHint') ?? '').not.toContain('gemini-38');
    first.unmount();

    const nextAccount: Partial<TAuthContext> = {
      isAuthenticated: true,
      user: { id: 'user-2' } as TAuthContext['user'],
    };
    renderBanner(nextAccount);
    expect(await screen.findByRole('region', { name: 'Announcement' })).toBeInTheDocument();
  });

  it('ignores ids hidden in this browser by an earlier version or a logged-out visit', async () => {
    localStorage.setItem('hideBannerHint', JSON.stringify(['gemini-38']));
    mockGetBanner.mockResolvedValue({ ...baseBanner, display: 'until_dismissed' });
    renderBanner(signedIn);

    expect(await screen.findByRole('region', { name: 'Announcement' })).toBeInTheDocument();
  });

  it('treats a persistable banner as one that cannot be closed', async () => {
    mockGetBanner.mockResolvedValue({
      ...baseBanner,
      display: 'until_dismissed',
      persistable: true,
    });
    renderBanner(signedIn);

    expect(await screen.findByRole('region', { name: 'Announcement' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss announcement' })).not.toBeInTheDocument();
  });

  it('renders nothing when the banner has no title and no visible message text', async () => {
    mockGetBanner.mockResolvedValue({ ...baseBanner, title: undefined, message: '<p>   </p>' });
    const { container } = renderBanner(signedIn);
    await waitFor(() => expect(mockGetBanner).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('recovers when the stored hidden-banner list is not an array', async () => {
    localStorage.setItem('hideBannerHint', JSON.stringify({ bad: true }));
    mockGetBanner.mockResolvedValue({ ...baseBanner, display: 'until_dismissed' });
    renderBanner(anonymous);

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss announcement' }));
    await waitFor(() => expect(localStorage.getItem('hideBannerHint')).toContain('gemini-38'));
  });
});

describe('Banner (floating card)', () => {
  const cardBanner: TBanner = { ...baseBanner, type: 'popup' };

  it('renders a card with the call to action, and does not push the layout down', async () => {
    mockGetBanner.mockResolvedValue(cardBanner);
    const onHeightChange = jest.fn();
    renderBanner(signedIn, onHeightChange);

    const card = await screen.findByRole('region', { name: 'Announcement' });
    expect(card.tagName).toBe('SECTION');
    expect(card).toHaveTextContent('New');
    expect(screen.getByRole('heading', { name: 'Gemini 3.8 Flash is here' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Try it' })).toHaveAttribute('href', '/c/new');
    expect(screen.getByRole('button', { name: 'Got it' })).toBeInTheDocument();
    expect(onHeightChange.mock.calls.every(([height]) => height === 0)).toBe(true);
    await waitFor(() => expect(mockMarkBannerSeen).toHaveBeenCalledWith('gemini-38'));
  });

  it('"Got it" closes the card and records the dismissal', async () => {
    mockGetBanner.mockResolvedValue(cardBanner);
    renderBanner(signedIn);

    fireEvent.click(await screen.findByRole('button', { name: 'Got it' }));

    await waitFor(() => expect(mockDismissBanner).toHaveBeenCalledWith('gemini-38'));
    expect(screen.queryByRole('region', { name: 'Announcement' })).not.toBeInTheDocument();
  });

  it('following the call to action also closes the card', async () => {
    mockGetBanner.mockResolvedValue({ ...cardBanner, display: 'until_dismissed' });
    renderBanner(signedIn);

    fireEvent.click(await screen.findByRole('link', { name: 'Try it' }));

    await waitFor(() => expect(mockDismissBanner).toHaveBeenCalledWith('gemini-38'));
    expect(screen.queryByRole('region', { name: 'Announcement' })).not.toBeInTheDocument();
  });

  it('an always card has no way to close it', async () => {
    mockGetBanner.mockResolvedValue({ ...cardBanner, category: 'outage', display: 'always' });
    renderBanner(signedIn);

    const card = await screen.findByRole('region', { name: 'Announcement' });
    expect(card).toHaveTextContent('Outage');
    expect(screen.queryByRole('button', { name: 'Got it' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss announcement' })).not.toBeInTheDocument();
  });
});
