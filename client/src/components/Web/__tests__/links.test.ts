import type { SearchResultData } from 'librechat-data-provider';
import { citeSourceLinks } from '../links';

const results = (turn: number, links: Array<[string, string?]>): SearchResultData => ({
  turn,
  organic: links.map(([link, attribution], i) => ({
    position: i + 1,
    link,
    title: `Title ${i}`,
    attribution,
  })),
  topStories: [],
  images: [],
  references: [],
});

const searchResults = {
  200: results(200, [
    ['https://www.jagonews24.com/en/sports/news/99617', 'jagonews24.com'],
    ['https://somoynews.com.bd/english/news/bangladesh/9af9548451a4', 'somoynews.com.bd'],
  ]),
  201: results(201, [
    ['https://en.wikipedia.org/wiki/Victory_Day_(Bangladesh)', 'en.wikipedia.org'],
  ]),
};

describe('citeSourceLinks', () => {
  it('turns a parenthesised link to a cited page into its code, as Haiku wrote them', () => {
    const content =
      'Victory Day is today. ([somoynews.com.bd](https://somoynews.com.bd/english/news/bangladesh/9af9548451a4)) ([jagonews24.com](https://www.jagonews24.com/en/sports/news/99617))';
    expect(citeSourceLinks(content, searchResults)).toBe(
      'Victory Day is today. turn200search1 turn200search0',
    );
  });

  it('matches URLs that differ only by www, trailing slash or fragment, and labels by title or number', () => {
    const content =
      '[Title 0](https://jagonews24.com/en/sports/news/99617/) [1](https://en.wikipedia.org/wiki/Victory_Day_(Bangladesh)#history)';
    expect(citeSourceLinks(content, searchResults)).toBe('turn200search0 turn201search0');
  });

  it('leaves links in running text, links to other pages, and text without sources alone', () => {
    const prose =
      'Read the [full match report](https://www.jagonews24.com/en/sports/news/99617) for details.';
    const other = 'See ([bbc.com](https://www.bbc.com/news/1)).';
    expect(citeSourceLinks(prose, searchResults)).toBe(prose);
    expect(citeSourceLinks(other, searchResults)).toBe(other);
    expect(citeSourceLinks(other, undefined)).toBe(other);
    expect(citeSourceLinks(other, {})).toBe(other);
  });

  it('drops a link whose code is already written beside it, so the chip shows once', () => {
    const literal =
      'Victory Day.[](https://somoynews.com.bd/english/news/bangladesh/9af9548451a4)\\ue202turn200search1 Next.';
    const unicode =
      'Victory Day.turn200search1 ([somoynews.com.bd](https://somoynews.com.bd/english/news/bangladesh/9af9548451a4))';
    expect(citeSourceLinks(literal, searchResults)).toBe('Victory Day.\\ue202turn200search1 Next.');
    expect(citeSourceLinks(unicode, searchResults)).toBe('Victory Day.turn200search1 ');
  });

  it('keeps the link when the code beside it is for another page or a longer index', () => {
    const other =
      'A.[](https://www.jagonews24.com/en/sports/news/99617)\\ue202turn200search1 B.[](https://www.jagonews24.com/en/sports/news/99617)\\ue202turn200search01';
    expect(citeSourceLinks(other, searchResults)).toBe(
      'A.turn200search0\\ue202turn200search1 B.turn200search0\\ue202turn200search01',
    );
  });

  it('keeps a lone parenthesis that belongs to the sentence', () => {
    const content =
      '(see [jagonews24.com](https://www.jagonews24.com/en/sports/news/99617) and others)';
    expect(citeSourceLinks(content, searchResults)).toBe('(see turn200search0 and others)');
  });
});
