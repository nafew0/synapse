import type { AxiosProgressEvent, AxiosRequestConfig } from 'axios';
import type { EToolResources } from './types/tools';
import type { TFileUpload } from './types/files';
import { REQUEST_ID_HEADER } from './errors';
import { xhrFetch } from './xhr';
import request from './request';

const EVENT_STREAM_MEDIA_TYPE = 'text/event-stream';
const HEARTBEAT_TIMEOUT_MS = 15_000;

/**
 * Stages an automatically prepared upload reports while it is being processed. Mirrors the
 * server's `UploadStage`; the attachment chip shows the latest one so a long extraction reads
 * as progress rather than as a stall.
 */
export type UploadStageName = 'uploading' | 'reading' | 'recognizing' | 'indexing' | 'ready';

/** Notified as the server moves an upload through preparation. */
export type UploadStageHandler = (fileId: string, stage: UploadStageName) => void;

/** Notified as the upload's bytes go out, with the share sent so far (0 to 1). */
export type UploadProgressHandler = (fileId: string, fraction: number) => void;

interface UploadErrorData {
  message?: string;
  code?: number;
  requestId?: string;
  temp_file_id?: string;
  tool_resource?: EToolResources;
  display_to_user?: boolean;
}

interface ParsedEvent {
  type: string;
  data: string;
}

class FileUploadError extends Error {
  public code: number;
  public file_id: string;
  public tool_resource?: EToolResources;
  public display_to_user: boolean;
  public requestId?: string;
  public response: {
    status?: number;
    data: { message: string; requestId?: string; code?: string };
  };

  constructor(
    message: string,
    fileId: string,
    toolResource?: EToolResources,
    displayToUser = false,
    code = 0,
    requestId?: string,
    responseCode?: string,
  ) {
    super(message);
    this.name = 'CustomAppError';
    this.code = code;
    this.file_id = fileId;
    this.tool_resource = toolResource;
    this.display_to_user = displayToUser;
    this.requestId = requestId;
    this.response = {
      status: code || undefined,
      data: {
        message: displayToUser ? message : '',
        requestId,
        ...(responseCode != null && { code: responseCode }),
      },
    };
  }
}

class UploadCanceledError extends Error {
  public code = 'ERR_CANCELED' as const;
}

const getFileId = (formData: FormData) => String(formData.get('file_id') ?? '');

const getToolResource = (formData: FormData) =>
  (formData.get('tool_resource') as EToolResources | null) ?? undefined;

/** Axios config for a plain (not streamed) upload: the abort signal plus bytes-sent progress. */
export const getUploadConfig = (
  formData: FormData,
  signal?: AbortSignal | null,
  onProgress?: UploadProgressHandler,
): AxiosRequestConfig | undefined => {
  if (!signal && !onProgress) {
    return undefined;
  }
  const fileId = getFileId(formData);
  return {
    ...(signal ? { signal } : {}),
    ...(onProgress
      ? {
          onUploadProgress: (event: AxiosProgressEvent) => {
            if (event.total) {
              onProgress(fileId, event.loaded / event.total);
            }
          },
        }
      : {}),
  };
};

const parseEvent = (message: string): ParsedEvent => {
  let type = 'message';
  const data: string[] = [];

  for (const line of message.split(/\r?\n/)) {
    if (line.startsWith('event:')) {
      type = line.slice('event:'.length).trim();
      continue;
    }
    if (line.startsWith('data:')) {
      data.push(line.slice('data:'.length).trimStart());
    }
  }

  return { type, data: data.join('\n') };
};

const createHttpError = async (response: Response, formData: FormData) => {
  let message = `Server responded with status: ${response.status}`;
  let requestId = response.headers.get(REQUEST_ID_HEADER) ?? undefined;
  let responseCode: string | undefined;
  try {
    const data = (await response.json()) as {
      message?: string;
      requestId?: string;
      code?: unknown;
    };
    message = data.message || message;
    requestId = data.requestId ?? requestId;
    responseCode = typeof data.code === 'string' ? data.code : undefined;
  } catch {
    // Preserve the status-based fallback for non-JSON responses.
  }

  return new FileUploadError(
    message,
    getFileId(formData),
    getToolResource(formData),
    true,
    response.status,
    requestId,
    responseCode,
  );
};

const createStreamError = (data: string, formData: FormData) => {
  let error: UploadErrorData;
  try {
    error = JSON.parse(data) as UploadErrorData;
  } catch {
    error = { message: data };
  }

  return new FileUploadError(
    error.message || 'File upload failed.',
    error.temp_file_id || getFileId(formData),
    error.tool_resource || getToolResource(formData),
    error.display_to_user ?? false,
    error.code ?? 0,
    error.requestId,
  );
};

const readEventStream = async (
  stream: ReadableStream<Uint8Array>,
  formData: FormData,
  onStage?: UploadStageHandler,
): Promise<TFileUpload> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result: TFileUpload | null = null;
  let streamEnded = false;
  let timeoutError: Error | null = null;
  let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;

  const resetHeartbeatTimer = () => {
    clearTimeout(heartbeatTimer);
    heartbeatTimer = setTimeout(() => {
      timeoutError = new Error('Upload connection timed out waiting for a heartbeat.');
      void reader.cancel(timeoutError);
    }, HEARTBEAT_TIMEOUT_MS);
  };

  resetHeartbeatTimer();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        streamEnded = true;
        if (timeoutError) {
          throw timeoutError;
        }
        if (result) {
          return result;
        }
        throw new Error('Upload connection closed before completion.');
      }

      buffer += decoder.decode(value, { stream: true });
      const messages = buffer.split(/\r?\n\r?\n/);
      buffer = messages.pop() ?? '';

      for (const message of messages) {
        const event = parseEvent(message);
        if (event.type === 'heartbeat') {
          resetHeartbeatTimer();
          continue;
        }
        if (event.type === 'error') {
          throw createStreamError(event.data, formData);
        }
        if (event.type === 'progress') {
          const { stage } = JSON.parse(event.data) as { stage: UploadStageName };
          onStage?.(getFileId(formData), stage);
          continue;
        }
        if (event.type === 'data') {
          result = JSON.parse(event.data) as TFileUpload;
          continue;
        }
        if (event.type === 'close') {
          if (result) {
            return result;
          }
          throw new Error('Upload stream closed without a result.');
        }
      }
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new UploadCanceledError('Upload canceled.');
    }
    throw error;
  } finally {
    clearTimeout(heartbeatTimer);
    if (!streamEnded) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
};

export async function uploadEventStream(
  url: string,
  formData: FormData,
  signal?: AbortSignal | null,
  onStage?: UploadStageHandler,
  onProgress?: UploadProgressHandler,
): Promise<TFileUpload> {
  const fileId = getFileId(formData);
  const transport = onProgress
    ? (target: string, options?: RequestInit) =>
        xhrFetch(target, options, (fraction) => onProgress(fileId, fraction))
    : undefined;
  try {
    const response = await request.authenticatedFetch(
      url,
      {
        method: 'POST',
        body: formData,
        headers: { Accept: EVENT_STREAM_MEDIA_TYPE },
        signal: signal ?? undefined,
      },
      transport,
    );
    if (!response.ok) {
      throw await createHttpError(response, formData);
    }

    const contentType = response.headers.get('Content-Type')?.toLowerCase() ?? '';
    if (!contentType.includes(EVENT_STREAM_MEDIA_TYPE)) {
      return (await response.json()) as TFileUpload;
    }
    if (!response.body) {
      throw new Error('No upload response body received.');
    }

    return await readEventStream(response.body, formData, onStage);
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new UploadCanceledError('Upload canceled.');
    }
    throw error;
  }
}
