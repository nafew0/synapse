import { useMemo, useState } from 'react';
import { useRecoilCallback } from 'recoil';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type {
  TFile,
  TAttachment,
  TFilePreview,
  TFileVersion,
  FileVersionInfo,
} from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import type { Artifact } from '~/common';
import {
  useFilePreview,
  useGetStartupConfig,
  useFileVersionsQuery,
  useFileVersionPreviewQuery,
  useRestoreFileVersionMutation,
} from '~/data-provider';
import {
  TOOL_ARTIFACT_TYPES,
  isPreviewOnlyArtifact,
  detectArtifactTypeFromFile,
} from '~/utils/artifacts';
import { findPreviousVersion } from '~/utils/versions';
import { getResponseStatus } from '~/utils/errors';
import store from '~/store';

export type VersionsStatus =
  | 'ready'
  /** An earlier version's page is being made. */
  | 'opening'
  | 'open_failed'
  /** A version was put back and its page is being made. */
  | 'restoring'
  /** A version was put back, but it has no page to show. */
  | 'restore_failed';

export interface FileVersions {
  /** The switch is on and the panel shows a delivered file. */
  isOn: boolean;
  /** Newest first, the current one included; empty until loaded. */
  versions: TFileVersion[];
  currentNumber?: number;
  /** The earlier version on show; null for the current one. */
  viewed: TFileVersion | null;
  /** The version on show, whichever it is. */
  shown?: FileVersionInfo;
  /** What to go back to in order to undo the edit that made the current version. */
  previous?: TFileVersion;
  status: VersionsStatus;
  /** The artifact to show; null unless `status` is `ready`. */
  page: Artifact | null;
  /** The last restore, while the version it made is the current one. */
  restored: { from: number } | null;
  restoreError: TranslationKeys | null;
  isRestoring: boolean;
  view: (version: number) => void;
  viewCurrent: () => void;
  retry: () => void;
  restore: (version: number) => void;
}

type Viewed = {
  fileId: string;
  version: number;
  /** The current version when it was opened; a newer one takes its place on screen. */
  current?: number;
};

type Failure = { fileId: string; current?: number; key: TranslationKeys };

const NO_VERSIONS: TFileVersion[] = [];

const RESTORE_ERRORS: Record<number, TranslationKeys> = {
  403: 'com_ui_file_version_restore_forbidden',
  404: 'com_ui_file_version_restore_missing',
  409: 'com_ui_file_version_restore_current',
};

/** What the replaced bytes left on an attachment, cleared so it is fetched again. */
const AWAITING_PREVIEW = {
  status: 'pending',
  text: undefined,
  textFormat: null,
  previewError: undefined,
  currentVersion: undefined,
} as const;

/** `text` is put in the page as HTML only when the server marked it as such. */
function getPageType({ title, type }: Artifact, { text, textFormat }: TFilePreview) {
  const detected = detectArtifactTypeFromFile({ filename: title, text, textFormat });
  if (detected != null) {
    return detected;
  }
  const isUnsafe = isPreviewOnlyArtifact(type) && textFormat !== 'html';
  return isUnsafe ? TOOL_ARTIFACT_TYPES.PLAIN_TEXT : type;
}

/**
 * Versions of the file open in the panel: which one is on show, and putting an earlier one back.
 * Everything is off, and `page` is the artifact itself, for anything but a delivered file.
 */
export default function useFileVersions(
  artifact: Artifact | null | undefined,
  isShared: boolean,
): FileVersions {
  const queryClient = useQueryClient();
  const { data: startupConfig } = useGetStartupConfig({ enabled: !isShared });
  const [viewedState, setViewedState] = useState<Viewed | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  const fileId = artifact?.download?.file_id ?? '';
  const isOn =
    startupConfig?.interface?.fileMarks === true &&
    !isShared &&
    fileId !== '' &&
    artifact?.type !== TOOL_ARTIFACT_TYPES.MERMAID;

  const { data: list } = useFileVersionsQuery(fileId, { enabled: isOn });
  const versions = isOn ? (list?.versions ?? NO_VERSIONS) : NO_VERSIONS;
  const current = isOn
    ? (artifact?.currentVersion ?? versions.find(({ version }) => version === list?.current))
    : undefined;

  const isViewing =
    isOn && viewedState?.fileId === fileId && viewedState.current === current?.version;
  const viewed =
    (isViewing && versions.find(({ version }) => version === viewedState?.version)) || null;

  const opened = useFileVersionPreviewQuery(fileId, viewed?.version, { enabled: viewed != null });

  /** Every card of the file goes back to waiting, which starts the polling for the new page. */
  const awaitPreview = useRecoilCallback(
    ({ set }) =>
      (file_id: string, messageId?: string) =>
        set(store.messageAttachmentsMap, (prev) => {
          const next = { ...prev };
          for (const [id, attachments] of Object.entries(prev)) {
            next[id] = attachments?.map((attachment) =>
              (attachment as Partial<TFile>).file_id === file_id
                ? ({ ...attachment, ...AWAITING_PREVIEW } as TAttachment)
                : attachment,
            );
          }
          const isListed = (attachment: TAttachment) =>
            (attachment as Partial<TFile>).file_id === file_id;
          if (messageId && !next[messageId]?.some(isListed)) {
            const added = { file_id, messageId, ...AWAITING_PREVIEW } as Partial<TFile>;
            next[messageId] = [...(next[messageId] ?? []), added as TAttachment];
          }
          return next;
        }),
    [],
  );

  const restoreMutation = useRestoreFileVersionMutation({
    onSuccess: (_data, { file_id }) => {
      queryClient.setQueryData<TFilePreview>([QueryKeys.filePreview, file_id], {
        file_id,
        status: 'pending',
      });
      awaitPreview(file_id, artifact?.messageId);
      setViewedState(null);
    },
    onError: (error, { file_id }) => {
      const status = getResponseStatus(error) ?? 0;
      setFailure({
        fileId: file_id,
        current: current?.version,
        key: RESTORE_ERRORS[status] ?? 'com_ui_file_version_restore_error',
      });
      if (status === 404 || status === 409) {
        queryClient.invalidateQueries([QueryKeys.fileVersions, file_id]);
      }
    },
  });

  const { data: result, variables: request } = restoreMutation;
  const restoredNumber = isOn && result?.file_id === fileId ? result.version : null;
  const pageNumber = artifact?.currentVersion?.version ?? 0;
  const isAwaiting = restoredNumber != null && pageNumber < restoredNumber;
  const { data: preview, isError: hasPollFailed } = useFilePreview(fileId, { enabled: isAwaiting });

  const openedPage = useMemo(() => {
    if (!artifact || opened.data?.status !== 'ready' || opened.data.text == null) {
      return null;
    }
    return {
      ...artifact,
      type: getPageType(artifact, opened.data),
      content: opened.data.text,
    };
  }, [artifact, opened.data]);

  let status: VersionsStatus = 'ready';
  if (viewed != null) {
    const isOpening = opened.isLoading || opened.isFetching;
    const missing = isOpening ? 'opening' : 'open_failed';
    status = openedPage != null ? 'ready' : missing;
  } else if (isAwaiting) {
    const hasNoPage =
      hasPollFailed ||
      preview?.status === 'failed' ||
      (preview?.status === 'ready' && preview.text == null);
    status = hasNoPage ? 'restore_failed' : 'restoring';
  }

  let page: Artifact | null = null;
  if (status === 'ready') {
    page = viewed != null ? openedPage : (artifact ?? null);
  }

  const viewCurrent = () => {
    setFailure(null);
    setViewedState(null);
  };

  const view = (version: number) => {
    if (version === list?.current) {
      viewCurrent();
      return;
    }
    setFailure(null);
    setViewedState({ fileId, version, current: current?.version });
  };

  const restore = (version: number) => {
    setFailure(null);
    restoreMutation.mutate({ file_id: fileId, version });
  };

  /** The list is ahead while a newer edit's page is being made; undoing would then drop that edit. */
  const isLatest = current != null && current.version === list?.current;
  const isSameState = failure?.fileId === fileId && failure.current === current?.version;

  return {
    isOn,
    versions,
    currentNumber: list?.current,
    viewed,
    shown: viewed ?? current,
    previous: isLatest ? findPreviousVersion(current, versions) : undefined,
    status,
    page,
    restored:
      restoredNumber != null && restoredNumber === pageNumber && request
        ? { from: request.version }
        : null,
    restoreError: isSameState ? failure.key : null,
    isRestoring: restoreMutation.isLoading,
    view,
    viewCurrent,
    retry: () => void opened.refetch(),
    restore,
  };
}
