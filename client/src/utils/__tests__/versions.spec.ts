import { findPreviousVersion } from '../versions';

const version = (number: number, messageId?: string) => ({ version: number, messageId });

describe('findPreviousVersion', () => {
  it('takes the newest earlier version another reply made', () => {
    const versions = [version(4, 'c'), version(3, 'c'), version(2, 'b'), version(1, 'a')];
    expect(findPreviousVersion(versions[0], versions)?.version).toBe(2);
  });

  it('never takes a version newer than the current one', () => {
    const versions = [version(3, 'c'), version(2, 'b'), version(1, 'a')];
    expect(findPreviousVersion(versions[1], versions)?.version).toBe(1);
  });

  it('finds none when only one reply made the file', () => {
    const versions = [version(2, 'a'), version(1, 'a')];
    expect(findPreviousVersion(versions[0], versions)).toBeUndefined();
  });
});
