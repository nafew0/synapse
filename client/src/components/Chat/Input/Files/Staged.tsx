import { isSvgMimeType } from 'librechat-data-provider';
import { AttachmentImage } from '@librechat/chat/components';
import type { ReactNode } from 'react';
import type { ExtendedFile } from '~/common';
import { getCachedPreview } from '~/utils';
import Scan from './Scan';
import Tile from './Tile';

/**
 * Draws a staged composer attachment the Synapse way: images keep the package thumbnail with the
 * scan-and-blur upload overlay in place of the progress ring, and every other file is a square
 * page tile, so a row of mixed attachments reads as one set.
 */
export default function renderStagedFile(file: ExtendedFile, onDelete: () => void): ReactNode {
  const isImage = (file.type?.startsWith('image') ?? false) && !isSvgMimeType(file.type);
  if (!isImage) {
    return <Tile file={file} onDelete={onDelete} />;
  }
  return (
    <AttachmentImage
      alt={file.filename || undefined}
      url={getCachedPreview(file.file_id) ?? file.preview ?? file.filepath}
      onDelete={onDelete}
      progress={file.progress}
      source={file.source}
      progressOverlay={
        <Scan
          progress={file.progress}
          uploadProgress={file.uploadProgress}
          stage={file.preparationStage}
        />
      }
    />
  );
}
