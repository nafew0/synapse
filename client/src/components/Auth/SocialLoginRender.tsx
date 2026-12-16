import {
  GoogleIcon,
  FacebookIcon,
  OpenIDIcon,
  GithubIcon,
  DiscordIcon,
  AppleIcon,
  SamlIcon,
} from '@librechat/client';
import type { TStartupConfig } from 'librechat-data-provider';
import PasskeySignIn from './PasskeySignIn';
import SocialButton from './SocialButton';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

function SocialLoginRender({
  startupConfig,
  immersive = false,
  /** Passkeys sign an existing account in, so they are offered on login only. */
  showPasskey = false,
}: {
  startupConfig: TStartupConfig | null | undefined;
  immersive?: boolean;
  showPasskey?: boolean;
}) {
  const localize = useLocalize();

  if (!startupConfig) {
    return null;
  }

  const providerComponents = {
    discord: startupConfig.discordLoginEnabled && (
      <SocialButton
        key="discord"
        enabled={startupConfig.discordLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="discord"
        Icon={DiscordIcon}
        label={localize('com_auth_discord_login')}
        id="discord"
        immersive={immersive}
      />
    ),
    facebook: startupConfig.facebookLoginEnabled && (
      <SocialButton
        key="facebook"
        enabled={startupConfig.facebookLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="facebook"
        Icon={FacebookIcon}
        label={localize('com_auth_facebook_login')}
        id="facebook"
        immersive={immersive}
      />
    ),
    github: startupConfig.githubLoginEnabled && (
      <SocialButton
        key="github"
        enabled={startupConfig.githubLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="github"
        Icon={GithubIcon}
        label={localize('com_auth_github_login')}
        id="github"
        immersive={immersive}
      />
    ),
    google: startupConfig.googleLoginEnabled && (
      <SocialButton
        key="google"
        enabled={startupConfig.googleLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="google"
        Icon={GoogleIcon}
        label={localize('com_auth_google_login')}
        id="google"
        immersive={immersive}
      />
    ),
    apple: startupConfig.appleLoginEnabled && (
      <SocialButton
        key="apple"
        enabled={startupConfig.appleLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="apple"
        Icon={AppleIcon}
        label={localize('com_auth_apple_login')}
        id="apple"
        immersive={immersive}
      />
    ),
    openid: startupConfig.openidLoginEnabled && (
      <SocialButton
        key="openid"
        enabled={startupConfig.openidLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="openid"
        Icon={OpenIDIcon}
        imageUrl={startupConfig.openidImageUrl}
        label={
          startupConfig.ssoOnly === true
            ? localize('com_auth_sign_in_bdren')
            : startupConfig.openidLabel
        }
        id="openid"
        immersive={immersive}
      />
    ),
    saml: startupConfig.samlLoginEnabled && (
      <SocialButton
        key="saml"
        enabled={startupConfig.samlLoginEnabled}
        serverDomain={startupConfig.serverDomain}
        oauthPath="saml"
        Icon={SamlIcon}
        imageUrl={startupConfig.samlImageUrl}
        label={startupConfig.samlLabel ? startupConfig.samlLabel : localize('com_auth_saml_login')}
        id="saml"
        immersive={immersive}
      />
    ),
  };

  const passkeyEnabled = showPasskey && startupConfig.passkeyLoginEnabled === true;
  const socialEnabled =
    startupConfig.socialLoginEnabled === true && (startupConfig.socialLogins?.length ?? 0) > 0;

  if (!passkeyEnabled && !socialEnabled) {
    return null;
  }

  return (
    <>
      {startupConfig.emailLoginEnabled && (
        <>
          <div
            className={cn(
              'relative mt-7 flex w-full items-center justify-center border-t',
              immersive ? 'border-auth-border/50' : 'border-border-medium',
            )}
          >
            <div
              className={cn(
                'absolute px-3 text-sm',
                immersive
                  ? 'bg-auth-surface text-auth-muted'
                  : 'bg-surface-primary text-text-primary',
              )}
            >
              {immersive ? localize('com_auth_or_continue') : localize('com_auth_or')}
            </div>
          </div>
          <div className="mt-7" />
        </>
      )}
      <div className="mt-2">
        <PasskeySignIn enabled={passkeyEnabled} />
        {socialEnabled &&
          startupConfig.socialLogins?.map((provider) => providerComponents[provider] || null)}
      </div>
    </>
  );
}

export default SocialLoginRender;
