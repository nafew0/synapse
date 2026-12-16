import type { TUserMemory } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { getMemoryApiErrorMessage, getMemoryKeyError } from './memory';

const makeMemory = (overrides: Partial<TUserMemory> = {}): TUserMemory => ({
  key: 'preferences',
  value: 'Likes tea',
  updated_at: '2026-12-05T12:00:00.000Z',
  ...overrides,
});

describe('getMemoryKeyError', () => {
  it('accepts keys with lowercase letters, digits, and underscores', () => {
    expect(
      getMemoryKeyError({
        key: 'pull_request_feature_final_status_v2',
        memories: [],
      }),
    ).toBeNull();
  });

  it('rejects invalid characters on create and rename', () => {
    expect(getMemoryKeyError({ key: 'Invalid-Key' })).toBe('com_ui_memory_key_validation');
    expect(getMemoryKeyError({ key: 'myKey', originalKey: 'my_key' })).toBe(
      'com_ui_memory_key_validation',
    );
  });

  it('keeps an existing legacy key editable when unchanged, while validating renames', () => {
    expect(
      getMemoryKeyError({
        key: 'legacy-agent-key',
        originalKey: 'legacy-agent-key',
        memories: [makeMemory({ key: 'legacy-agent-key' })],
      }),
    ).toBeNull();

    expect(
      getMemoryKeyError({
        key: 'legacy-agent-key-2',
        originalKey: 'legacy-agent-key',
        memories: [makeMemory({ key: 'legacy-agent-key' })],
      }),
    ).toBe('com_ui_memory_key_validation');

    expect(
      getMemoryKeyError({
        key: 'legacy_agent_key_2',
        originalKey: 'legacy-agent-key',
        memories: [makeMemory({ key: 'legacy-agent-key' })],
      }),
    ).toBeNull();
  });

  it('detects duplicate keys within the same partition only', () => {
    const memories = [
      makeMemory({ key: 'status_v2' }),
      makeMemory({ key: 'agent_v2', agentId: 'agent-1' }),
    ];

    expect(getMemoryKeyError({ key: 'status_v2', memories })).toBe('com_ui_memory_key_exists');
    expect(getMemoryKeyError({ key: 'status_v2', memories, agentId: 'agent-1' })).toBeNull();
    expect(getMemoryKeyError({ key: 'agent_v2', memories, agentId: 'agent-1' })).toBe(
      'com_ui_memory_key_exists',
    );
  });
});

const localize = (key: TranslationKeys): string => `localized:${key}`;

const apiError = (status: number, error: string) =>
  Object.assign(new Error('Request failed'), {
    response: { status, data: { error }, headers: {} },
  });

describe('getMemoryApiErrorMessage', () => {
  it('maps a duplicate key conflict to the localized key-exists message', () => {
    expect(
      getMemoryApiErrorMessage(apiError(409, 'Memory with this key already exists.'), localize),
    ).toBe('localized:com_ui_memory_key_exists');
  });

  it('maps validation failures to a localized message instead of the server text', () => {
    const message = getMemoryApiErrorMessage(
      apiError(
        400,
        'Value exceeds maximum length of 10000 characters. Current length: 12000 characters.',
      ),
      localize,
    );
    expect(message).toBe('localized:com_ui_memory_invalid');
    expect(message).not.toContain('characters');
  });

  it('never surfaces raw server errors', () => {
    const message = getMemoryApiErrorMessage(
      apiError(500, 'MongoServerError: E11000 duplicate key'),
      localize,
    );
    expect(message).toBe('localized:com_ui_memory_save_error');
  });

  it('falls back when there is no response', () => {
    expect(getMemoryApiErrorMessage(new Error('Request failed'), localize)).toBe(
      'localized:com_ui_memory_save_error',
    );
  });
});
