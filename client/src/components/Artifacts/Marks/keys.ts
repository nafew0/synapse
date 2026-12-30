import type { FileVersionCheckSkip } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';

/** Why what changed in a version was not checked. */
export const SKIP_KEYS: Record<FileVersionCheckSkip, TranslationKeys> = {
  too_large: 'com_ui_mark_unchecked_too_large',
  unsupported: 'com_ui_mark_unchecked_unsupported',
  unreadable: 'com_ui_mark_unchecked_unreadable',
  timeout: 'com_ui_mark_unchecked_timeout',
  no_previous: 'com_ui_mark_unchecked_no_previous',
  failed: 'com_ui_mark_unchecked_failed',
};
