import { logger } from '@librechat/data-schemas';
import { FileContext } from 'librechat-data-provider';
import type { ConversationMethods, FileMethods } from '@librechat/data-schemas';

export interface FindSourceFileParams {
  userId: string;
  filename: string;
  conversationId: string;
  /** Files attached to the message being answered. */
  requestFileIds: string[];
}

export interface FindSourceFileDeps {
  getFiles: FileMethods['getFiles'];
  getConvoFiles: ConversationMethods['getConvoFiles'];
}

/**
 * The user's own upload a generated file with the same name was made from. An upload sent with a
 * conversation's first message is stored without its conversation id, so the conversation's and
 * this request's file lists are searched too. Never rejects: the link is informational.
 */
export async function findSourceFileId(
  { userId, filename, conversationId, requestFileIds }: FindSourceFileParams,
  { getFiles, getConvoFiles }: FindSourceFileDeps,
): Promise<string | undefined> {
  try {
    const convoFileIds = await getConvoFiles(conversationId);
    const uploads = await getFiles(
      {
        user: userId,
        filename,
        context: FileContext.message_attachment,
        $or: [{ conversationId }, { file_id: { $in: [...convoFileIds, ...requestFileIds] } }],
      },
      { createdAt: -1 },
      { file_id: 1 },
    );
    return uploads?.[0]?.file_id;
  } catch (error) {
    logger.warn(`[fileVersions] Could not look up the upload "${filename}" was made from`, error);
    return undefined;
  }
}
