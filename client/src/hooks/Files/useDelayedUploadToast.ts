import { useRef, useCallback } from 'react';
import { megabyte } from 'librechat-data-provider';
import { useToastContext } from '@librechat/client';
import type { UploadStageName } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

const UPLOAD_BASE_DELAY_MS = 5000;
const UPLOAD_DELAY_PER_MB_MS = 2000;
const PREPARATION_BASE_DELAY_MS = 20000;
const PREPARATION_DELAY_PER_MB_MS = 1000;
const NOTICE_DURATION_MS = 10000;

interface PendingUpload {
  name: string;
  size: number;
  timer?: ReturnType<typeof setTimeout>;
}

const sizeInMb = (bytes: number): number => Math.floor(bytes / megabyte);

export const getUploadDelay = (bytes: number): number =>
  UPLOAD_BASE_DELAY_MS + sizeInMb(bytes) * UPLOAD_DELAY_PER_MB_MS;

export const getPreparationDelay = (bytes: number): number =>
  PREPARATION_BASE_DELAY_MS + sizeInMb(bytes) * PREPARATION_DELAY_PER_MB_MS;

/**
 * Gentle, informational notices for an upload that is taking longer than usual: one while the
 * bytes are still being sent, and one when a single server stage (reading, recognising,
 * indexing) runs long. Each new stage restarts the wait, since it proves the upload is moving.
 */
export const useDelayedUploadToast = () => {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const pendingRef = useRef(new Map<string, PendingUpload>());

  const schedule = useCallback(
    (
      fileId: string,
      delay: number,
      messageKey: 'com_ui_upload_delay' | 'com_ui_file_slow_preparation',
    ) => {
      const pending = pendingRef.current.get(fileId);
      if (!pending) {
        return;
      }
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.timer = setTimeout(() => {
        pending.timer = undefined;
        showToast({
          message: localize(messageKey, { 0: pending.name }),
          status: 'info',
          duration: NOTICE_DURATION_MS,
        });
      }, delay);
    },
    [localize, showToast],
  );

  const startUploadTimer = useCallback(
    (fileId: string, fileName: string, fileSize: number) => {
      const previous = pendingRef.current.get(fileId);
      if (previous?.timer) {
        clearTimeout(previous.timer);
      }
      pendingRef.current.set(fileId, { name: fileName, size: fileSize });
      schedule(fileId, getUploadDelay(fileSize), 'com_ui_upload_delay');
    },
    [schedule],
  );

  const clearUploadTimer = useCallback((fileId: string) => {
    const pending = pendingRef.current.get(fileId);
    if (pending?.timer) {
      clearTimeout(pending.timer);
    }
    pendingRef.current.delete(fileId);
  }, []);

  const markUploadStage = useCallback(
    (fileId: string, stage: UploadStageName) => {
      if (stage === 'ready') {
        clearUploadTimer(fileId);
        return;
      }
      const pending = pendingRef.current.get(fileId);
      if (!pending) {
        return;
      }
      schedule(fileId, getPreparationDelay(pending.size), 'com_ui_file_slow_preparation');
    },
    [schedule, clearUploadTimer],
  );

  return { startUploadTimer, clearUploadTimer, markUploadStage };
};
