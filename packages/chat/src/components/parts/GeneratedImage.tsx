import { useLocalize } from '@librechat/client';
import type { TFile, TAttachment } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import Container from './Container';
import Image from './Image';

type GeneratedImageFile = TAttachment &
  Partial<Pick<TFile, 'file_id' | 'type' | 'width' | 'height' | 'currentVersion'>>;

/** An image a model returned inline on its reply, as opposed to one a tool produced. */
export const isGeneratedImageAttachment = (attachment?: TAttachment | null): boolean =>
  attachment != null &&
  !attachment.toolCallId &&
  typeof attachment.type === 'string' &&
  attachment.type.startsWith('image/') &&
  typeof attachment.filepath === 'string';

/**
 * Renders the images a model returned inline on its chat completion (e.g. OpenRouter's
 * `message.images` for Gemini image models) rather than through a tool call. Attachment routing
 * keys everything by `toolCallId`, so an attachment with none would otherwise never find a part to
 * render under. Mirrors `MemoryArtifacts`: a tool-call-independent slot filtered by shape.
 */
export function GeneratedImageArtifacts({
  attachments,
}: {
  attachments?: TAttachment[];
}): ReactNode {
  const images = attachments?.filter(isGeneratedImageAttachment) ?? [];
  if (images.length === 0) {
    return null;
  }
  return (
    <>
      {images.map((image) => {
        const file = image as GeneratedImageFile;
        return (
          <Image
            key={file.file_id ?? file.filepath}
            imagePath={file.filepath as string}
            altText={file.filename ?? 'Generated image'}
            width={file.width}
            height={file.height}
            fileId={file.file_id}
            type={file.type}
            currentVersion={file.currentVersion}
          />
        );
      })}
    </>
  );
}

/**
 * Stands in for an image model's reply until its image has been saved. The caption arrives with
 * the completion, but the picture only once it has been decoded, resized and stored, so showing
 * the caption first reads as a finished answer with the image missing.
 */
export function GeneratingImage(): ReactNode {
  const localize = useLocalize();
  return (
    <Container>
      <div role="status" aria-live="polite" className="text-text-secondary">
        {localize('com_ui_creating_image')}
      </div>
    </Container>
  );
}
