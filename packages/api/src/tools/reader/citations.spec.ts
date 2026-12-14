import { truncateToolResultContent } from '@librechat/agents';
import { citationCode, snippetOf, READER_FIRST_TURN } from '../citations';
import { citePages } from './citations';
import { PAGE_SEPARATOR } from './batch';

const page = (title: string | null, url: string, body: string): string =>
  [title ? `# ${title}` : null, `URL: ${url}`, '', body].filter((line) => line !== null).join('\n');

describe('citePages', () => {
  it('gives each readable page a code under its URL and a source card, in order', () => {
    const text = [
      page('Services', 'https://www.bdren.net.bd/services', 'A research network for universities.'),
      "The page at https://down.example can't be read (timeout).",
      page(
        null,
        'https://eduroam.org/where',
        '## Where\n\nRoaming Wi-Fi for [campuses](https://x).',
      ),
    ].join(PAGE_SEPARATOR);

    const cited = citePages(text, READER_FIRST_TURN);

    expect(cited).not.toBeNull();
    const [list, ...blocks] = cited!.text.split(PAGE_SEPARATOR);
    expect(list).toBe(
      [
        'Pages read, each with the code to cite it by:',
        '1. Services',
        '   https://www.bdren.net.bd/services',
        '   Cite as: \\ue202turn100search0',
        '2. eduroam.org',
        '   https://eduroam.org/where',
        '   Cite as: \\ue202turn100search1',
      ].join('\n'),
    );
    expect(blocks[0]).toBe(
      page(
        'Services',
        'https://www.bdren.net.bd/services',
        'A research network for universities.',
      ).replace(
        'URL: https://www.bdren.net.bd/services',
        'URL: https://www.bdren.net.bd/services\nCite as: \\ue202turn100search0',
      ),
    );
    expect(blocks[1]).toBe("The page at https://down.example can't be read (timeout).");
    expect(blocks[2]).toContain('URL: https://eduroam.org/where\nCite as: \\ue202turn100search1');
    expect(cited!.sources).toEqual({
      turn: 100,
      organic: [
        {
          position: 1,
          link: 'https://www.bdren.net.bd/services',
          title: 'Services',
          snippet: 'A research network for universities.',
          attribution: 'bdren.net.bd',
        },
        {
          position: 2,
          link: 'https://eduroam.org/where',
          title: 'eduroam.org',
          snippet: 'Where Roaming Wi-Fi for campuses.',
          attribution: 'eduroam.org',
        },
      ],
      topStories: [],
      images: [],
      references: [],
    });
  });

  it('keeps every code when the agent cuts the middle of a long result', () => {
    const longBody = (name: string): string =>
      Array.from({ length: 300 }, (_, i) => `${name} paragraph ${i} with enough words.`).join('\n');
    const text = [
      page('First', 'https://one.example/a', longBody('one')),
      page('Second', 'https://two.example/b', longBody('two')),
      page('Third', 'https://three.example/c', longBody('three')),
    ].join(PAGE_SEPARATOR);

    const seen = truncateToolResultContent(citePages(text, 100)!.text, 10000);

    expect(seen).toContain('[truncated:');
    expect(seen).not.toContain('URL: https://two.example/b');
    for (const index of [0, 1, 2]) {
      expect(seen).toContain(`Cite as: ${citationCode(100, index)}`);
    }
  });

  it('cuts long titles in the list but not in the source card', () => {
    const title = 'A'.repeat(150);
    const cited = citePages(page(title, 'https://long.example', 'Body.'), 100)!;
    expect(cited.text.split('\n')[1]).toBe(`1. ${'A'.repeat(100)}…`);
    expect(cited.sources.organic?.[0].title).toBe(title);
  });

  it('does not count a URL line inside page text as a page', () => {
    const text = page('Links', 'https://a.example', 'See also:\nURL: https://b.example');
    expect(citePages(text, 101)!.sources.organic).toHaveLength(1);
  });

  it('returns null when no page was read', () => {
    expect(
      citePages('No page to read: pass the full http(s) URLs of the pages in urls.', 100),
    ).toBeNull();
  });

  it('writes the code as the literal escape the chat recognises', () => {
    expect(citationCode(102, 3)).toBe('\\ue202turn102search3');
  });
});

describe('snippetOf', () => {
  it('skips an infobox and starts at the first paragraph of prose, without reference marks', () => {
    const body = [
      'From Wikipedia, the free encyclopedia',
      'eduroam[![Image 1](https://x/logo.png)\nLogo\nFormation 2002\nRegion served Worldwide',
      '**eduroam** (a [portmanteau](https://w/Portmanteau) of _education_ and _roaming_) is an international [Wi-Fi](https://w/Wi-Fi "Wi-Fi")[internet access](https://w/Internet) service for research and education.[[1]](https://w#cite_note-1)',
    ].join('\n\n');
    expect(snippetOf(body)).toBe(
      'eduroam (a portmanteau of education and roaming) is an international Wi-Fi internet access service for research and education.',
    );
  });

  it('drops images and link targets and cuts long text at a word', () => {
    const body = `![logo](https://x/logo.png)\n\n**Bold** start ${'word '.repeat(80)}`;
    const snippet = snippetOf(body);
    expect(snippet.startsWith('Bold start word')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(221);
    expect(snippet).not.toContain('logo');
  });
});
