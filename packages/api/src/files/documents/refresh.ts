import { logger } from '@librechat/data-schemas';
import type { FileMethods, IMongoFile } from '@librechat/data-schemas';
import type { GetVersionStorage } from '~/files/versions/types';
import type { ServerRequest } from '~/types';
import { hasOfficeHtmlPath, MAX_TEXT_EXTRACT_BYTES } from '~/files/code/extract';
import { getLeafName, getStoredBytes, readStoredBytes } from '~/files/versions/store';
import { areFileMarksOn } from '~/files/marks/handler';

/**
 * Format of the HTML previews rendered now, stored with each. Raise it when the page changes in a
 * way old files need too: their stored previews are then rendered again when next asked for.
 * 1: spreadsheet pages can be marked.
 * 2: spreadsheet pages offer a Comment button beside the selection.
 * 3: Word pages can be marked.
 */
export const PREVIEW_FORMAT: number = 3;

export interface RefreshPreviewDeps {
  getStrategyFunctions: GetVersionStorage;
  updateFile: FileMethods['updateFile'];
  /** Renders in the background; with `isRefresh`, a failed render leaves the stored page. */
  startPreview: (params: { buffer: Buffer; file: IMongoFile; isRefresh: true }) => void;
}

/** `failed` counts too: a restart during a refresh ends as `failed` with the old page stored. */
const isOutdated = ({ filename, type, bytes, status, textFormat, previewFormat }: IMongoFile) =>
  textFormat === 'html' &&
  status !== 'pending' &&
  (previewFormat ?? 0) < PREVIEW_FORMAT &&
  bytes <= MAX_TEXT_EXTRACT_BYTES &&
  hasOfficeHtmlPath(getLeafName(filename), type);

/**
 * Starts a new render of a stored preview from before `PREVIEW_FORMAT` and returns the record as
 * `pending`; any other record is returned as it is. The update that marks it pending only matches
 * once, so requests at the same time start one render. `previewRevision` stays: the file is the
 * same, and shared links to it are pinned to that value.
 */
export async function refreshPreview(
  { req, file }: { req: ServerRequest; file: IMongoFile },
  { getStrategyFunctions, updateFile, startPreview }: RefreshPreviewDeps,
): Promise<IMongoFile> {
  if (!areFileMarksOn(req) || !isOutdated(file)) {
    return file;
  }
  try {
    const buffer = await readStoredBytes(req, getStoredBytes(file), getStrategyFunctions);
    const claimed = await updateFile(
      { file_id: file.file_id, status: 'pending' },
      {
        textFormat: 'html',
        status: { $ne: 'pending' },
        previewRevision: file.previewRevision ?? null,
        $or: [{ previewFormat: null }, { previewFormat: { $lt: PREVIEW_FORMAT } }],
      },
    );
    if (claimed) {
      startPreview({ buffer, file: claimed, isRefresh: true });
    }
    return claimed ?? ({ ...file, status: 'pending' } as IMongoFile);
  } catch (error) {
    logger.warn(`[refreshPreview] ${file.file_id} keeps its old preview`, error);
    return file;
  }
}
