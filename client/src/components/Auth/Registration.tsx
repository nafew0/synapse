import React, { useContext, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Lock, Mail } from 'lucide-react';
import { Turnstile } from '@marsidev/react-turnstile';
import { useNavigate, useOutletContext, useLocation } from 'react-router-dom';
import { useRegisterUserMutation } from 'librechat-data-provider/react-query';
import { ThemeContext, FieldMessage, Spinner, Button, isDark } from '@librechat/client';
import { loginPage, resolveAppUrl, REGISTRATION_NOT_READY_CODE } from 'librechat-data-provider';
import type { TRegisterUser, TError } from 'librechat-data-provider';
import type { TLoginLayoutContext } from '~/common';
import { getErrorInfo, getErrorMessage } from '~/utils/errors';
import { useLocalize, TranslationKeys } from '~/hooks';
import SocialLoginRender from './SocialLoginRender';
import { AUTH_EMAIL_MAX_LENGTH } from '~/utils';
import AuthStatus, { AuthLink } from './Status';
import { ErrorMessage } from './ErrorMessage';
import LegalConsent from './LegalConsent';
import AuthField from './AuthField';

/** The handle is chosen on this form, not recalled, so it must not advertise itself as the
 *  credential identifier: `autocomplete="username"` is what makes password managers drop the
 *  saved email address into it. */
const AUTOCOMPLETE_BY_FIELD: Record<string, string> = { username: 'nickname' };

/** Statuses whose meaning is specific to registration; anything else uses the generic message. */
const REGISTRATION_ERROR_KEYS: Partial<Record<number, TranslationKeys>> = {
  400: 'com_auth_error_create',
  403: 'com_auth_error_email_not_allowed',
  404: 'com_auth_error_create',
  409: 'com_auth_error_username_taken',
};

/** Localized registration failure; the server's own message is never shown. */
export function getRegistrationError(
  error: unknown,
  localize: (key: TranslationKeys) => string,
): string {
  if ((error as TError)?.response?.data?.code === REGISTRATION_NOT_READY_CODE) {
    return localize('com_auth_error_register_not_ready');
  }
  const { status } = getErrorInfo(error);
  const key = status != null ? REGISTRATION_ERROR_KEYS[status] : undefined;
  return key ? localize(key) : getErrorMessage(error, localize, 'com_auth_error_create');
}

const Registration: React.FC = () => {
  const navigate = useNavigate();
  const localize = useLocalize();
  const { theme } = useContext(ThemeContext);
  const { startupConfig, startupConfigError } = useOutletContext<TLoginLayoutContext>();

  const {
    watch,
    trigger,
    register,
    setValue,
    getValues,
    handleSubmit,
    formState: { errors },
  } = useForm<TRegisterUser>({ mode: 'onChange' });
  const password = watch('password');

  /** The confirmation only revalidates on its own change, so recheck it when the password moves. */
  useEffect(() => {
    if (!getValues('confirm_password')) {
      return;
    }
    trigger('confirm_password');
  }, [getValues, password, trigger]);
  const [invitedEmail, setInvitedEmail] = useState<string | null>(null);

  const [errorMessage, setErrorMessage] = useState<string>('');
  /** Why the invitation link itself is unusable, known before any submission is attempted. */
  const [inviteError, setInviteError] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);

  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const token = queryParams.get('token');
  const validTheme = isDark(theme) ? 'dark' : 'light';

  /** An invitation is addressed to one person: prefill what the administrator
   *  already supplied and pin the address, so the account cannot be created for
   *  someone other than the invitee. The server enforces this regardless. */
  useEffect(() => {
    if (!token) {
      return;
    }
    let cancelled = false;
    fetch(resolveAppUrl(`/api/auth/invite/${encodeURIComponent(token)}`))
      .then(async (response) => ({
        ok: response.ok,
        invite: await response.json().catch(() => null),
      }))
      .then(({ ok, invite }) => {
        if (cancelled) {
          return;
        }
        if (!ok) {
          setInviteError(
            localize(
              invite?.status === 'not_found'
                ? 'com_auth_invite_not_found'
                : 'com_auth_invite_unusable',
            ),
          );
          return;
        }
        if (!invite?.email) {
          return;
        }
        setInvitedEmail(invite.email);
        setValue('email', invite.email, { shouldValidate: true });
        if (invite.name) {
          setValue('name', invite.name, { shouldValidate: true });
        }
      })
      .catch(() => {
        /** Prefill is a convenience; registration still validates the token. */
      });
    return () => {
      cancelled = true;
    };
  }, [localize, setValue, token]);

  // only require captcha if we have a siteKey
  const requireCaptcha = Boolean(startupConfig?.turnstile?.siteKey);

  const registerUser = useRegisterUserMutation({
    onMutate: () => {
      setIsSubmitting(true);
    },
    onSuccess: () => {
      setIsSubmitting(false);
      /** Without email verification, or through an invitation, the new account is usable already. */
      if (!startupConfig?.emailEnabled || token) {
        navigate('/c/new', { replace: true });
      }
    },
    onError: (error: unknown) => {
      setIsSubmitting(false);
      setErrorMessage(getRegistrationError(error, localize));
    },
  });

  const renderInput = (
    id: 'name' | 'email' | 'username' | 'password' | 'confirm_password',
    label: TranslationKeys,
    type: 'text' | 'email' | 'password',
    validation: object,
    readOnly = false,
  ) => {
    const fieldLabel = localize(label);
    const field = register(id, validation);
    const errorId = `${id}-error`;
    const fieldError = errors[id]?.message ? String(errors[id]?.message) : undefined;

    return (
      <div>
        <AuthField
          id={id}
          type={type}
          label={fieldLabel}
          autoComplete={type === 'password' ? 'new-password' : (AUTOCOMPLETE_BY_FIELD[id] ?? id)}
          {...field}
          readOnly={readOnly}
          aria-readonly={readOnly || undefined}
          aria-invalid={!!errors[id]}
          aria-describedby={fieldError ? errorId : undefined}
          className={readOnly ? 'cursor-not-allowed' : undefined}
          data-testid={id}
        />
        <FieldMessage id={errorId} message={fieldError} className="mt-1" />
      </div>
    );
  };

  if (startupConfigError || startupConfig == null) {
    return null;
  }

  const back = <AuthLink href={loginPage()}>{localize('com_auth_back_to_sign_in')}</AuthLink>;

  /** An invitation link still creates an account while open sign-up is off. */
  if (startupConfig.registrationEnabled === false && !token) {
    return (
      <AuthStatus
        icon={Lock}
        title={localize('com_auth_registration_closed')}
        description={localize('com_auth_registration_closed_description')}
      >
        <Button
          type="button"
          variant="submit"
          shape="soft"
          size="auth"
          className="w-full"
          onClick={() => navigate('/login')}
        >
          {localize('com_auth_back_to_sign_in')}
        </Button>
      </AuthStatus>
    );
  }

  if (registerUser.isSuccess && startupConfig.emailEnabled && !token) {
    return (
      <AuthStatus
        icon={Mail}
        announce
        title={localize('com_auth_check_email')}
        description={localize('com_auth_registration_link_sent', {
          0: registerUser.variables?.email ?? '',
        })}
      >
        {back}
      </AuthStatus>
    );
  }

  return (
    <div className="flex w-full flex-col gap-5">
      {inviteError && <ErrorMessage>{inviteError}</ErrorMessage>}
      {errorMessage && <ErrorMessage data-testid="registration-error">{errorMessage}</ErrorMessage>}
      <form
        className="flex flex-col gap-3"
        aria-label="Registration form"
        method="POST"
        onSubmit={handleSubmit((data: TRegisterUser) =>
          registerUser.mutate({ ...data, token: token ?? undefined }),
        )}
      >
        {renderInput('name', 'com_auth_full_name', 'text', {
          required: localize('com_auth_name_required'),
          minLength: {
            value: 3,
            message: localize('com_auth_name_min_length'),
          },
          maxLength: {
            value: 80,
            message: localize('com_auth_name_max_length'),
          },
        })}
        {renderInput('username', 'com_auth_username', 'text', {
          minLength: {
            value: 2,
            message: localize('com_auth_username_min_length'),
          },
          maxLength: {
            value: 80,
            message: localize('com_auth_username_max_length'),
          },
        })}
        {renderInput(
          'email',
          'com_auth_email_address',
          'email',
          {
            required: localize('com_auth_email_required'),
            minLength: {
              value: 1,
              message: localize('com_auth_email_min_length'),
            },
            maxLength: {
              value: AUTH_EMAIL_MAX_LENGTH,
              message: localize('com_auth_email_max_length_limit', { 0: AUTH_EMAIL_MAX_LENGTH }),
            },
            pattern: {
              value: /\S+@\S+\.\S+/,
              message: localize('com_auth_email_pattern'),
            },
          },
          invitedEmail != null,
        )}
        {renderInput('password', 'com_auth_password', 'password', {
          required: localize('com_auth_password_required'),
          minLength: {
            value: startupConfig?.minPasswordLength || 8,
            message: localize('com_auth_password_min_length'),
          },
          maxLength: {
            value: 128,
            message: localize('com_auth_password_max_length'),
          },
        })}
        {renderInput('confirm_password', 'com_auth_password_confirm', 'password', {
          validate: (value: string) =>
            value === password || localize('com_auth_password_not_match'),
        })}

        {startupConfig?.turnstile?.siteKey && (
          <div className="flex justify-center">
            <Turnstile
              siteKey={startupConfig.turnstile.siteKey}
              options={{
                ...startupConfig.turnstile.options,
                theme: validTheme,
              }}
              onSuccess={(token) => setTurnstileToken(token)}
              onError={() => setTurnstileToken(null)}
              onExpire={() => setTurnstileToken(null)}
            />
          </div>
        )}

        <Button
          disabled={
            Object.keys(errors).length > 0 || isSubmitting || (requireCaptcha && !turnstileToken)
          }
          type="submit"
          aria-label="Submit registration"
          variant="submit"
          shape="soft"
          size="auth"
          className="mt-2 w-full"
        >
          {isSubmitting ? (
            <Spinner aria-label={localize('com_ui_submitting')} />
          ) : (
            localize('com_auth_create_account_submit')
          )}
        </Button>

        {/* Under the button it is agreed to, and read before the account is
                created; the auth layout drops its footer bar in exchange. */}
        <LegalConsent startupConfig={startupConfig} className="mt-0" />
      </form>
      <SocialLoginRender startupConfig={startupConfig} hasForm />

      <p className="text-text-secondary mt-3 text-center text-sm">
        {localize('com_auth_already_have_account')}{' '}
        <AuthLink href={loginPage()}>{localize('com_auth_sign_in')}</AuthLink>
      </p>
    </div>
  );
};

export default Registration;
