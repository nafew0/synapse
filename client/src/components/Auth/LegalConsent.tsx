import { Trans } from 'react-i18next';
import type { TStartupConfig } from 'librechat-data-provider';
import { hasPublishedPolicies, policyUrls } from '~/utils/policies';
import { getLinkAttributes } from '~/utils/links';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** The links sit inside a sentence, so they keep an underline of their own:
 *  colour alone would be the only thing telling them apart from the text
 *  around them. They open the way each policy's `openNewTab` says, like the footer. */
const linkClassName =
  'text-text-secondary underline underline-offset-2 transition-colors hover:text-text-primary focus-visible:text-text-primary';

/** Worded for whichever policies the deployment published, so one it never
 *  wrote is never claimed to have been agreed to. */
const consentKey = (privacyPolicyUrl?: string, termsOfServiceUrl?: string) => {
  if (termsOfServiceUrl == null) {
    return 'com_auth_legal_consent_privacy';
  }
  if (privacyPolicyUrl == null) {
    return 'com_auth_legal_consent_terms';
  }
  return 'com_auth_legal_consent';
};

/**
 * The consent an account is created under, stated where it is created rather
 * than left to a link beneath the composer. It closes the auth card, so it
 * covers the registration form and the provider buttons alike: a first sign-in
 * through a provider creates an account too. Absent entirely on a deployment
 * that published neither policy.
 */
function LegalConsent({
  startupConfig,
  className,
}: {
  startupConfig: TStartupConfig | null | undefined;
  className?: string;
}) {
  const localize = useLocalize();
  const { privacyPolicyUrl, termsOfServiceUrl } = policyUrls(startupConfig);

  /** The same answer the layout uses to drop its footer bar, so the two cannot
   *  both be on the screen: it is false with nothing published, and on a
   *  deployment that collects an explicit acceptance of its own. */
  if (!hasPublishedPolicies(startupConfig)) {
    return null;
  }

  return (
    <p className={cn('text-text-tertiary mt-8 text-center text-xs leading-4.5', className)}>
      <Trans
        i18nKey={consentKey(privacyPolicyUrl, termsOfServiceUrl)}
        components={{
          privacy: (
            <a
              className={linkClassName}
              href={privacyPolicyUrl}
              {...getLinkAttributes(startupConfig?.interface?.privacyPolicy?.openNewTab)}
            >
              {localize('com_ui_privacy_policy')}
            </a>
          ),
          terms: (
            <a
              className={linkClassName}
              href={termsOfServiceUrl}
              {...getLinkAttributes(startupConfig?.interface?.termsOfService?.openNewTab)}
            >
              {localize('com_ui_terms_of_service')}
            </a>
          ),
        }}
      />
    </p>
  );
}

export default LegalConsent;
