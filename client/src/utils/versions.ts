import type { FileVersionInfo, FileVersionChange } from 'librechat-data-provider';

export interface OutsideChanges {
  listed: FileVersionChange[];
  /** Found by the check but left out of the list, because the list is capped. */
  more: number;
}

/** What a version changed that no comment asked for. */
export function getOutsideChanges({ changes, check }: FileVersionInfo): OutsideChanges {
  return {
    listed: changes?.filter(({ outside }) => outside) ?? [],
    more: check?.status === 'done' ? (check.moreOutside ?? 0) : 0,
  };
}

export function countOutsideChanges(version: FileVersionInfo): number {
  const { listed, more } = getOutsideChanges(version);
  return listed.length + more;
}

/** The whole file was compared, and nothing outside the comments changed. */
export function isCleanVersion(version: FileVersionInfo): boolean {
  const { check } = version;
  return check?.status === 'done' && !check.truncated && countOutsideChanges(version) === 0;
}

/** What the file was before the reply that produced `current`; `versions` is newest first. */
export function findPreviousVersion<T extends FileVersionInfo>(
  current: FileVersionInfo,
  versions: T[],
): T | undefined {
  return versions.find(
    ({ version, messageId }) => version < current.version && messageId !== current.messageId,
  );
}
