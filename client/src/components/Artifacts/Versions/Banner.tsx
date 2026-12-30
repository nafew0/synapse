import { Button, Alert } from '@librechat/client';
import type { FileVersions } from '~/hooks/Artifacts/useFileVersions';
import { useArtifactsContext } from '~/Providers/ArtifactsContext';
import { useLocalize } from '~/hooks';

/** Above the preview: which earlier version is on show, and how the last restore went. */
export default function Banner({ versions }: { versions: FileVersions }) {
  const localize = useLocalize();
  const { isSubmitting } = useArtifactsContext();
  const { viewed, restored, restoreError, isRestoring, restore, viewCurrent } = versions;

  if (viewed == null && restored == null && restoreError == null) {
    return null;
  }

  return (
    <div className="flex flex-shrink-0 flex-col gap-2 border-b border-border-light bg-surface-primary-alt p-3 text-sm text-text-primary">
      {restoreError != null && <Alert variant="error">{localize(restoreError)}</Alert>}
      {viewed != null && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status">{localize('com_ui_file_version_viewing', { 0: viewed.version })}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={isSubmitting || isRestoring}
              onClick={() => restore(viewed.version)}
            >
              {localize('com_ui_file_version_restore')}
            </Button>
            <Button size="sm" variant="ghost" onClick={viewCurrent}>
              {localize('com_ui_file_version_back')}
            </Button>
          </div>
        </div>
      )}
      {viewed == null && restored != null && (
        <p role="status">{localize('com_ui_file_version_restored', { 0: restored.from })}</p>
      )}
    </div>
  );
}
