import { createElement } from 'react';
import { Brain, MessageSquare } from 'lucide-react';
import { SettingsTabValues } from 'librechat-data-provider';
import { GearIcon, DataIcon, UserIcon, SpeechIcon } from '@librechat/client';
import type { ComponentType, ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';

export type SettingsTab =
  | SettingsTabValues.GENERAL
  | SettingsTabValues.CHAT
  | SettingsTabValues.SPEECH
  | SettingsTabValues.LANGFUSE
  | SettingsTabValues.DATA
  | SettingsTabValues.MEMORIES
  | SettingsTabValues.ACCOUNT;

export type SectionId =
  | 'appearance'
  | 'layout'
  | 'accessibility'
  | 'admin'
  | 'sending'
  | 'commands'
  | 'messages'
  | 'conversations'
  | 'prompts'
  | 'stt'
  | 'tts'
  | 'memory'
  | 'saved'
  | 'codeExecution'
  | 'data'
  | 'apiKeys'
  | 'langfuse'
  | 'danger'
  | 'profile'
  | 'security'
  | 'plan'
  | 'billing';

export interface SettingsContextValue {
  balanceEnabled: boolean;
  /** True when a usage policy applies to this member — independent of
   *  `balanceEnabled`, since quota and the credit ledger are different units
   *  and only one is ever shown. */
  quotaEnabled: boolean;
  /** The member's quota is metered in credits, so Plan & usage shows it rather than the token rows. */
  quotaInCredits: boolean;
  hasAnyPersonalizationFeature: boolean;
  hasMemoryOptOut: boolean;
  /** The member can use and read memories, so their saved ones are listed. */
  hasMemoryAccess: boolean;
  hasStatefulCodeSessions: boolean;
  hasRemoteAgents: boolean;
  hasUserProvidedEndpoints: boolean;
  hasMultiConvo: boolean;
  hasPrompts: boolean;
  isLocalProvider: boolean;
  twoFactorEnabled: boolean;
  allowAccountDeletion: boolean;
  langfuseConnectionAccess: boolean;
  adminPanelURL: string;
}

export interface SettingEntry {
  id: string;
  tab: SettingsTab;
  section: SectionId;
  labelKey: TranslationKeys;
  keywords?: string[];
  Component: ComponentType;
  show?: (ctx: SettingsContextValue) => boolean;
}

export interface SectionMeta {
  id: SectionId;
  labelKey: TranslationKeys;
  icon?: ReactNode;
  danger?: boolean;
}

export interface TabMeta {
  id: SettingsTab;
  labelKey: TranslationKeys;
  icon: ReactNode;
  sections: SectionMeta[];
  show?: (ctx: SettingsContextValue) => boolean;
}

function createLangfuseIcon(className: string): ReactNode {
  return createElement('span', {
    className: `${className} inline-block shrink-0 bg-current`,
    'aria-hidden': true,
    style: {
      WebkitMask: 'url(/assets/langfuse-icon-monochrome.svg) center / contain no-repeat',
      mask: 'url(/assets/langfuse-icon-monochrome.svg) center / contain no-repeat',
    },
  });
}

export const TABS: TabMeta[] = [
  {
    id: SettingsTabValues.GENERAL,
    labelKey: 'com_nav_setting_general',
    icon: createElement(GearIcon),
    sections: [
      { id: 'appearance', labelKey: 'com_ui_settings_section_appearance' },
      { id: 'layout', labelKey: 'com_ui_settings_section_layout' },
      { id: 'accessibility', labelKey: 'com_ui_settings_section_accessibility' },
      { id: 'admin', labelKey: 'com_ui_settings_section_admin' },
    ],
  },
  {
    id: SettingsTabValues.CHAT,
    labelKey: 'com_nav_setting_chat',
    icon: createElement(MessageSquare, { className: 'icon-sm', 'aria-hidden': true }),
    sections: [
      { id: 'sending', labelKey: 'com_ui_settings_section_sending' },
      { id: 'commands', labelKey: 'com_ui_settings_section_commands' },
      { id: 'messages', labelKey: 'com_ui_settings_section_messages' },
      { id: 'conversations', labelKey: 'com_ui_settings_section_conversations' },
      { id: 'prompts', labelKey: 'com_ui_settings_section_prompts' },
    ],
  },
  {
    id: SettingsTabValues.SPEECH,
    labelKey: 'com_nav_setting_speech',
    icon: createElement(SpeechIcon, { className: 'icon-sm' }),
    sections: [
      { id: 'stt', labelKey: 'com_ui_settings_section_stt' },
      { id: 'tts', labelKey: 'com_ui_settings_section_tts' },
    ],
  },
  {
    id: SettingsTabValues.LANGFUSE,
    labelKey: 'com_ui_settings_tab_langfuse',
    icon: createLangfuseIcon('h-4 w-4'),
    sections: [
      {
        id: 'langfuse',
        labelKey: 'com_ui_settings_section_langfuse',
        icon: createLangfuseIcon('h-3.5 w-3.5'),
      },
    ],
    show: (ctx) => ctx.langfuseConnectionAccess,
  },
  {
    id: SettingsTabValues.DATA,
    labelKey: 'com_ui_settings_tab_data',
    icon: createElement(DataIcon),
    sections: [
      { id: 'codeExecution', labelKey: 'com_ui_settings_section_code_execution' },
      { id: 'data', labelKey: 'com_ui_settings_section_data' },
      { id: 'apiKeys', labelKey: 'com_ui_settings_section_api_keys' },
      { id: 'danger', labelKey: 'com_ui_settings_section_danger_zone', danger: true },
    ],
  },
  {
    id: SettingsTabValues.MEMORIES,
    labelKey: 'com_ui_memories',
    icon: createElement(Brain, { className: 'icon-sm', 'aria-hidden': true }),
    sections: [
      { id: 'memory', labelKey: 'com_ui_settings_section_memory' },
      { id: 'saved', labelKey: 'com_ui_memories_all' },
    ],
    show: (ctx) => ctx.hasMemoryAccess || ctx.hasMemoryOptOut,
  },
  {
    id: SettingsTabValues.ACCOUNT,
    labelKey: 'com_nav_setting_account',
    icon: createElement(UserIcon),
    sections: [
      { id: 'profile', labelKey: 'com_ui_settings_section_profile' },
      { id: 'plan', labelKey: 'com_ui_plan_usage' },
      { id: 'security', labelKey: 'com_ui_settings_section_security' },
      { id: 'billing', labelKey: 'com_ui_settings_section_billing' },
      { id: 'danger', labelKey: 'com_ui_settings_section_danger_zone', danger: true },
    ],
  },
];
