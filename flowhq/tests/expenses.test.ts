// The clinic expense register: safe saving (no duplicates, no entry without a signature, numbers never reused, nothing edited or deleted),
// admin-only cancelling, and the HTTP routes. In-memory Grist, which rejects any column that is not in the schema. Synthetic data only.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { hashPassword, type UserRecord } from '../src/server/auth';
import { GristClient, memoryGrist, type GristRecord } from '../src/server/grist';
import { ProfileStore } from '../src/server/profiles';
import { createAutopilotAdapter } from '../src/server/adapters/autopilot';
import { demoDocs } from '../src/server/demo/fixtures';
import { RecordsService, type Actor } from '../src/server/records/service';
import { EXPENSES, EXPENSE_COLUMNS, RECORD_TABLE_NAMES, RT, colNames } from '../src/server/records/schema';
import { loadClinicConfig } from '../src/server/clinic';
import type { ExpenseInput } from '../src/core/clinical';

const NOW = Date.UTC(2026, 9, 7, 6, 30);          // 2026-10-07 12:00 IST
const ADMIN: Actor = { email: 'admin@test', name: 'Admin', role: 'admin' };
const DESK: Actor = { email: 'desk@test', name: 'Desk', role: 'staff' };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const SIG = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`;
const cols = EXPENSE_COLUMNS.map(([n]) => n);

const input = (over: Partial<ExpenseInput> = {}): ExpenseInput => ({ date: '2026-10-07', spentOn: 'Electricity bill', amountPaise: 245000, signedBy: 'Priya', signature: SIG, idemKey: `key-${Math.random().toString(36).slice(2, 12)}`, ...over });
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e as { code?: string }).code || String(e));
function setup(failOn?: (m: string, t: string) => boolean) {
  const docs: Record<string, Record<string, GristRecord[]>> = { D: { [EXPENSES]: [], [RT.audit]: [] } };
  const mem = memoryGrist(docs, { columns: { [EXPENSES]: cols, [RT.audit]: colNames(RT.audit) }, failOn });
  const svc = new RecordsService(new GristClient('http://memory', '', mem), 'D', { tz: 'Asia/Kolkata', clinic: () => ({ idPrefix: 'GK', name: 'Test', tagline: '', address: '', phones: [], timings: '', runBy: '', clinicians: [], tax: null }), now: () => NOW });
  return { svc, docs, mem, rows: () => docs.D![EXPENSES]!, audit: () => docs.D![RT.audit]!.map((r) => r.fields) };
}

describe('saving an expense', () => {
  it('numbers entries 1, 2, 3, stores the signature as a file, records who entered it and audits it', async () => {
    const x = setup();
    const a = await x.svc.addExpense(input(), DESK); const b = await x.svc.addExpense(input({ spentOn: '  Tea   and  supplies ', amountPaise: 38000, signedBy: ' Ramesh ' }), ADMIN);
    expect([a.expense.serialNo, a.expense.expenseId, b.expense.serialNo, b.expense.expenseId]).toEqual([1, 'EXP-000001', 2, 'EXP-000002']);
    expect([b.expense.spentOn, b.expense.signedBy, b.expense.createdBy, b.expense.hasSignature]).toEqual(['Tea and supplies', 'Ramesh', 'admin@test', true]);
    expect(x.rows()[0]!.fields.Signature).toEqual(['L', 1]);
    expect(Buffer.from((await x.svc.expenseSignature('EXP-000001'))!)).toEqual(Buffer.from(PNG));
    expect(x.audit().map((r) => [r.Action, r.User, r.Record])).toEqual([['expense.add', 'desk@test', 'EXP-000001'], ['expense.add', 'admin@test', 'EXP-000002']]);
  });

  it('the same form sent twice (even at the same moment) saves one entry', async () => {
    const x = setup(); const i = input();
    const [a, b] = await Promise.all([x.svc.addExpense(i, DESK), x.svc.addExpense(i, DESK)]);
    expect(x.rows()).toHaveLength(1); expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]); expect(b.expense.serialNo).toBe(1);
    expect(await code(x.svc.addExpense({ ...i, amountPaise: 999 }, DESK))).toBe('already_saved');   // changed after it was saved: said so, not silently dropped
    expect(x.rows()).toHaveLength(1);
  });

  it('different forms saved at the same moment get different numbers', async () => {
    const x = setup();
    const out = await Promise.all([1, 2, 3, 4].map((i) => x.svc.addExpense(input({ amountPaise: i * 100 }), DESK)));
    expect(out.map((o) => o.expense.serialNo).sort()).toEqual([1, 2, 3, 4]);
  });

  it('refuses bad input and writes nothing', async () => {
    const x = setup();
    const cases: Array<[Partial<ExpenseInput>, string]> = [[{ date: '2026-10-08' }, 'future_date'], [{ date: '07/10/2026' }, 'invalid_date'], [{ spentOn: ' ' }, 'invalid'], [{ spentOn: 'x'.repeat(301) }, 'invalid'],
      [{ amountPaise: 0 }, 'invalid_amount'], [{ amountPaise: -5 }, 'invalid_amount'], [{ amountPaise: 10.5 }, 'invalid_amount'], [{ signedBy: '  ' }, 'signer_required'], [{ signature: '' }, 'signature_required'],
      [{ signature: `data:image/png;base64,${Buffer.from('not a picture at all').toString('base64')}` }, 'signature_required'], [{ signature: `data:image/png;base64,${Buffer.concat([Buffer.from(PNG), Buffer.alloc(210 * 1024)]).toString('base64')}` }, 'file_too_large']];
    for (const [over, want] of cases) expect(await code(x.svc.addExpense(input(over), DESK)), JSON.stringify(over).slice(0, 60)).toBe(want);
    expect(x.rows()).toHaveLength(0); expect(x.audit()).toHaveLength(0); expect(x.mem.calls.filter((c) => c.table === 'attachments')).toHaveLength(0);
  });

  it('if the signature cannot be stored there is no entry; retrying the same form afterwards saves it once', async () => {
    let down = true; const x = setup((m, t) => down && m === 'POST' && t === 'attachments'); const i = input();
    expect(await code(x.svc.addExpense(i, DESK))).not.toBe('ok'); expect(x.rows()).toHaveLength(0);
    down = false; const r = await x.svc.addExpense(i, DESK);
    expect([r.duplicate, r.expense.serialNo, x.rows().length]).toEqual([false, 1, 1]);
  });
});

describe('months, totals and cancelling', () => {
  it('lists one month in S.No order and totals it', async () => {
    const x = setup();
    await x.svc.addExpense(input({ amountPaise: 100 }), DESK); await x.svc.addExpense(input({ date: '2026-09-30', amountPaise: 999 }), DESK); await x.svc.addExpense(input({ date: '2026-10-01', amountPaise: 250 }), DESK);
    const oct = await x.svc.expenseMonth('2026-10', ADMIN);
    expect([oct.rows.map((r) => r.serialNo), oct.totalPaise, oct.count, oct.canCancel]).toEqual([[1, 3], 350, 2, true]);
    expect((await x.svc.expenseMonth('2026-09', DESK)).totalPaise).toBe(999);
    expect((await x.svc.expenseMonth('nonsense', DESK)).month).toBe('2026-10');
  });

  it('only an admin cancels, with a reason; the row stays, leaves the total, and its number is not reused', async () => {
    const x = setup();
    await x.svc.addExpense(input({ amountPaise: 100 }), DESK); await x.svc.addExpense(input({ amountPaise: 200 }), DESK);
    expect(await code(x.svc.cancelExpense('EXP-000002', 'wrong amount', DESK))).toBe('forbidden');
    expect(await code(x.svc.cancelExpense('EXP-000002', ' ', ADMIN))).toBe('reason_required');
    expect(await code(x.svc.cancelExpense('EXP-000009', 'wrong amount', ADMIN))).toBe('not_found');
    const c = await x.svc.cancelExpense('EXP-000002', 'wrong amount', ADMIN);
    expect([c.cancelled, c.cancelReason, c.cancelledBy]).toEqual([true, 'wrong amount', 'admin@test']);
    expect(await code(x.svc.cancelExpense('EXP-000002', 'again', ADMIN))).toBe('already_cancelled');
    const m = await x.svc.expenseMonth('2026-10', ADMIN);
    expect([m.rows.length, m.count, m.totalPaise, m.rows[1]!.amountPaise, m.rows[1]!.signedBy]).toEqual([2, 1, 100, 200, 'Priya']);
    expect((await x.svc.addExpense(input(), DESK)).expense.serialNo).toBe(3);
    expect(x.mem.calls.some((k) => k.method === 'DELETE')).toBe(false);
    expect(x.audit().map((r) => r.Action)).toEqual(['expense.add', 'expense.add', 'expense.cancel', 'expense.add']);
  });
});

describe('schema doc', () => {
  it('documents the Expenses table and keeps it optional', () => {
    const md = readFileSync(new URL('../../grist/clinic-records-schema.md', import.meta.url), 'utf8');
    const section = md.split(/^## /m).find((s) => s.startsWith(`${EXPENSES}\n`));
    expect(section).toBeTruthy();
    for (const c of cols) expect(section!, c).toMatch(new RegExp(`\\b${c}\\b`));
    expect((RECORD_TABLE_NAMES as string[]).includes(EXPENSES)).toBe(false);
  });
});

describe('over HTTP', () => {
  const PW = 'correct horse 42'; const J = { 'content-type': 'application/json', 'x-flowhq-csrf': '1' };
  async function build(withTable: boolean) {
    const d = demoDocs(NOW);
    const doc = d.docs.REGISTRY!.Clinics!.find((r) => r.fields.Clinic_Slug === 'demo-physio')!.fields.Grist_Doc_ID as string;
    for (const t of RECORD_TABLE_NAMES) d.docs[doc]![t] = [];
    if (!withTable) delete d.docs[doc]![EXPENSES];
    const mem = memoryGrist(d.docs, { columns: { [EXPENSES]: cols } });
    const adapter = createAutopilotAdapter({ gristBaseUrl: 'http://memory', gristApiKey: 'k', registryDocId: 'REGISTRY', timezone: 'Asia/Kolkata', locale: 'en-IN', currency: 'INR', fetchImpl: mem, clinic: loadClinicConfig('config/clinic.json'), cacheMs: 0, now: () => NOW });
    const h = hashPassword(PW);
    const users: UserRecord[] = [{ email: 'admin@test', name: 'Alex', role: 'admin', workspaces: ['*'], passwordHash: h }, { email: 'doc@test', name: 'Dr Doc', role: 'staff', workspaces: ['demo-physio'], clinician: 'Dr. Mahesh Tiwari', passwordHash: h }];
    const app = createApp({ adapter, profiles: new ProfileStore(null, 'clinic', d.profiles), users, sessionSecret: 'test-session-secret-0123456789abcdef-xyz', secureCookies: true, demo: false, now: () => NOW });
    const login = async (email: string) => (await app.request('/api/auth/login', { method: 'POST', headers: { ...J, 'x-forwarded-for': email }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie')!.split(';')[0]!;
    const call = (cookie: string, path: string, method = 'GET', body?: unknown) => app.request(`/api/w/demo-physio${path}`, { method, headers: { cookie, ...J }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { app, login, call };
  }

  it('front desk and doctors add and read; only the admin cancels; the signature needs a sign-in', async () => {
    const x = await build(true); const admin = await x.login('admin@test'); const doctor = await x.login('doc@test');
    expect(((await (await x.call(admin, '/workspace')).json()) as { modules: string[] }).modules).toContain('expenses');
    const made = await x.call(doctor, '/expenses', 'POST', input({ idemKey: 'same-form-1' }));
    expect(made.status).toBe(201);
    expect((await x.call(doctor, '/expenses', 'POST', input({ idemKey: 'same-form-1' }))).status).toBe(200);
    const list = (await (await x.call(doctor, '/expenses?month=2026-10')).json()) as { count: number; canCancel: boolean };
    expect([list.count, list.canCancel]).toEqual([1, false]);
    expect((await x.call(doctor, '/expenses/EXP-000001/cancel', 'POST', { reason: 'wrong' })).status).toBe(403);
    expect((await x.call(admin, '/expenses/EXP-000001/cancel', 'POST', { reason: 'wrong' })).status).toBe(200);
    const sig = await x.call(doctor, '/expenses/EXP-000001/signature');
    expect([sig.status, sig.headers.get('content-type'), sig.headers.get('cache-control')]).toEqual([200, 'image/png', 'no-store']);
    expect((await x.app.request('/api/w/demo-physio/expenses/EXP-000001/signature')).status).toBe(401);
    expect((await x.app.request('/api/w/demo-physio/expenses', { method: 'POST', headers: { cookie: admin, 'content-type': 'application/json' }, body: JSON.stringify(input()) })).status).toBe(403);   // no CSRF header
    for (const path of ['/expenses/EXP-000001', '/expenses']) expect((await x.call(admin, path, 'DELETE')).status).toBe(404);
  });

  it('without the Expenses table the page is hidden and the other clinical pages stay', async () => {
    const x = await build(false); const admin = await x.login('admin@test');
    const w = (await (await x.call(admin, '/workspace')).json()) as { modules: string[] };
    expect(w.modules).toEqual(expect.arrayContaining(['patients', 'invoices'])); expect(w.modules).not.toContain('expenses');
    expect((await x.call(admin, '/expenses')).status).toBe(404);
  });
});
