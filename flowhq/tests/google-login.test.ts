// Google sign-in and remembered devices, over HTTP. Google itself is faked; every address here is made up.
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server/app';
import { SessionVersions, hashPassword, loadUsers, type UserRecord } from '../src/server/auth';
import { loadConfig } from '../src/server/config';
import { memoryGrist } from '../src/server/grist';
import { ProfileStore } from '../src/server/profiles';
import { createAutopilotAdapter } from '../src/server/adapters/autopilot';
import { demoDocs } from '../src/server/demo/fixtures';

const T0 = Date.UTC(2026, 9, 7, 6, 30);
const DAY = 86400000;
const SECRET = 'test-session-secret-0123456789abcdef-xyz';
const google = { clientId: 'client-123.apps.googleusercontent.com', clientSecret: 'google-secret-abc', redirectUri: 'https://app.example.test/api/auth/google/callback' };

let clock = T0;
let claims: Record<string, unknown> = {};
let lastTokenRequest = new URLSearchParams();
let tokenStatus = 200;
const fakeGoogle: typeof fetch = async (_url, init) => {
  lastTokenRequest = new URLSearchParams(String(init?.body));
  const idToken = `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
  return new Response(JSON.stringify({ id_token: idToken }), { status: tokenStatus });
};

let app: ReturnType<typeof createApp>;
const versionsFile = path.join(mkdtempSync(path.join(os.tmpdir(), 'fhq-sess-')), 'session-versions.json');
beforeAll(() => {
  const d = demoDocs(T0);
  const adapter = createAutopilotAdapter({ gristBaseUrl: 'http://memory', gristApiKey: 'k', registryDocId: 'REGISTRY', timezone: 'Asia/Kolkata', locale: 'en-IN', currency: 'INR', fetchImpl: memoryGrist(d.docs), cacheMs: 0 });
  const users: UserRecord[] = [
    { email: 'doctor.one@example.test', name: 'Dr. One', role: 'staff', workspaces: ['demo-physio'], passwordHash: '', clinician: 'Dr. One' },
    { email: 'desk@example.test', name: 'Desk', role: 'admin', workspaces: ['*'], passwordHash: hashPassword('correct horse 42') },
  ];
  app = createApp({ adapter, profiles: new ProfileStore(null, 'clinic', d.profiles), users, sessionSecret: SECRET, secureCookies: true, demo: false, now: () => clock, google: { ...google, fetchImpl: fakeGoogle }, sessionVersions: new SessionVersions(versionsFile) });
});

const J = { 'content-type': 'application/json', 'x-flowhq-csrf': '1' };
const cookieOf = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`));
const pair = (c: string) => c.split(';')[0]!;

async function begin() {
  const r = await app.request('/api/auth/google');
  const url = new URL(r.headers.get('location')!);
  return { r, url, flow: pair(cookieOf(r, 'fhq_google')!), state: url.searchParams.get('state')!, nonce: url.searchParams.get('nonce')! };
}
async function signIn(email: string, over: Record<string, unknown> = {}, tamper: { state?: string; cookie?: string } = {}) {
  const s = await begin();
  claims = { iss: 'https://accounts.google.com', aud: google.clientId, exp: Math.floor(clock / 1000) + 300, nonce: s.nonce, email, email_verified: true, ...over };
  return app.request(`/api/auth/google/callback?code=abc&state=${tamper.state ?? s.state}`, { headers: { cookie: tamper.cookie ?? s.flow } });
}
const me = (cookie: string) => app.request('/api/me', { headers: { cookie } });

describe('Continue with Google', () => {
  it('is announced, and sends the browser to Google with state, nonce and PKCE', async () => {
    expect(await (await app.request('/api/auth/providers')).json()).toEqual({ google: true, signedIn: false });
    const { r, url } = await begin();
    expect(r.status).toBe(302);
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('redirect_uri')).toBe(google.redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.toString()).not.toContain(google.clientSecret);
    expect(cookieOf(r, 'fhq_google')).toMatch(/HttpOnly.*Secure|Secure.*HttpOnly/);
  });
  it('signs in a listed address (any letter case) and the account has no password', async () => {
    const r = await signIn('Doctor.One@Example.Test');
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/');
    expect(lastTokenRequest.get('code_verifier')).toBeTruthy();
    const session = cookieOf(r, 'fhq_session')!;
    expect(session).toContain(`Max-Age=${180 * 86400}`);
    expect(await (await app.request('/api/auth/providers', { headers: { cookie: pair(session) } })).json()).toEqual({ google: true, signedIn: true });
    const body = await (await me(pair(session))).json();
    expect(body.user).toMatchObject({ email: 'doctor.one@example.test', clinician: 'Dr. One', role: 'staff' });
    const pw = await app.request('/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ email: 'doctor.one@example.test', password: 'anything' }) });
    expect(pw.status).toBe(401);
  });
  it('refuses an address that is not on the list', async () => {
    const r = await signIn('stranger@example.test');
    expect(r.headers.get('location')).toBe('/login?error=not_allowed');
    expect(cookieOf(r, 'fhq_session')).toBeUndefined();
  });
  it.each([
    ['another app', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.example' }],
    ['an expired token', { exp: 1 }],
    ['a replayed nonce', { nonce: 'old' }],
    ['an unverified address', { email_verified: false }],
  ])('refuses a token from %s', async (_n, over) => {
    const r = await signIn('doctor.one@example.test', over);
    expect(r.headers.get('location')).toBe('/login?error=google_failed');
    expect(cookieOf(r, 'fhq_session')).toBeUndefined();
  });
  it('refuses an answer that does not belong to this browser', async () => {
    expect((await signIn('doctor.one@example.test', {}, { state: 'forged' })).headers.get('location')).toBe('/login?error=google_failed');
    expect((await signIn('doctor.one@example.test', {}, { cookie: 'fhq_google=aaaa.bbbb' })).headers.get('location')).toBe('/login?error=google_failed');
    tokenStatus = 400;
    expect((await signIn('doctor.one@example.test')).headers.get('location')).toBe('/login?error=google_failed');
    tokenStatus = 200;
  });
  it('is off unless the key and the public address are all set', () => {
    const base = { GRIST_BASE_URL: 'http://g', GRIST_API_KEY: 'k', GRIST_REGISTRY_DOC_ID: 'r', FLOWHQ_SESSION_SECRET: SECRET };
    expect(loadConfig(base).google).toBeNull();
    expect(loadConfig({ ...base, FLOWHQ_GOOGLE_CLIENT_ID: 'id', FLOWHQ_GOOGLE_CLIENT_SECRET: 's' }).google).toBeNull();
    expect(loadConfig({ ...base, FLOWHQ_GOOGLE_CLIENT_ID: 'id', FLOWHQ_GOOGLE_CLIENT_SECRET: 's', FLOWHQ_PUBLIC_URL: 'https://app.example.test/' }).google!.redirectUri).toBe(google.redirectUri);
  });
});

describe('remembered devices', () => {
  const password = async () => pair(cookieOf(await app.request('/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ email: 'desk@example.test', password: 'correct horse 42' }) }), 'fhq_session')!);

  it('stays signed in for months, renews while in use, and expires after 180 unused days', async () => {
    clock = T0;
    const first = await password();
    expect(cookieOf(await me(first), 'fhq_session')).toBeUndefined();   // fresh: not re-sent on every request
    clock = T0 + 100 * DAY;
    const later = await me(first);
    expect(later.status).toBe(200);
    const renewed = pair(cookieOf(later, 'fhq_session')!);
    clock = T0 + 200 * DAY;
    expect((await me(first)).status).toBe(401);      // the old one has run out
    expect((await me(renewed)).status).toBe(200);    // the one renewed on day 100 has not
    clock = T0;
  });
  it('"sign out of all devices" ends every cookie of that login only, and survives a restart', async () => {
    const a = await password(); const b = await password();
    const doctor = pair(cookieOf(await signIn('doctor.one@example.test'), 'fhq_session')!);
    const noHeader = await app.request('/api/auth/logout-all', { method: 'POST', headers: { cookie: a } });
    expect(noHeader.status).toBe(403);
    const out = await app.request('/api/auth/logout-all', { method: 'POST', headers: { ...J, cookie: a } });
    expect(out.status).toBe(200);
    expect(cookieOf(out, 'fhq_session')).toBeUndefined();
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(401);
    expect((await me(doctor)).status).toBe(200);
    expect((await me(await password())).status).toBe(200);
    expect(new SessionVersions(versionsFile).get('desk@example.test')).toBe(1);
    expect(JSON.parse(readFileSync(versionsFile, 'utf8'))).toEqual({ 'desk@example.test': 1 });
  });
  it('a damaged versions file stops the server instead of reviving old cookies', () => {
    const bad = `${versionsFile}.bad`; writeFileSync(bad, '{not json');
    expect(() => new SessionVersions(bad)).toThrow();
  });
  it('a login without a password can be listed in users.json', () => {
    const u = loadUsers('/does/not/exist', JSON.stringify([{ email: 'X@Example.Test', name: 'X', role: 'staff', workspaces: ['w'] }]));
    expect(u[0]).toMatchObject({ email: 'x@example.test', passwordHash: '' });
  });
});
