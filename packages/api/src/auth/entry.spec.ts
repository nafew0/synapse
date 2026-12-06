import express from 'express';
import request from 'supertest';
import type { SsoEntrySettings } from './entry';
import { SSO_ENTRY_COOKIE, readSsoEntry, createSsoEntryRedirect } from './entry';

const openid = {
  OPENID_CLIENT_ID: 'synapse',
  OPENID_ISSUER: 'https://auth.bdren.test',
  OPENID_SESSION_SECRET: 'secret',
  DOMAIN_SERVER: 'https://chat.bdren.test/',
};
const on: SsoEntrySettings = { enabled: true, target: 'https://chat.bdren.test/oauth/openid' };

function appWith(settings: SsoEntrySettings) {
  const app = express();
  app.use((req, _res, next) => {
    const pairs = (req.headers.cookie ?? '').split(';').filter(Boolean);
    req.cookies = Object.fromEntries(pairs.map((pair) => pair.trim().split('=')));
    next();
  });
  app.use(
    createSsoEntryRedirect(() => settings),
    (_req, res) => {
      res.status(200).send('app');
    },
  );
  return app;
}

describe('readSsoEntry', () => {
  it('is on with OpenID configured and SSO-only on', () => {
    expect(readSsoEntry({ ...openid, BDREN_ISSUER: 'https://auth.bdren.test' })).toEqual(on);
  });

  it('is on with OPENID_AUTO_REDIRECT and starts at a relative path without DOMAIN_SERVER', () => {
    const { DOMAIN_SERVER: _unused, ...env } = openid;
    expect(readSsoEntry({ ...env, OPENID_AUTO_REDIRECT: 'true' })).toEqual({
      enabled: true,
      target: '/oauth/openid',
    });
  });

  it('is off without auto-redirect or without a complete OpenID setup', () => {
    expect(readSsoEntry(openid).enabled).toBe(false);
    expect(readSsoEntry({ OPENID_AUTO_REDIRECT: 'true', DOMAIN_SERVER: 'x' }).enabled).toBe(false);
    expect(
      readSsoEntry({
        ...openid,
        BDREN_ISSUER: 'https://auth.bdren.test',
        BDREN_SSO_ONLY: 'false',
      }).enabled,
    ).toBe(false);
  });
});

describe('createSsoEntryRedirect', () => {
  it.each(['/', '/login', '/c/new', '/login/'])(
    'sends a signed-out visit to %s straight to the sign-in',
    async (path) => {
      const res = await request(appWith(on)).get(path);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(on.target);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['set-cookie']?.[0]).toMatch(
        new RegExp(`^${SSO_ENTRY_COOKIE}=1;.*HttpOnly.*Secure.*SameSite=Lax`),
      );
    },
  );

  it.each([
    ['a session', 'refreshToken=abc'],
    ['an OpenID session', 'token_provider=openid'],
    ['a sign-in started in the last minutes', `${SSO_ENTRY_COOKIE}=1`],
  ])('loads the app for a browser with %s', async (_name, cookie) => {
    const res = await request(appWith(on)).get('/').set('Cookie', cookie);
    expect(res.status).toBe(200);
  });

  it.each([
    '/login?redirect=false',
    '/login?error=auth_failed',
    '/login?redirect_to=%2Fc%2Fabc',
    '/c/abc',
    '/share/xyz',
    '/agents',
  ])('loads the app for %s', async (path) => {
    const res = await request(appWith(on)).get(path);
    expect(res.status).toBe(200);
  });

  it('leaves other methods and a disabled setting alone', async () => {
    expect((await request(appWith(on)).post('/')).status).toBe(200);
    expect((await request(appWith({ ...on, enabled: false })).get('/')).status).toBe(200);
  });
});
