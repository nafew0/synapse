import path from 'path';
import { getStorageSource } from '~/files/storage';
import { flattenArtifactPath } from '~/utils/files';
import type { IFileVersion, IMongoFile } from '@librechat/data-schemas';
import type { FileVersionInfo } from 'librechat-data-provider';
import type { GetVersionStorage, StoredBytes, VersionFile } from './types';
import type { ServerRequest } from '~/types';

/** Longest single path component on the filesystems the local strategy writes to. */
const NAME_MAX = 255;

/** The version the record's stored bytes are; a record from before versions is version 1. */
export function getCurrentVersion(
  file: Pick<IMongoFile, 'currentVersion' | 'messageId' | 'updatedAt'>,
): FileVersionInfo {
  return (
    file.currentVersion ?? { version: 1, messageId: file.messageId, createdAt: file.updatedAt }
  );
}

/** Storage name for a file's bytes, capped to one path component. */
export function getStoredName(prefix: string, filename: string): string {
  const start = `${prefix}__`;
  return `${start}${flattenArtifactPath(filename, NAME_MAX - start.length)}`;
}

/** Where the record's current bytes are. */
export function getStoredBytes(file: IMongoFile): StoredBytes {
  return {
    filepath: file.filepath,
    storageKey: file.storageKey,
    source: getStorageSource(file),
  };
}

/** A version as a file record the storage strategies can delete. */
export function toVersionFile(
  file: Pick<IMongoFile, 'file_id' | 'user' | 'tenantId'>,
  version: IFileVersion,
): VersionFile {
  return {
    file_id: file.file_id,
    user: file.user,
    tenantId: file.tenantId,
    source: version.source,
    filepath: version.filepath,
    storageKey: version.storageKey,
    storageRegion: version.storageRegion,
    storageUserId: version.storageUserId,
    storageTenantId: version.storageTenantId ?? null,
  };
}

export async function readStoredBytes(
  req: ServerRequest,
  { filepath, storageKey, source }: StoredBytes,
  getStrategyFunctions: GetVersionStorage,
): Promise<Buffer> {
  const { getDownloadStream } = getStrategyFunctions(source);
  if (!getDownloadStream) {
    throw new Error(`Storage "${source}" cannot be read back`);
  }
  const stream = await getDownloadStream(req, storageKey || filepath);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export const getLeafName = (filename: string): string => path.basename(filename);
