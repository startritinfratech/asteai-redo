/**
 * OAuth and posting for the job-sharing integrations deeptech had (hire/social/*):
 * LinkedIn (member posts), Facebook (page posts) and X/Twitter. Each provider is on only
 * when its client id and secret are set.
 */

export type SocialPlatform = 'linkedin' | 'facebook' | 'twitter';
export const SOCIAL_PLATFORMS: readonly SocialPlatform[] = ['linkedin', 'facebook', 'twitter'];

export interface SocialCredentials { clientId: string; clientSecret: string }

export interface ConnectedAccount {
  externalId: string;
  displayName: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
}

export interface PostResult { externalPostId: string | null; url: string | null }

export class SocialProviderError extends Error {}

type Http = typeof fetch;

const timeout = () => AbortSignal.timeout(20_000);

// Provider JSON, read field by field by the callers.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function json(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = body?.error_description || body?.error?.message || body?.message || body?.detail || res.statusText;
    throw new SocialProviderError(`${what} failed (${res.status}): ${String(detail).slice(0, 200)}`);
  }
  return body;
}

export function authorizeUrl(platform: SocialPlatform, creds: SocialCredentials, redirectUri: string, state: string, challenge: string): string {
  switch (platform) {
    case 'linkedin': {
      const u = new URL('https://www.linkedin.com/oauth/v2/authorization');
      u.search = new URLSearchParams({
        response_type: 'code', client_id: creds.clientId, redirect_uri: redirectUri, state,
        scope: 'openid profile w_member_social',
      }).toString();
      return u.toString();
    }
    case 'facebook': {
      const u = new URL('https://www.facebook.com/v19.0/dialog/oauth');
      u.search = new URLSearchParams({
        client_id: creds.clientId, redirect_uri: redirectUri, state,
        scope: 'pages_show_list,pages_manage_posts,pages_read_engagement',
      }).toString();
      return u.toString();
    }
    case 'twitter': {
      const u = new URL('https://twitter.com/i/oauth2/authorize');
      u.search = new URLSearchParams({
        response_type: 'code', client_id: creds.clientId, redirect_uri: redirectUri, state,
        scope: 'tweet.read tweet.write users.read offline.access',
        code_challenge: challenge, code_challenge_method: 'S256',
      }).toString();
      return u.toString();
    }
  }
}

/** Exchanges the OAuth code. Facebook connects the first page the user manages. */
export async function connect(
  platform: SocialPlatform, creds: SocialCredentials, redirectUri: string, code: string, verifier: string, http: Http = fetch,
): Promise<ConnectedAccount[]> {
  switch (platform) {
    case 'linkedin': {
      const token = await json(await http('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: timeout(),
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: creds.clientId, client_secret: creds.clientSecret }),
      }), 'LinkedIn token');
      const me = await json(await http('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${token.access_token}` }, signal: timeout(),
      }), 'LinkedIn profile');
      return [{
        externalId: String(me.sub), displayName: String(me.name ?? 'LinkedIn member'),
        accessToken: token.access_token, refreshToken: token.refresh_token ?? null,
        expiresAt: token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null,
      }];
    }
    case 'facebook': {
      const u = new URL('https://graph.facebook.com/v19.0/oauth/access_token');
      u.search = new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, redirect_uri: redirectUri, code }).toString();
      const token = await json(await http(u, { signal: timeout() }), 'Facebook token');
      const pages = await json(await http(`https://graph.facebook.com/v19.0/me/accounts?access_token=${encodeURIComponent(token.access_token)}`, {
        signal: timeout(),
      }), 'Facebook pages');
      const list = Array.isArray(pages?.data) ? pages.data : [];
      if (!list.length) throw new SocialProviderError('This Facebook account manages no pages to post to');
      // Page tokens from a long-lived user token do not expire.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return list.slice(0, 10).map((p: any) => ({
        externalId: String(p.id), displayName: String(p.name ?? 'Facebook page'),
        accessToken: String(p.access_token), refreshToken: null, expiresAt: null,
      }));
    }
    case 'twitter': {
      const token = await json(await http('https://api.twitter.com/2/oauth2/token', {
        method: 'POST', signal: timeout(),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')}`,
        },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
      }), 'X token');
      const me = await json(await http('https://api.twitter.com/2/users/me', {
        headers: { Authorization: `Bearer ${token.access_token}` }, signal: timeout(),
      }), 'X profile');
      return [{
        externalId: String(me.data?.id), displayName: `@${me.data?.username ?? 'account'}`,
        accessToken: token.access_token, refreshToken: token.refresh_token ?? null,
        expiresAt: token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null,
      }];
    }
  }
}

export async function refresh(platform: SocialPlatform, creds: SocialCredentials, refreshToken: string, http: Http = fetch) {
  if (platform !== 'twitter' && platform !== 'linkedin') return null;
  const res = platform === 'twitter'
    ? await http('https://api.twitter.com/2/oauth2/token', {
      method: 'POST', signal: timeout(),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')}`,
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    })
    : await http('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST', signal: timeout(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: creds.clientId, client_secret: creds.clientSecret }),
    });
  const token = await json(res, 'Token refresh');
  return {
    accessToken: String(token.access_token), refreshToken: (token.refresh_token as string | undefined) ?? refreshToken,
    expiresAt: token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null,
  };
}

export async function post(
  platform: SocialPlatform, account: { externalId: string; accessToken: string }, text: string, link: string, http: Http = fetch,
): Promise<PostResult> {
  switch (platform) {
    case 'linkedin': {
      const res = await http('https://api.linkedin.com/rest/posts', {
        method: 'POST', signal: timeout(),
        headers: {
          Authorization: `Bearer ${account.accessToken}`, 'Content-Type': 'application/json',
          'LinkedIn-Version': '202405', 'X-Restli-Protocol-Version': '2.0.0',
        },
        body: JSON.stringify({
          author: `urn:li:person:${account.externalId}`, commentary: text, visibility: 'PUBLIC',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          content: { article: { source: link, title: text.split('\n')[0].slice(0, 200) } },
          lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
        }),
      });
      if (!res.ok) await json(res, 'LinkedIn post');
      const id = res.headers.get('x-restli-id');
      return { externalPostId: id, url: id ? `https://www.linkedin.com/feed/update/${id}` : null };
    }
    case 'facebook': {
      const body = await json(await http(`https://graph.facebook.com/v19.0/${encodeURIComponent(account.externalId)}/feed`, {
        method: 'POST', signal: timeout(), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, link, access_token: account.accessToken }),
      }), 'Facebook post');
      return { externalPostId: body?.id ?? null, url: body?.id ? `https://www.facebook.com/${body.id}` : null };
    }
    case 'twitter': {
      const body = await json(await http('https://api.twitter.com/2/tweets', {
        method: 'POST', signal: timeout(),
        headers: { Authorization: `Bearer ${account.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `${text.slice(0, 250)}\n${link}`.slice(0, 280) }),
      }), 'X post');
      const id = body?.data?.id ?? null;
      return { externalPostId: id, url: id ? `https://x.com/i/web/status/${id}` : null };
    }
  }
}
