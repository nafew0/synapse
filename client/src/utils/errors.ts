import axios from 'axios';
import { codeWorkspaceErrorKeys as workspaceErrorKeys } from '@librechat/chat';
import {
  PublicErrorCodes,
  REQUEST_ID_HEADER,
  isRequestId,
  isCodeWorkspaceSelectionErrorReason,
} from 'librechat-data-provider';
import type { CodeWorkspaceSelectionErrorReason, TIssueReportError } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { extractJson } from './json';

/**
 * Returns the HTTP response status code from an error, regardless of the
 * HTTP client used.  Handles Axios errors first, then falls back to checking
 * for a plain `status` property so callers never need to import axios.
 */
export const getResponseStatus = (error: unknown): number | undefined => {
  if (axios.isAxiosError(error)) {
    return error.response?.status;
  }
  if (error != null && typeof error === 'object' && 'status' in error) {
    const { status } = error as { status: unknown };
    if (typeof status === 'number') {
      return status;
    }
  }
  return undefined;
};

export const isNotFoundError = (error: unknown): boolean => getResponseStatus(error) === 404;

/** The server answered that there is nothing here for this person to open, not that it failed. */
export const isUnavailableError = (error: unknown): boolean => {
  const status = getResponseStatus(error);
  return status === 400 || status === 403 || status === 404;
};

/** A failure that asking again can fix: no answer at all, a timeout or a server error. */
export const isTransientError = (error: unknown): boolean => {
  const status = getResponseStatus(error);
  return status == null || status === 408 || status >= 500;
};

/** The package's sentence keys for a refused workspace selection, typed as this app's keys. */
export const codeWorkspaceErrorKeys = workspaceErrorKeys as Record<
  CodeWorkspaceSelectionErrorReason,
  TranslationKeys
>;

/** Reads the workspace rejection reason a failed request carried, when the server sent one. */
export const getCodeWorkspaceErrorReason = (
  error: unknown,
): CodeWorkspaceSelectionErrorReason | undefined => {
  if (!axios.isAxiosError(error)) {
    return undefined;
  }
  const data: unknown = error.response?.data;
  const reason = data != null && typeof data === 'object' && 'reason' in data ? data.reason : null;
  return isCodeWorkspaceSelectionErrorReason(reason) ? reason : undefined;
};

export const getResponseErrorCode = <TCode extends string>(error: unknown): TCode | undefined => {
  if (!axios.isAxiosError<{ code?: string }>(error)) {
    return undefined;
  }
  const code = error.response?.data?.code;
  return typeof code === 'string' ? (code as TCode) : undefined;
};

type ApiErrorData = {
  error?: unknown;
  message?: unknown;
  agent_ids?: unknown;
  retryAfterSeconds?: unknown;
};

/**
 * Returns the remaining retry delay in whole seconds when a failed response carries
 * `response.data.retryAfterSeconds` or a numeric `Retry-After` header.
 */
export const getRetryAfterSeconds = (error: unknown): number | undefined => {
  const fromBody = getApiErrorData(error)?.retryAfterSeconds;
  if (typeof fromBody === 'number' && Number.isFinite(fromBody) && fromBody > 0) {
    return Math.ceil(fromBody);
  }
  if (error != null && typeof error === 'object' && 'response' in error) {
    const headers = (error as { response?: { headers?: Record<string, unknown> } }).response
      ?.headers;
    const rawHeader = headers?.['retry-after'] ?? headers?.['Retry-After'];
    if (typeof rawHeader === 'string' && /^\d+$/.test(rawHeader.trim())) {
      const parsed = Number(rawHeader.trim());
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return undefined;
};

const getNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/**
 * Safely extracts the `response.data` payload from an error, regardless of
 * the HTTP client used, so callers never need to import axios.
 */
const getApiErrorData = (error: unknown): ApiErrorData | undefined => {
  if (error == null || typeof error !== 'object' || !('response' in error)) {
    return undefined;
  }
  const { response } = error as { response: unknown };
  if (response == null || typeof response !== 'object' || !('data' in response)) {
    return undefined;
  }
  const { data } = response as { data: unknown };
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    return undefined;
  }
  return data as ApiErrorData;
};

/**
 * Returns the server's error message from a failed API response, preferring
 * `response.data.message` (which carries the human-readable detail when paired
 * with a status title or machine code in `response.data.error`) over
 * `response.data.error` or `response.data.error.message`; falls back to the
 * provided message when the server sent no usable string.
 */
export const getApiErrorMessage = (error: unknown, fallback: string): string => {
  const data = getApiErrorData(error);
  const message = getNonEmptyString(data?.message);
  if (message != null) {
    return message;
  }
  const directError = getNonEmptyString(data?.error);
  if (directError != null) {
    return directError;
  }
  if (data?.error != null && typeof data.error === 'object' && 'message' in data.error) {
    const nestedMessage = getNonEmptyString((data.error as { message?: unknown }).message);
    if (nestedMessage != null) {
      return nestedMessage;
    }
  }
  return fallback;
};

/**
 * Returns the offending agent ids from a failed API response when the server
 * included them as a non-empty `response.data.agent_ids` string array.
 */
export const getApiErrorAgentIds = (error: unknown): string[] | undefined => {
  const ids = getApiErrorData(error)?.agent_ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    return undefined;
  }
  const cleaned: string[] = [];
  for (const id of ids) {
    const trimmed = getNonEmptyString(id);
    if (trimmed == null) {
      return undefined;
    }
    cleaned.push(trimmed);
  }
  return cleaned;
};

type LocalizeFn = (key: TranslationKeys, options?: Record<string, string>) => string;

export type TErrorInfo = {
  code: string;
  requestId?: string;
  status?: number;
};

type TErrorBody = {
  code?: string;
  type?: string;
  requestId?: string;
};

type TAxiosLike = {
  code?: string;
  message?: string;
  request?: object;
  response?: {
    status?: number;
    data?: TErrorBody | string;
    headers?: Record<string, string | undefined>;
  };
};

export const publicErrorKeys: Record<PublicErrorCodes, TranslationKeys> = {
  [PublicErrorCodes.SERVICE_BUSY]: 'com_error_service_busy',
  [PublicErrorCodes.SERVICE_UNAVAILABLE]: 'com_error_service_unavailable',
  [PublicErrorCodes.CONTEXT_TOO_LONG]: 'com_error_context_too_long',
  [PublicErrorCodes.CONTENT_FILTERED]: 'com_error_content_filtered',
  [PublicErrorCodes.MODEL_UNAVAILABLE]: 'com_error_model_unavailable',
  [PublicErrorCodes.TOOLS_UNAVAILABLE]: 'com_error_tools_unavailable',
  [PublicErrorCodes.CONNECTION_LOST]: 'com_error_connection_lost',
  [PublicErrorCodes.STEP_LIMIT]: 'com_error_step_limit',
  [PublicErrorCodes.OUTPUT_TOO_LONG]: 'com_error_output_too_long',
  [PublicErrorCodes.NOT_FOUND]: 'com_error_not_found',
  [PublicErrorCodes.FORBIDDEN]: 'com_error_forbidden',
  [PublicErrorCodes.REQUEST_FAILED]: 'com_error_request_failed',
  [PublicErrorCodes.REPORT_FAILED]: 'com_error_report_failed',
  [PublicErrorCodes.UNKNOWN]: 'com_error_unknown',
};

/** Codes whose own text is more useful than a feature-specific fallback message. */
const specificCodes = new Set<string>([
  PublicErrorCodes.SERVICE_BUSY,
  PublicErrorCodes.SERVICE_UNAVAILABLE,
  PublicErrorCodes.CONTEXT_TOO_LONG,
  PublicErrorCodes.CONTENT_FILTERED,
  PublicErrorCodes.MODEL_UNAVAILABLE,
  PublicErrorCodes.TOOLS_UNAVAILABLE,
  PublicErrorCodes.CONNECTION_LOST,
  PublicErrorCodes.NOT_FOUND,
  PublicErrorCodes.FORBIDDEN,
]);

function codeFromStatus(status?: number): PublicErrorCodes {
  if (status === undefined) {
    return PublicErrorCodes.UNKNOWN;
  }
  if (status === 403) {
    return PublicErrorCodes.FORBIDDEN;
  }
  if (status === 404) {
    return PublicErrorCodes.NOT_FOUND;
  }
  if (status === 408 || status === 502 || status === 503 || status === 504) {
    return PublicErrorCodes.SERVICE_UNAVAILABLE;
  }
  if (status === 429) {
    return PublicErrorCodes.SERVICE_BUSY;
  }
  if (status >= 400 && status < 500) {
    return PublicErrorCodes.REQUEST_FAILED;
  }
  return PublicErrorCodes.UNKNOWN;
}

function parseBody(text: string): TErrorBody | undefined {
  const json = extractJson(text);
  if (!json) {
    return undefined;
  }
  try {
    const parsed: TErrorBody = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function fromBody(body: TErrorBody | undefined, status?: number): TErrorInfo | undefined {
  const code = body?.code ?? body?.type;
  if (typeof code !== 'string' || !code) {
    return undefined;
  }
  return {
    code,
    status,
    requestId: isRequestId(body?.requestId) ? body?.requestId : undefined,
  };
}

/**
 * Extracts a safe `{ code, requestId }` from anything thrown or received: axios errors,
 * SSE payloads, JSON error text, or plain strings. Never exposes the raw message.
 */
export function getErrorInfo(error: unknown): TErrorInfo {
  if (typeof error === 'string') {
    return fromBody(parseBody(error)) ?? { code: PublicErrorCodes.UNKNOWN };
  }
  if (error == null || typeof error !== 'object') {
    return { code: PublicErrorCodes.UNKNOWN };
  }

  const axiosLike = error as TAxiosLike & TErrorBody;
  const response = axiosLike.response;
  if (response) {
    const data = typeof response.data === 'string' ? parseBody(response.data) : response.data;
    const headerId = response.headers?.[REQUEST_ID_HEADER];
    const info: TErrorInfo = fromBody(data, response.status) ?? {
      code: codeFromStatus(response.status),
      status: response.status,
      requestId: isRequestId(data?.requestId) ? data?.requestId : undefined,
    };
    if (!info.requestId && isRequestId(headerId)) {
      info.requestId = headerId;
    }
    return info;
  }

  if (axiosLike.code === 'ECONNABORTED' || axiosLike.code === 'ERR_NETWORK' || axiosLike.request) {
    return { code: PublicErrorCodes.SERVICE_UNAVAILABLE };
  }

  const direct = fromBody(axiosLike);
  if (direct) {
    return direct;
  }
  return fromBody(parseBody(axiosLike.message ?? '')) ?? { code: PublicErrorCodes.UNKNOWN };
}

function isPublicCode(code: string): code is PublicErrorCodes {
  return code in publicErrorKeys;
}

/**
 * Localized, user-safe message for an error. Specific conditions (busy, offline,
 * permission, not found…) use their own text; anything generic uses `fallbackKey`.
 */
export function getErrorMessage(
  error: unknown,
  localize: LocalizeFn,
  fallbackKey?: TranslationKeys,
): string {
  const { code } = getErrorInfo(error);
  if (specificCodes.has(code) && isPublicCode(code)) {
    return localize(publicErrorKeys[code]);
  }
  if (fallbackKey) {
    return localize(fallbackKey);
  }
  return localize(isPublicCode(code) ? publicErrorKeys[code] : 'com_error_unknown');
}

const MAX_RECENT_ERRORS = 5;
const RECENT_ERRORS_KEY = 'synapse:recentErrors';

function loadRecentErrors(): TIssueReportError[] {
  try {
    const stored = sessionStorage.getItem(RECENT_ERRORS_KEY);
    const parsed: TIssueReportError[] = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_ERRORS) : [];
  } catch {
    return [];
  }
}

function saveRecentErrors(errors: TIssueReportError[]): void {
  try {
    sessionStorage.setItem(RECENT_ERRORS_KEY, JSON.stringify(errors));
  } catch {
    /* storage unavailable (private mode, quota); the in-memory list still works */
  }
}

let recentErrors: TIssueReportError[] = loadRecentErrors();

/**
 * Remembers the last few errors (code, request id, time and path only — never message text)
 * for this browser tab, surviving reloads, so an issue report can include them.
 */
export function recordError(info: TErrorInfo): void {
  const page = typeof window !== 'undefined' ? window.location.pathname : undefined;
  const entry: TIssueReportError = {
    code: info.code.slice(0, 256),
    requestId: info.requestId,
    occurredAt: new Date().toISOString(),
    page: page?.slice(0, 256),
  };
  const isDuplicate = recentErrors.some(
    (existing) => existing.requestId != null && existing.requestId === entry.requestId,
  );
  if (isDuplicate) {
    return;
  }
  recentErrors = [entry, ...recentErrors].slice(0, MAX_RECENT_ERRORS);
  saveRecentErrors(recentErrors);
}

export function getRecentErrors(): TIssueReportError[] {
  return recentErrors;
}

export function clearRecentErrors(): void {
  recentErrors = [];
  saveRecentErrors(recentErrors);
}
