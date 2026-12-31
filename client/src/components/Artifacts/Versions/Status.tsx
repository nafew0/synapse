import { Button, Spinner } from '@librechat/client';
import type { FileVersions, VersionsStatus } from '~/hooks/Artifacts/useFileVersions';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const MESSAGES: Record<Exclude<VersionsStatus, 'ready'>, TranslationKeys> = {
  opening: 'com_ui_file_version_opening',
  open_failed: 'com_ui_file_version_open_failed',
  restoring: 'com_ui_file_version_restoring',
  restore_failed: 'com_ui_file_version_no_preview',
};

/** Takes the preview's place while there is no page to show. */
export default function Status({ status, retry }: Pick<FileVersions, 'status' | 'retry'>) {
  const localize = useLocalize();

  if (status === 'ready') {
    return null;
  }

  const isWaiting = status === 'opening' || status === 'restoring';
  return (
    <div className="text-text-secondary flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center text-sm">
      {isWaiting && <Spinner className="size-5" />}
      <p role={isWaiting ? 'status' : 'alert'}>{localize(MESSAGES[status])}</p>
      {status === 'open_failed' && (
        <Button size="sm" variant="outline" onClick={retry}>
          {localize('com_ui_try_again')}
        </Button>
      )}
    </div>
  );
}
