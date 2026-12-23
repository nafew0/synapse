import mongoose, { Schema } from 'mongoose';
import { FileContext, FileSources } from 'librechat-data-provider';
import type { IMongoFile } from '~/types';
import { codeEnvRefMapSchema, codeEnvRefSchema } from './codeEnvRef';

const preparationSchema = new Schema(
  {
    delivery: { type: String },
    label: { type: String },
    contextText: { type: Boolean },
    ocrApplied: { type: Boolean },
    contextTokens: { type: Number },
    pageCount: { type: Number },
    scan: {
      type: {
        pages: { type: Number },
        ocrPages: { type: [Number] },
        garbledPages: { type: [Number] },
      },
      _id: false,
    },
  },
  { _id: false },
);

const versionInfo = {
  version: { type: Number, required: true },
  messageId: { type: String },
  createdAt: { type: Date },
  restoredFrom: { type: Number },
  marks: { type: [Schema.Types.Mixed], default: undefined },
  changes: { type: [Schema.Types.Mixed], default: undefined },
  check: { type: Schema.Types.Mixed, default: undefined },
};

const currentVersionSchema = new Schema(versionInfo, { _id: false });

const versionSchema = new Schema(
  {
    ...versionInfo,
    filepath: { type: String, required: true },
    bytes: { type: Number, required: true },
    type: { type: String },
    source: { type: String, required: true },
    storageKey: { type: String },
    storageRegion: { type: String },
    storageUserId: { type: String, required: true },
    storageTenantId: { type: String, default: null },
  },
  { _id: false },
);

const file: Schema<IMongoFile> = new Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
      required: true,
    },
    conversationId: {
      type: String,
      ref: 'Conversation',
      index: true,
    },
    messageId: {
      type: String,
      index: true,
    },
    file_id: {
      type: String,
      index: true,
      required: true,
    },
    temp_file_id: {
      type: String,
    },
    bytes: {
      type: Number,
      required: true,
    },
    filename: {
      type: String,
      required: true,
    },
    filepath: {
      type: String,
      required: true,
    },
    storageKey: {
      type: String,
    },
    storageRegion: {
      type: String,
    },
    /** The tenant in the object's storage key, kept when a member move re-scopes the record; `null` means no tenant segment. */
    storageTenantId: {
      type: String,
      default: undefined,
    },
    /** The user in the stored object's key, kept when a member move hands the record to someone else. */
    storageUserId: {
      type: String,
      default: undefined,
    },
    /** Set when a member left the institution and this file stayed: the person who owned it. */
    transferredFrom: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: undefined,
    },
    object: {
      type: String,
      required: true,
      default: 'file',
    },
    embedded: {
      type: Boolean,
    },
    type: {
      type: String,
      required: true,
    },
    text: {
      type: String,
    },
    textFormat: {
      /* 'html' when the backend produced a sanitized HTML preview
       * (office-type CDN/mammoth output), 'text' for plain-text
       * extracts (RAG / pdf-parse / mammoth.extractRawText). Clients
       * gate office-bucket routing on textFormat === 'html' to
       * prevent injecting RAG-extracted plain text into the iframe
       * as HTML. See Codex P1 review on PR #12934. */
      type: String,
      enum: ['html', 'text'],
    },
    status: {
      /* Deferred-preview code-execution flow: the immediate persist
       * step writes the record with 'pending'; the background render
       * (HTML extraction) updates to 'ready' or 'failed'. Absent on
       * legacy records and on file kinds that never expect a preview. */
      type: String,
      enum: ['pending', 'ready', 'failed'],
      index: true,
    },
    previewError: {
      type: String,
      /* Bounded to short machine-readable reasons (`'timeout'`,
       * `'parser-error'`, `'orphaned'`, `'unexpected'`). Cap prevents a
       * future codepath from accidentally persisting a stack trace or
       * full error message — would bloat documents and ship a wall of
       * text into the UI tooltip. */
      maxlength: 200,
    },
    previewRevision: {
      /* Generation marker for the deferred-preview lifecycle. Stamped
       * by the immediate persist step on every emit (each new emit
       * gets a fresh UUID); the deferred preview render's `updateFile`
       * only commits when the marker still matches what it was when
       * extraction started. Without this, two turns reusing the same
       * `(filename, conversationId)` share a `file_id`, and an older
       * render finishing after a newer one would silently overwrite
       * the newer record with stale `text`/`status`. (Codex P1 review
       * on PR #12957.) */
      type: String,
    },
    previewFormat: {
      type: Number,
    },
    currentVersion: {
      type: currentVersionSchema,
      default: undefined,
    },
    versions: {
      type: [versionSchema],
      default: undefined,
      select: false,
    },
    context: {
      type: String,
    },
    usage: {
      type: Number,
      required: true,
      default: 0,
    },
    source: {
      type: String,
      default: FileSources.local,
    },
    model: {
      type: String,
    },
    width: Number,
    height: Number,
    metadata: {
      codeEnvRef: {
        type: codeEnvRefSchema,
        default: undefined,
      },
      codeEnvRefs: {
        type: codeEnvRefMapSchema,
        default: undefined,
      },
      /** Dispatch-order stamp of the last writer (or claimant, on insert):
       *  the background harvest's stale-output guard compares writer
       *  dispatch order so an older task settling late cannot overwrite a
       *  newer task's same-named output. */
      sourceDispatchedAt: {
        type: Number,
        default: undefined,
      },
      /** Result of automatic upload preparation: how the text was obtained and how it is
       * delivered. Drives the attachment chip and the conversation's full-text budget. */
      preparation: {
        type: preparationSchema,
        default: undefined,
      },
      /** Storage strategy holding the uploaded original at `filepath`, for a record whose
       * `source` names how its text is delivered (`text`) rather than where its bytes live. */
      storageSource: {
        type: String,
        default: undefined,
      },
      sourceFileId: {
        type: String,
        default: undefined,
      },
      codeEnvStale: {
        type: Boolean,
        default: undefined,
      },
    },
    expiresAt: {
      /* Short-lived upload TTL managed by MongoDB. This is separate from
       * retention-scoped `expiredAt`, which is swept by application code
       * after storage cleanup succeeds. */
      type: Date,
      expires: 3600, // 1 hour in seconds
    },
    tenantId: {
      type: String,
      index: true,
    },
    expiredAt: {
      /* Retention deadline for persisted files. The file sweep deletes the
       * backing storage first, then removes this metadata record. */
      type: Date,
    },
  },
  {
    timestamps: true,
  },
);

file.index({ expiredAt: 1 });
file.index({ createdAt: 1, updatedAt: 1 });
file.index(
  { filename: 1, conversationId: 1, context: 1, tenantId: 1 },
  { unique: true, partialFilterExpression: { context: FileContext.execute_code } },
);

export default file;
