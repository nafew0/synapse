import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import type { SearchResultData } from 'librechat-data-provider';
import { Citation, CompositeCitation, HighlightedText } from '~/components/Web/Citation';
import { MessagesViewContext, SearchContext } from '~/Providers';
import { CitationContext } from '~/components/Web/Context';

jest.mock('~/hooks', () => ({
  useLocalize:
    () => (key: string, values?: { label?: string; pages?: string; number?: number }) => {
      if (key === 'com_sources_previous') {
        return 'Source précédente';
      }
      if (key === 'com_sources_next') {
        return 'Source suivante';
      }
      if (key === 'com_sources_number') {
        return `Référence ${values?.number}`;
      }
      if (key === 'com_citation_source') {
        return 'Source';
      }
      if (key === 'com_citation_more_details') {
        return `More details about ${values?.label ?? ''}`;
      }
      if (key === 'com_ui_relevance') {
        return 'Relevance';
      }
      if (key === 'com_file_pages') {
        return `Pages: ${values?.pages ?? ''}`;
      }
      if (key === 'com_file_source') {
        return 'File source';
      }
      return key;
    },
}));

jest.mock('~/components/Chat/Messages/Content/FilePreviewDialog', () => ({
  __esModule: true,
  default: ({
    open,
    fileId,
    fileName,
    fileSource,
    projectId,
  }: {
    open: boolean;
    fileId?: string;
    fileName: string;
    fileSource?: string;
    projectId?: string | null;
  }) =>
    open ? (
      <div
        data-testid="file-preview-dialog"
        data-file-id={fileId}
        data-file-source={fileSource}
        data-project-id={projectId}
      >
        {fileName}
      </div>
    ) : null,
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  Button: ({ children, onClick, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button onClick={onClick} {...props}>
      {children}
    </button>
  ),
}));

function renderWithProviders(
  children: React.ReactNode,
  searchResults: Record<string, SearchResultData>,
) {
  return render(
    <SearchContext.Provider value={{ searchResults }}>
      <CitationContext.Provider
        value={{
          hoveredCitationId: null,
          setHoveredCitationId: jest.fn(),
        }}
      >
        {children}
      </CitationContext.Provider>
    </SearchContext.Provider>,
  );
}

describe('Citation', () => {
  it('uses the semantic active surface for a highlighted passage', () => {
    const highlightedPassage = 'Highlighted passage';
    render(
      <CitationContext.Provider
        value={{ hoveredCitationId: 'cite-highlight', setHoveredCitationId: jest.fn() }}
      >
        <HighlightedText citationId="cite-highlight">{highlightedPassage}</HighlightedText>
      </CitationContext.Provider>,
    );

    expect(screen.getByText(highlightedPassage)).toHaveClass('bg-surface-active');
  });

  it('renders composite file citations as buttons and opens the preview dialog', () => {
    const searchResults = {
      '0': {
        references: [
          {
            attribution: 'Tutorial Imazing.pdf',
            fileId: 'file-123',
            fileName: 'Tutorial Imazing.pdf',
            link: '#file-123',
            metadata: {
              fileBytes: 2048,
              fileType: 'application/pdf',
              storageType: 'text',
            },
            pageRelevance: { 1: 0.92 },
            pages: [1],
            relevance: 0.92,
            title: 'Tutorial Imazing.pdf',
            type: 'file',
          },
        ],
      },
    };

    renderWithProviders(
      <CompositeCitation
        node={{
          properties: {
            citationId: 'cite-1',
            citations: [{ turn: 0, refType: 'file', index: 0 }],
          },
        }}
      />,
      searchResults as any,
    );

    const fileButton = screen.getByRole('button', { name: 'Tutorial Imazing.pdf' });

    expect(fileButton).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Tutorial Imazing.pdf' })).not.toBeInTheDocument();

    fireEvent.click(fileButton);

    expect(screen.getByTestId('file-preview-dialog')).toHaveAttribute('data-file-id', 'file-123');
    expect(screen.getByTestId('file-preview-dialog')).toHaveAttribute('data-file-source', 'text');
  });

  it.each([
    { name: 'single', Component: Citation },
    { name: 'composite', Component: CompositeCitation as typeof Citation },
  ])('opens a $name file citation through the project of its own chat', ({ Component }) => {
    const citation = { turn: 0, refType: 'file', index: 0 };
    const view = { conversation: { chatProjectId: 'side-project' } } as React.ContextType<
      typeof MessagesViewContext
    >;
    renderWithProviders(
      <MessagesViewContext.Provider value={view}>
        <Component
          citationId="cite-1"
          citationType="standalone"
          node={{ properties: { citationId: 'cite-1', citation, citations: [citation] } }}
        />
      </MessagesViewContext.Provider>,
      {
        '0': { references: [{ type: 'file', fileId: 'f-1', title: 'Plan.pdf', link: '#f-1' }] },
      } as unknown as Record<string, SearchResultData>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Plan.pdf' }));

    expect(screen.getByTestId('file-preview-dialog')).toHaveAttribute(
      'data-project-id',
      'side-project',
    );
  });

  it.each([
    { refType: 'image', collection: 'images', composite: false },
    { refType: 'video', collection: 'videos', composite: false },
    { refType: 'image', collection: 'images', composite: true },
    { refType: 'video', collection: 'videos', composite: true },
  ] as const)(
    'links $refType citations to the source page (composite: $composite)',
    ({ refType, collection, composite }) => {
      const title = `${refType} source`;
      const link = `https://example.com/${refType}`;
      const searchResults: Record<string, SearchResultData> = {
        '0': {
          [collection]: [
            {
              title,
              link,
              imageUrl: 'https://example.com/media.jpg',
            },
          ],
        },
      };
      const citation = { turn: 0, refType, index: 0 };
      const citationId = `cite-${refType}`;

      renderWithProviders(
        composite ? (
          <CompositeCitation node={{ properties: { citationId, citations: [citation] } }} />
        ) : (
          <Citation
            citationId={citationId}
            citationType="standalone"
            node={{ properties: { citationId, citation } }}
          />
        ),
        searchResults,
      );

      /* Synapse: a grouped web citation is a site-icon chip named for its domain. */
      const name = composite ? 'example.com' : title;
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', link);
    },
  );

  it.each(['file', 'search'] as const)('localizes %s source pagination', async (refType) => {
    const sources = [0, 1].map((index) => ({
      title: `Document ${index}`,
      link: `https://example.com/${index}`,
      ...(refType === 'file' ? { fileId: `file-${index}`, fileName: `Document ${index}` } : {}),
    }));
    renderWithProviders(
      <CompositeCitation
        node={{
          properties: {
            citationId: 'localized-pagination',
            citations: sources.map((_, index) => ({ turn: 0, refType, index })),
          },
        }}
      />,
      { '0': { [refType === 'file' ? 'references' : 'organic']: sources } },
    );

    /* Synapse: grouped web sources are named by the first site, files by the document. */
    const details = refType === 'file' ? 'Document 0 +1' : 'example.com';
    fireEvent.click(screen.getByRole('button', { name: `More details about ${details}` }));
    const previous = await screen.findByRole('button', { name: 'Source précédente' });
    const next = screen.getByRole('button', { name: 'Source suivante' });
    expect(previous).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Référence 1' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(previous).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Référence 2' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    fireEvent.click(previous);
    expect(previous).toBeDisabled();
  });

  it('keeps standalone web citations as links', () => {
    const searchResults = {
      '0': {
        organic: [
          {
            attribution: 'example.com',
            link: 'https://example.com',
            snippet: 'Example snippet',
            title: 'Example',
          },
        ],
      },
    };

    renderWithProviders(
      <Citation
        citationId="cite-2"
        citationType="standalone"
        node={{
          properties: {
            citation: { turn: 0, refType: 'search', index: 0 },
            citationId: 'cite-2',
          },
        }}
      />,
      searchResults as any,
    );

    expect(screen.getByRole('link', { name: 'example.com' })).toHaveAttribute(
      'href',
      'https://example.com',
    );
  });

  const readerPages = {
    '100': {
      turn: 100,
      organic: [
        {
          attribution: 'bdren.net.bd',
          link: 'https://www.bdren.net.bd/services',
          snippet: 'A research network for universities.',
          title: 'Services',
        },
        {
          attribution: 'eduroam.org',
          link: 'https://eduroam.org/where',
          snippet: 'Roaming Wi-Fi for campuses.',
          title: 'Where can I eduroam?',
        },
      ],
    },
  };

  /** jsdom has no PointerEvent, so the pointer type is set on a plain event. */
  const pointerDown = (target: Element, pointerType: string) => {
    const event = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    target.dispatchEvent(event);
  };

  const readerCitation = (index: number) => (
    <Citation
      citationId={`reader-${index}`}
      citationType="standalone"
      node={{
        properties: {
          citation: { turn: 100, refType: 'search', index },
          citationId: `reader-${index}`,
        },
      }}
    />
  );

  it('shows a page the reader read as its site icon, named for screen readers', () => {
    renderWithProviders(readerCitation(0), readerPages as any);

    const link = screen.getByRole('link', { name: 'bdren.net.bd' });
    expect(link).toHaveAttribute('href', 'https://www.bdren.net.bd/services');
    const icon = link.querySelector('img');
    expect(icon).toHaveAttribute('src', expect.stringContaining('domain=bdren.net.bd'));
    expect(link).toHaveClass('group/cite');
  });

  it('opens the source card on the first tap of a touch screen instead of leaving the chat', async () => {
    renderWithProviders(readerCitation(1), readerPages as any);

    const link = screen.getByRole('link', { name: 'eduroam.org' });
    pointerDown(link, 'touch');
    const tap = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(tap);

    expect(tap.defaultPrevented).toBe(true);
    expect(await screen.findByText('Roaming Wi-Fi for campuses.')).toBeInTheDocument();
  });

  it('lets a mouse click follow the link', () => {
    renderWithProviders(readerCitation(0), readerPages as any);

    const link = screen.getByRole('link', { name: 'bdren.net.bd' });
    pointerDown(link, 'mouse');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(false);
  });

  it('shows a grouped web citation as the first site icon and a count of the rest', () => {
    renderWithProviders(
      <CompositeCitation
        node={{
          properties: {
            citationId: 'reader-group',
            citations: [
              { turn: 100, refType: 'search', index: 0 },
              { turn: 100, refType: 'search', index: 1 },
            ],
          },
        }}
      />,
      readerPages as any,
    );

    const link = screen.getByRole('link', { name: 'bdren.net.bd' });
    expect(link).toHaveTextContent('+1');
  });
});
