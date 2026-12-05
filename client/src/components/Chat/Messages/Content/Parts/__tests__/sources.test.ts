import {
  parsePageSource,
  parsePageSources,
  parseSearchSources,
  parseRequestedUrls,
  parseRequestedImages,
} from '../sources';

const searchOutput = [
  '1. BdREN Annual Report 2025',
  'URL: https://www.bdren.net.bd/report',
  'Date: 2025-06-01',
  'Connectivity grew across 200 institutions.',
  '',
  '2. Research networks in South Asia',
  'URL: https://example.org/asia',
  'A survey of NRENs.',
  '',
  '3. BdREN Annual Report 2025 (mirror)',
  'URL: https://www.bdren.net.bd/report',
].join('\n');

describe('parseSearchSources', () => {
  it('returns each result once, with its title and link', () => {
    expect(parseSearchSources(searchOutput)).toEqual([
      { link: 'https://www.bdren.net.bd/report', title: 'BdREN Annual Report 2025' },
      { link: 'https://example.org/asia', title: 'Research networks in South Asia' },
    ]);
  });

  it('returns nothing for an empty search or a budget message', () => {
    expect(parseSearchSources('No results found for "x".')).toEqual([]);
    expect(parseSearchSources('Budget reached: Web search has been used 3 of 3 times')).toEqual([]);
  });
});

describe('parsePageSource', () => {
  it('reads the title and final URL from the page header', () => {
    const output = '# Tariffs 2026\nURL: https://bdren.net.bd/tariffs\n\nBody text';
    expect(parsePageSource(output)).toEqual({
      link: 'https://bdren.net.bd/tariffs',
      title: 'Tariffs 2026',
    });
  });

  it('uses the URL of a page with no readable content', () => {
    expect(parsePageSource('No readable content at https://a.org/x.pdf (status 404).')).toEqual({
      link: 'https://a.org/x.pdf',
    });
  });

  it('falls back to the requested URL, and to nothing without one', () => {
    expect(parsePageSource('', '{"url":"https://a.org/y"}')).toEqual({ link: 'https://a.org/y' });
    expect(parsePageSource('')).toBeNull();
  });
});

describe('parsePageSources', () => {
  const output = [
    '# First\nURL: https://a.org/1\n\nBody\nURL: https://hidden.org in text',
    "The page at https://b.org/2 can't be read.",
    '# Third\nURL: https://c.org/3\n\nBody',
  ].join('\n\n---\n\n');

  it('returns each page block in order, ignoring URL lines inside page text', () => {
    expect(parsePageSources(output)).toEqual([
      { link: 'https://a.org/1', title: 'First' },
      { link: 'https://b.org/2' },
      { link: 'https://c.org/3', title: 'Third' },
    ]);
  });

  it('lists no pages when every page was refused', () => {
    const refused =
      'Budget reached: Reading web pages has been used 5 of 5 times for this request.\nNot read: https://a.org';
    expect(parsePageSources(refused, { urls: ['https://a.org', 'https://b.org'] })).toEqual([]);
  });

  it('falls back to the asked-for URLs while there is no output yet', () => {
    expect(parsePageSources('', { urls: ['https://a.org', 'https://b.org'] })).toEqual([
      { link: 'https://a.org' },
      { link: 'https://b.org' },
    ]);
  });
});

describe('parseRequestedUrls', () => {
  it('reads urls, or the single url of the former shape', () => {
    expect(parseRequestedUrls('{"urls":["https://a.org","https://b.org"]}')).toEqual([
      'https://a.org',
      'https://b.org',
    ]);
    expect(parseRequestedUrls({ url: 'https://a.org' })).toEqual(['https://a.org']);
    expect(parseRequestedUrls(undefined)).toEqual([]);
  });

  it('uses the first asked-for URL for a single read with no output', () => {
    expect(parsePageSource('', { urls: ['https://a.org/y'] })).toEqual({ link: 'https://a.org/y' });
  });
});

describe('image downloads in a page read', () => {
  it('reads the requested image addresses, ignoring anything that is not one', () => {
    expect(parseRequestedImages('{"images":["https://a.test/1.png","",3]}')).toEqual([
      'https://a.test/1.png',
    ]);
    expect(parseRequestedImages({ urls: ['https://a.test'] })).toEqual([]);
    expect(parseRequestedImages('not json')).toEqual([]);
  });

  it('does not count the image report as a page', () => {
    const output = [
      '# Page A\nURL: https://a.test/\n\ntext',
      'Images (saved in the chat; the user can open and download them):\n- https://a.test/1.png: saved as 1.png (40×30, 1 KB); you can see it below.',
    ].join('\n\n---\n\n');
    expect(parsePageSources(output)).toEqual([{ link: 'https://a.test/', title: 'Page A' }]);
  });
});
