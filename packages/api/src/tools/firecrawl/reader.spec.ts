import type { WebReaderConfig } from './reader';
import { cacheTtlFor, getWebReaderConfig } from './reader';

describe('getWebReaderConfig', () => {
  it('is off when WEB_READER_URL is not set', () => {
    expect(getWebReaderConfig({})).toBeNull();
  });

  it('caches for 6 hours, and 1 hour for news and rate sites, by default', () => {
    const config = getWebReaderConfig({ WEB_READER_URL: 'http://127.0.0.1:3088/' });
    expect(config?.url).toBe('http://127.0.0.1:3088');
    expect(config?.cacheTtlSec).toBe(21600);
    expect(config?.shortCacheTtlSec).toBe(3600);
    expect(config?.shortCacheHosts).toEqual(
      expect.arrayContaining(['prothomalo.com', 'thedailystar.net', 'bb.org.bd']),
    );
  });

  it('reads the short-cache site list from the environment', () => {
    const config = getWebReaderConfig({
      WEB_READER_URL: 'http://reader',
      WEB_READER_SHORT_CACHE_HOSTS: ' Example.com, .news.test ,,',
      WEB_READER_SHORT_CACHE_TTL_SEC: '900',
    });
    expect(config?.shortCacheHosts).toEqual(['example.com', 'news.test']);
    expect(config?.shortCacheTtlSec).toBe(900);
  });
});

describe('cacheTtlFor', () => {
  const config = getWebReaderConfig({
    WEB_READER_URL: 'http://reader',
    WEB_READER_SHORT_CACHE_HOSTS: 'news.test',
  }) as WebReaderConfig;

  it('uses the short TTL for a listed site and its subdomains', () => {
    expect(cacheTtlFor(config, 'news.test')).toBe(3600);
    expect(cacheTtlFor(config, 'WWW.News.Test')).toBe(3600);
  });

  it('uses the long TTL for other sites, including look-alike names', () => {
    expect(cacheTtlFor(config, 'www.bdren.net.bd')).toBe(21600);
    expect(cacheTtlFor(config, 'fakenews.test')).toBe(21600);
  });
});
