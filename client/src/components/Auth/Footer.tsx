import type { TStartupConfig } from 'librechat-data-provider';
import { getLinkAttributes } from '~/utils/links';
import { policyUrls } from '~/utils/policies';
import { useLocalize } from '~/hooks';

type FooterProps = {
  startupConfig: TStartupConfig | null | undefined;
  immersive?: boolean;
  /** False where the screen already states the consent that links the same policies. */
  showPolicies?: boolean;
};

function Footer({ startupConfig, immersive = false, showPolicies = true }: FooterProps) {
  const localize = useLocalize();
  if (!startupConfig) {
    return null;
  }

  /** Read the way the consent reads them, so a blank url is not a policy on one
   *  screen and a link back to this page on another. */
  const { privacyPolicyUrl, termsOfServiceUrl } = policyUrls(startupConfig);
  const privacyPolicy = startupConfig.interface?.privacyPolicy;
  const termsOfService = startupConfig.interface?.termsOfService;
  const helpAndFaqURL = startupConfig.helpAndFaqURL;
  const appTitle = startupConfig.appTitle || 'Synapse';
  const linkClassName = immersive
    ? 'text-sm text-auth-muted transition-colors duration-theme-normal hover:text-accent-primary focus:text-accent-primary'
    : 'text-sm text-accent-primary underline decoration-transparent transition-colors duration-theme-normal hover:text-accent-primary-hover hover:decoration-accent-primary-hover focus:text-accent-primary-hover focus:decoration-accent-primary-hover';

  return (
    <footer
      className={`m-4 flex flex-col items-center justify-center gap-3 ${
        immersive ? 'text-auth-muted' : 'text-text-secondary'
      }`}
      role="contentinfo"
    >
      <nav className="flex flex-wrap items-center justify-center gap-x-7 gap-y-2">
        {showPolicies && privacyPolicyUrl != null && (
          <a
            className={linkClassName}
            href={privacyPolicyUrl}
            {...getLinkAttributes(privacyPolicy?.openNewTab)}
          >
            {localize('com_ui_privacy_policy')}
          </a>
        )}
        {showPolicies && termsOfServiceUrl != null && (
          <a
            className={linkClassName}
            href={termsOfServiceUrl}
            {...getLinkAttributes(termsOfService?.openNewTab)}
          >
            {localize('com_ui_terms_of_service')}
          </a>
        )}
        {helpAndFaqURL && (
          <a className={linkClassName} href={helpAndFaqURL} rel="noreferrer">
            {localize('com_ui_help_center')}
          </a>
        )}
      </nav>
      {immersive && (
        <p className="text-center text-sm">
          {localize('com_auth_copyright', {
            0: new Date().getFullYear(),
            1: appTitle,
          })}
        </p>
      )}
    </footer>
  );
}

export default Footer;
