import { isValidElementType } from 'react-is';
import { SettingsTabValues, isTwoFactorPolicyProvider } from 'librechat-data-provider';
import type { SettingsContextValue } from '../types';
import en from '~/locales/en/translation.json';
import { filterSettings } from '../search';
import { registry } from '../registry';
import { TABS } from '../types';

const validTabSections = new Map(TABS.map((t) => [t.id, new Set(t.sections.map((s) => s.id))]));

const settingsContext: SettingsContextValue = {
  balanceEnabled: false,
  quotaEnabled: false,
  quotaInCredits: false,
  hasAnyPersonalizationFeature: false,
  hasMemoryOptOut: false,
  hasMemoryAccess: false,
  hasStatefulCodeSessions: false,
  hasRemoteAgents: false,
  hasUserProvidedEndpoints: false,
  hasMultiConvo: false,
  hasPrompts: false,
  isLocalProvider: true,
  emailEnabled: true,
  allowNameChange: true,
  allowEmailChange: true,
  passkeyLoginEnabled: false,
  hasEventConnections: false,
  hasPullRequestConnect: false,
  isTwoFactorPolicyProvider: true,
  twoFactorEnabled: false,
  allowAccountDeletion: true,
  mascotAllowed: true,
  sessionRailAutoOpenAllowed: true,
  langfuseConnectionAccess: false,
  adminPanelURL: '',
  replyTabBadgeAllowed: true,
  replyNotificationsAllowed: true,
  replyNotificationSoundAllowed: true,
  analyticsConfigured: false,
};

const policyProviders = ['local', 'ldap', null, undefined];
const federatedProviders = ['openid', 'google', 'saml'];

const contextForProvider = (provider: string | null | undefined): SettingsContextValue => ({
  ...settingsContext,
  isTwoFactorPolicyProvider: isTwoFactorPolicyProvider(provider),
});

describe('settings registry', () => {
  it('has unique ids', () => {
    const ids = registry.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('references a valid tab and section for every entry', () => {
    for (const entry of registry) {
      const sections = validTabSections.get(entry.tab);
      expect(sections).toBeDefined();
      expect(sections!.has(entry.section)).toBe(true);
    }
  });

  it('uses label keys that exist in the English locale', () => {
    for (const entry of registry) {
      expect(en).toHaveProperty(entry.labelKey);
    }
  });

  it('has a renderable Component for every entry', () => {
    for (const entry of registry) {
      expect(isValidElementType(entry.Component)).toBe(true);
    }
  });

  it('offers display name editing only when enabled', () => {
    const entry = registry.find((setting) => setting.id === 'displayName');
    expect(entry?.show?.(settingsContext)).toBe(true);
    expect(entry?.show?.({ ...settingsContext, allowNameChange: false })).toBe(false);
  });
  describe('Memories visibility', () => {
    const tab = TABS.find((entry) => entry.id === SettingsTabValues.MEMORIES);
    const saved = registry.find((entry) => entry.id === 'savedMemories');
    const toggle = registry.find((entry) => entry.id === 'referenceSavedMemories');

    it('puts the switch and the saved list in the Memories tab', () => {
      expect(saved).toMatchObject({ tab: SettingsTabValues.MEMORIES, section: 'saved' });
      expect(toggle).toMatchObject({ tab: SettingsTabValues.MEMORIES, section: 'memory' });
    });

    it('hides the tab without any memory permission', () => {
      expect(tab?.show?.(settingsContext)).toBe(false);
    });

    it('hides the saved list from a member who can only opt out', () => {
      const ctx = { ...settingsContext, hasMemoryOptOut: true };
      expect(tab?.show?.(ctx)).toBe(true);
      expect(saved?.show?.(ctx)).toBe(false);
    });

    it('shows the saved list to a member who can read memories', () => {
      const ctx = { ...settingsContext, hasMemoryAccess: true };
      expect(tab?.show?.(ctx)).toBe(true);
      expect(saved?.show?.(ctx)).toBe(true);
    });
  });

  it('offers the analytics consent toggle only when GTM is configured', () => {
    const entry = registry.find((e) => e.id === 'analyticsConsent');
    expect(entry?.show?.(settingsContext)).toBe(false);
    expect(entry?.show?.({ ...settingsContext, analyticsConfigured: true })).toBe(true);
  });

  it('offers the session rail switch only where the deployment lets the rail show itself', () => {
    const entry = registry.find((e) => e.id === 'sessionRailAutoOpen');
    expect(entry?.show?.(settingsContext)).toBe(true);
    expect(entry?.show?.({ ...settingsContext, sessionRailAutoOpenAllowed: false })).toBe(false);
  });

  describe('setting applicability', () => {
    it.each(['usernameDisplay', 'saveBadgesState', 'advancedPrompts'])(
      'does not offer the obsolete %s control',
      (id) => {
        expect(registry.find((entry) => entry.id === id)).toBeUndefined();
      },
    );

    it('offers autoSendPrompts only with prompt access', () => {
      const entry = registry.find((setting) => setting.id === 'autoSendPrompts');
      expect(entry?.show?.(settingsContext)).toBe(false);
      expect(entry?.show?.({ ...settingsContext, hasPrompts: true })).toBe(true);
    });

    /** Synapse trims developer options and rows that do nothing in this deployment; speech
     *  engines and auto transcribe/send come from librechat.yaml only. */
    it.each([
      'about',
      'chatDirection',
      'centerFormOnLanding',
      'showScrollButton',
      'clientImageResize',
      'atCommand',
      'enableUserMsgMarkdown',
      'latexParsing',
      'showThinking',
      'smoothStreaming',
      'autoExpandTools',
      'autoScroll',
      'modularChat',
      'forkSettings',
      'alwaysMakeProd',
      'engineSTT',
      'autoTranscribeAudio',
      'decibelValue',
      'autoSendText',
      'speechInputPreset',
      'engineTTS',
      'cloudBrowserVoices',
      'playbackRate',
      'cacheTTS',
      'revokeKeys',
      'deleteCache',
    ])('does not offer the trimmed %s row', (id) => {
      expect(registry.find((entry) => entry.id === id)).toBeUndefined();
    });
  });

  describe('two-factor security visibility', () => {
    const twoFactorEntry = registry.find((entry) => entry.id === 'twoFactor');
    const backupCodesEntry = registry.find((entry) => entry.id === 'backupCodes');

    it.each(policyProviders)(
      'shows two-factor authentication for policy provider %s',
      (provider) => {
        expect(twoFactorEntry?.show?.(contextForProvider(provider))).toBe(true);
      },
    );

    it.each(federatedProviders)(
      'hides two-factor authentication for federated provider %s',
      (provider) => {
        expect(twoFactorEntry?.show?.(contextForProvider(provider))).toBe(false);
      },
    );

    it.each(policyProviders)('shows backup codes for enrolled policy provider %s', (provider) => {
      expect(
        backupCodesEntry?.show?.({ ...contextForProvider(provider), twoFactorEnabled: true }),
      ).toBe(true);
    });

    it.each(federatedProviders)(
      'hides backup codes for enrolled federated provider %s',
      (provider) => {
        expect(
          backupCodesEntry?.show?.({ ...contextForProvider(provider), twoFactorEnabled: true }),
        ).toBe(false);
      },
    );

    it.each(policyProviders)(
      'hides backup codes before enrollment for policy provider %s',
      (provider) => {
        expect(
          backupCodesEntry?.show?.({ ...contextForProvider(provider), twoFactorEnabled: false }),
        ).toBe(false);
      },
    );
  });

  it('finds moved settings in Integrations only with the relevant access', () => {
    const find = (term: string, ctx = settingsContext) =>
      filterSettings(registry, term, ctx, (key) => en[key]).map(({ entry }) => entry.tab);
    expect(find('langfuse')).toEqual([]);
    expect(find('langfuse', { ...settingsContext, langfuseConnectionAccess: true })).toEqual([
      SettingsTabValues.INTEGRATIONS,
    ]);
    expect(find('prompt sync', { ...settingsContext, langfusePromptSyncAccess: true })).toContain(
      SettingsTabValues.INTEGRATIONS,
    );
    expect(find('account links')).toContain(SettingsTabValues.INTEGRATIONS);
  });

  describe('stateful workspace default visibility', () => {
    const entry = registry.find((setting) => setting.id === 'defaultStatefulWorkspace');

    it('shows the setting when stateful code sessions are available', () => {
      expect(entry?.show?.({ ...settingsContext, hasStatefulCodeSessions: true })).toBe(true);
    });

    it('hides the setting when stateful code sessions are unavailable', () => {
      expect(entry?.show?.({ ...settingsContext, hasStatefulCodeSessions: false })).toBe(false);
    });
  });

  describe('email change visibility', () => {
    const emailChangeEntry = registry.find((entry) => entry.id === 'changeEmail');

    it('places email changes in the Account profile section', () => {
      expect(emailChangeEntry).toMatchObject({
        tab: SettingsTabValues.ACCOUNT,
        section: 'profile',
      });
    });

    it('shows email changes for local accounts when email delivery is configured', () => {
      expect(emailChangeEntry?.show?.(settingsContext)).toBe(true);
    });

    it('hides email changes for federated accounts', () => {
      expect(emailChangeEntry?.show?.({ ...settingsContext, isLocalProvider: false })).toBe(false);
    });

    it('hides email changes when email delivery is unavailable', () => {
      expect(emailChangeEntry?.show?.({ ...settingsContext, emailEnabled: false })).toBe(false);
    });

    it('hides email changes when administrators disable them', () => {
      expect(emailChangeEntry?.show?.({ ...settingsContext, allowEmailChange: false })).toBe(false);
    });
  });
});

describe('billing rows', () => {
  const shown = (ctx: Partial<SettingsContextValue>) =>
    registry
      .filter((entry) => entry.show?.({ ...settingsContext, ...ctx }) !== false)
      .map((entry) => entry.id);

  /** Quota and the credit ledger are different units — weighted billing tokens
   *  vs. real provider cost — so showing both would present two numbers that
   *  disagree with no way to tell which one blocks a request. */
  it('never shows the quota row and the credit row together', () => {
    const ids = shown({ balanceEnabled: true, quotaEnabled: true });
    expect(ids).toContain('usageQuota');
    expect(ids).not.toContain('tokenCredits');
  });

  /** The regression this guards: the quota panel was invisible because the only
   *  billing row was gated on `balanceEnabled`, which is false on a usage plan. */
  it('shows the quota row when a usage policy applies but balance is off', () => {
    const ids = shown({ balanceEnabled: false, quotaEnabled: true });
    expect(ids).toContain('usageQuota');
    expect(ids).not.toContain('tokenCredits');
  });

  it('falls back to the credit row when no usage policy applies', () => {
    const ids = shown({ balanceEnabled: true, quotaEnabled: false });
    expect(ids).toContain('tokenCredits');
    expect(ids).not.toContain('usageQuota');
  });

  it('shows neither when both are off', () => {
    const ids = shown({ balanceEnabled: false, quotaEnabled: false });
    expect(ids).not.toContain('tokenCredits');
    expect(ids).not.toContain('usageQuota');
  });

  it('shows a credit allowance under Plan & usage instead of the token rows', () => {
    const ids = shown({ balanceEnabled: false, quotaEnabled: true, quotaInCredits: true });
    expect(ids).toContain('planUsage');
    expect(ids).not.toContain('usageQuota');
  });

  it('keeps a token-policy allowance under Billing and hides Plan & usage', () => {
    const ids = shown({ balanceEnabled: false, quotaEnabled: true, quotaInCredits: false });
    expect(ids).toContain('usageQuota');
    expect(ids).not.toContain('planUsage');
  });
});
