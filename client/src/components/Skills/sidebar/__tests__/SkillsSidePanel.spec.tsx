import React from 'react';
import '@testing-library/jest-dom/extend-expect';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import SkillsSidePanel from '../SkillsSidePanel';

const mockFetchNextPage = jest.fn();
const mockUseNavScrolling = jest.fn((_options?: object) => ({
  containerRef: { current: null },
}));
const mockUseSkillsInfiniteQuery = jest.fn((_params?: object) => ({
  data: {
    pages: [{ skills: [], has_more: true, after: 'cursor-2' }],
  },
  isFetchingNextPage: false,
  fetchNextPage: mockFetchNextPage,
  isLoading: false,
}));

jest.mock('recoil', () => ({
  useRecoilValue: () => true,
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: { sidebarExpanded: {} },
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useDebounce: (value: string) => value,
  useNavScrolling: (options: object) => mockUseNavScrolling(options),
}));

jest.mock('~/data-provider', () => ({
  useSkillsInfiniteQuery: (params?: object) => mockUseSkillsInfiniteQuery(params),
}));

jest.mock('~/components/ui', () => {
  const ReactModule = jest.requireActual<typeof import('react')>('react');
  const PanelContent = ReactModule.forwardRef<HTMLDivElement, { children?: React.ReactNode }>(
    ({ children }, ref) => <div ref={ref}>{children}</div>,
  );
  /** SkillList renders its body through Collapse, which keeps children mounted
   *  and marks them hidden when closed rather than unmounting them. */
  const Collapse = ({ open, children }: { open: boolean; children?: React.ReactNode }) => (
    <div aria-hidden={!open || undefined}>{children}</div>
  );
  const { default: ListLoading } = jest.requireActual<typeof import('~/components/ui/ListLoading')>(
    '~/components/ui/ListLoading',
  );
  /** jsdom has no layout, so the virtualised grid renders every row. */
  const VirtualGrid = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const NoMatches = () => <div />;
  return { PanelContent, Collapse, ListLoading, VirtualGrid, NoMatches };
});

jest.mock('../FilterSkills', () => ({
  __esModule: true,
  default: () => <div />,
}));

jest.mock('../../lists/SkillListItem', () => ({
  __esModule: true,
  default: ({ skill }: { skill: { name: string } }) => (
    <div data-testid="skill-row">{skill.name}</div>
  ),
}));

describe('SkillsSidePanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('hides skills the user cannot invoke', () => {
    /**
     * Deployment skills (docx, xlsx, pdf-to-docx…) ship with the product and carry
     * `user-invocable: false`. They are the model's tools, not the user's, and listing them in
     * "My Skills" invites the user to pick something they cannot use.
     */
    mockUseSkillsInfiniteQuery.mockReturnValueOnce({
      data: {
        pages: [
          {
            skills: [
              { _id: '1', name: 'my-own-skill' },
              { _id: '2', name: 'pdf-to-docx', userInvocable: false },
            ],
            has_more: false,
            after: null,
          },
        ],
      },
      isFetchingNextPage: false,
      fetchNextPage: mockFetchNextPage,
      isLoading: false,
    } as never);

    render(
      <MemoryRouter>
        <SkillsSidePanel />
      </MemoryRouter>,
    );

    expect(screen.getByText('my-own-skill')).toBeInTheDocument();
    expect(screen.queryByText('pdf-to-docx')).not.toBeInTheDocument();
  });

  it('disables automatic pagination while My Skills is collapsed', () => {
    render(
      <MemoryRouter>
        <SkillsSidePanel />
      </MemoryRouter>,
    );

    const toggle = screen.getByRole('button', { name: 'com_ui_my_skills' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(mockUseNavScrolling).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true }),
    );

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(mockUseNavScrolling).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(mockUseNavScrolling).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true }),
    );
  });

  it('asks for a first page large enough to fill a tall panel', () => {
    render(
      <MemoryRouter>
        <SkillsSidePanel />
      </MemoryRouter>,
    );

    expect(mockUseSkillsInfiniteQuery).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  });

  it('shows the shared loading footer only while the next page loads', () => {
    const { rerender } = render(
      <MemoryRouter>
        <SkillsSidePanel />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    mockUseSkillsInfiniteQuery.mockReturnValue({
      data: { pages: [{ skills: [], has_more: true, after: 'cursor-2' }] },
      isFetchingNextPage: true,
      fetchNextPage: mockFetchNextPage,
      isLoading: false,
    });
    rerender(
      <MemoryRouter>
        <SkillsSidePanel />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  });
});
