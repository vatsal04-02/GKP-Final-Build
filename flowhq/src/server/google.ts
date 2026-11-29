// "Continue with Google": the OpenID Connect authorization-code flow with PKCE. Google only says WHO is signing in; whether that
// person may sign in is decided by our own user list (config/users.json). No Google token is kept or sent to the browser.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface GoogleConfig { clientId: string; clientSecret: string; redirectUri: string; fetchImpl?: typeof fetch }

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const FLOW_COOKIE = 'fhq_google';
export const FLOW_SECONDS = 600;   // how long someone may take on Google's page

const rand = () => randomBytes(32).toString('base64url');
// its own key, so this short-lived cookie can never pass for a session cookie
const mac = (payload: string, secret: string) => createHmac('sha256', `${secret}:google-flow`).update(payload).digest('base64url');

/** Where to send the browser, and the cookie that ties Google's answer to this browser. */
export function startGoogle(cfg: GoogleConfig, secret: string, now: number): { url: string; cookie: string } {
  const state = rand(); const nonce = rand(); const verifier = rand();
  const payload = Buffer.from(JSON.stringify({ s: state, n: nonce, v: verifier, x: now + FLOW_SECONDS * 1000 })).toString('base64url');
  const q = new URLSearchParams({
    client_id: cfg.clientId, redirect_uri: cfg.redirectUri, response_type: 'code', scope: 'openid email profile',
    state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    prompt: 'select_account',   // a phone with several Google accounts must be able to pick the right one
  });
  return { url: `${AUTH_URL}?${q}`, cookie: `${payload}.${mac(payload, secret)}` };
}

function readFlow(cookie: string | undefined, secret: string, now: number): { s: string; n: string; v: string } | null {
  const [payload, sig] = String(cookie || '').split('.');
  if (!payload || !sig) return null;
  const want = mac(payload, secret);
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const p = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { s: string; n: string; v: string; x: number };
  return p.x > now ? p : null;
}

/** Exchanges Google's code and returns the verified e-mail address (lower case). Throws on anything that does not add up. */
export async function finishGoogle(cfg: GoogleConfig, secret: string, now: number, input: { code: string; state: string; cookie: string | undefined }): Promise<string> {
  const flow = readFlow(input.cookie, secret, now);
  if (!flow || !input.code || input.state !== flow.s) throw new Error('sign-in request expired or does not match this browser');
  const res = await (cfg.fetchImpl || fetch)(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: input.code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code', code_verifier: flow.v }).toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Google answered ${res.status} to the code exchange`);
  const body = (await res.json()) as { id_token?: string };
  // The token came straight from Google over TLS in answer to our client secret, so its claims are checked, not its signature
  // (OpenID Connect Core 3.1.3.7).
  const claims = JSON.parse(Buffer.from(String(body.id_token || '').split('.')[1] || '', 'base64url').toString() || '{}') as { iss?: string; aud?: string; exp?: number; nonce?: string; email?: string; email_verified?: boolean | string };
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') throw new Error('wrong issuer');
  if (claims.aud !== cfg.clientId) throw new Error('wrong audience');
  if (!claims.exp || claims.exp * 1000 <= now) throw new Error('expired token');
  if (claims.nonce !== flow.n) throw new Error('wrong nonce');
  if (!claims.email || (claims.email_verified !== true && claims.email_verified !== 'true')) throw new Error('e-mail address not verified');
  return claims.email.trim().toLowerCase();
}
