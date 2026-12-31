import type { TDefaultLLMDeliveryPathConfig } from '../file-config';
import type { CodeEnvRef, CodeEnvRefMap } from '../codeEnvRef';
import type { FileMark, MarkPlace } from '../marks';
import { EToolResources } from './tools';

export enum FileSources {
  local = 'local',
  firebase = 'firebase',
  azure = 'azure',
  azure_blob = 'azure_blob',
  openai = 'openai',
  s3 = 's3',
  cloudfront = 'cloudfront',
  vectordb = 'vectordb',
  execute_code = 'execute_code',
  mistral_ocr = 'mistral_ocr',
  azure_mistral_ocr = 'azure_mistral_ocr',
  vertexai_mistral_ocr = 'vertexai_mistral_ocr',
  text = 'text',
  document_parser = 'document_parser',
}

export const checkOpenAIStorage = (source: string) =>
  source === FileSources.openai || source === FileSources.azure;

export enum FileContext {
  avatar = 'avatar',
  unknown = 'unknown',
  agents = 'agents',
  /** Stored file context; no new uploads use it. */
  assistants = 'assistants',
  execute_code = 'execute_code',
  execute_code_snapshot = 'execute_code_snapshot',
  image_generation = 'image_generation',
  /** Stored file context; no new output uses it. */
  assistants_output = 'assistants_output',
  message_attachment = 'message_attachment',
  run_artifact = 'run_artifact',
  skill_file = 'skill_file',
  file_authoring = 'file_authoring',
  filename = 'filename',
  updatedAt = 'updatedAt',
  source = 'source',
  filterSource = 'filterSource',
  context = 'context',
  bytes = 'bytes',
}

/** Structural type for a compiled matcher: a native `RegExp` or a linear-time engine both satisfy it. Only `test` is ever called on `supportedMimeTypes`. */
export type RegexLike = { test(input: string): boolean };

export type EndpointFileConfig = {
  disabled?: boolean;
  fileLimit?: number;
  fileSizeLimit?: number;
  totalSizeLimit?: number;
  supportedMimeTypes?: RegexLike[];
  /**
   * Lowercase extensions without the dot (`py`, `docx`). When set, a file is accepted only if its
   * name ends in one of them, whatever MIME type the browser reports: many extensions share
   * `text/plain`, so a MIME list alone cannot tell `.txt` from `.conf`.
   */
  supportedExtensions?: string[];
  defaultLLMDeliveryPath?: TDefaultLLMDeliveryPathConfig;
  legacyFileUploadUX?: boolean;
  /** Delivers the text extracted at upload for a file routed to tools (`none`) on a turn that
   *  runs no tool able to read it. Off by default, which leaves such a file out of the prompt. */
  textFallbackWithoutTools?: boolean;
};

/**
 * Thresholds for the automatic "Upload file" preparation pipeline: how much extracted text may
 * be read in full versus delivered through retrieval, and when a PDF counts as scanned.
 */
export type AutoPreparationConfig = {
  /** Per-file ceiling for reading a document's text in full. */
  fullTextTokens: number;
  /**
   * Lower ceiling for a document that also has a copy in the code sandbox. Its text is charged to
   * the conversation on every turn while the same bytes already sit in the sandbox, so past this
   * size the model is given a preview and opens the file itself.
   */
  editableFullTextTokens: number;
  /** Total full-text budget shared by every document in one conversation. */
  conversationTextTokens: number;
  /** Text preview kept alongside a data file that was routed to the code sandbox. */
  previewTokens: number;
  /** Average characters per page below which a PDF is treated as a scan and sent to OCR. */
  ocrMinCharsPerPage: number;
};

/** Conversion and resource bounds for server-side PPTX EMF/WMF metafile previews. */
export type PptxMetafileConfig = {
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxRecords?: number;
  maxCanvasDimension?: number;
  maxSvgBytes?: number;
  maxTotalSvgBytes?: number;
  maxConvertMs?: number;
  maxStartupMs?: number;
  maxIdleWorkers?: number;
  idleWorkerMs?: number;
};

export type FileConfig = {
  /** Enable after all replicas and rollback targets support retained file destinations. */
  retainedFileCleanup?: boolean;
  deletionRetryLimit?: number;
  vectorOwnershipTrackingStart?: string;
  vectorDeletionConcurrency?: number;
  endpoints: {
    [key: string]: EndpointFileConfig;
  };
  skills?: {
    /** Maximum concurrent blob deletions during failed archive import cleanup. */
    importCleanupConcurrency?: number;
    /** Maximum concurrent blob deletions during whole-Skill cleanup. */
    deletionCleanupConcurrency?: number;
    fileSizeLimit?: number;
  };
  pptxMetafile?: PptxMetafileConfig;
  fileTokenLimit?: number;
  autoPreparation: AutoPreparationConfig;
  /** Maximum aggregate model-bound attachment bytes admitted into one agent turn. */
  fileContextSizeLimit?: number;
  /** Maximum aggregate extracted-text characters admitted into one agent turn. */
  fileContextCharLimit?: number;
  serverFileSizeLimit?: number;
  avatarSizeLimit?: number;
  clientImageResize?: {
    enabled?: boolean;
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
    /** Set when `enabled` came from the admin config, in which case it wins over the user's setting */
    enforced?: boolean;
  };
  ocr?: {
    supportedMimeTypes?: RegexLike[];
  };
  text?: {
    supportedMimeTypes?: RegexLike[];
    allowWindows1252Fallback?: boolean;
  };
  stt?: {
    supportedMimeTypes?: RegexLike[];
  };
  checkType?: (fileType: string, supportedTypes: RegexLike[]) => boolean;
  defaultLLMDeliveryPath?: TDefaultLLMDeliveryPathConfig;
  legacyFileUploadUX?: boolean;
  /** Delivers the text extracted at upload for a file routed to tools (`none`) on a turn that
   *  runs no tool able to read it. Off by default, which leaves such a file out of the prompt. */
  textFallbackWithoutTools?: boolean;
};

export type FileConfigInput = {
  /** Fail closed on embedded-file deletion until marker-aware readers are deployed. */
  retainedFileCleanup?: boolean;
  deletionRetryLimit?: number;
  vectorOwnershipTrackingStart?: string;
  vectorDeletionConcurrency?: number;
  endpoints?: {
    [key: string]: EndpointFileConfig;
  };
  skills?: {
    /** Maximum concurrent blob deletions during failed archive import cleanup. */
    importCleanupConcurrency?: number;
    /** Maximum concurrent blob deletions during whole-Skill cleanup. */
    deletionCleanupConcurrency?: number;
    fileSizeLimit?: number;
  };
  autoPreparation?: Partial<AutoPreparationConfig>;
  pptxMetafile?: PptxMetafileConfig;
  serverFileSizeLimit?: number;
  avatarSizeLimit?: number;
  fileContextSizeLimit?: number;
  fileContextCharLimit?: number;
  clientImageResize?: {
    enabled?: boolean;
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
  };
  ocr?: {
    supportedMimeTypes?: string[];
  };
  text?: {
    supportedMimeTypes?: string[];
    allowWindows1252Fallback?: boolean;
  };
  stt?: {
    supportedMimeTypes?: string[];
  };
  checkType?: (fileType: string, supportedTypes: RegexLike[]) => boolean;
  defaultLLMDeliveryPath?: TDefaultLLMDeliveryPathConfig;
  legacyFileUploadUX?: boolean;
  /** Delivers the text extracted at upload for a file routed to tools (`none`) on a turn that
   *  runs no tool able to read it. Off by default, which leaves such a file out of the prompt. */
  textFallbackWithoutTools?: boolean;
};

/** The immutable origin of a file explicitly published from an agent execution. */
export type RunFileProvenance = {
  runId: string;
  executionId: string;
  agentId: string;
  parentExecutionId?: string;
  parentAgentId?: string;
  recipientAgentIds?: string[];
  sourceFileId: string;
  publishedAt: string;
  inputFileIds: string[];
};

/** Provenance of an embedded MCP binary resource persisted for code execution. */
export type MCPFileTransferMetadata = {
  serverName: string;
  toolName: string;
  uri?: string;
  sha256: string;
  sandboxFilename?: string;
};

/** Shared wire bound, not a deployment setting. */
export const MAX_FILE_TEXT_PREVIEW_LENGTH = 240;
/** Identifies the bytes of one generated attachment when its file ID is reused. */
export type CodeOutputProvenance = {
  messageId: string;
  sha256: string;
};

/** Per-page verdict from the upload's local classifier. Page numbers are 1-based. */
export type FilePageScan = {
  pages: number;
  /** Pages whose text cannot be used as it is, so only OCR can read them. */
  ocrPages: number[];
  /** The part of `ocrPages` that has a text layer, but a damaged one. */
  garbledPages: number[];
};

/**
 * What automatic preparation did with an upload: how its text was obtained and how that text
 * reaches the model. Read by the attachment chip and by the conversation's full-text budget.
 */
export type FilePreparationMetadata = {
  /** How the prepared file reaches the model (`full_text`, `search`, `sandbox`, `vision`, `provider`). */
  delivery?: string;
  /** Chip label key, e.g. `read_in_full` or `searchable`. */
  label?: string;
  /** The stored `text` belongs in the conversation, even though the record is not text-sourced. */
  contextText?: boolean;
  /** Text recognition was used, which the chip surfaces so users can tell OCR output apart. */
  ocrApplied?: boolean;
  /** Tokens this file charges to the conversation's shared full-text budget. */
  contextTokens?: number;
  /** Pages the extractor saw, used to judge whether a PDF is a scan. */
  pageCount?: number;
  /** Which pages need OCR. Absent for anything but a PDF the parser could open. */
  scan?: FilePageScan;
};

/**
 * What differs in one place of a file: a cell's `value` or `formula`; a `look` (number format,
 * font, fill, border, alignment); a `merge` of cells; the `size` or hiding of rows or columns; a
 * whole `sheet`; a `setting` such as data validation or page setup; an `object` such as a chart.
 * In a Word document: the `text` (wording) or `look` (formatting) of a paragraph; a paragraph,
 * table or table row that was `added` or `removed`; an `object` such as a picture or a header.
 * In a picture: `picture`, when parts outside the marked areas differ too.
 */
export type FileVersionChangeKind =
  | 'value'
  | 'formula'
  | 'look'
  | 'merge'
  | 'size'
  | 'sheet'
  | 'setting'
  | 'object'
  | 'text'
  | 'added'
  | 'removed'
  | 'picture';

/** One part of a file that differs from what it was before the reply that produced the version. */
export type FileVersionChange = {
  what: FileVersionChangeKind;
  /** 1-based number of the mark this change falls inside; absent when it belongs to none. */
  mark?: number;
  /** Such as `Sheet1!B2:C4`, or in words where there are no cells to name: `a chart on Sheet1`. */
  label: string;
  /** The change falls outside every mark of the message that asked for it. */
  outside: boolean;
  /**
   * Where the change is in the new file; absent when it has no place there. In a Word document, the
   * whole paragraph: its text is both `quote` and `paragraph`.
   */
  locator?: MarkPlace;
};

/** A mark the user sent with the message that produced a version. */
export type FileVersionMark = MarkPlace &
  Pick<FileMark, 'label' | 'note'> & {
    /** Whether anything inside the mark changed; absent until the check has run. */
    result?: 'done' | 'unchanged';
  };

export type FileVersionCheckSkip =
  | 'too_large'
  | 'unsupported'
  | 'unreadable'
  | 'timeout'
  | 'no_previous'
  | 'failed';

/**
 * The comparison behind `changes`. Only `done` says anything about the file: with any other
 * status, an empty or absent `changes` does not mean that nothing else changed.
 */
export type FileVersionCheck =
  | {
      status: 'done';
      /** Part of the file was too large to compare. */
      truncated?: boolean;
      /** Changes left out of `changes` because the list is capped. */
      more?: number;
      /** How many of `more` fall outside the marks. */
      moreOutside?: number;
    }
  | { status: 'pending' }
  | { status: 'skipped'; reason: FileVersionCheckSkip };

/** What is known about one version of a delivered file, apart from its bytes. */
export type FileVersionInfo = {
  version: number;
  /** The reply that produced these bytes. */
  messageId?: string;
  createdAt?: string | Date;
  /** Set when this version was made by putting an earlier one back. */
  restoredFrom?: number;
  marks?: FileVersionMark[];
  changes?: FileVersionChange[];
  /** Present when the reply had marks on this file. */
  check?: FileVersionCheck;
};

export type TFileVersion = FileVersionInfo & { bytes: number };

/** `GET /api/files/:file_id/versions`: newest first, the current version included. */
export type TFileVersionsResponse = {
  file_id: string;
  current: number;
  versions: TFileVersion[];
};

export type TFile = {
  _id?: string;
  __v?: number;
  user: string;
  tenantId?: string;
  storageRegion?: string;
  storageKey?: string;
  /** Set by a member move: the tenant the stored object's key was written under (`null`: none). */
  storageTenantId?: string | null;
  /** Set by a member move: the user in the stored object's key, when the record changed owner. */
  storageUserId?: string | null;
  conversationId?: string;
  message?: string;
  file_id: string;
  temp_file_id?: string;
  bytes: number;
  embedded: boolean;
  /** Every vector namespace has been tracked since this record was inserted. */
  embeddingOwnersComplete?: boolean;
  /** Insert-time proof, trusted only after the deployment rollout cutoff. */
  embeddingOwnersTrackedAt?: string | Date;
  filename: string;
  originalName?: string;
  filepath: string;
  object: 'file';
  type: string;
  usage: number;
  context?: FileContext;
  source?: FileSources;
  filterSource?: FileSources;
  width?: number;
  height?: number;
  expiresAt?: string | Date;
  expiredAt?: string | Date | null;
  preview?: string;
  text?: string;
  /** Bounded display-only snippet, never editable source text. */
  textPreview?: string;
  /**
   * Format of the `text` field. `'html'` means the backend produced
   * a sanitized full-document HTML preview the client may inject as
   * `index.html` inside the office artifact iframe. `'text'` (or
   * `undefined` for legacy records) is plain text and MUST NOT be
   * injected as HTML — render through the markdown/escaping path.
   * See Codex P1 review on PR #12934.
   */
  textFormat?: 'html' | 'text' | null;
  /**
   * Lifecycle of the inline preview rendered from `text`. `'pending'`
   * while background HTML extraction is in flight (deferred-preview
   * code-execution flow), `'ready'` once `text`/`textFormat` are set,
   * `'failed'` if extraction errored or hit the 60s ceiling. `undefined`
   * for legacy records and for files that never expect a preview —
   * clients MUST treat that as `'ready'`.
   */
  status?: 'pending' | 'ready' | 'failed';
  /**
   * Short machine-readable failure reason when `status === 'failed'`.
   * Suitable for tooltip text but not user-facing prose.
   */
  previewError?: string;
  /** Format number of the stored HTML preview; absent on previews from before the number. */
  previewFormat?: number;
  /** The version the stored bytes are; earlier ones are listed by `/files/:file_id/versions`. */
  currentVersion?: FileVersionInfo;
  metadata?: {
    runFile?: RunFileProvenance;
    codeOutput?: CodeOutputProvenance;
    mcpFileTransfer?: MCPFileTransferMetadata;
    fileIdentifier?: string;
    /**
     * Structured form of `fileIdentifier`. Persisted alongside the
     * legacy string during the dual-write transition; readers should
     * resolve via `resolveCodeEnvRef`.
     */
    codeEnvRef?: CodeEnvRef;
    codeEnvRefs?: CodeEnvRefMap;
    preparation?: FilePreparationMetadata;
    storageSource?: string;
    /** Non-owning provenance. Never reused or deleted as a stored copy. */
    codeEnvSource?: CodeEnvRef;
    /** Dispatch-order stamp for the current source artifact generation. */
    sourceDispatchedAt?: number;
    /** Vector namespaces this file has been embedded into. */
    embeddedEntities?: string[];
    /** Search remains a destination even after its vectors are cleared. */
    searchDestination?: boolean;
    /** Code remains a destination after a confirmed copy deletion. */
    codeDestination?: boolean;
    /** The user named this destination, so absent ones were declined. */
    destinationChosen?: boolean;
    /** The type the delivery route was resolved against, when conversion changed it. */
    routingMimeType?: string;
    /** Copies already placed in attached workspaces; see `TFileWorkspaceImports`. */
    workspaceImports?: TFileWorkspaceImports;
    /** The user's upload this generated file was first made from. */
    sourceFileId?: string;
  };
  llmDeliveryPath?: 'provider' | 'text' | 'none';
  createdAt?: string | Date;
  updatedAt?: string | Date;
};

/** One copy of a file placed in an attached workspace. */
export interface TFileWorkspaceImport {
  sha256: string;
  /** Workspace-relative path the copy was written to. */
  path: string;
}

/**
 * Lets a later turn skip files an attached workspace already holds without another read.
 * `digest` describes the stored code-environment object the copies were made from, keyed by
 * that object so a re-upload is hashed again; `targets` is keyed by an opaque digest of the
 * conversation, machine, workspace and checkout the copy was written to.
 */
export interface TFileWorkspaceImports {
  digest?: { source: string; sha256: string; bytes: number };
  targets?: Record<string, TFileWorkspaceImport>;
}

export type TFileUpload = TFile & {
  temp_file_id: string;
  /** Safe translation key or notice returned when fallback text extraction fails or yields no readable text. */
  warning?: string;
};

/**
 * Shape returned by `GET /api/files/:file_id/preview`. The deferred-
 * preview code-execution flow polls this until status is terminal:
 *   - `pending`: HTML extraction is still running. No `text`.
 *   - `ready`: extraction succeeded; `text` + `textFormat` populated
 *     iff the file produced inline preview content (binary/oversized
 *     files reach `ready` with no text — render download-only).
 *   - `failed`: extraction errored or hit the 60s ceiling;
 *     `previewError` carries the short reason (`timeout`,
 *     `parser-error`, `orphaned`, etc.).
 *
 * Legacy records pre-dating the field are surfaced as `'ready'` server-
 * side so existing attachments keep rendering normally.
 */
export type TFilePreview = {
  file_id: string;
  status: 'pending' | 'ready' | 'failed';
  text?: string;
  textFormat?: 'html' | 'text' | null;
  previewError?: string;
  /** The version the stored bytes are, with its scope check; sent while file marks are on. */
  currentVersion?: FileVersionInfo;
};

export type TRestoreFileVersionRequest = {
  file_id: string;
  version: number;
};

/** The file's status after a restore; poll `/files/:file_id/preview` while it is `pending`. */
export type TRestoreFileVersionResponse = Pick<TFilePreview, 'file_id' | 'status'> & {
  /** Number the restored bytes now carry. */
  version: number;
  bytes: number;
};

export type AvatarUploadResponse = {
  url: string;
};

export type FileDownloadURLResponse = {
  url: string;
  filename: string;
  type: string;
  metadata: Partial<TFile>;
};

export type SpeechToTextResponse = {
  text: string;
};

export type VoiceResponse = string[];

export type UploadMutationOptions = {
  onSuccess?: (data: TFileUpload, variables: FormData, context?: unknown) => void;
  onMutate?: (variables: FormData) => void | Promise<unknown>;
  onError?: (error: unknown, variables: FormData, context?: unknown) => void;
};

export type UploadAvatarOptions = {
  onSuccess?: (data: AvatarUploadResponse, variables: FormData, context?: unknown) => void;
  onMutate?: (variables: FormData) => void | Promise<unknown>;
  onError?: (error: unknown, variables: FormData, context?: unknown) => void;
};

export type SpeechToTextOptions = {
  onSuccess?: (data: SpeechToTextResponse, variables: FormData, context?: unknown) => void;
  onMutate?: (variables: FormData) => void | Promise<unknown>;
  onError?: (error: unknown, variables: FormData, context?: unknown) => void;
};

export type TextToSpeechOptions = {
  onSuccess?: (data: ArrayBuffer, variables: FormData, context?: unknown) => void;
  onMutate?: (variables: FormData) => void | Promise<unknown>;
  onError?: (error: unknown, variables: FormData, context?: unknown) => void;
};

export type VoiceOptions = {
  onSuccess?: (data: VoiceResponse, variables: unknown, context?: unknown) => void;
  onMutate?: () => void | Promise<unknown>;
  onError?: (error: unknown, variables: unknown, context?: unknown) => void;
};

export type TFilesUsageBody = {
  file_ids: string[];
};

export type TFilesUsageResponse = {
  /** Count of queued uploads whose TTL hold was extended. */
  held: number;
};

export type FileCatalogView = 'all' | 'images' | 'documents';
export type FileCatalogFilter = { search: string; view: FileCatalogView };
export type FileListSortBy = 'updatedAt' | 'filename' | 'bytes';
export type FileListSortOrder = 'asc' | 'desc';
export type TrashSortBy = 'trashedAt';
export type FileListFilter = {
  search?: string;
  source?: string;
  context?: string;
  sortBy?: FileListSortBy;
  sortOrder?: FileListSortOrder;
};
export type FileListQueryParams = FileListFilter & {
  cursor?: string;
  limit?: number;
};
export type FileListFacets = {
  sources: Array<string | null>;
  contexts: Array<string | null>;
};
export type FilePageOptions = { limit?: number; before?: { time: number; id: string } };
export type FilePage<T> = { files: T[]; nextCursor: string | null };
export type FileListPage = FilePage<TFile> & {
  total?: number;
  facets?: FileListFacets;
};
export type TrashListQueryParams = {
  cursor?: string;
  limit?: number;
  search?: string;
  sortOrder?: FileListSortOrder;
  /** Opts into opaque base64url cursor emission on GET /api/files/trash. */
  paged?: boolean;
};
export type TrashPage = FilePage<TrashedFile> & {
  total?: number;
};

export type TrashedFile = Pick<
  TFile,
  'file_id' | 'filename' | 'originalName' | 'bytes' | 'type' | 'context'
> & {
  trashedAt: string;
  purgeAfter: string;
};

export type DeleteFilesResponse = {
  message: string;
  result?: Record<string, unknown>;
  deletedFileIds?: string[];
  failedFileIds?: string[];
};

export type BatchFile = {
  file_id: string;
  filepath: string;
  storageRegion?: string;
  storageKey?: string;
  embedded: boolean;
  source: FileSources;
  temp_file_id?: string;
};

export type DeleteFilesBody = {
  files: BatchFile[];
  agent_id?: string;
  tool_resource?: EToolResources;
};

export type DeleteMutationOptions = {
  onSuccess?: (data: DeleteFilesResponse, variables: DeleteFilesBody, context?: unknown) => void;
  onMutate?: (variables: DeleteFilesBody) => void | Promise<unknown>;
  onError?: (error: unknown, variables: DeleteFilesBody, context?: unknown) => void;
  /** Suppresses the result toasts. Background cleanup runs on a timer the user never asked for,
   * and a storage failure that keeps failing would otherwise announce itself on every retry. */
  silent?: boolean;
};

/** A file sent from a phone and waiting for the desktop to collect it. */
export type PhoneUploadFile = {
  fileId: string;
  filename: string;
  mimeType: string;
  bytes: number;
  uploadedAt: string;
};

/** The desktop's view of an open "upload from phone" session. */
export type PhoneUploadSession = {
  sessionId: string;
  expiresAt: string;
  maxFiles: number;
  /** The phone page has checked in within the last few seconds. */
  phoneConnected: boolean;
  files: PhoneUploadFile[];
};

export type PhoneUploadSessionBody = {
  endpoint?: string | null;
  endpointType?: string | null;
};

export type PhoneUploadSessionCreated = {
  sessionId: string;
  /** Secret for the phone link; shown only in the QR code. */
  token: string;
  expiresAt: string;
};

/** What the phone sees about the session its link opens. */
export type PhoneUploadStatus = {
  expiresAt: string;
  received: number;
  maxFiles: number;
};

export type FileTrashResult = { changed: string[]; failed: string[] };
