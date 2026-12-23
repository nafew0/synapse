import getStream from 'get-stream';
import { Tools, ErrorTypes, FileMarkRejection } from 'librechat-data-provider';
import type { IMongoFile, FileMethods } from '@librechat/data-schemas';
import type { NextFunction, Response } from 'express';
import type { ServerRequest, StrategyFunctions } from '~/types';
import type { FileMarkResult } from './intake';
import { getReferencedMarks, rejectMarks } from './intake';
import { getStorageSource } from '../storage';

export interface FileMarkIntakeDeps {
  getFiles: FileMethods['getFiles'];
  getStrategyFunctions: (source: string) => StrategyFunctions;
}

/** Whether users may mark parts of a file here, which also turns on file versions. */
export const areFileMarksOn = (req: Pick<ServerRequest, 'config'>): boolean =>
  req.config?.interfaceConfig?.fileMarks === true;

/**
 * Checks `req.body.marks` before a chat turn starts and leaves the accepted marks on
 * `req.fileMarks`, the only place later code reads them from. Any mark that cannot be used fails
 * the request, so an edit never runs on something other than what the user marked.
 * Must run after `buildEndpointOption`, which resolves the agent.
 */
export function createFileMarkIntake({ getFiles, getStrategyFunctions }: FileMarkIntakeDeps) {
  const checkMarks = async (req: ServerRequest, raw: unknown): Promise<FileMarkResult> => {
    if (!areFileMarksOn(req)) {
      return rejectMarks(FileMarkRejection.DISABLED);
    }
    const agent = await req.body.endpointOption?.agent;
    if (!agent?.tools?.includes(Tools.execute_code)) {
      return rejectMarks(FileMarkRejection.UNSUPPORTED_AGENT);
    }
    return getReferencedMarks(raw, {
      userId: req.user?.id ?? '',
      conversationId: req.body.conversationId,
      findFile: async (file_id, user) => (await getFiles({ file_id, user }))?.[0],
      readBytes: async (file: IMongoFile) => {
        const { getDownloadStream } = getStrategyFunctions(getStorageSource(file));
        return getStream.buffer(await getDownloadStream(req, file.filepath));
      },
    });
  };

  return async function fileMarkIntake(
    req: ServerRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const raw = req.body.marks;
    if (raw == null || (Array.isArray(raw) && raw.length === 0)) {
      next();
      return;
    }
    const result = await checkMarks(req, raw);
    if (!result.ok) {
      const { reason, message } = result;
      res.status(400).json({ code: ErrorTypes.INVALID_FILE_MARK, reason, message });
      return;
    }
    req.fileMarks = result.marks;
    next();
  };
}
