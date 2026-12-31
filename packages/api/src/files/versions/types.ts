import type { FileMethods, IFileVersion, IMongoFile } from '@librechat/data-schemas';
import type { TFilePreview } from 'librechat-data-provider';
import type { Readable } from 'stream';
import type { SaveBufferFn, SaveURLResult } from '~/storage/types';
import type { ServerRequest } from '~/types';

/** Where a file's or a version's bytes are. */
export type StoredBytes = { filepath: string; storageKey?: string; source: string };

/** A stored version in the shape the storage strategies' `deleteFile` expects of a file. */
export type VersionFile = Pick<
  IFileVersion,
  'filepath' | 'source' | 'storageKey' | 'storageRegion' | 'storageUserId' | 'storageTenantId'
> &
  Pick<IMongoFile, 'file_id' | 'user' | 'tenantId'>;

/** The storage strategy functions versions use; a strategy that lacks one leaves it empty. */
export interface VersionStorage {
  saveBuffer?: SaveBufferFn | null;
  getDownloadStream?: ((req: ServerRequest, filepath: string) => Promise<Readable>) | null;
  deleteFile?: ((req: ServerRequest, file: VersionFile) => Promise<void>) | null;
}

export type GetVersionStorage = (source: string) => VersionStorage;

export interface KeepVersionDeps {
  getStrategyFunctions: GetVersionStorage;
  /** `getStorageMetadata` of `~/storage`, injected because that module imports `~/files`. */
  getStorageMetadata: (
    stored: Pick<StoredBytes, 'filepath' | 'source'>,
  ) => Pick<SaveURLResult, 'storageKey' | 'storageRegion'>;
  pushFileVersion: FileMethods['pushFileVersion'];
  getFileVersions: FileMethods['getFileVersions'];
}

export interface RestoreVersionDeps extends KeepVersionDeps {
  updateFile: FileMethods['updateFile'];
  /** Starts the background preview render of a record just written as `pending`. */
  startPreview: (params: { buffer: Buffer; file: IMongoFile }) => void;
}

export interface RenderVersionDeps {
  getStrategyFunctions: GetVersionStorage;
  getFileVersions: FileMethods['getFileVersions'];
  /** The render the stored preview uses, with its size caps and timeouts. */
  renderPreview: (params: {
    buffer: Buffer;
    filename: string;
    mimeType: string;
  }) => Promise<Pick<TFilePreview, 'text' | 'textFormat' | 'previewError'>>;
}
