import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isEnabled } from '~/utils';
import { readSsoOnly } from './sso';

/**
 * Server-side entry to the OpenID sign-in: a signed-out browser opening the app's landing page is
 * sent straight to the identity provider, without loading the app first. Deep links and every
 * page with a sign-in error, a `redirect=false` or a `redirect_to` still load the app, whose login
 * page handles them.
 */
export type SsoEntrySettings = {
  enabled: boolean;
  /** Where the OpenID sign-in starts. */
  target: string;
};

/** Short-lived mark set with each redirect, so a failed sign-in never bounces back here in a loop. */
export const SSO_ENTRY_COOKIE = 'sso_entry';
const SSO_ENTRY_MAX_AGE_MS = 2 * 60 * 1000;

const ENTRY_PATHS = new Set(['/', '/login', '/c/new']);
const SESSION_COOKIES = ['refreshToken', 'token_provider', SSO_ENTRY_COOKIE];
const LOGIN_PAGE_PARAMS = ['redirect', 'redirect_to', 'error'];

function isOpenIdConfigured(env: NodeJS.ProcessEnv): boolean {
  return (
    !!env.OPENID_CLIENT_ID?.trim() &&
    !!env.OPENID_ISSUER?.trim() &&
    !!env.OPENID_SESSION_SECRET?.trim()
  );
}

/** On when OpenID is configured and the login page would auto-redirect anyway (SSO-only or `OPENID_AUTO_REDIRECT`). */
export function readSsoEntry(env: NodeJS.ProcessEnv = process.env): SsoEntrySettings {
  const autoRedirect = readSsoOnly(env).enabled || isEnabled(env.OPENID_AUTO_REDIRECT);
  const server = (env.DOMAIN_SERVER ?? '').trim().replace(/\/+$/, '');
  return {
    enabled: autoRedirect && isOpenIdConfigured(env),
    target: `${server}/oauth/openid`,
  };
}

type EntryRequest = Pick<Request, 'method' | 'path' | 'query' | 'cookies'>;

export function shouldEnterSso(req: EntryRequest, settings: SsoEntrySettings): boolean {
  if (!settings.enabled || (req.method !== 'GET' && req.method !== 'HEAD')) {
    return false;
  }
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
  if (!ENTRY_PATHS.has(path)) {
    return false;
  }
  const query = req.query ?? {};
  if (LOGIN_PAGE_PARAMS.some((name) => query[name] != null)) {
    return false;
  }
  const cookies: Record<string, string | undefined> = req.cookies ?? {};
  return !SESSION_COOKIES.some((name) => !!cookies[name]);
}

export function createSsoEntryRedirect(
  read: () => SsoEntrySettings = readSsoEntry,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const settings = read();
    if (!shouldEnterSso(req, settings)) {
      next();
      return;
    }
    res.cookie(SSO_ENTRY_COOKIE, '1', {
      maxAge: SSO_ENTRY_MAX_AGE_MS,
      httpOnly: true,
      sameSite: 'lax',
      secure: settings.target.startsWith('https://'),
    });
    res.set('Cache-Control', 'no-store');
    res.redirect(302, settings.target);
  };
}
