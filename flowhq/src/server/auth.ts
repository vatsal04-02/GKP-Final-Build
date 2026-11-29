// FLOW HQ sign-in: users from a config file or env (scrypt password hash, or Google only), HMAC-signed session cookies that remember a
// device, "sign out of all devices", and a login rate limit.
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Role, Viewer } from './adapters/types';

export interface UserRecord { email: string; name: string; role: Role; workspaces: string[]; passwordHash: string; clinician?: string; doctorId?: string; grants?: string[] }   // clinician: the doctor this login is (the exact name in config/clinic.json); such a login only ever sees that doctor's prescriptions and dues
export const COOKIE = 'fhq_session';
export const GRANTS = ['consent:write'];   // explicit per-user permissions: only these are understood (anything else is ignored)
export const SESSION_DAYS = 180;   // a remembered device: counted from the last time it was used
export const DAY_MS = 86400000;

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [kind, saltB64, hashB64] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !saltB64 || !hashB64) return false;
  const want = Buffer.from(hashB64, 'base64');
  const got = scryptSync(password, Buffer.from(saltB64, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
  return got.length === want.length && timingSafeEqual(got, want);
}

export function loadUsers(file: string, json: string): UserRecord[] {
  const raw = json || (existsSync(file) ? readFileSync(file, 'utf8') : '[]');
  const list = JSON.parse(raw) as UserRecord[];
  if (!Array.isArray(list)) throw new Error('users: expected a JSON array');
  return list.map((u) => ({ email: String(u.email).trim().toLowerCase(), name: String(u.name || u.email), role: u.role === 'admin' ? 'admin' : 'staff', workspaces: Array.isArray(u.workspaces) && u.workspaces.length ? u.workspaces.map(String) : ['*'], passwordHash: String(u.passwordHash || ''), ...(typeof u.clinician === 'string' && u.clinician.trim() ? { clinician: u.clinician.trim() } : {}), ...(typeof u.doctorId === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(u.doctorId.trim()) ? { doctorId: u.doctorId.trim() } : {}), ...(Array.isArray(u.grants) ? { grants: u.grants.map(String).filter((g) => GRANTS.includes(g)) } : {}) }));
}

export function signSession(email: string, secret: string, now = Date.now(), version = 0): string {
  const payload = Buffer.from(JSON.stringify({ e: email, x: now + SESSION_DAYS * DAY_MS, ...(version ? { v: version } : {}) })).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
export function readSession(token: string | undefined, secret: string, now = Date.now()): { email: string; expires: number; version: number } | null {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const want = createHmac('sha256', secret).update(payload).digest('base64url');
  if (!sig || sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { e: string; x: number; v?: number };
    return p.e && p.x > now ? { email: p.e, expires: p.x, version: p.v || 0 } : null;
  } catch { return null; }
}

// "Sign out of all devices": each login has a number, and a cookie carries the number it was made with. Raising it ends every
// cookie made before. Kept on the persistent config volume; an unreadable file stops the server rather than reviving old cookies.
export class SessionVersions {
  private map: Record<string, number> = {};
  constructor(private file: string | null) {
    if (file && existsSync(file)) this.map = JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>;
  }
  get(email: string) { return this.map[email] || 0; }
  bump(email: string) {
    const next = { ...this.map, [email]: this.get(email) + 1 };
    if (this.file) {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(next), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    }
    this.map = next;
  }
}

export const viewerOf = (u: UserRecord): Viewer => ({ email: u.email, name: u.name, role: u.role, ...(u.clinician ? { clinician: u.clinician } : {}), ...(u.doctorId ? { doctorId: u.doctorId } : {}), ...(u.grants?.length ? { grants: u.grants } : {}) });
export const canAccess = (u: UserRecord, workspaceId: string) => u.workspaces.includes('*') || u.workspaces.includes(workspaceId);

// 10 failed attempts per address per 15 minutes
const attempts = new Map<string, { n: number; first: number }>();
export function loginAllowed(key: string, now = Date.now()): boolean {
  const a = attempts.get(key);
  if (!a || now - a.first > 15 * 60000) return true;
  return a.n < 10;
}
export function loginFailed(key: string, now = Date.now()) {
  const a = attempts.get(key);
  if (!a || now - a.first > 15 * 60000) attempts.set(key, { n: 1, first: now });
  else a.n++;
}
export function loginSucceeded(key: string) { attempts.delete(key); }
