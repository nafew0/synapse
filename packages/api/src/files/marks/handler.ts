import getStream from 'get-stream';
import { Tools, ErrorTypes, FileMarkRejection } from 'librechat-data-provider';
import type { IMongoFile, FileMethods, MessageMethods } from '@librechat/data-schemas';
import type { FileMark } from 'librechat-data-provider';
import type { NextFunction, Response } from 'express';
import type { ServerRequest, StrategyFunctions } from '~/types';
import type { FileMarkResult } from './intake';
import { getReferencedMarks, rejectMarks } from './intake';
import { getStorageSource } from '../storage';

export interface FileMarkIntakeDeps {
  getFiles: FileMethods['getFiles'];
  getMessages: MessageMethods['getMessages'];
  getStrategyFunctions: (source: string) => StrategyFunctions;
}

/** Whether users may mark parts of a file here, which also turns on file versions. */
export const areFileMarksOn = (req: Pick<ServerRequest, 'config'>): boolean =>
  req.config?.interfaceConfig?.fileMarks === true;

const isAreasOnly = (raw: unknown): boolean =>
  Array.isArray(raw) && raw.every((mark: Partial<FileMark> | null) => mark?.kind === 'area');

/**
 * Whether what answers this message can act on its marks. Areas of a picture need a model spec
 * with `imageMarks`; the parts of any other file need an agent that runs code. The spec is the
 * one the agent was built from, which `buildEndpointOption` matched against the endpoint.
 */
async function canUseMarks(req: ServerRequest, raw: unknown): Promise<boolean> {
  const { endpointOption } = req.body;
  if (isAreasOnly(raw)) {
    const spec = endpointOption?.spec;
    const modelSpec = spec
      ? req.config?.modelSpecs?.list?.find((candidate) => candidate?.name === spec)
      : undefined;
    return modelSpec?.imageMarks === true;
  }
  const agent = await endpointOption?.agent;
  return agent?.tools?.includes(Tools.execute_code) === true;
}

/**
 * Checks `req.body.marks` before a chat turn starts and leaves the accepted marks on
 * `req.fileMarks`, the only place later code reads them from, with a marked picture's bytes on
 * `req.markedPicture`. Any mark that cannot be used fails
 * the request, so an edit never runs on something other than what the user marked.
 * Must run after `buildEndpointOption`, which resolves the agent.
 */
export function createFileMarkIntake({
  getFiles,
  getMessages,
  getStrategyFunctions,
}: FileMarkIntakeDeps) {
  const checkMarks = async (req: ServerRequest, raw: unknown): Promise<FileMarkResult> => {
    if (!areFileMarksOn(req)) {
      return rejectMarks(FileMarkRejection.DISABLED);
    }
    if (!(await canUseMarks(req, raw))) {
      return rejectMarks(FileMarkRejection.UNSUPPORTED_AGENT);
    }
    const { conversationId } = req.body;
    return getReferencedMarks(raw, {
      userId: req.user?.id ?? '',
      conversationId: typeof conversationId === 'string' ? conversationId : null,
      findFile: async (file_id, user) => (await getFiles({ file_id, user }))?.[0],
      isInConversation: async (file_id, user, conversation) => {
        const messages = await getMessages(
          {
            user,
            conversationId: conversation,
            $or: [{ 'files.file_id': file_id }, { 'attachments.file_id': file_id }],
          },
          '_id',
          { limit: 1, sort: false },
        );
        return messages.length > 0;
      },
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
    req.markedPicture = result.picture;
    next();
  };
}
