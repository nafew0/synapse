import { useLayoutEffect, useRef, useState } from 'react';
import { ThemeSelector, useTheme, isDark } from '@librechat/client';
import type { TStartupConfig } from 'librechat-data-provider';
import type { CSSProperties, ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import { ErrorMessage } from '~/components/Auth/ErrorMessage';
import { hasPublishedPolicies } from '~/utils/policies';
import SocialLoginRender from './SocialLoginRender';
import NetworkBackground from './NetworkBackground';
import { BlinkAnimation } from './BlinkAnimation';
import { withBasePath } from '~/utils/redirect';
import Logo from '~/components/Brand/Logo';
import LegalConsent from './LegalConsent';
import { useLocalize } from '~/hooks';
import { Banner } from '../Banners';
import Footer from './Footer';
import { cn } from '~/utils';

/** Rem height each screen settles at with the default theme and no providers, passkeys or policy
 *  links. The card is placed from a settled height and the viewport, never from its live one:
 *  `justify-center` moves it whenever that height changes (the form mounting once `/api/config`
 *  resolves, an error mounting below it), which shifted the heading by up to 260px. This table
 *  places it until the config has loaded. Screens match in order, and sign-in is the default. */
const SETTLED: ReadonlyArray<readonly [string, number]> = [
  ['2fa/setup', 27.5],
  ['login/2fa', 18.5],
  ['register', 36],
  ['forgot-password', 17],
  ['reset-password', 18.75],
];
const DEFAULT_REM = 22.5;
/** The footer below the card: its margins (`m-4`), links and, on sign-in, the copyright line. The
 *  brand mark sits inside the card. */
const CHROME_REM = 6;
/** What the table cannot know (provider and passkey buttons, a consent sentence, a deployment
 *  without the email form) is in the card the loaded config renders, so that card is measured once,
 *  as it mounts, and placed from its own height. A card within this many rem of its table keeps the
 *  table: that is how far a screen drifts with the viewport width, and moving the heading for it
 *  would only make it twitch when the config lands. */
const NOISE_REM = 2.5;

type AuthLayoutProps = {
  children: ReactNode;
  header: ReactNode;
  isFetching: boolean;
  startupConfig: TStartupConfig | null | undefined;
  startupConfigError: unknown | null | undefined;
  pathname: string;
  error: TranslationKeys | null;
};

function AuthLayout({
  children,
  header,
  isFetching,
  startupConfig,
  startupConfigError,
  pathname,
  error,
}: AuthLayoutProps) {
  const localize = useLocalize();
  const { theme } = useTheme();
  const dark = isDark(theme);
  const cardRef = useRef<HTMLElement>(null);
  const [measured, setMeasured] = useState<number | null>(null);
  const hasStartupConfigError = startupConfigError !== null && startupConfigError !== undefined;
  const isInitialLoading = isFetching && startupConfig == null;
  const isRegister = pathname.includes('register');
  const isLogin = !pathname.includes('2fa') && pathname.includes('login');
  const showsSocialLogin = isLogin || isRegister;
  const appTitle = startupConfig?.appTitle || 'Synapse';
  /** A deployment's own logo (`interface.logo`, `APP_LOGO_URL`) replaces the BdREN wordmark on the
   *  sign-in card; without one the card keeps the BdREN brand. */
  const hasConfiguredLogo =
    !!startupConfig?.interface?.logo?.url ||
    (startupConfig == null &&
      typeof window !== 'undefined' &&
      !!window.__LIBRECHAT_CONFIG__?.logoUrl);
  /** Both ways in state it, rather than the layout guessing which of them can
   *  create an account. That guess is not available here: account creation
   *  also happens on a first provider sign-in, on a first LDAP sign-in through
   *  the ordinary form, and is gated server-side by ALLOW_SOCIAL_REGISTRATION,
   *  which the startup payload does not carry. The sentence is about
   *  continuing, which is what both screens do, and it names the same policies
   *  the footer bar linked, so a screen states them once. */
  const hasPolicies = hasPublishedPolicies(startupConfig);
  /** Registration states it under its own submit button, where it is read
   *  before the account is created rather than below however many provider
   *  buttons a deployment configured, and it keeps that form mounted once the
   *  config has loaded without error so a background refetch neither clears
   *  fields nor swaps the sentence for the footer bar. The login screen has no
   *  submit button of its own to sit under, so there the layout states it below
   *  the providers for as long as it knows the policies. */
  const registrationStatesConsent =
    isRegister && hasPolicies && !hasStartupConfigError && startupConfig != null;
  const statesConsentBelowProviders = isLogin && hasPolicies;
  /** The policy links leave the footer exactly when the sentence is on the screen, so a
   *  reader never meets both and never meets neither. The branded sign-in footer stays for its
   *  help link and copyright line. */
  const statesConsent = registrationStatesConsent || statesConsentBelowProviders;
  const isTwoFactorSetup = pathname === '/login/2fa/setup';
  const table = SETTLED.find(([screen]) => pathname.includes(screen))?.[1] ?? DEFAULT_REM;
  const settled = measured != null && Math.abs(measured - table) > NOISE_REM ? measured : table;
  const offset = `max(2rem, calc((100svh - ${CHROME_REM + settled}rem) / 2))`;
  const isLoaded = startupConfig != null;
  /** Before paint, so the first frame with the loaded card is already centered. It is read when the
   *  screen changes or the config first loads and not followed afterwards: a refetch, or an error
   *  mounting below the form, must not move the heading. */
  useLayoutEffect(() => {
    const height = cardRef.current?.getBoundingClientRect().height ?? 0;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    setMeasured(isLoaded && height > 0 ? height / rem : null);
  }, [pathname, isLoaded]);

  const renderRouteError = () => {
    if (error === 'com_auth_error_invalid_reset_token') {
      return (
        <ErrorMessage className="mt-4">
          {localize('com_auth_error_invalid_reset_token')}{' '}
          <a
            className="text-accent-primary font-semibold hover:underline"
            href={withBasePath('/forgot-password')}
          >
            {localize('com_auth_click_here')}
          </a>{' '}
          {localize('com_auth_to_try_again')}
        </ErrorMessage>
      );
    } else if (error != null && error) {
      return <ErrorMessage className="mt-4">{localize(error)}</ErrorMessage>;
    }
    return null;
  };

  const heading = (className: string) =>
    hasStartupConfigError ? (
      <ErrorMessage className="mt-0">{localize('com_auth_error_login_server')}</ErrorMessage>
    ) : (
      header && <h1 className={cn('font-semibold select-none', className)}>{header}</h1>
    );

  const providers = showsSocialLogin && (
    <SocialLoginRender startupConfig={startupConfig} showPasskey={isLogin} immersive={isLogin} />
  );

  return (
    <div
      className={cn(
        'lc-auth-login-page relative flex min-h-screen flex-col',
        isLogin ? 'bg-auth-background font-theme-ui' : 'bg-surface-primary',
      )}
    >
      {isLogin ? (
        <img
          src="/assets/auth-network-background.png"
          className={cn(
            'pointer-events-none fixed inset-0 h-full w-full object-cover',
            !dark && 'lc-auth-network-background-light',
          )}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
      ) : (
        <NetworkBackground />
      )}
      <div className="relative z-10">
        <Banner />
      </div>
      <div className="absolute inset-s-0 bottom-0 z-20 md:m-4">
        <ThemeSelector />
      </div>

      <main
        className="relative z-10 flex grow flex-col items-center justify-start px-4 pt-(--auth-top) pb-16 sm:px-6"
        style={{ '--auth-top': offset } as CSSProperties}
      >
        {isLogin ? (
          <section
            ref={cardRef}
            className="lc-auth-login-card rounded-theme-surface-lg border-auth-border/50 bg-auth-surface/90 grid w-full max-w-6xl overflow-hidden border shadow-2xl backdrop-blur-xl lg:min-h-[44rem] lg:grid-cols-[minmax(0,0.94fr)_minmax(0,1.06fr)]"
            aria-label={localize('com_auth_login_card')}
          >
            <div className="lc-auth-brand-panel border-auth-border/40 flex flex-col items-center justify-center border-b px-6 py-9 lg:border-e lg:border-b-0 lg:px-12 lg:py-12">
              <BlinkAnimation active={isInitialLoading}>
                {hasConfiguredLogo ? (
                  <Logo className="h-36 w-36 lg:h-52 lg:w-52" titleFallback />
                ) : (
                  <img
                    src={dark ? '/assets/logo_white.svg' : '/assets/logo_bdren_v1.svg'}
                    className="h-36 w-36 lg:h-52 lg:w-52"
                    alt={localize('com_ui_logo', { 0: appTitle })}
                    draggable={false}
                  />
                )}
              </BlinkAnimation>
              <p className="text-auth-muted mt-8 max-w-sm text-center text-2xl leading-7">
                {localize('com_auth_brand_tagline')}
              </p>
            </div>

            <div className="lc-auth-form-panel flex w-full flex-col justify-center px-6 py-9 sm:px-10 lg:px-16 lg:py-12">
              {heading(
                'text-auth-text text-center text-3xl tracking-tight sm:text-4xl lg:text-start',
              )}
              {!hasStartupConfigError && header && (
                <p className="text-auth-muted mt-2 text-center text-base lg:text-start">
                  {localize('com_auth_sign_in_continue', { 0: appTitle })}
                </p>
              )}
              {children}
              {!hasStartupConfigError && renderRouteError()}
              {providers}
              {statesConsentBelowProviders && <LegalConsent startupConfig={startupConfig} />}
            </div>
          </section>
        ) : (
          <section
            ref={cardRef}
            className={cn(
              'border-border-light bg-surface-primary overflow-hidden rounded-2xl border px-6 py-8 shadow-xl lg:px-10',
              isTwoFactorSetup
                ? 'w-11/12 max-w-lg'
                : 'w-authPageWidth max-w-full sm:max-w-md lg:w-full lg:max-w-3xl',
            )}
          >
            <div className="flex flex-col items-center gap-6 lg:flex-row lg:items-center lg:gap-10">
              <div className="lg:border-border-light flex flex-col items-center gap-4 lg:w-2/5 lg:border-e lg:pe-8">
                <BlinkAnimation active={isInitialLoading}>
                  <div className="flex h-24 w-24 items-center justify-center">
                    <Logo className="h-full w-full" titleFallback />
                  </div>
                </BlinkAnimation>
                <span className="text-text-primary text-center text-2xl leading-tight font-semibold">
                  {appTitle}
                </span>
              </div>
              <div className="w-full lg:w-3/5">
                {heading('text-text-primary mb-4 text-center text-3xl lg:text-start')}
                {children}
                {!hasStartupConfigError && renderRouteError()}
                {providers}
              </div>
            </div>
          </section>
        )}
      </main>
      {(!statesConsent || isLogin) && (
        <div className="relative z-10">
          <Footer startupConfig={startupConfig} immersive={isLogin} showPolicies={!statesConsent} />
        </div>
      )}
    </div>
  );
}

export default AuthLayout;
