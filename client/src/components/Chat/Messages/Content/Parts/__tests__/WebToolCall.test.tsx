import React from 'react';
import { RecoilRoot } from 'recoil';
import { render, screen, fireEvent } from '@testing-library/react';
import type { TAttachment } from 'librechat-data-provider';
import WebToolCall from '../WebToolCall';

jest.mock('../Attachment', () => ({
  AttachmentGroup: ({ attachments }: { attachments?: Array<{ filename?: string }> }) => (
    <div data-testid="attachments">{attachments?.map((a) => a.filename).join(',')}</div>
  ),
}));

jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key: string, values?: Record<string, string | number>): string => {
      const translations: Record<string, string> = {
        com_ui_web_searching: 'Searching the web',
        com_ui_web_searched: 'Searched the web',
        com_ui_web_search_failed: "Couldn't search the web",
        com_ui_web_page_reading: 'Reading a web page',
        com_ui_web_page_read: 'Read a web page',
        com_ui_web_page_read_named: `Read ${values?.[0]}`,
        com_ui_web_page_read_failed: "Couldn't read the page",
        com_ui_web_search_sources: `${values?.count} sources`,
        com_ui_web_pages_read: `Read ${values?.count} web pages`,
        com_ui_web_pages_reading: `Reading ${values?.count} web pages`,
        com_ui_web_images_downloading: 'Downloading images',
        com_ui_web_images_downloaded: 'Downloaded images',
      };
      return translations[key] ?? key;
    },
  useProgress: (progress: number) => (progress >= 1 ? 1 : progress),
  useToolDetails: () => false,
  useExpandCollapse: (isExpanded: boolean) => ({
    style: { display: 'grid', gridTemplateRows: isExpanded ? '1fr' : '0fr' },
    ref: { current: null },
  }),
  useLazyCollapseBody: jest.requireActual('~/hooks/Messages/useLazyCollapseBody').default,
}));

const searchOutput = [
  '1. BdREN Annual Report 2025',
  'URL: https://www.bdren.net.bd/report',
  'Connectivity grew across 200 institutions.',
  '',
  '2. Research networks in South Asia',
  'URL: https://example.org/asia',
  'A survey of NRENs.',
].join('\n');

const renderCall = (props: Partial<React.ComponentProps<typeof WebToolCall>>) =>
  render(
    <RecoilRoot>
      <WebToolCall
        name="search_web"
        args='{"query":"bdren annual report","limit":5,"country":"BD"}'
        initialProgress={1}
        isSubmitting={false}
        {...props}
      />
    </RecoilRoot>,
  );

describe('WebToolCall', () => {
  it('shows a finished search as a label with its sources, never the snippets or settings', () => {
    const { container } = renderCall({ output: searchOutput });

    const toggle = screen.getByRole('button', { name: /Searched the web - 2 sources/ });
    fireEvent.click(toggle);

    expect(screen.getByRole('link', { name: /BdREN Annual Report 2025/ })).toHaveAttribute(
      'href',
      'https://www.bdren.net.bd/report',
    );
    expect(screen.getByRole('link', { name: /Research networks in South Asia/ })).toBeVisible();
    expect(container.textContent).not.toContain('Connectivity grew');
    expect(container.textContent).not.toContain('bdren annual report');
    expect(container.textContent).not.toContain('country');
  });

  it('labels a search with no results without a toggle', () => {
    renderCall({ output: 'No results found for "x".' });
    expect(screen.getByText('Searched the web')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows a page read as a link to the page, never its text', () => {
    const { container } = renderCall({
      name: 'read_web_page',
      args: '{"url":"https://bdren.net.bd/tariffs"}',
      output: '# Tariffs 2026\nURL: https://bdren.net.bd/tariffs\n\nThe full page text.',
    });

    expect(screen.getByRole('link', { name: /Read Tariffs 2026/ })).toHaveAttribute(
      'href',
      'https://bdren.net.bd/tariffs',
    );
    expect(container.textContent).not.toContain('The full page text');
  });

  it('labels the former tool ids the same way', () => {
    renderCall({ name: 'firecrawl_search', output: searchOutput });
    expect(screen.getByRole('button', { name: /Searched the web/ })).toBeInTheDocument();
  });

  it('says a step failed without showing the error', () => {
    const { container } = renderCall({
      output: 'Error processing tool search_web: Web request failed with status 402',
    });
    expect(screen.getByText("Couldn't search the web")).toBeInTheDocument();
    expect(container.textContent).not.toContain('402');
  });

  it('shows the model label while a read is running', () => {
    renderCall({
      name: 'read_web_page',
      args: '{"intent":"Reading the tariff page","url":"https://a.org"}',
      output: '',
      initialProgress: 0.5,
      isSubmitting: true,
    });
    expect(screen.getByText('Reading the tariff page')).toBeInTheDocument();
  });

  it('shows a read of several pages as a count with the pages listed, never their text', () => {
    const output = [
      '# Tariffs 2026\nURL: https://bdren.net.bd/tariffs\n\nTariff text.',
      "The page at https://example.org/x can't be read.",
    ].join('\n\n---\n\n');
    const { container } = renderCall({
      name: 'webpage_reader',
      args: '{"urls":["https://bdren.net.bd/tariffs","https://example.org/x"]}',
      output,
    });

    fireEvent.click(screen.getByRole('button', { name: /Read 2 web pages - 2 sources/ }));
    expect(screen.getByRole('link', { name: /Tariffs 2026/ })).toHaveAttribute(
      'href',
      'https://bdren.net.bd/tariffs',
    );
    expect(container.textContent).not.toContain('Tariff text');
  });

  it('counts the pages while a multi-page read is running', () => {
    renderCall({
      name: 'webpage_reader',
      args: '{"urls":["https://a.org","https://b.org","https://c.org"]}',
      output: '',
      initialProgress: 0.5,
      isSubmitting: true,
    });
    expect(screen.getAllByText('Reading 3 web pages')).toHaveLength(2);
  });

  it('shows a one-page webpage_reader call like a single read', () => {
    renderCall({
      name: 'webpage_reader',
      args: '{"urls":["https://bdren.net.bd/tariffs"]}',
      output: '# Tariffs 2026\nURL: https://bdren.net.bd/tariffs\n\nText',
    });
    expect(screen.getByRole('link', { name: /Read Tariffs 2026/ })).toBeInTheDocument();
  });

  const images = [
    {
      file_id: 'i1',
      filename: 'map.png',
      filepath: '/images/u/i1__map.png',
      width: 40,
      height: 30,
    },
  ] as unknown as TAttachment[];
  const imageArgs = '{"images":["https://site.test/map.png"]}';
  const imageOutput =
    'Images (saved in the chat; the user can open and download them):\n- https://site.test/map.png: saved as map.png (40×30, 1 KB); you can see it below.';

  it('labels an image-only call as downloading, then downloaded, with the images below', () => {
    const { rerender } = renderCall({
      name: 'webpage_reader',
      args: imageArgs,
      initialProgress: 0.1,
      isSubmitting: true,
    });
    expect(screen.getAllByText('Downloading images').length).toBeGreaterThan(0);

    rerender(
      <RecoilRoot>
        <WebToolCall
          name="webpage_reader"
          args={imageArgs}
          output={imageOutput}
          initialProgress={1}
          isSubmitting={false}
          attachments={images}
        />
      </RecoilRoot>,
    );
    expect(screen.getByText('Downloaded images')).toBeInTheDocument();
    expect(screen.getByTestId('attachments')).toHaveTextContent('map.png');
    expect(screen.queryByText(/you can see it below/)).not.toBeInTheDocument();
  });

  it('leaves the images to the end of the reply when it collects files there', () => {
    renderCall({
      name: 'webpage_reader',
      args: imageArgs,
      output: imageOutput,
      attachments: images,
      hideAttachments: true,
    });
    expect(screen.queryByTestId('attachments')).not.toBeInTheDocument();
  });

  it('shows images downloaded with a page under the page', () => {
    renderCall({
      name: 'webpage_reader',
      args: '{"urls":["https://site.test/a"],"images":["https://site.test/map.png"]}',
      output: `# Page A\nURL: https://site.test/a\n\ntext\n\n---\n\n${imageOutput}`,
      attachments: images,
    });
    expect(screen.getByText('Read Page A')).toBeInTheDocument();
    expect(screen.getByTestId('attachments')).toHaveTextContent('map.png');
  });
});
