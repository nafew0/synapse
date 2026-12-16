import { PublicErrorCodes } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  getErrorInfo,
  recordError,
  getErrorMessage,
  getRecentErrors,
  clearRecentErrors,
  getApiErrorMessage,
  getApiErrorAgentIds,
} from '../errors';

const REQUEST_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const localize = (key: TranslationKeys) => key;

describe('getErrorInfo', () => {
  it('reads the code and request id from an API error body', () => {
    const error = {
      response: { status: 429, data: { code: 'service_busy', requestId: REQUEST_ID } },
    };
    expect(getErrorInfo(error)).toEqual({
      code: 'service_busy',
      status: 429,
      requestId: REQUEST_ID,
    });
  });

  it('keeps the request id of an upload failure that has no code', () => {
    const uploadError = {
      code: 500,
      requestId: REQUEST_ID,
      response: { status: 500, data: { message: 'raw server text', requestId: REQUEST_ID } },
    };
    expect(getErrorInfo(uploadError)).toEqual({
      code: PublicErrorCodes.UNKNOWN,
      status: 500,
      requestId: REQUEST_ID,
    });
  });

  it('falls back to the request id header', () => {
    const error = {
      response: { status: 503, data: {}, headers: { 'x-request-id': REQUEST_ID } },
    };
    expect(getErrorInfo(error)).toMatchObject({
      code: PublicErrorCodes.SERVICE_UNAVAILABLE,
      requestId: REQUEST_ID,
    });
  });

  it('treats a request with no response as a connection problem', () => {
    expect(getErrorInfo({ message: 'Network Error', request: {} }).code).toBe(
      PublicErrorCodes.SERVICE_UNAVAILABLE,
    );
  });
});

describe('getErrorMessage', () => {
  it('never returns the server message', () => {
    const error = { response: { status: 500, data: { message: 'ECONNREFUSED 10.0.0.5:8000' } } };
    const message = getErrorMessage(error, localize, 'com_error_files_upload');
    expect(message).toBe('com_error_files_upload');
  });

  it('prefers the specific text for a specific condition', () => {
    const error = { response: { status: 429, data: {} } };
    expect(getErrorMessage(error, localize, 'com_error_files_upload')).toBe(
      'com_error_service_busy',
    );
  });
});

describe('recent errors', () => {
  beforeEach(() => clearRecentErrors());

  it('keeps the latest five, newest first, and persists them for the tab', () => {
    for (let i = 0; i < 7; i++) {
      recordError({ code: `code_${i}`, requestId: `req-${i}` });
    }
    const recent = getRecentErrors();
    expect(recent).toHaveLength(5);
    expect(recent[0]).toMatchObject({ code: 'code_6', requestId: 'req-6' });
    expect(JSON.parse(sessionStorage.getItem('synapse:recentErrors') ?? '[]')).toHaveLength(5);
  });

  it('records each request id once', () => {
    recordError({ code: 'unknown', requestId: REQUEST_ID });
    recordError({ code: 'unknown', requestId: REQUEST_ID });
    expect(getRecentErrors()).toHaveLength(1);
  });
});

const axiosLikeError = (data: unknown): unknown => ({ response: { data } });

describe('getApiErrorMessage', () => {
  it('returns response.data.error when message is absent', () => {
    const error = axiosLikeError({ error: 'Subagents do not exist' });
    expect(getApiErrorMessage(error, 'fallback')).toBe('Subagents do not exist');
  });

  it('prefers response.data.message over response.data.error when both are strings', () => {
    const error = axiosLikeError({
      error: 'content_filter_block',
      message: 'Submitted content contains a secret. Remove it and try again.',
    });
    expect(getApiErrorMessage(error, 'fallback')).toBe(
      'Submitted content contains a secret. Remove it and try again.',
    );
  });

  it('uses response.data.message when data.error is absent', () => {
    const error = axiosLikeError({ message: 'Only a message' });
    expect(getApiErrorMessage(error, 'fallback')).toBe('Only a message');
  });

  it('extracts response.data.error.message from structured error envelopes', () => {
    const error = axiosLikeError({
      error: { code: 'not_found', message: 'Agent not found' },
    });
    expect(getApiErrorMessage(error, 'fallback')).toBe('Agent not found');
  });

  it('trims surrounding whitespace on returned messages', () => {
    const error = axiosLikeError({ error: '  Invalid request data  ' });
    expect(getApiErrorMessage(error, 'fallback')).toBe('Invalid request data');
  });

  it('falls back when there is no response (plain Error)', () => {
    expect(getApiErrorMessage(new Error('boom'), 'fallback')).toBe('fallback');
  });

  it('falls back when error is null or undefined', () => {
    expect(getApiErrorMessage(null, 'fallback')).toBe('fallback');
    expect(getApiErrorMessage(undefined, 'fallback')).toBe('fallback');
  });

  it('falls back when response.data is an array or non-object', () => {
    expect(getApiErrorMessage(axiosLikeError(['not', 'an', 'object']), 'fallback')).toBe(
      'fallback',
    );
    expect(getApiErrorMessage(axiosLikeError('plain text'), 'fallback')).toBe('fallback');
  });

  it('falls back when data.error and data.message are not strings', () => {
    const error = axiosLikeError({ error: { code: 400 }, message: 42 });
    expect(getApiErrorMessage(error, 'fallback')).toBe('fallback');
  });

  it('falls back when data.error and data.message are blank', () => {
    const error = axiosLikeError({ error: '   ', message: '  ' });
    expect(getApiErrorMessage(error, 'fallback')).toBe('fallback');
  });
});

describe('getApiErrorAgentIds', () => {
  it('returns trimmed agent_ids when it is a non-empty string array', () => {
    const error = axiosLikeError({
      error: 'Subagents do not exist',
      agent_ids: ['agent_1', ' agent_2 '],
    });
    expect(getApiErrorAgentIds(error)).toEqual(['agent_1', 'agent_2']);
  });

  it('returns undefined when agent_ids is absent', () => {
    expect(getApiErrorAgentIds(axiosLikeError({ error: 'nope' }))).toBeUndefined();
  });

  it('returns undefined when agent_ids is empty', () => {
    expect(getApiErrorAgentIds(axiosLikeError({ agent_ids: [] }))).toBeUndefined();
  });

  it('returns undefined when agent_ids contains non-strings', () => {
    expect(getApiErrorAgentIds(axiosLikeError({ agent_ids: ['agent_1', 7] }))).toBeUndefined();
  });

  it('returns undefined when agent_ids contains blank strings', () => {
    expect(getApiErrorAgentIds(axiosLikeError({ agent_ids: ['agent_1', '   '] }))).toBeUndefined();
  });

  it('returns undefined when there is no response', () => {
    expect(getApiErrorAgentIds(new Error('boom'))).toBeUndefined();
  });
});
