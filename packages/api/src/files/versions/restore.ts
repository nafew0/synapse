import { randomUUID } from 'crypto';
import type { IMongoFile } from '@librechat/data-schemas';
import type { RestoreVersionDeps } from './types';
import type { ServerRequest } from '~/types';
import {
  extractCodeArtifactText,
  getExtractedTextFormat,
  classifyCodeArtifact,
  hasOfficeHtmlPath,
} from '~/files/code';
import {
  getLeafName,
  getStoredName,
  getStoredBytes,
  readStoredBytes,
  getCurrentVersion,
} from './store';
import { archiveVersion } from './keep';

export interface RestoreVersionParams {
  req: ServerRequest;
  file: IMongoFile;
  version: number;
}

export type RestoreVersionResult =
  | { outcome: 'restored'; file: IMongoFile }
  | { outcome: 'current' }
  | { outcome: 'missing' };

/**
 * The record's metadata once its bytes are the restored ones: the sandbox copies are of other
 * bytes, and a background run dispatched before now must not overwrite the restore.
 */
function getRestoredMetadata(metadata: IMongoFile['metadata']): IMongoFile['metadata'] {
  const hasSandboxCopy = metadata?.codeEnvRef != null || metadata?.codeEnvRefs != null;
  return {
    ...metadata,
    sourceDispatchedAt: Date.now(),
    ...(hasSandboxCopy ? { codeEnvStale: true } : {}),
  };
}

/** A member move leaves these naming the old key; the restore writes under the present owner. */
function getStorageOwner(file: IMongoFile): Pick<IMongoFile, 'storageUserId' | 'storageTenantId'> {
  return {
    ...(file.storageUserId != null ? { storageUserId: file.user.toString() } : {}),
    ...(file.storageTenantId !== undefined ? { storageTenantId: file.tenantId ?? null } : {}),
  };
}

type PreviewField = 'text' | 'textFormat' | 'status' | 'previewError' | 'previewRevision';

/** `null` clears what the replaced bytes left behind. */
type PreviewFields = { [K in PreviewField]: IMongoFile[K] | null };

/** Preview fields for the restored bytes: rendered later for Office files, now for the rest. */
async function getPreviewFields(
  filename: string,
  type: string,
  buffer: Buffer,
): Promise<PreviewFields> {
  const leafName = getLeafName(filename);
  if (hasOfficeHtmlPath(leafName, type)) {
    return {
      text: null,
      textFormat: null,
      status: 'pending',
      previewError: null,
      previewRevision: randomUUID(),
    };
  }
  const category = classifyCodeArtifact(leafName, type);
  const text = await extractCodeArtifactText(buffer, leafName, type, category);
  return {
    text,
    textFormat: getExtractedTextFormat(leafName, type, text),
    status: null,
    previewError: null,
    previewRevision: null,
  };
}

/**
 * Makes an earlier version the current file. The current bytes are filed as a version first, so
 * a restore can be undone the same way; if they cannot be saved, nothing is changed.
 */
export async function restoreVersion(
  { req, file, version }: RestoreVersionParams,
  deps: RestoreVersionDeps,
): Promise<RestoreVersionResult> {
  if (getCurrentVersion(file).version === version) {
    return { outcome: 'current' };
  }
  const [record] = await deps.getFileVersions([file.file_id]);
  const target = record?.versions.find((entry) => entry.version === version);
  if (!target) {
    return { outcome: 'missing' };
  }

  /** Read before archiving: adding a version can delete the oldest one, which may be this one. */
  const buffer = await readStoredBytes(req, target, deps.getStrategyFunctions);
  const { current, kept } = await archiveVersion(
    { req, file, buffer, messageId: target.messageId },
    deps,
  );
  if (!kept) {
    return { outcome: 'restored', file };
  }

  const { source } = getStoredBytes(file);
  const { saveBuffer } = deps.getStrategyFunctions(source);
  if (!saveBuffer) {
    throw new Error(`Storage "${source}" cannot be written`);
  }
  const filepath = await saveBuffer({
    userId: file.user.toString(),
    buffer,
    fileName: getStoredName(file.file_id, file.filename),
    basePath: 'uploads',
    tenantId: file.tenantId ?? null,
  });

  const type = target.type ?? file.type;
  const update = {
    file_id: file.file_id,
    filepath,
    ...deps.getStorageMetadata({ filepath, source }),
    ...getStorageOwner(file),
    bytes: buffer.length,
    type,
    metadata: getRestoredMetadata(file.metadata),
    currentVersion: {
      ...current,
      restoredFrom: version,
      ...(target.marks ? { marks: target.marks } : {}),
      ...(target.changes ? { changes: target.changes } : {}),
      ...(target.check ? { check: target.check } : {}),
    },
    ...(await getPreviewFields(file.filename, type, buffer)),
  };
  const restored = await deps.updateFile(update as Parameters<typeof deps.updateFile>[0]);
  if (!restored) {
    return { outcome: 'missing' };
  }
  if (restored.status === 'pending') {
    deps.startPreview({ buffer, file: restored });
  }
  return { outcome: 'restored', file: restored };
}
