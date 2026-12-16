import { atom } from 'recoil';
import type { TQuotaExceeded } from '~/components/Messages/Content/QuotaNotice';
import type { SettingsTab } from '~/components/Nav/Settings/types';
import { atomWithLocalStorage } from './utils';

const queriesEnabled = atom<boolean>({
  key: 'queriesEnabled',
  default: true,
});

const showShortcutsDialog = atom<boolean>({
  key: 'showShortcutsDialog',
  default: false,
});

/**
 * Requests the settings dialog open on a given tab, from anywhere in the app.
 * `Nav/Settings` hands it to its own open target and clears it, so chat messages can
 * stay on Recoil like `showShortcutsDialog`. `null` means no request is pending.
 */
const requestedSettingsTab = atom<SettingsTab | null>({
  key: 'requestedSettingsTab',
  default: null,
});

/**
 * A usage-limit refusal that just arrived in this session, so the upgrade dialog can open
 * once for it. Set only from the live error path: reloaded messages never open it.
 */
const quotaUpgradePrompt = atom<TQuotaExceeded | null>({
  key: 'quotaUpgradePrompt',
  default: null,
});

export type KeyboardDeleteTarget = {
  conversationId: string;
  title: string;
};

const keyboardDeleteTarget = atom<KeyboardDeleteTarget | null>({
  key: 'keyboardDeleteTarget',
  default: null,
});

export type ShortcutOverride = {
  mac: string | null;
  other: string | null;
};

const customShortcuts = atomWithLocalStorage<Record<string, ShortcutOverride>>(
  'customKeyboardShortcuts',
  {},
);

/** When false, no keyboard shortcut fires and the UI stops advertising them. */
const shortcutsEnabled = atomWithLocalStorage<boolean>('keyboardShortcutsEnabled', true);

export default {
  queriesEnabled,
  showShortcutsDialog,
  requestedSettingsTab,
  quotaUpgradePrompt,
  keyboardDeleteTarget,
  customShortcuts,
  shortcutsEnabled,
};
