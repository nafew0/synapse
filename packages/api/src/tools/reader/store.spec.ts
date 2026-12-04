import { createMemoryStore } from './store';

describe('createMemoryStore', () => {
  it('returns values until they expire', async () => {
    let now = 1000;
    const store = createMemoryStore(() => now);
    await store.set('page', 'text', 60);
    expect(await store.get('page')).toBe('text');
    now += 60_000;
    expect(await store.get('page')).toBeNull();
  });

  it('counts within a window that starts at the first increment', async () => {
    let now = 0;
    const store = createMemoryStore(() => now);
    expect(await store.incr('rate', 60)).toBe(1);
    now += 30_000;
    expect(await store.incr('rate', 60)).toBe(2);
    now += 30_000;
    expect(await store.incr('rate', 60)).toBe(1);
  });

  it('evicts the oldest entry past 1000 entries', async () => {
    const store = createMemoryStore(() => 0);
    for (let i = 0; i <= 1000; i++) {
      await store.set(`k${i}`, String(i), 60);
    }
    expect(await store.get('k0')).toBeNull();
    expect(await store.get('k1000')).toBe('1000');
  });
});
