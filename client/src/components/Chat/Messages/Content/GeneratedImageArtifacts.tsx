import type { TFile, TAttachment } from 'librechat-data-provider';
import { ImageOutcome } from './ImageMarks';
import Image from './Image';

/**
 * Renders attachments for images a model returned inline on its chat
 * completion (e.g. OpenRouter's `message.images` extension for Gemini image
 * models) rather than through a tool call. `ContentParts`' normal attachment
 * routing keys everything by `toolCallId` (`mapAttachments`), so an attachment
 * with none — as these are, since no tool produced them — would otherwise never
 * find a content part to attach to and render under. Mirrors `MemoryArtifacts`:
 * an unconditional, tool-call-independent slot filtered by attachment shape.
 */
/** An image a model returned inline on its reply, as opposed to one a tool produced. */
export const isGeneratedImageAttachment = (attachment?: TAttachment | null): boolean =>
  attachment != null &&
  !attachment.toolCallId &&
  typeof attachment.type === 'string' &&
  attachment.type.startsWith('image/') &&
  typeof attachment.filepath === 'string';

export default function GeneratedImageArtifacts({ attachments }: { attachments?: TAttachment[] }) {
  if (!attachments || attachments.length === 0) {
    return null;
  }

  const images = attachments.filter(isGeneratedImageAttachment);

  if (images.length === 0) {
    return null;
  }

  return (
    <>
      {images.map((image) => {
        /** These fields only exist on the `TFile`-backed branch of
         *  the `TAttachment` union; runtime objects saved via `saveBase64Image`
         *  always carry them, so this narrows what the union type can't. */
        const file = image as TAttachment &
          Partial<Pick<TFile, 'file_id' | 'type' | 'width' | 'height' | 'currentVersion'>>;
        const { currentVersion } = file;
        return (
          <Image
            key={file.file_id ?? file.filepath}
            imagePath={file.filepath as string}
            altText={file.filename ?? 'Generated image'}
            width={file.width}
            height={file.height}
            fileId={file.file_id}
            type={file.type}
            currentVersion={currentVersion}
            caption={
              currentVersion?.marks?.length
                ? (openDialog) => <ImageOutcome version={currentVersion} onOpen={openDialog} />
                : undefined
            }
          />
        );
      })}
    </>
  );
}
