import { ContentTypes, ImageDetail } from 'librechat-data-provider';
import type { Agents, FileVersionInfo } from 'librechat-data-provider';
import type { ServerRequest } from '~/types';
import { getPictureMarks } from './intake';
import { buildGuide } from './guide';
import { pasteAreas } from './paste';

interface PictureMessage {
  isCreatedByUser?: boolean;
  image_urls?: Agents.MessageContentImageUrl[];
}

const DATA_URL = /^data:([^;,]+);base64,/;

const toDataUrl = (type: string, bytes: Buffer): string =>
  `data:${type};base64,${bytes.toString('base64')}`;

/**
 * The turn's user message with the marked picture and its guide copy before any attached pictures,
 * as the provider-neutral parts attached pictures have. Returns a copy: the message itself is
 * also saved and sent to the client, which must not carry the pictures.
 */
export async function addMarkedPicture<T extends PictureMessage>(
  req: ServerRequest,
  message: T,
): Promise<T> {
  const marks = getPictureMarks(req.fileMarks);
  if (!req.markedPicture || marks.length === 0 || message.isCreatedByUser !== true) {
    return message;
  }
  const { picture, guide } = await buildGuide(req.markedPicture.bytes, marks);
  const detail = req.body.imageDetail ?? ImageDetail.auto;
  const parts = [picture, guide].map(
    ({ type, bytes }): Agents.MessageContentImageUrl => ({
      type: ContentTypes.IMAGE_URL,
      image_url: { url: toDataUrl(type, bytes), detail },
    }),
  );
  return { ...message, image_urls: [...parts, ...(message.image_urls ?? [])] };
}

/** A chat request; its text names the edited picture. */
export type PictureRequest = ServerRequest & { body: { text?: string } };

/** What `saveBase64Image` needs to store an edit of a marked picture. */
export interface PictureEdit {
  url: string;
  /** Text to name the file after. */
  title: string;
  options: {
    /** The bytes are final: resizing them would change the parts the user did not mark. */
    keepSize: boolean;
    fields: { currentVersion: FileVersionInfo; metadata: { sourceFileId: string } };
  };
}

/**
 * Turns the first picture the model returned for a message with marked areas into the finished
 * edit. Null when the message marked no picture, or its edit was already made.
 */
export async function editMarkedPicture(
  req: PictureRequest,
  { url, messageId }: { url: string; messageId: string },
): Promise<PictureEdit | null> {
  const { markedPicture } = req;
  const marks = getPictureMarks(req.fileMarks);
  if (!markedPicture || marks.length === 0) {
    return null;
  }
  req.markedPicture = undefined;
  const type = DATA_URL.exec(url)?.[1] ?? 'image/png';
  const result = await pasteAreas({
    original: markedPicture.bytes,
    edited: Buffer.from(url.replace(DATA_URL, ''), 'base64'),
    type,
    marks,
  });
  const isChecked = result.check.status === 'done';
  return {
    url: result.whole ? url : toDataUrl(result.type, result.bytes),
    title: req.body.text?.trim() || marks.flatMap(({ note }) => note ?? []).join(' '),
    options: {
      keepSize: !result.whole,
      fields: {
        currentVersion: {
          version: 1,
          messageId,
          marks: result.marks,
          changes:
            result.whole && isChecked
              ? [{ what: 'picture', label: 'the rest of the picture', outside: true }]
              : [],
          check: result.check,
        },
        metadata: { sourceFileId: markedPicture.file.file_id },
      },
    },
  };
}
