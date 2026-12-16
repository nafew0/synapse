import { useCallback } from 'react';
import { megabyte } from 'librechat-data-provider';
import { useToastContext } from '@librechat/client';
import type { UploadStageName } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';

const UPLOAD_BASE_DELAY_MS = 5000;
const UPLOAD_DELAY_PER_MB_MS = 2000;
/** How long one server stage (reading, recognising, indexing) may run before the notice shows. */
export const PREPARATION_DELAY_MS = 30000;
const NOTICE_DURATION_MS = 10000;

export const getUploadDelay = (bytes: number): number =>
  UPLOAD_BASE_DELAY_MS + Math.floor(bytes / megabyte) * UPLOAD_DELAY_PER_MB_MS;

/**
 * Settles one upload's notice: calling it cancels a pending notice and dismisses a shown one.
 * `markStage` reports a server preparation stage, which restarts the wait, since a new stage
 * proves the upload is still moving; `ready` settles it.
 */
export type UploadWarning = (() => void) & {
  markStage: (stage: UploadStageName) => void;
};

/**
 * Gentle, informational notices for an upload that is taking longer than usual: one while the
 * bytes are still being sent, and one when a single server stage runs long. Informational, not
 * a warning: the upload is slow but working, and nothing needs the user's action.
 */
export const useDelayedUploadToast = () => {
  const localize = useLocalize();
  const { showToast } = useToastContext();

  return useCallback(
    (fileName: string, fileSize: number): UploadWarning => {
      let timer: number | undefined;
      let dismiss: (() => void) | undefined;
      let settled = false;

      const clear = () => {
        window.clearTimeout(timer);
        timer = undefined;
        dismiss?.();
        dismiss = undefined;
      };

      const schedule = (
        delay: number,
        messageKey: 'com_ui_upload_delay' | 'com_ui_file_slow_preparation',
      ) => {
        clear();
        timer = window.setTimeout(() => {
          timer = undefined;
          dismiss = showToast({
            message: localize(messageKey, { 0: fileName }),
            status: 'info',
            duration: NOTICE_DURATION_MS,
          });
        }, delay);
      };

      const settle = () => {
        settled = true;
        clear();
      };

      const markStage = (stage: UploadStageName) => {
        if (settled) {
          return;
        }
        if (stage === 'ready') {
          settle();
          return;
        }
        schedule(PREPARATION_DELAY_MS, 'com_ui_file_slow_preparation');
      };

      schedule(getUploadDelay(fileSize), 'com_ui_upload_delay');
      return Object.assign(settle, { markStage });
    },
    [localize, showToast],
  );
};
