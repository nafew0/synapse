import type { FileMethods, IMongoFile, CodeFileCommitData } from '@librechat/data-schemas';
import type { FindSourceFileDeps } from './source';
import type { VersionCheck } from '../marks/check';
import type { KeepVersionDeps } from './types';
import type { ServerRequest } from '~/types';
import { isSandboxWorkingFile } from '../code/working';
import { prepareVersionCheck } from '../marks/check';
import { areFileMarksOn } from '../marks/handler';
import { findSourceFileId } from './source';
import { keepVersion } from './keep';

export interface OutputVersionDeps extends KeepVersionDeps, FindSourceFileDeps {
  claimCodeFile: FileMethods['claimCodeFile'];
}

export interface OutputVersionInput {
  filename: string;
  conversationId: string;
  messageId: string;
  /** The id a new record gets. */
  file_id: string;
  buffer: Buffer;
  sourceDispatchedAt: number;
  /** Whether a newer writer of this file wins, as it does over a detached background run. */
  isDetached: boolean;
}

/** What a delivery that continues an existing file stores differently from a new one. */
export type OutputVersionFields = Pick<
  CodeFileCommitData,
  'messageId' | 'usage' | 'createdAt' | 'currentVersion'
> & { metadata: { codeEnvStale: false; sourceFileId?: string } };

export interface OutputVersion {
  file_id: string;
  /** A newer run already wrote this file, so these bytes must not replace it. */
  isSuperseded: boolean;
  /** Files the bytes about to be replaced; call it once the record is held, before writing. */
  keep: () => Promise<{ fields: OutputVersionFields; check: VersionCheck | null }>;
}

export type OpenOutputVersion = (input: OutputVersionInput) => Promise<OutputVersion | null>;

const getLastWrite = ({ metadata, updatedAt }: IMongoFile): number | null =>
  metadata?.sourceDispatchedAt ?? (updatedAt != null ? new Date(updatedAt).getTime() : null);

/**
 * With file marks on, a file the assistant delivers again under the same name stays one record
 * whose earlier bytes are kept as versions, so marks, restores and comparisons have one file to
 * refer to. Everything else is saved as a record of its own: `null` for working files (`qa/…`),
 * which are never shown to the user, and `undefined` here while marks are off.
 */
export function createOutputVersions(
  req: ServerRequest,
  deps: OutputVersionDeps,
): OpenOutputVersion | undefined {
  const user = req.user;
  if (!user || !areFileMarksOn(req)) {
    return undefined;
  }
  return async ({
    buffer,
    file_id,
    filename,
    messageId,
    isDetached,
    conversationId,
    sourceDispatchedAt,
  }) => {
    if (isSandboxWorkingFile(filename)) {
      return null;
    }
    const file = await deps.claimCodeFile({
      file_id,
      filename,
      conversationId,
      sourceDispatchedAt,
      user: user.id,
      tenantId: user.tenantId,
    });
    const isUpdate = file.file_id !== file_id;
    const lastWrite = getLastWrite(file);

    const start = async () => ({
      kept: { current: { version: 1, messageId, createdAt: new Date() }, previous: null },
      sourceFileId: await findSourceFileId(
        {
          filename,
          conversationId,
          userId: user.id,
          requestFileIds: (req.body?.files ?? []).flatMap(({ file_id: id }) => id ?? []),
        },
        deps,
      ),
    });
    const proceed = async () => ({
      kept: await keepVersion({ req, file, buffer, messageId }, deps),
      sourceFileId: file.metadata?.sourceFileId,
    });

    return {
      file_id: file.file_id,
      isSuperseded: isUpdate && isDetached && lastWrite != null && lastWrite > sourceDispatchedAt,
      keep: async () => {
        const { kept, sourceFileId } = await (isUpdate ? proceed() : start());
        const check = prepareVersionCheck({
          req,
          buffer,
          messageId,
          file_id: file.file_id,
          current: kept.current,
          previous: kept.previous,
        });
        return {
          check,
          fields: {
            /** The reply that first made the file keeps it, so later turns still find it there. */
            messageId: isUpdate ? (file.messageId ?? messageId) : messageId,
            usage: isUpdate ? (file.usage ?? 0) + 1 : 1,
            ...(isUpdate && file.createdAt ? { createdAt: file.createdAt } : {}),
            currentVersion: check?.pending ?? kept.current,
            metadata: { codeEnvStale: false, ...(sourceFileId ? { sourceFileId } : {}) },
          },
        };
      },
    };
  };
}
