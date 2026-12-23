import { Undo2 } from 'lucide-react';
import { Button } from '@librechat/client';
import type { FileVersions } from '~/hooks/Artifacts/useFileVersions';
import { useArtifactsContext } from '~/Providers/ArtifactsContext';
import { useLocalize } from '~/hooks';

/** Puts back the file as it was before the current version's edit; absent when there is none. */
export default function Undo({
  previous,
  isRestoring,
  restore,
}: Pick<FileVersions, 'previous' | 'isRestoring' | 'restore'>) {
  const localize = useLocalize();
  const { isSubmitting } = useArtifactsContext();

  if (!previous) {
    return null;
  }

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={isSubmitting || isRestoring}
      onClick={() => restore(previous.version)}
      title={localize('com_ui_mark_undo_info', { 0: previous.version })}
    >
      <Undo2 size={14} aria-hidden="true" />
      {localize('com_ui_mark_undo')}
    </Button>
  );
}
