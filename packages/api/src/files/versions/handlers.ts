import type {
  TFilePreview,
  TFileVersion,
  TFileVersionsResponse,
  TRestoreFileVersionResponse,
} from 'librechat-data-provider';
import type { FileMethods, IFileVersion, IMongoFile } from '@librechat/data-schemas';
import type { RenderVersionDeps, RestoreVersionDeps, StoredBytes } from './types';
import type { ServerRequest } from '~/types';
import { getCurrentVersion, getLeafName, getStoredBytes, readStoredBytes } from './store';
import { hasOfficeHtmlPath } from '~/files/code';
import { restoreVersion } from './restore';
import { areFileMarksOn } from '../marks/handler';

type VersionResponse<T> = { status: number; body: T | { message: string } };

interface VersionRequest {
  req: ServerRequest;
  /** The record the access check already loaded. */
  file: IMongoFile;
  /** The `:version` route parameter. */
  version: string;
}

const NOT_FOUND = { status: 404, body: { message: 'Version not found' } };
const INVALID = { status: 400, body: { message: 'Version must be a positive whole number' } };

const parseVersion = (value: string): number | null =>
  /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;

/** The public fields of a version; where its bytes are stays on the server. */
const toListed = ({
  version,
  bytes,
  createdAt,
  messageId,
  restoredFrom,
  marks,
  changes,
  check,
}: TFileVersion | IFileVersion): TFileVersion => ({
  version,
  bytes,
  createdAt,
  messageId,
  restoredFrom,
  marks,
  changes,
  check,
});

export async function handleListVersions(
  { req, file }: Pick<VersionRequest, 'req' | 'file'>,
  { getFileVersions }: Pick<RestoreVersionDeps, 'getFileVersions'>,
): Promise<VersionResponse<TFileVersionsResponse>> {
  const current = getCurrentVersion(file);
  if (!areFileMarksOn(req)) {
    return { status: 200, body: { file_id: file.file_id, current: current.version, versions: [] } };
  }
  const [record] = await getFileVersions([file.file_id]);
  const versions = [toListed({ ...current, bytes: file.bytes })];
  const earlier = record?.versions ?? [];
  for (let i = earlier.length - 1; i >= 0; i--) {
    versions.push(toListed(earlier[i]));
  }
  return { status: 200, body: { file_id: file.file_id, current: current.version, versions } };
}

export async function handleRestoreVersion(
  { req, file, version: value }: VersionRequest,
  deps: RestoreVersionDeps,
): Promise<VersionResponse<TRestoreFileVersionResponse>> {
  if (!areFileMarksOn(req)) {
    return NOT_FOUND;
  }
  if (!req.user?.id || file.user.toString() !== req.user.id) {
    return { status: 403, body: { message: 'Only the owner can restore a version' } };
  }
  const version = parseVersion(value);
  if (version == null) {
    return INVALID;
  }
  const result = await restoreVersion({ req, file, version }, deps);
  if (result.outcome === 'missing') {
    return NOT_FOUND;
  }
  if (result.outcome === 'current') {
    return { status: 409, body: { message: 'This version is already the current one' } };
  }
  const { file_id, status, bytes } = result.file;
  return {
    status: 200,
    body: {
      file_id,
      bytes,
      status: status ?? 'ready',
      version: getCurrentVersion(result.file).version,
    },
  };
}

type VersionBytes = StoredBytes & { type?: string };

async function findVersionBytes(
  file: IMongoFile,
  version: number,
  getFileVersions: FileMethods['getFileVersions'],
): Promise<VersionBytes | undefined> {
  if (getCurrentVersion(file).version === version) {
    return getStoredBytes(file);
  }
  const [record] = await getFileVersions([file.file_id]);
  return record?.versions.find((entry) => entry.version === version);
}

export async function handleVersionPreview(
  { req, file, version: value }: VersionRequest,
  { getFileVersions, getStrategyFunctions, renderPreview }: RenderVersionDeps,
): Promise<VersionResponse<TFilePreview>> {
  if (!areFileMarksOn(req)) {
    return NOT_FOUND;
  }
  const version = parseVersion(value);
  if (version == null) {
    return INVALID;
  }
  const stored = await findVersionBytes(file, version, getFileVersions);
  if (!stored) {
    return NOT_FOUND;
  }

  const { file_id } = file;
  const filename = getLeafName(file.filename);
  const mimeType = stored.type ?? file.type;
  const buffer = await readStoredBytes(req, stored, getStrategyFunctions);
  const { text, textFormat, previewError } = await renderPreview({ buffer, filename, mimeType });
  if (text != null) {
    return { status: 200, body: { file_id, status: 'ready', text, textFormat } };
  }
  /** Only Office files promise a preview; anything else without text is download-only. */
  if (hasOfficeHtmlPath(filename, mimeType)) {
    return { status: 200, body: { file_id, status: 'failed', previewError } };
  }
  return { status: 200, body: { file_id, status: 'ready' } };
}
