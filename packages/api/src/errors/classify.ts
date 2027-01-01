import { ErrorTypes, ViolationTypes, PublicErrorCodes } from 'librechat-data-provider';

export type TErrorLike = {
  name?: string;
  /** LangChain/LangGraph error code, e.g. `GRAPH_RECURSION_LIMIT`. */
  lc_error_code?: string;
  message?: string;
  code?: string | number;
  status?: number;
  statusCode?: number;
  type?: string;
  error?: { message?: string; type?: string; code?: string | number } | string;
  response?: { status?: number };
  cause?: TErrorLike;
};

/** JSON-safe value carried in a typed error payload. */
export type TErrorDetail = string | number | boolean | null;

/** A typed error the client already knows how to render (e.g. `token_balance`). */
export type TTypedError = { type: string } & { [key: string]: TErrorDetail };

const NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

const TOOLS_UNAVAILABLE_CODES = new Set(['AGENT_EXPECTED_MCP_TOOLS_UNAVAILABLE']);

const CONTEXT_PATTERN =
  /context[_ ]length|maximum context|context window|prompt is too long|too many tokens|reduce the length|input is too long|exceeds the maximum/i;
const FILTER_PATTERN =
  /content[_ ]?filter|content management policy|responsible ai policy|flagged by|safety (?:system|settings)/i;
const QUOTA_PATTERN = /insufficient[_ ]quota|insufficient credits|billing|payment required/i;
const BUSY_PATTERN = /rate[_ ]?limit|too many requests|overloaded|capacity|server is busy/i;
const AUTH_PATTERN =
  /api[_ -]?key|unauthori[sz]ed|authentication|invalid x-api-key|permission denied|no auth credentials/i;
const MODEL_PATTERN = /model/i;
const NETWORK_PATTERN =
  /network|socket hang up|fetch failed|terminated|timed? ?out|timeout|connection (?:error|closed|reset)|ECONN/i;
const TOOLS_PATTERN = /\[MCP\]|mcp server|tools? (?:are|is) unavailable/i;
const LEADING_STATUS = /^\s*(\d{3})\b/;

/** `host_error` only wraps a sentence for the client to show as is, so its failure is classified
 *  into a plain-word code like any untyped one. */
const typedErrorTypes = new Set<string>(
  [...Object.values(ErrorTypes), ...Object.values(ViolationTypes)].filter(
    (type) => type !== ErrorTypes.HOST_ERROR,
  ),
);

/** Keys that must never be forwarded to the browser, even on known typed errors. */
const DROPPED_TYPED_KEYS = new Set(['generations', 'stack', 'message', 'error']);
const DROPPED_INFO_TYPES = new Set<string>([ErrorTypes.REFUSAL, ErrorTypes.GOOGLE_ERROR]);

/** Reads one property, treating a throwing getter as absent. */
function read(source: object, key: string): unknown {
  try {
    return (source as { [key: string]: unknown })[key];
  } catch {
    return undefined;
  }
}

const asObject = (value: unknown): object | undefined =>
  value != null && typeof value === 'object' ? value : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

function readNested(source: object): Exclude<TErrorLike['error'], string> {
  return {
    message: read(source, 'message') as string | undefined,
    type: read(source, 'type') as string | undefined,
    code: read(source, 'code') as string | number | undefined,
  };
}

/** A plain snapshot of the fields classification looks at, so hostile getters cannot throw. */
function asErrorLike(error: unknown): TErrorLike | undefined {
  const source = asObject(error);
  if (!source) {
    return undefined;
  }
  const nested = read(source, 'error');
  const nestedObject = asObject(nested);
  const response = asObject(read(source, 'response'));
  return {
    name: read(source, 'name') as TErrorLike['name'],
    lc_error_code: read(source, 'lc_error_code') as TErrorLike['lc_error_code'],
    message: read(source, 'message') as TErrorLike['message'],
    code: read(source, 'code') as TErrorLike['code'],
    status: read(source, 'status') as TErrorLike['status'],
    statusCode: read(source, 'statusCode') as TErrorLike['statusCode'],
    type: read(source, 'type') as TErrorLike['type'],
    error: nestedObject ? readNested(nestedObject) : asString(nested),
    response: response ? { status: read(response, 'status') as number | undefined } : undefined,
    cause: read(source, 'cause') as TErrorLike['cause'],
  };
}

function getMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  const like = asErrorLike(error);
  if (!like) {
    return '';
  }
  const nested = typeof like.error === 'string' ? like.error : (like.error?.message ?? '');
  return [String(like.message ?? ''), String(nested ?? '')].filter(Boolean).join(' ');
}

function getStatus(like: TErrorLike, message: string): number | undefined {
  const status = like.status ?? like.statusCode ?? like.response?.status;
  if (typeof status === 'number') {
    return status;
  }
  const match = LEADING_STATUS.exec(message);
  return match ? Number(match[1]) : undefined;
}

const STEP_LIMIT_PATTERN = /recursion limit of \d+ reached/i;

/**
 * LangGraph's `GraphRecursionError`: the run used its whole step budget before a stop condition.
 * Not part of the package barrel: upstream's `isStepLimitError` (agents/errors) is the public one.
 */
export function isStepLimitReached(error: unknown): boolean {
  const like = asErrorLike(error);
  if (!like) {
    return false;
  }
  return (
    like.name === 'GraphRecursionError' ||
    like.lc_error_code === 'GRAPH_RECURSION_LIMIT' ||
    STEP_LIMIT_PATTERN.test(String(like.message ?? ''))
  );
}

const OUTPUT_LIMIT_PATTERN = /truncated at the maximum output token limit/i;

/** The agents SDK's `OutputTruncationError`: the output limit cut off a tool call's arguments. */
function isOutputLimitError(like: TErrorLike, message: string): boolean {
  return like.name === 'OutputTruncationError' || OUTPUT_LIMIT_PATTERN.test(message);
}

/** Not part of the package barrel: upstream's `isAbortError` (utils/errors) is the public one. */
export function isRequestAborted(error: unknown): boolean {
  const like = asErrorLike(error);
  if (!like) {
    return false;
  }
  if (like.name === 'AbortError') {
    return true;
  }
  const message = String(like.message ?? '');
  return message === 'aborted' || /request was aborted|operation was aborted/i.test(message);
}

function parseJsonObject(text: string): { [key: string]: TErrorDetail | object } | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as { [key: string]: TErrorDetail | object };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Returns the error as a typed payload when it already carries a known
 * `ErrorTypes`/`ViolationTypes` type (e.g. `token_balance`), keeping only flat,
 * non-sensitive fields the client renders.
 */
export function extractTypedError(error: unknown): TTypedError | undefined {
  const like = asErrorLike(error);
  if (like && typeof like.code === 'string' && typedErrorTypes.has(like.code)) {
    return { type: like.code };
  }
  const text = like ? like.message : error;
  const parsed = parseJsonObject(typeof text === 'string' ? text : '');
  const type = parsed?.type;
  if (typeof type !== 'string' || !typedErrorTypes.has(type)) {
    return undefined;
  }
  const typed: TTypedError = { type };
  for (const [key, value] of Object.entries(parsed ?? {})) {
    if (key === 'type' || DROPPED_TYPED_KEYS.has(key)) {
      continue;
    }
    if (key === 'info' && DROPPED_INFO_TYPES.has(type)) {
      continue;
    }
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      typed[key] = value as TErrorDetail;
    }
  }
  return typed;
}

/** Maps any thrown value to a user-safe error code. Pure: no logging, no I/O. */
export function classifyError(error: unknown): PublicErrorCodes {
  const like = asErrorLike(error) ?? {};
  const message = getMessage(error);
  const status = getStatus(like, message);
  const code = typeof like.code === 'string' ? like.code : undefined;

  if (isRequestAborted(error)) {
    return PublicErrorCodes.CONNECTION_LOST;
  }
  if (isStepLimitReached(error)) {
    return PublicErrorCodes.STEP_LIMIT;
  }
  if (isOutputLimitError(like, message)) {
    return PublicErrorCodes.OUTPUT_TOO_LONG;
  }
  if (code && TOOLS_UNAVAILABLE_CODES.has(code)) {
    return PublicErrorCodes.TOOLS_UNAVAILABLE;
  }
  if (like.name === 'CastError') {
    return PublicErrorCodes.NOT_FOUND;
  }
  if (CONTEXT_PATTERN.test(message)) {
    return PublicErrorCodes.CONTEXT_TOO_LONG;
  }
  if (FILTER_PATTERN.test(message)) {
    return PublicErrorCodes.CONTENT_FILTERED;
  }
  if (status === 402 || QUOTA_PATTERN.test(message)) {
    return PublicErrorCodes.MODEL_UNAVAILABLE;
  }
  if (status === 429 || status === 529 || BUSY_PATTERN.test(message)) {
    return PublicErrorCodes.SERVICE_BUSY;
  }
  if (TOOLS_PATTERN.test(message)) {
    return PublicErrorCodes.TOOLS_UNAVAILABLE;
  }
  if (status === 401 || (status === 403 && AUTH_PATTERN.test(message))) {
    return PublicErrorCodes.MODEL_UNAVAILABLE;
  }
  if (status === 403) {
    return PublicErrorCodes.FORBIDDEN;
  }
  if (status === 404) {
    return MODEL_PATTERN.test(message)
      ? PublicErrorCodes.MODEL_UNAVAILABLE
      : PublicErrorCodes.NOT_FOUND;
  }
  if (status === 408 || (status !== undefined && status >= 500)) {
    return PublicErrorCodes.SERVICE_UNAVAILABLE;
  }
  if ((code && NETWORK_CODES.has(code)) || NETWORK_PATTERN.test(message)) {
    return PublicErrorCodes.SERVICE_UNAVAILABLE;
  }
  if (status !== undefined && status >= 400) {
    return PublicErrorCodes.REQUEST_FAILED;
  }
  if (like.cause && like.cause !== error) {
    const causeCode = classifyError(like.cause);
    if (causeCode !== PublicErrorCodes.UNKNOWN) {
      return causeCode;
    }
  }
  return PublicErrorCodes.UNKNOWN;
}
