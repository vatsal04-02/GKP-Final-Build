// Daily payments (the clinic's money book): safe saving (no duplicates, numbers never reused, nothing edited or deleted), month / patient
// views and totals, who may cancel, a doctor's login seeing only its own, and that every money figure is read from it (see money-book.test.ts).
// In-memory Grist, which rejects any column that is not in the schema. Synthetic data only.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { hashPassword, type UserRecord } from '../src/server/auth';
import { GristClient, memoryGrist, type GristRecord } from '../src/server/grist';
import { ProfileStore } from '../src/server/profiles';
import { createAutopilotAdapter } from '../src/server/adapters/autopilot';
import { demoDocs } from '../src/server/demo/fixtures';
import { RecordsService, type Actor } from '../src/server/records/service';
import { DAILY_PAYMENTS, DAILY_PAYMENT_COLUMNS, RECORD_TABLE_NAMES, RT, colNames } from '../src/server/records/schema';
import { loadClinicConfig } from '../src/server/clinic';
import { OTHER_COLLECTOR, type DailyPaymentInput } from '../src/core/clinical';

const NOW = Date.UTC(2026, 9, 7, 6, 30);          // 2026-10-07 12:00 IST
const DAY = 86400000;
const ADMIN: Actor = { email: 'admin@test', name: 'Admin', role: 'admin' };
const DESK: Actor = { email: 'desk@test', name: 'Desk', role: 'staff' };
const DESK2: Actor = { email: 'desk2@test', name: 'Desk Two', role: 'staff' };
const DR_A: Actor = { email: 'a@test', name: 'A', role: 'staff', clinician: 'Dr A' };
const cols = DAILY_PAYMENT_COLUMNS.map(([n]) => n);

const input = (over: Partial<DailyPaymentInput> = {}): DailyPaymentInput => ({ date: '2026-10-07', patientId: 'GK-P-000001', amountPaise: 50000, method: 'Cash', notes: '', idemKey: `key-${Math.random().toString(36).slice(2, 12)}`, ...over });
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e as { code?: string }).code || String(e));
function setup() {
  let now = NOW;
  const patients: GristRecord[] = [{ id: 1, fields: { Patient_ID: 'GK-P-000001', Name: 'Asha Rao' } }, { id: 2, fields: { Patient_ID: 'GK-P-000002', Name: 'Vijay Das' } }];
  const docs: Record<string, Record<string, GristRecord[]>> = { D: { [DAILY_PAYMENTS]: [], [RT.patients]: patients, [RT.audit]: [] } };
  const mem = memoryGrist(docs, { columns: { [DAILY_PAYMENTS]: cols, [RT.audit]: colNames(RT.audit) } });
  const clinicians = ['Dr A', 'Dr B'].map((name) => ({ name, qualifications: '', regNo: '', mobile: '' }));
  const svc = new RecordsService(new GristClient('http://memory', '', mem), 'D', { tz: 'Asia/Kolkata', clinic: () => ({ idPrefix: 'GK', name: 'Test', tagline: '', address: '', phones: [], timings: '', runBy: '', clinicians, tax: null }), now: () => now });
  return { svc, docs, mem, rows: () => docs.D![DAILY_PAYMENTS]!, audit: () => docs.D![RT.audit]!.map((r) => r.fields), setNow: (t: number) => { now = t; } };
}

describe('saving a daily payment', () => {
  it('numbers lines DP-000001, 2 ..., copies the patient name, records who entered it, and audits it', async () => {
    const x = setup();
    const a = await x.svc.addDailyPayment(input({ doctor: 'Dr B', notes: '  3   sessions ' }), DESK);
    const b = await x.svc.addDailyPayment(input({ patientId: 'GK-P-000002', method: 'UPI', amountPaise: 80000 }), ADMIN);
    expect([a.payment.entryId, a.payment.patientName, a.payment.doctor, a.payment.notes, a.payment.createdBy]).toEqual(['DP-000001', 'Asha Rao', 'Dr B', '3 sessions', 'desk@test']);
    expect([b.payment.entryId, b.payment.patientName, b.payment.method, b.payment.doctor]).toEqual(['DP-000002', 'Vijay Das', 'UPI', '']);   // no doctor named: front desk / admin
    expect(x.audit().map((r) => [r.Action, r.User, r.Record])).toEqual([['dailypay.add', 'desk@test', 'DP-000001'], ['dailypay.add', 'admin@test', 'DP-000002']]);
  });

  it("a doctor's login always records under its own name, whatever the form says", async () => {
    const x = setup();
    expect((await x.svc.addDailyPayment(input({ doctor: 'Dr B' }), DR_A)).payment.doctor).toBe('Dr A');
  });

  it('writes only the Daily_Payments row and the audit entry: no invoice, no invoice payment', async () => {
    const x = setup();
    await x.svc.addDailyPayment(input(), DESK);
    const writes = x.mem.calls.filter((c) => c.method !== 'GET').map((c) => c.table);
    expect(writes.sort()).toEqual([RT.audit, DAILY_PAYMENTS].sort());
  });

  it('the same form sent twice (even at the same moment) saves one line', async () => {
    const x = setup(); const i = input();
    const [a, b] = await Promise.all([x.svc.addDailyPayment(i, DESK), x.svc.addDailyPayment(i, DESK)]);
    expect(x.rows()).toHaveLength(1); expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]); expect(b.payment.entryId).toBe('DP-000001');
    expect(await code(x.svc.addDailyPayment({ ...i, amountPaise: 999 }, DESK))).toBe('already_saved');   // changed after it was saved: said so, not silently dropped
    expect(x.rows()).toHaveLength(1);
  });

  it('different forms saved at the same moment get different numbers', async () => {
    const x = setup();
    const out = await Promise.all([1, 2, 3, 4].map((i) => x.svc.addDailyPayment(input({ amountPaise: i * 100 }), DESK)));
    expect(out.map((o) => o.payment.entryId).sort()).toEqual(['DP-000001', 'DP-000002', 'DP-000003', 'DP-000004']);
  });

  it('refuses bad input and writes nothing', async () => {
    const x = setup();
    const cases: Array<[Partial<DailyPaymentInput>, string]> = [[{ date: '2026-10-08' }, 'future_date'], [{ date: '07/10/2026' }, 'invalid_date'], [{ amountPaise: 0 }, 'invalid_amount'], [{ amountPaise: -5 }, 'invalid_amount'],
      [{ amountPaise: 10.5 }, 'invalid_amount'], [{ method: 'Gold' as never }, 'invalid_method'], [{ patientId: 'GK-P-000999' }, 'unknown_patient'], [{ patientId: '' }, 'unknown_patient'], [{ notes: 'x'.repeat(301) }, 'invalid'], [{ idemKey: 'short' }, 'invalid']];
    for (const [over, want] of cases) expect(await code(x.svc.addDailyPayment(input(over), DESK)), JSON.stringify(over).slice(0, 60)).toBe(want);
    expect(x.rows()).toHaveLength(0); expect(x.audit()).toHaveLength(0);
  });
});

describe('month and patient views', () => {
  it('lists one month oldest first, with the total, the split by method and by doctor (cancelled lines left out of every total)', async () => {
    const x = setup();
    await x.svc.addDailyPayment(input({ date: '2026-10-05', doctor: 'Dr A', amountPaise: 50000 }), DESK);
    await x.svc.addDailyPayment(input({ date: '2026-10-02', doctor: 'Dr A', method: 'UPI', amountPaise: 30000 }), DESK);
    await x.svc.addDailyPayment(input({ date: '2026-10-06', amountPaise: 20000 }), DESK);                    // no doctor
    await x.svc.addDailyPayment(input({ date: '2026-09-30', doctor: 'Dr A', amountPaise: 99900 }), DESK);    // last month
    const gone = await x.svc.addDailyPayment(input({ date: '2026-10-06', doctor: 'Dr A', amountPaise: 70000 }), DESK);
    await x.svc.cancelDailyPayment(gone.payment.entryId, 'typed twice', ADMIN);
    const oct = await x.svc.dailyPayments({ month: '2026-10' }, ADMIN);
    expect(oct.rows.map((r) => r.date)).toEqual(['2026-10-02', '2026-10-05', '2026-10-06', '2026-10-06']);
    expect([oct.totalPaise, oct.count, oct.byMethod]).toEqual([100000, 3, { Cash: 70000, UPI: 30000 }]);
    expect(oct.doctors).toEqual([{ name: 'Dr A', count: 2, amountPaise: 80000 }, { name: 'Dr B', count: 0, amountPaise: 0 }, { name: OTHER_COLLECTOR, count: 1, amountPaise: 20000 }]);
    expect((await x.svc.dailyPayments({ month: '2026-09' }, ADMIN)).totalPaise).toBe(99900);
    expect((await x.svc.dailyPayments({ month: 'nonsense' }, ADMIN)).month).toBe('2026-10');   // falls back to this month
  });

  it("one patient's whole history, across months, with the patient's current name", async () => {
    const x = setup();
    await x.svc.addDailyPayment(input({ date: '2026-09-28' }), DESK); await x.svc.addDailyPayment(input({ date: '2026-10-03' }), DESK);
    await x.svc.addDailyPayment(input({ patientId: 'GK-P-000002' }), DESK);
    x.docs.D![RT.patients]![0]!.fields.Name = 'Asha R. Rao';   // renamed in the register later
    const h = await x.svc.dailyPayments({ patientId: 'GK-P-000001' }, DESK);
    expect([h.month, h.patientId, h.count, h.totalPaise, h.rows.map((r) => r.date), h.rows[0]!.patientName]).toEqual([null, 'GK-P-000001', 2, 100000, ['2026-09-28', '2026-10-03'], 'Asha R. Rao']);
  });

  it("a doctor's view shows only that doctor's lines and no per-doctor split", async () => {
    const x = setup();
    await x.svc.addDailyPayment(input(), DR_A); await x.svc.addDailyPayment(input({ doctor: 'Dr B' }), DESK);
    const mine = await x.svc.dailyPayments({ month: '2026-10' }, DR_A, { only: 'Dr A' });
    expect([mine.count, mine.rows.map((r) => r.doctor), mine.doctors]).toEqual([1, ['Dr A'], []]);
    expect((await x.svc.dailyPayments({ patientId: 'GK-P-000001' }, DR_A, { only: 'Dr A' })).count).toBe(1);
  });
});

describe('cancelling', () => {
  it('whoever entered a line may cancel it the same day, with a reason; not someone else, not the next day; an admin always', async () => {
    const x = setup();
    const a = (await x.svc.addDailyPayment(input(), DESK)).payment; const b = (await x.svc.addDailyPayment(input({ amountPaise: 100 }), DESK)).payment;
    expect([a.canCancel, (await x.svc.dailyPayments({}, DESK2)).rows[0]!.canCancel, (await x.svc.dailyPayments({}, ADMIN)).rows[0]!.canCancel]).toEqual([true, false, true]);
    expect(await code(x.svc.cancelDailyPayment(a.entryId, 'wrong patient', DESK2))).toBe('forbidden');
    expect(await code(x.svc.cancelDailyPayment(a.entryId, ' ', DESK))).toBe('reason_required');
    const c = await x.svc.cancelDailyPayment(a.entryId, 'wrong patient', DESK);
    expect([c.cancelled, c.cancelReason, c.cancelledBy, c.canCancel]).toEqual([true, 'wrong patient', 'desk@test', false]);
    expect(await code(x.svc.cancelDailyPayment(a.entryId, 'again', ADMIN))).toBe('already_cancelled');
    expect(await code(x.svc.cancelDailyPayment('DP-000009', 'no such line', ADMIN))).toBe('not_found');
    x.setNow(NOW + DAY);   // the next day: only an admin now
    expect(await code(x.svc.cancelDailyPayment(b.entryId, 'wrong amount', DESK))).toBe('forbidden');
    expect((await x.svc.cancelDailyPayment(b.entryId, 'wrong amount', ADMIN)).cancelled).toBe(true);
  });

  it('a cancelled line stays (struck through), its number is not reused, and nothing is ever deleted', async () => {
    const x = setup();
    await x.svc.addDailyPayment(input(), DESK); await x.svc.cancelDailyPayment('DP-000001', 'typed twice', DESK);
    expect((await x.svc.addDailyPayment(input(), DESK)).payment.entryId).toBe('DP-000002');
    const m = await x.svc.dailyPayments({ month: '2026-10' }, ADMIN);
    expect([m.rows.length, m.count, m.totalPaise, m.rows[0]!.cancelled]).toEqual([2, 1, 50000, true]);
    expect(x.mem.calls.some((k) => k.method === 'DELETE')).toBe(false);
    expect(x.audit().map((r) => r.Action)).toEqual(['dailypay.add', 'dailypay.cancel', 'dailypay.add']);
  });

  it("a doctor cannot reach another doctor's line, even one they could otherwise cancel", async () => {
    const x = setup();
    await x.svc.addDailyPayment(input({ doctor: 'Dr B' }), DR_A);   // recorded as Dr A (own name)
    await x.svc.addDailyPayment(input({ doctor: 'Dr B' }), ADMIN);
    expect(await code(x.svc.cancelDailyPayment('DP-000002', 'not mine', DR_A, { only: 'Dr A' }))).toBe('not_found');
    expect((await x.svc.cancelDailyPayment('DP-000001', 'typed twice', DR_A, { only: 'Dr A' })).cancelled).toBe(true);
  });
});

describe('schema doc', () => {
  it('documents the Daily_Payments table and keeps it optional', () => {
    const md = readFileSync(new URL('../../grist/clinic-records-schema.md', import.meta.url), 'utf8');
    const section = md.split(/^## /m).find((s) => s.startsWith(`${DAILY_PAYMENTS}\n`));
    expect(section).toBeTruthy();
    for (const c of cols) expect(section!, c).toMatch(new RegExp(`\\b${c}\\b`));
    expect((RECORD_TABLE_NAMES as string[]).includes(DAILY_PAYMENTS)).toBe(false);
  });
});

describe('over HTTP', () => {
  const PW = 'correct horse 42'; const J = { 'content-type': 'application/json', 'x-flowhq-csrf': '1' };
  async function build(withTable: boolean) {
    const d = demoDocs(NOW);
    const doc = d.docs.REGISTRY!.Clinics!.find((r) => r.fields.Clinic_Slug === 'demo-physio')!.fields.Grist_Doc_ID as string;
    if (withTable) d.docs[doc]![DAILY_PAYMENTS] = []; else delete d.docs[doc]![DAILY_PAYMENTS];
    const mem = memoryGrist(d.docs, { columns: { [DAILY_PAYMENTS]: cols } });
    const adapter = createAutopilotAdapter({ gristBaseUrl: 'http://memory', gristApiKey: 'k', registryDocId: 'REGISTRY', timezone: 'Asia/Kolkata', locale: 'en-IN', currency: 'INR', fetchImpl: mem, clinic: loadClinicConfig('config/clinic.json'), cacheMs: 0, now: () => NOW });
    const h = hashPassword(PW);
    const users: UserRecord[] = [{ email: 'admin@test', name: 'Alex', role: 'admin', workspaces: ['*'], passwordHash: h }, { email: 'doc@test', name: 'Dr Doc', role: 'staff', workspaces: ['demo-physio'], clinician: 'Dr. Mahesh Tiwari', passwordHash: h }];
    const app = createApp({ adapter, profiles: new ProfileStore(null, 'clinic', d.profiles), users, sessionSecret: 'test-session-secret-0123456789abcdef-xyz', secureCookies: true, demo: false, now: () => NOW });
    const login = async (email: string) => (await app.request('/api/auth/login', { method: 'POST', headers: { ...J, 'x-forwarded-for': email }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie')!.split(';')[0]!;
    const call = (cookie: string, path: string, method = 'GET', body?: unknown) => app.request(`/api/w/demo-physio${path}`, { method, headers: { cookie, ...J }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { app, login, call };
  }
  const json = async <T,>(r: Response | Promise<Response>) => (await (await r).json()) as T;

  it('doctor records under their own name and sees only their own; the admin sees all and names the doctor; an unknown doctor is refused', async () => {
    const x = await build(true); const admin = await x.login('admin@test'); const doctor = await x.login('doc@test');
    expect((await json<{ modules: string[] }>(x.call(admin, '/workspace'))).modules).toContain('daily_payments');
    const made = await x.call(doctor, '/daily-payments', 'POST', input({ idemKey: 'same-form-1', doctor: 'Dr. Sandeep Tiwari' }));
    expect(made.status).toBe(201); expect((await json<{ payment: { doctor: string } }>(made)).payment.doctor).toBe('Dr. Mahesh Tiwari');
    expect((await x.call(doctor, '/daily-payments', 'POST', input({ idemKey: 'same-form-1', doctor: 'Dr. Sandeep Tiwari' }))).status).toBe(200);   // sent again: not saved twice
    expect((await x.call(admin, '/daily-payments', 'POST', input({ doctor: 'dr. sandeep tiwari', amountPaise: 70000 }))).status).toBe(201);
    expect((await x.call(admin, '/daily-payments', 'POST', input({ doctor: 'Dr. Nobody' }))).status).toBe(400);
    const mine = await json<{ count: number; totalPaise: number; doctors: unknown[] }>(x.call(doctor, '/daily-payments?month=2026-10'));
    expect([mine.count, mine.totalPaise, mine.doctors]).toEqual([1, 50000, []]);
    const all = await json<{ count: number; totalPaise: number; doctors: Array<{ name: string; amountPaise: number }> }>(x.call(admin, '/daily-payments?month=2026-10'));
    expect([all.count, all.totalPaise]).toEqual([2, 120000]);
    expect(all.doctors.map((d) => [d.name, d.amountPaise])).toEqual([['Dr. Sandeep Tiwari', 70000], ['Dr. Mahesh Tiwari', 50000]]);
    expect((await json<{ count: number }>(x.call(admin, '/daily-payments?month=2026-10&doctor=Dr.%20Mahesh%20Tiwari'))).count).toBe(1);
    expect((await json<{ count: number }>(x.call(admin, '/daily-payments?patient=GK-P-000001'))).count).toBe(2);
    expect((await x.call(doctor, '/daily-payments/DP-000002/cancel', 'POST', { reason: 'not mine' })).status).toBe(404);   // another doctor's line
    expect((await x.call(doctor, '/daily-payments/DP-000001/cancel', 'POST', { reason: 'typed twice' })).status).toBe(200);   // own line, same day
    expect((await x.app.request('/api/w/demo-physio/daily-payments', { method: 'POST', headers: { cookie: admin, 'content-type': 'application/json' }, body: JSON.stringify(input()) })).status).toBe(403);   // no CSRF header
    expect((await x.app.request('/api/w/demo-physio/daily-payments?month=2026-10')).status).toBe(401);
    expect((await x.call(admin, '/daily-payments', 'DELETE')).status).toBe(404);
    expect((await x.call(doctor, '/daily-payments/DP-000002', 'DELETE')).status).toBe(403);   // only an admin deletes, for good
    expect((await x.call(admin, '/daily-payments/DP-000002', 'DELETE')).status).toBe(200);
    expect((await json<{ rows: Array<{ entryId: string }> }>(x.call(admin, '/daily-payments?patient=GK-P-000001'))).rows.map((r) => r.entryId)).toEqual(['DP-000001']);   // the cancelled line stays; the deleted one is gone
  });

  it('is the money book: Monthly collections and the patient register count a payment entered here', async () => {
    const x = await build(true); const admin = await x.login('admin@test');
    const before = await json<{ totalPaise: number }>(x.call(admin, '/collections?month=2026-10'));
    const reg0 = await json<{ totals: { paidPaise: number } }>(x.call(admin, '/patients?pageSize=100'));
    expect((await x.call(admin, '/daily-payments', 'POST', input({ amountPaise: 123400 }))).status).toBe(201);
    expect((await json<{ totalPaise: number }>(x.call(admin, '/collections?month=2026-10'))).totalPaise).toBe(before.totalPaise + 123400);
    expect((await json<{ totals: { paidPaise: number } }>(x.call(admin, '/patients?pageSize=100'))).totals.paidPaise).toBe(reg0.totals.paidPaise + 123400);
  });

  it('without the Daily_Payments table the page is hidden and the other clinical pages stay', async () => {
    const x = await build(false); const admin = await x.login('admin@test');
    const w = await json<{ modules: string[] }>(x.call(admin, '/workspace'));
    expect(w.modules).toEqual(expect.arrayContaining(['patients', 'invoices'])); expect(w.modules).not.toContain('daily_payments');
    expect((await x.call(admin, '/daily-payments')).status).toBe(404);
  });
});
