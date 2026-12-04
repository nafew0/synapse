import { isAllowedByRobots } from './robots';

const allowed = (robots: string, url: string, agent = 'SynapseReader'): boolean =>
  isAllowedByRobots(robots, new URL(url), agent);

describe('isAllowedByRobots', () => {
  const robots = [
    'User-agent: *',
    'Disallow: /search',
    'Allow: /search/about',
    'Disallow: /*.json$',
    '',
    'User-agent: GPTBot',
    'Disallow: /',
  ].join('\n');

  it('allows everything when robots.txt is empty', () => {
    expect(allowed('', 'https://site.test/anything')).toBe(true);
  });

  it('applies the * group to an agent it does not name', () => {
    expect(allowed(robots, 'https://site.test/search?q=bdren')).toBe(false);
    expect(allowed(robots, 'https://site.test/news')).toBe(true);
  });

  it('lets the longest matching rule win', () => {
    expect(allowed(robots, 'https://site.test/search/about')).toBe(true);
  });

  it('supports * and $ patterns', () => {
    expect(allowed(robots, 'https://site.test/data/feed.json')).toBe(false);
    expect(allowed(robots, 'https://site.test/data/feed.json?x=1')).toBe(true);
  });

  it('uses the group named for the agent instead of *', () => {
    expect(allowed(robots, 'https://site.test/news', 'GPTBot')).toBe(false);
    const named = 'User-agent: SynapseReader\nAllow: /\n\nUser-agent: *\nDisallow: /';
    expect(allowed(named, 'https://site.test/news')).toBe(true);
  });

  it('treats an empty Disallow as allow-all', () => {
    expect(allowed('User-agent: *\nDisallow:', 'https://site.test/private')).toBe(true);
  });

  it('shares rules across consecutive user-agent lines', () => {
    const grouped = 'User-agent: Foo\nUser-agent: SynapseReader\nDisallow: /x';
    expect(allowed(grouped, 'https://site.test/x/1')).toBe(false);
  });

  it('ignores comments', () => {
    expect(allowed('User-agent: * # all\nDisallow: /a # no', 'https://site.test/a')).toBe(false);
  });
});
