import { randomUUID } from 'crypto';
import { logger } from '@librechat/data-schemas';
import type { IFileVersion, IMongoFile } from '@librechat/data-schemas';
import type { FileVersionInfo } from 'librechat-data-provider';
import type { KeepVersionDeps } from './types';
import type { ServerRequest } from '~/types';
import { areFileMarksOn } from '../marks/handler';
import {
  toVersionFile,
  getStoredName,
  getStoredBytes,
  readStoredBytes,
  getCurrentVersion,
} from './store';

/** Earlier versions kept per file; the oldest is deleted when one more is added. */
export const MAX_FILE_VERSIONS: number = 10;

/** Numbers tried when another writer has already filed a version under the same one. */
const MAX_NUMBER_ATTEMPTS = 5;

export interface KeepVersionParams {
  req: ServerRequest;
  /** The record as it is before the overwrite. */
  file: IMongoFile;
  /** The bytes about to replace the stored ones. */
  buffer: Buffer;
  /** The reply that produced `buffer`. */
  messageId?: string;
}

export interface KeptVersion {
  /** What to store as `currentVersion` with the incoming bytes. */
  current: FileVersionInfo;
  /** The version just filed; `null` when nothing was filed. */
  kept: IFileVersion | null;
  /**
   * The bytes from before the run that delivers the new ones, which on a run's later saves are not
   * the ones being replaced; `null` when there were none or they could not be read.
   */
  previous: Buffer | null;
}

async function removeDropped(
  { req, file }: Pick<KeepVersionParams, 'req' | 'file'>,
  dropped: IFileVersion[],
  { getStrategyFunctions }: KeepVersionDeps,
): Promise<void> {
  await Promise.all(
    dropped.map(async (version) => {
      try {
        const { deleteFile } = getStrategyFunctions(version.source);
        await deleteFile?.(req, toVersionFile(file, version));
      } catch (error) {
        logger.warn(
          `[fileVersions] Could not delete the bytes of version ${version.version} of ${file.file_id}`,
          error,
        );
      }
    }),
  );
}

/** Copies the current bytes to their own storage object and records them on the file. */
async function fileVersion(
  { req, file }: Pick<KeepVersionParams, 'req' | 'file'>,
  bytes: Buffer,
  deps: KeepVersionDeps,
): Promise<IFileVersion> {
  const current = getCurrentVersion(file);
  const { source } = getStoredBytes(file);
  const { saveBuffer } = deps.getStrategyFunctions(source);
  if (!saveBuffer) {
    throw new Error(`Storage "${source}" cannot hold versions`);
  }

  const storageUserId = file.user.toString();
  const storageTenantId = file.tenantId ?? null;
  /** The random part keeps two writers from replacing each other's copy. */
  const prefix = `${file.file_id}__v${current.version}-${randomUUID().slice(0, 8)}`;
  const filepath = await saveBuffer({
    userId: storageUserId,
    buffer: bytes,
    fileName: getStoredName(prefix, file.filename),
    basePath: 'uploads',
    tenantId: storageTenantId,
  });
  const entry: IFileVersion = {
    ...current,
    ...deps.getStorageMetadata({ filepath, source }),
    source,
    filepath,
    storageUserId,
    storageTenantId,
    type: file.type,
    bytes: bytes.length,
  };

  for (let attempt = 0; attempt < MAX_NUMBER_ATTEMPTS; attempt++) {
    const version = { ...entry, version: current.version + attempt };
    const pushed = await deps.pushFileVersion(file.file_id, version, MAX_FILE_VERSIONS);
    if (pushed) {
      await removeDropped({ req, file }, pushed.dropped, deps);
      return version;
    }
  }
  await removeDropped({ req, file }, [entry], deps);
  throw new Error(`Could not record version ${current.version} of ${file.file_id}`);
}

/**
 * Files the record's stored bytes as a version, unless the incoming bytes are the same. Throws
 * when the stored bytes cannot be saved, for callers that must not overwrite them then.
 */
export async function archiveVersion(
  { req, file, buffer, messageId }: KeepVersionParams,
  deps: KeepVersionDeps,
): Promise<KeptVersion> {
  const createdAt = new Date();
  /** A claimed row whose first write never landed has no bytes yet. */
  if (!file.filepath) {
    return { current: { version: 1, messageId, createdAt }, kept: null, previous: null };
  }

  const previous = await readStoredBytes(req, getStoredBytes(file), deps.getStrategyFunctions);
  if (previous.equals(buffer)) {
    return { current: getCurrentVersion(file), kept: null, previous };
  }

  const kept = await fileVersion({ req, file }, previous, deps);
  return { current: { version: kept.version + 1, messageId, createdAt }, kept, previous };
}

/** Whether the stored bytes came from an earlier save of the reply that saves again now. */
const isSameRun = ({ currentVersion }: IMongoFile, messageId?: string): boolean =>
  messageId != null &&
  currentVersion?.messageId === messageId &&
  currentVersion.restoredFrom == null;

/**
 * A run's later save replaces its own version: nothing is filed, and what the new bytes are
 * compared with stays the version filed at the run's first save.
 */
async function continueVersion(
  { req, file, messageId }: KeepVersionParams,
  deps: KeepVersionDeps,
): Promise<KeptVersion> {
  const { version } = getCurrentVersion(file);
  const current = { version, messageId, createdAt: new Date() };
  try {
    const [record] = await deps.getFileVersions([file.file_id]);
    const earlier = record?.versions.find((entry) => entry.version === version - 1);
    const previous = earlier
      ? await readStoredBytes(req, earlier, deps.getStrategyFunctions)
      : null;
    return { current, kept: null, previous };
  } catch (error) {
    logger.warn(`[fileVersions] Could not read version ${version - 1} of ${file.file_id}`, error);
    return { current, kept: null, previous: null };
  }
}

/**
 * With file marks off no history is kept. A file that has one from when they were on still gets
 * a new number, so what was recorded about the replaced bytes does not stay on the new ones.
 */
function skipVersion({ file, messageId }: KeepVersionParams): Partial<KeptVersion> {
  if (!file.currentVersion) {
    return {};
  }
  const version = file.currentVersion.version + 1;
  return { current: { version, messageId, createdAt: new Date() } };
}

/**
 * `archiveVersion` for a delivery: a history that cannot be written must not cost the user the
 * new file, so a failure is logged and the overwrite goes ahead. All saves of one run make one
 * version. Empty when nothing is to be recorded because file marks are off.
 */
export async function keepVersion(
  params: KeepVersionParams,
  deps: KeepVersionDeps,
): Promise<Partial<KeptVersion>> {
  if (!areFileMarksOn(params.req)) {
    return skipVersion(params);
  }
  try {
    return isSameRun(params.file, params.messageId)
      ? await continueVersion(params, deps)
      : await archiveVersion(params, deps);
  } catch (error) {
    const { file, messageId } = params;
    logger.error(`[fileVersions] ${file.file_id} is overwritten without keeping a version`, error);
    const { version } = getCurrentVersion(file);
    return {
      current: { version: version + 1, messageId, createdAt: new Date() },
      kept: null,
      previous: null,
    };
  }
}
