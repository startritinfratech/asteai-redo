import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request as ExpressRequest, Response as ExpressResponse } from 'express';
import { fakeConfig, fakeDb, type Route } from '../../../test-support/fakes';
import { handshakeToken } from '../../chats/chats.gateway';
import type { TwoFactorService } from '../two-factor.service';
import { OAuthController } from './oauth.controller';
import { OAuthService } from './oauth.service';

const jwt = new JwtService({ secret: 'x'.repeat(32) });
const config = fakeConfig({
  GITHUB_CLIENT_ID: 'hid', GITHUB_CLIENT_SECRET: 'hsecret',
  OAUTH_CALLBACK_BASE_URL: 'https://api.asteai.test',
});
const twoFactor = { startLogin: async (user: { id: string }) => ({ accessToken: 'at', refreshToken: 'r.s', user }) } as unknown as TwoFactorService;

/** GitHub returns verified email addresses separately from the user profile. */
function githubHttp(emails: { email: string; verified: boolean; primary: boolean }[] = []) {
  const calls: { url: string; body?: string }[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? String(init.body) : undefined });
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'provider-token' });
    if (url === 'https://api.github.com/user') return Response.json({ id: 42, login: 'ab', name: 'A B' });
    if (url === 'https://api.github.com/user/emails') return Response.json(emails);
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;
  return { fn, calls };
}

const userRow = { id: 'u1', email: 'a@example.test', first_name: 'A', last_name: 'B', role: 'Candidate', is_banned: false, is_suspended: false, suspended_until: null };

describe('OAuthController', () => {
  it('lists only the provider name when both GitHub credentials are present', () => {
    const svc = new OAuthService(fakeDb([]).pool, config, jwt, twoFactor);
    assert.deepEqual(new OAuthController(svc, config).providers(), { providers: ['github'] });
  });

  it('omits GitHub and refuses sign-in when credentials are missing or blank', () => {
    for (const partial of [
      fakeConfig({}),
      fakeConfig({ GITHUB_CLIENT_ID: 'hid' }),
      fakeConfig({ GITHUB_CLIENT_SECRET: 'hsecret' }),
      fakeConfig({ GITHUB_CLIENT_ID: 'hid', GITHUB_CLIENT_SECRET: '   ' }),
    ]) {
      const svc = new OAuthService(fakeDb([]).pool, partial, jwt, twoFactor);
      assert.deepEqual(new OAuthController(svc, partial).providers(), { providers: [] });
      assert.throws(() => svc.start('github', '/'), NotFoundException);
    }
  });

  it('rejects Google sign-in and callbacks before handling the request', async () => {
    const controller = new OAuthController({} as OAuthService, config);
    const res = {} as ExpressResponse;
    assert.throws(() => controller.start('google', '/', undefined, res), NotFoundException);
    await assert.rejects(controller.callback('google', 'code', 'state', undefined, {} as ExpressRequest, res), NotFoundException);
  });
});

describe('OAuthService', () => {
  it('start(): GitHub gets the requested scopes, the exact callback URL, and signed state', () => {
    const svc = new OAuthService(fakeDb([]).pool, config, jwt, twoFactor);
    const { url, stateCookie } = svc.start('github', '/jobs');
    const { origin, pathname, searchParams: q } = new URL(url);
    assert.equal(origin + pathname, 'https://github.com/login/oauth/authorize');
    assert.equal(q.get('redirect_uri'), 'https://api.asteai.test/api/v1/auth/oauth/github/callback');
    assert.equal(q.get('scope'), 'read:user user:email');
    assert.equal(q.get('client_id'), 'hid');
    const saved = jwt.verify<{ state: string; provider: string; next: string }>(stateCookie);
    assert.ok(saved.state);
    assert.equal(saved.state, q.get('state'));
    assert.equal(saved.provider, 'github');
    assert.equal(saved.next, '/jobs');
  });

  it('start(): keeps a self-serve role for new accounts, and drops anything else', () => {
    const svc = new OAuthService(fakeDb([]).pool, config, jwt, twoFactor);
    assert.equal(jwt.verify<{ role: string }>(svc.start('github', '/', 'Freelancer').stateCookie).role, 'Freelancer');
    assert.equal(jwt.verify<{ role: string }>(svc.start('github', '/', 'Admin').stateCookie).role, 'Candidate');
    assert.equal(jwt.verify<{ role: string }>(svc.start('github', '/').stateCookie).role, 'Candidate');
  });

  it('callback(): creates a new account in the role picked at sign-up', async () => {
    const h = githubHttp([{ email: 'new@example.test', primary: true, verified: true }]);
    const db = fakeDb([[/^INSERT INTO user_accounts/, [{ ...userRow, id: 'u2', role: 'Buyer' }]]]);
    const svc = new OAuthService(db.pool, config, jwt, twoFactor, h.fn);
    const { url, stateCookie } = svc.start('github', '/', 'Buyer');
    await svc.callback('github', 'code', new URL(url).searchParams.get('state'), stateCookie, {});
    assert.equal(db.all(/^INSERT INTO user_accounts/)[0].params[5], 'Buyer');
  });

  it('callback(): refuses a state that does not match the cookie (CSRF), before calling the provider', async () => {
    const h = githubHttp();
    const svc = new OAuthService(fakeDb([]).pool, config, jwt, twoFactor, h.fn);
    const { stateCookie } = svc.start('github', '/');
    const oldCookie = jwt.sign({ purpose: 'oauth_state', provider: 'google', state: 'old' });
    await assert.rejects(svc.callback('github', 'code', 'forged', stateCookie, {}), UnauthorizedException);
    await assert.rejects(svc.callback('github', 'code', 'old', oldCookie, {}), UnauthorizedException, 'cookie from another provider');
    await assert.rejects(svc.callback('github', 'code', 'x', undefined, {}), UnauthorizedException);
    assert.equal(h.calls.length, 0);
  });

  it('callback(): refuses an email the provider has not verified', async () => {
    const h = githubHttp([{ email: 'a@example.test', primary: true, verified: false }]);
    const svc = new OAuthService(fakeDb([]).pool, config, jwt, twoFactor, h.fn);
    const { url, stateCookie } = svc.start('github', '/');
    const state = new URL(url).searchParams.get('state');
    await assert.rejects(svc.callback('github', 'code', state, stateCookie, {}), ForbiddenException);
  });

  it('callback(): links the primary verified GitHub email to the existing account', async () => {
    const h = githubHttp([
      { email: 'secondary@example.test', primary: false, verified: true },
      { email: 'A@Example.test', primary: true, verified: true },
    ]);
    const routes: Route[] = [
      [/FROM user_oauth_identities WHERE provider/, []],
      [/WHERE \(email_canonical = LOWER\(\$1\)/, [userRow]],
    ];
    const db = fakeDb(routes);
    const svc = new OAuthService(db.pool, config, jwt, twoFactor, h.fn);
    const { url, stateCookie } = svc.start('github', '/jobs');
    const state = new URL(url).searchParams.get('state');

    const out = await svc.callback('github', 'code', state, stateCookie, {});
    assert.equal(out.kind, 'session');
    assert.equal(out.next, '/jobs');
    const tokenRequest = new URLSearchParams(h.calls[0].body);
    assert.equal(tokenRequest.get('client_secret'), 'hsecret');
    assert.equal(tokenRequest.get('redirect_uri'), new URL(url).searchParams.get('redirect_uri'));
    assert.equal(db.all(/^INSERT INTO user_accounts/).length, 0, 'no duplicate account');
    assert.deepEqual(db.all(/INSERT INTO user_oauth_identities/)[0].params, ['github', '42', 'u1', 'a@example.test']);
    assert.deepEqual(db.tx(), ['BEGIN', 'COMMIT']);
  });
});

describe('chat handshake cookie auth', () => {
  const sock = (headers: Record<string, string>, auth: unknown = {}) =>
    ({ handshake: { auth, headers } }) as unknown as Parameters<typeof handshakeToken>[0];
  const origins = () => ['https://asteai.com'];

  it('uses the access cookie only from the web app origin', () => {
    assert.equal(handshakeToken(sock({ origin: 'https://asteai.com', cookie: 'asteai_at=jwt' }), origins), 'jwt');
    assert.equal(handshakeToken(sock({ origin: 'https://evil.test', cookie: 'asteai_at=jwt' }), origins), null);
    assert.equal(handshakeToken(sock({ cookie: 'asteai_at=jwt' }), origins), null);
  });

  it('still prefers an explicit handshake token', () => {
    assert.equal(handshakeToken(sock({ origin: 'https://evil.test', cookie: 'asteai_at=jwt' }, { token: 't' }), origins), 't');
  });
});
