import type { FileVersionInfo, FileVersionMark } from 'librechat-data-provider';
import type { ServerRequest } from '~/types';
import { checkScope, skipScope, toVersionMarks } from './scope';
import { areFileMarksOn } from './handler';

export interface VersionCheckParams {
  req: ServerRequest;
  /** The delivered record; only marks on this very file count. */
  file_id: string;
  /** What the version is so far. */
  current?: FileVersionInfo;
  /** The bytes from before the run. */
  previous?: Buffer | null;
  buffer: Buffer;
}

export interface VersionCheck {
  /** The version to store and send with the file, before the comparison has run. */
  pending: FileVersionInfo;
  /** Compares the bytes and resolves to the version with the result; never rejects. */
  run: () => Promise<FileVersionInfo>;
}

const marksOn = ({ req, file_id }: VersionCheckParams): FileVersionMark[] =>
  areFileMarksOn(req)
    ? toVersionMarks((req.fileMarks ?? []).filter((mark) => mark.file_id === file_id))
    : [];

/**
 * The scope check of a delivered file, or null when there is nothing to check: the message marked
 * no part of this file, or the reply saved the same bytes, so the version is an earlier reply's.
 */
export function prepareVersionCheck(
  params: VersionCheckParams & { messageId: string },
): VersionCheck | null {
  const { current, previous, buffer, messageId } = params;
  const marks = marksOn(params);
  if (!current || current.messageId !== messageId || marks.length === 0) {
    return null;
  }
  return {
    pending: { ...current, marks, check: { status: 'pending' } },
    run: async () => ({
      ...current,
      ...(await checkScope({ before: previous ?? null, after: buffer, marks })),
    }),
  };
}

/** The version as it can be shown now: a comparison cut short by a restart will never finish. */
export function settleVersionCheck(
  version: FileVersionInfo | undefined,
  isPending: boolean,
): FileVersionInfo | undefined {
  if (!version || isPending || version.check?.status !== 'pending') {
    return version;
  }
  return { ...version, ...skipScope(version.marks ?? [], 'failed') };
}
