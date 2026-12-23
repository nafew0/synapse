import { Document, Types } from 'mongoose';
import type {
  CodeEnvRef,
  CodeEnvRefMap,
  FileVersionInfo,
  FilePreparationMetadata,
} from 'librechat-data-provider';

/** An earlier version of a delivered file, with what is needed to read its bytes back. */
export interface IFileVersion extends FileVersionInfo {
  filepath: string;
  bytes: number;
  type?: string;
  source: string;
  storageKey?: string;
  storageRegion?: string;
  /** The user and tenant in the stored object's key, which a later member move does not change. */
  storageUserId: string;
  storageTenantId: string | null;
}

export interface IMongoFile extends Omit<Document, 'model'> {
  user: Types.ObjectId;
  conversationId?: string;
  messageId?: string;
  file_id: string;
  temp_file_id?: string;
  bytes: number;
  text?: string;
  /**
   * Format of the `text` field — `'html'` when the backend produced
   * a sanitized full-document HTML preview (e.g. office types via
   * `bufferToOfficeHtml`), `'text'` for plain-text extracts (e.g.
   * RAG mammoth/pdf-parse output), `undefined` for legacy records
   * that pre-date the field. Clients MUST treat `undefined` as
   * `'text'` and refuse to inject the value into HTML contexts —
   * otherwise plain document text containing `<script>` tags would
   * become executable markup. See Codex P1 review on PR #12934.
   */
  textFormat?: 'html' | 'text';
  /**
   * Lifecycle of the inline preview rendered from `text`. Tracks the
   * deferred-preview code-execution flow (PR #12951 follow-up): the
   * immediate persist step saves the file blob and emits the attachment
   * record with `status: 'pending'`; a background render runs HTML
   * extraction and updates the record to `'ready'` (with `text` +
   * `textFormat`) or `'failed'` (with `previewError`). Decouples the
   * agent's final response from CPU-heavy office-format rendering.
   *
   * Absent for legacy records and for files that never expect a preview
   * (RAG uploads, images, plain-text artifacts). Clients MUST treat
   * `undefined` as `'ready'` so prior-version records render normally.
   */
  status?: 'pending' | 'ready' | 'failed';
  /**
   * Short machine-readable reason when `status === 'failed'` —
   * `'timeout'`, `'parser-error'`, `'oversized'`, `'orphaned'`. UI hint
   * for tooltip text; not user-facing prose. Absent otherwise.
   */
  previewError?: string;
  /**
   * Generation marker for the deferred-preview lifecycle. The
   * immediate persist step stamps a fresh UUID on every emit; the
   * deferred render's update only commits when the marker still
   * matches. Guards against an older render overwriting a newer
   * record on cross-turn filename reuse. Absent for legacy records
   * and for files that never expect a preview.
   */
  previewRevision?: string;
  /** Format number of the stored HTML preview; see `PREVIEW_FORMAT` in `packages/api`. */
  previewFormat?: number;
  /** The version the stored bytes are. Absent on records from before versions: read as version 1. */
  currentVersion?: FileVersionInfo;
  /** Earlier versions, oldest first. Not selected by default; read with `getFileVersions`. */
  versions?: IFileVersion[];
  filename: string;
  filepath: string;
  storageKey?: string;
  storageRegion?: string;
  /** Set by a member move: the tenant the stored object's key was written under (`null`: none). */
  storageTenantId?: string | null;
  /** Set by a member move: the user in the stored object's key, when the record changed owner. */
  storageUserId?: string | null;
  transferredFrom?: Types.ObjectId | null;
  object: 'file';
  embedded?: boolean;
  type: string;
  context?: string;
  usage: number;
  source: string;
  model?: string;
  width?: number;
  height?: number;
  metadata?: {
    /**
     * Code-environment cache pointer for files re-uploadable to
     * codeapi (chat attachments, agent tool resources, code-output
     * files). Carries the resource kind + identity so codeapi can
     * derive the sessionKey explicitly.
     */
    codeEnvRef?: CodeEnvRef;
    codeEnvRefs?: CodeEnvRefMap;
    /** Result of automatic upload preparation; see `FilePreparationMetadata`. */
    preparation?: FilePreparationMetadata;
    /** Storage holding the uploaded original when `source` is `text`; see `getStorageSource`. */
    storageSource?: string;
    /** Dispatch time of the run that last wrote the bytes; an older run must not overwrite them. */
    sourceDispatchedAt?: number;
    /** The user's upload this generated file was first made from. */
    sourceFileId?: string;
    /** The sandbox copies no longer match the stored bytes, so the next run uploads them again. */
    codeEnvStale?: boolean;
  };
  expiresAt?: Date;
  expiredAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
  tenantId?: string;
}
