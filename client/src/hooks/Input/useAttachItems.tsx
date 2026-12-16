import React, { useRef, useMemo, useState, useCallback } from 'react';
import { useRecoilState, useRecoilValue } from 'recoil';
import { SharePointIcon, useToastContext } from '@librechat/client';
import {
  FileSearch,
  Smartphone,
  ImageUpIcon,
  FileType2Icon,
  FileImageIcon,
  TerminalSquareIcon,
} from 'lucide-react';
import {
  Providers,
  Permissions,
  PermissionTypes,
  EToolResources,
  EModelEndpoint,
  mergeFileConfig,
  getExtensionAccept,
  getUploadMimeAccept,
  getEndpointFileConfig,
  getConfiguredMimeAccept,
  isExplicitMimeConfig,
  bedrockDocumentMimeTypes,
  defaultAgentCapabilities,
  bedrockDocumentExtensions,
  isDocumentSupportedProvider,
} from 'librechat-data-provider';
import type {
  TConversation,
  EndpointFileConfig,
  MimeUploadCapability,
} from 'librechat-data-provider';
import type { SharePointFile } from '~/data-provider/Files/sharepoint';
import type { PhoneUpload } from '~/hooks/Files/usePhoneUpload';
import type { ExtendedFile, FileSetter } from '~/common';
import {
  useHasAccess,
  useAgentToolPermissions,
  useAgentCapabilities,
  useGetAgentsConfig,
} from '~/hooks';
import { useSharePointFileHandlingNoChatContext } from '~/hooks/Files/useSharePointFileHandling';
import { getUploadToolAllowances, PER_FILE_UPLOAD_ROUTE } from '~/utils';
import { useGetStartupConfig, useGetFileConfig } from '~/data-provider';
import { useFileHandlingNoChatContext } from '~/hooks/Files';
import usePhoneUpload from '~/hooks/Files/usePhoneUpload';
import { ephemeralAgentByConvoId } from '~/store';
import useLocalize from '~/hooks/useLocalize';

type FileUploadType =
  | 'image'
  | 'document'
  | 'image_document'
  | 'image_document_extended'
  | 'image_document_video_audio'
  | 'image_document_video_audio_configured';

/** What each provider upload path can actually send, used to scope the picker filter to selectable files. */
const fileTypeCapabilities: Record<FileUploadType, MimeUploadCapability> = {
  image: { categories: ['image'] },
  document: { categories: ['document'] },
  image_document: { categories: ['image', 'document'] },
  image_document_extended: {
    categories: ['image', 'document'],
    documentMimeTypes: bedrockDocumentMimeTypes,
  },
  /** Google/Vertex/OpenRouter media path: documents are limited to PDF (see isProviderAttachType). */
  image_document_video_audio: {
    categories: ['image', 'document', 'audio', 'video'],
    documentMimeTypes: ['application/pdf'],
  },
  /** An explicit custom-endpoint allowlist decides which media the picker can offer. */
  image_document_video_audio_configured: {
    categories: ['image', 'document', 'audio', 'video'],
  },
};

export interface AttachEntry {
  id: string;
  label: string;
  icon: React.ReactNode;
  /** Sending the file to the model, which is what nearly every upload means.
   *  The rest go to a tool and are folded away behind a disclosure. */
  primary?: boolean;
  onSelect: () => void;
}

export interface UseAttachItems {
  entries: AttachEntry[];
  /** The picker lives outside the popover, so selecting a file cannot race it
   *  unmounting; the caller mounts it. */
  inputRef: React.RefObject<HTMLInputElement>;
  onFileChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  isSharePointDialogOpen: boolean;
  setIsSharePointDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onSharePointFilesSelected: (files: SharePointFile[]) => Promise<void>;
  isProcessing: boolean;
  downloadProgress: ReturnType<typeof useSharePointFileHandlingNoChatContext>['downloadProgress'];
  maxSelectionCount: number | undefined;
  /** "Upload from phone": the caller mounts its dialog beside the SharePoint one. */
  phoneUpload: PhoneUpload;
}

interface UseAttachItemsParams {
  index?: number;
  agentId?: string | null;
  endpoint?: string | null;
  endpointType?: EModelEndpoint | string;
  endpointFileConfig?: EndpointFileConfig;
  /** Unified mode keeps implicit upload first, alongside explicit tool destinations. */
  isUnifiedMode?: boolean;
  useResponsesApi?: boolean;
  conversationId: string;
  conversation: TConversation | null;
  files: Map<string, ExtendedFile>;
  setFiles: FileSetter;
  setFilesLoading: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * The attach half of the composer palette, extracted from the old
 * `AttachFileMenu` so the palette can render upload destinations as ordinary
 * searchable rows alongside tools, skills and MCP servers.
 *
 * Returns the entries plus the hidden file input and SharePoint dialog state
 * the caller must mount: the picker has to live in the DOM outside the
 * popover so selecting a file does not race the popover unmounting.
 */
export default function useAttachItems({
  index = 0,
  agentId,
  endpoint,
  endpointType,
  endpointFileConfig,
  isUnifiedMode = false,
  useResponsesApi,
  conversationId,
  conversation,
  files,
  setFiles,
  setFilesLoading,
}: UseAttachItemsParams): UseAttachItems {
  const localize = useLocalize();
  const inputRef = useRef<HTMLInputElement>(null);
  /* The local picker reads this at event time, where a ref is the only thing
     fast enough: the change event can arrive before React has committed. The
     SharePoint dialog reads it during render, which a ref cannot serve, so the
     same choice is mirrored into state for it. */
  const toolResourceRef = useRef<string | undefined>();
  const [sharePointResource, setSharePointResource] = useState<string | undefined>();
  const [isSharePointDialogOpen, setIsSharePointDialogOpen] = useState(false);
  const [, setEphemeralAgent] = useRecoilState(ephemeralAgentByConvoId(conversationId));

  const { showToast } = useToastContext();
  const { handleFileChange, handleFiles } = useFileHandlingNoChatContext(undefined, {
    index,
    files,
    setFiles,
    setFilesLoading,
    conversation,
  });
  const { handleSharePointFiles, isProcessing, downloadProgress } =
    useSharePointFileHandlingNoChatContext(
      { toolResource: sharePointResource },
      { index, files, setFiles, setFilesLoading, conversation },
    );

  const ephemeralAgent = useRecoilValue(ephemeralAgentByConvoId(conversationId));
  const { agentsConfig } = useGetAgentsConfig();
  const { data: startupConfig } = useGetStartupConfig();
  const sharePointEnabled = startupConfig?.sharePointFilePickerEnabled;
  /** With preparation on, the menu is two plain choices and Synapse works out the rest. */
  const autoPreparationEnabled = startupConfig?.autoFilePreparationEnabled === true;
  const { data: fileConfig = null } = useGetFileConfig({
    select: (data) => mergeFileConfig(data),
  });
  /**
   * The picker offers the file types the upload check accepts. Uploads are validated against the
   * conversation's endpoint (`useFileHandling`), not the agent's provider: an Office Assistant zip
   * goes to the sandbox and never reaches the provider, so the provider's list would grey it out
   * in the file chooser although the upload is allowed. Limits still come from the provider.
   */
  const pickerFileConfig = useMemo(
    () =>
      fileConfig == null
        ? endpointFileConfig
        : getEndpointFileConfig({
            fileConfig,
            endpoint: conversation?.endpoint ?? 'default',
            endpointType: conversation?.endpointType,
          }),
    [fileConfig, endpointFileConfig, conversation?.endpoint, conversation?.endpointType],
  );
  const pickerExtensions = pickerFileConfig?.supportedExtensions;
  const pickerMimeTypes = pickerFileConfig?.supportedMimeTypes;

  const phoneUpload = usePhoneUpload({
    conversationId,
    endpoint,
    endpointType,
    onFiles: (phoneFiles) => {
      setFilesLoading(true);
      void handleFiles(phoneFiles, autoPreparationEnabled ? PER_FILE_UPLOAD_ROUTE : undefined);
      showToast({ message: localize('com_ui_phone_upload_added'), status: 'success' });
    },
    onFileError: (file) =>
      showToast({
        message: localize('com_ui_phone_upload_fetch_error', { 0: file.filename }),
        status: 'error',
      }),
  });
  const openPhoneDialog = phoneUpload.openDialog;

  /** TODO: Ephemeral Agent Capabilities
   * Allow defining agent capabilities on a per-endpoint basis
   * Use definition for agents endpoint for ephemeral agents
   * */
  /* Destructured rather than held whole: the hook returns a fresh object every
     render, and depending on it rebuilt every destination, every icon and every
     closure below on each keystroke. */
  const { contextEnabled, fileSearchEnabled, codeEnabled } = useAgentCapabilities(
    agentsConfig?.capabilities ?? defaultAgentCapabilities,
  );
  const canUseFileSearch = useHasAccess({
    permissionType: PermissionTypes.FILE_SEARCH,
    permission: Permissions.USE,
  });
  const { tools, provider } = useAgentToolPermissions(agentId, ephemeralAgent);
  /* The same allowances the drag-and-drop router resolves, so a file reaches
     the same destinations whether it is dropped on the composer or picked
     through this menu. Passing no ephemeral agent here used to leave both tool
     destinations permanently hidden in an ordinary chat. */
  const { fileSearchAllowedByAgent, codeAllowedByAgent } = getUploadToolAllowances(agentId, tools);

  const handleUploadClick = useCallback(
    (fileType?: FileUploadType) => {
      if (!inputRef.current) {
        return;
      }
      inputRef.current.value = '';
      const extensionAccept = getExtensionAccept(pickerExtensions, {
        imagesOnly: fileType === 'image',
      });
      const configuredAccept =
        extensionAccept ??
        (fileType !== undefined
          ? getConfiguredMimeAccept(pickerMimeTypes, fileTypeCapabilities[fileType])
          : undefined);
      if (configuredAccept != null) {
        inputRef.current.accept = configuredAccept;
      } else if (fileType === 'image') {
        inputRef.current.accept = 'image/*,.heif,.heic';
      } else if (fileType === 'document') {
        inputRef.current.accept = '.pdf,application/pdf';
      } else if (fileType === 'image_document') {
        inputRef.current.accept = 'image/*,.heif,.heic,.pdf,application/pdf';
      } else if (fileType === 'image_document_extended') {
        inputRef.current.accept = `image/*,.heif,.heic,${bedrockDocumentExtensions}`;
      } else if (fileType === 'image_document_video_audio') {
        inputRef.current.accept = 'image/*,.heif,.heic,.pdf,application/pdf,video/*,audio/*';
      } else if (toolResourceRef.current === EToolResources.context) {
        inputRef.current.accept = '';
      } else {
        inputRef.current.accept = getUploadMimeAccept(pickerMimeTypes);
      }
      inputRef.current.click();
      inputRef.current.accept = '';
    },
    [pickerMimeTypes, pickerExtensions],
  );

  const entries = useMemo<AttachEntry[]>(() => {
    const setToolResource = (value: string | undefined) => {
      toolResourceRef.current = value;
      setSharePointResource(value);
    };

    const build = (onAction: (fileType?: FileUploadType) => void, prefix: string) => {
      const items: AttachEntry[] = [];
      if (autoPreparationEnabled) {
        items.push({
          id: `${prefix}:image`,
          label: localize('com_ui_upload_image_input'),
          primary: true,
          icon: <ImageUpIcon className="icon-md" aria-hidden="true" />,
          onSelect: () => {
            setToolResource(undefined);
            onAction('image');
          },
        });
        items.push({
          id: `${prefix}:file`,
          label: localize('com_ui_upload_file'),
          primary: true,
          icon: <FileType2Icon className="icon-md" aria-hidden="true" />,
          onSelect: () => {
            setToolResource(PER_FILE_UPLOAD_ROUTE);
            onAction();
          },
        });
        return items;
      }
      /* Keep implicit attachment as the default; tool destinations below are
         deliberate opt-ins, not a reason to embed every upload. */
      if (isUnifiedMode) {
        items.push({
          id: `${prefix}:unified`,
          label:
            prefix === 'local'
              ? localize('com_files_upload_local_machine')
              : localize('com_files_upload_sharepoint'),
          primary: true,
          icon:
            prefix === 'local' ? (
              <FileImageIcon className="icon-md" aria-hidden="true" />
            ) : (
              <SharePointIcon className="icon-md" aria-hidden="true" />
            ),
          onSelect: () => {
            setToolResource(undefined);
            if (prefix === 'local') {
              onAction();
            } else {
              setIsSharePointDialogOpen(true);
            }
          },
        });
      } else {
        let currentProvider = provider || endpoint;

        // This will be removed in a future PR to formally normalize Providers comparisons to be case insensitive
        if (currentProvider?.toLowerCase() === Providers.OPENROUTER) {
          currentProvider = Providers.OPENROUTER;
        }

        const isAzureWithResponsesApi =
          (currentProvider === EModelEndpoint.azureOpenAI ||
            endpointType === EModelEndpoint.azureOpenAI) &&
          useResponsesApi === true;

        if (
          isDocumentSupportedProvider(endpointType) ||
          isDocumentSupportedProvider(currentProvider) ||
          isAzureWithResponsesApi
        ) {
          items.push({
            id: `${prefix}:provider`,
            label: localize('com_ui_upload_provider'),
            primary: true,
            icon: <FileImageIcon className="icon-md" aria-hidden="true" />,
            onSelect: () => {
              setToolResource(undefined);
              let fileType: Exclude<FileUploadType, 'image' | 'document'> = 'image_document';
              if (
                currentProvider === Providers.GOOGLE ||
                currentProvider === Providers.OPENROUTER
              ) {
                fileType = 'image_document_video_audio';
              } else if (
                currentProvider === Providers.BEDROCK ||
                endpointType === EModelEndpoint.bedrock
              ) {
                fileType = 'image_document_extended';
              } else if (
                endpointType === EModelEndpoint.custom &&
                isExplicitMimeConfig(endpointFileConfig?.supportedMimeTypes)
              ) {
                fileType = 'image_document_video_audio_configured';
              }
              onAction(fileType);
            },
          });
        } else {
          items.push({
            id: `${prefix}:image`,
            label: localize('com_ui_upload_image_input'),
            primary: true,
            icon: <ImageUpIcon className="icon-md" aria-hidden="true" />,
            onSelect: () => {
              setToolResource(undefined);
              onAction('image');
            },
          });
        }

        if (contextEnabled) {
          items.push({
            id: `${prefix}:context`,
            label: localize('com_ui_upload_ocr_text'),
            icon: <FileType2Icon className="icon-md" aria-hidden="true" />,
            onSelect: () => {
              setToolResource(EToolResources.context);
              onAction();
            },
          });
        }
      }

      if (fileSearchEnabled && canUseFileSearch && fileSearchAllowedByAgent) {
        items.push({
          id: `${prefix}:file_search`,
          label: localize('com_ui_upload_file_search'),
          icon: <FileSearch className="icon-md" aria-hidden="true" />,
          onSelect: () => {
            setToolResource(EToolResources.file_search);
            onAction();
          },
        });
      }

      /* Unified code uploads defer provisioning to the environment selected for the turn. */
      if (!isUnifiedMode && codeEnabled && codeAllowedByAgent) {
        items.push({
          id: `${prefix}:execute_code`,
          label: localize('com_ui_upload_code_environment'),
          icon: <TerminalSquareIcon className="icon-md" aria-hidden="true" />,
          onSelect: () => {
            setToolResource(EToolResources.execute_code);
            setEphemeralAgent((prev) => ({ ...prev, [EToolResources.execute_code]: true }));
            onAction();
          },
        });
      }

      return items;
    };

    const local = build(handleUploadClick, 'local');
    const phone: AttachEntry = {
      id: 'local:phone',
      label: localize('com_ui_upload_from_phone'),
      primary: autoPreparationEnabled,
      icon: <Smartphone className="icon-md" aria-hidden="true" />,
      onSelect: openPhoneDialog,
    };
    if (!sharePointEnabled) {
      local.push(phone);
      return local;
    }
    /* SharePoint mirrors every local destination; the tool resource is set by
       the row itself, then the picker dialog takes over from the input. */
    for (const item of build(() => setIsSharePointDialogOpen(true), 'sharepoint')) {
      local.push({
        ...item,
        /* Legacy mode folds SharePoint behind the local destination; unified
           mode keeps both source rows visible in the palette. */
        primary: isUnifiedMode ? item.primary : false,
        label:
          isUnifiedMode && item.primary === true
            ? item.label
            : `${item.label} (${localize('com_files_upload_sharepoint')})`,
        icon: <SharePointIcon className="icon-md" aria-hidden="true" />,
      });
    }
    local.push(phone);
    return local;
  }, [
    localize,
    endpoint,
    provider,
    endpointType,
    /* Read inside `onSelect` (line 294): a config change that alters the
       explicit MIME allowlist has to rebuild these rows, or the click still
       requests the previous upload type. */
    endpointFileConfig?.supportedMimeTypes,
    codeEnabled,
    contextEnabled,
    fileSearchEnabled,
    canUseFileSearch,
    useResponsesApi,
    isUnifiedMode,
    handleUploadClick,
    setEphemeralAgent,
    sharePointEnabled,
    codeAllowedByAgent,
    fileSearchAllowedByAgent,
    autoPreparationEnabled,
    openPhoneDialog,
  ]);

  const onFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      handleFileChange(e, toolResourceRef.current);
      toolResourceRef.current = undefined;
    },
    [handleFileChange],
  );

  const onSharePointFilesSelected = useCallback(
    async (sharePointFiles: unknown[]) => {
      try {
        await handleSharePointFiles(sharePointFiles as Parameters<typeof handleSharePointFiles>[0]);
        setIsSharePointDialogOpen(false);
      } catch (error) {
        console.error('SharePoint file processing error:', error);
      }
    },
    [handleSharePointFiles],
  );

  return {
    entries,
    inputRef,
    onFileChange,
    isSharePointDialogOpen,
    setIsSharePointDialogOpen,
    onSharePointFilesSelected,
    isProcessing,
    downloadProgress,
    maxSelectionCount: endpointFileConfig?.fileLimit,
    phoneUpload,
  };
}
