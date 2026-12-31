import type { IFileVersion, IMongoFile } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import type { VersionFile } from './types';
import { isMissingStorageError } from '../storage';
import { toVersionFile } from './store';

type DeleteFile<TArgs extends unknown[]> = (
  req: ServerRequest,
  file: IMongoFile,
  ...rest: TArgs
) => Promise<unknown>;

/**
 * Deletes a file's earlier versions, which are separate objects in storage, before the file. A
 * version that cannot be deleted fails the whole deletion, which leaves the record to retry from.
 */
export function withVersionDeletion<TArgs extends unknown[]>({
  versions = [],
  getDeleteFile,
  deleteFile,
}: {
  versions?: IFileVersion[];
  getDeleteFile: (source: string) => (req: ServerRequest, file: VersionFile) => Promise<unknown>;
  deleteFile: DeleteFile<TArgs>;
}): DeleteFile<TArgs> {
  if (versions.length === 0) {
    return deleteFile;
  }
  return async (req, file, ...rest) => {
    await Promise.all(
      versions.map(async (version) => {
        try {
          await getDeleteFile(version.source)(req, toVersionFile(file, version));
        } catch (error) {
          if (!isMissingStorageError(error)) {
            throw error;
          }
        }
      }),
    );
    return deleteFile(req, file, ...rest);
  };
}
