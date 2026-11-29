// Invoices and prescriptions on WhatsApp: who is queued (and who never is), what n8n is given, retries, and the patient's private link.
// Over HTTP against the in-memory Grist (which rejects any column that is not in the schema). Synthetic data only.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { hashPassword, type UserRecord } from '../src/server/auth';
import { memoryGrist, type GristRecord } from '../src/server/grist';
import { ProfileStore } from '../src/server/profiles';
import { createAutopilotAdapter } from '../src/server/adapters/autopilot';
import { demoDocs } from '../src/server/demo/fixtures';
import { TokenStore, newToken } from '../src/server/booking/tokens';
import { DOCUMENT_COLUMNS, DOCUMENT_TABLE_NAMES, DOC_LINKS, RECORD_TABLE_NAMES, colNames } from '../src/server/records/schema';
import { loadClinicConfig } from '../src/server/clinic';

const NOON = Date.UTC(2026, 9, 7, 6, 30);          // 12:00 IST
const PW = 'correct horse 42';
const J = { 'content-type': 'application/json', 'x-flowhq-csrf': '1' };
const PHONE = '+919812345678';

async function build(opts: { tables?: boolean } = {}) {
  const clock = { t: NOON };
  const d = demoDocs(NOON);
  const doc = d.docs.REGISTRY!.Clinics!.find((r) => r.fields.Clinic_Slug === 'demo-physio')!.fields.Grist_Doc_ID as string;
  const tables = d.docs[doc]!;
  for (const t of RECORD_TABLE_NAMES) tables[t] = [];
  for (const t of DOCUMENT_TABLE_NAMES) { if (opts.tables === false) delete tables[t]; else tables[t] = []; }
  const columns = { ...Object.fromEntries(RECORD_TABLE_NAMES.map((t) => [t, colNames(t)])), ...Object.fromEntries(DOCUMENT_TABLE_NAMES.map((t) => [t, DOCUMENT_COLUMNS[t].map(([n]) => n)])) };
  const mem = memoryGrist(d.docs, { columns });
  const adapter = createAutopilotAdapter({ gristBaseUrl: 'http://memory', gristApiKey: 'k', registryDocId: 'REGISTRY', timezone: 'Asia/Kolkata', locale: 'en-IN', currency: 'INR', fetchImpl: mem, clinic: loadClinicConfig('config/clinic.json'), cacheMs: 0, now: () => clock.t });
  const h = hashPassword(PW);
  const users: UserRecord[] = [{ email: 'admin@test', name: 'Alex', role: 'admin', workspaces: ['*'], passwordHash: h }, { email: 'desk@test', name: 'Sam', role: 'staff', workspaces: ['demo-physio'], passwordHash: h }];
  const n8n = newToken('n8n', 'demo-physio'); const weak = newToken('weak', 'demo-physio', { scopes: ['config:read'] });
  const app = createApp({ adapter, profiles: new ProfileStore(null, 'clinic', d.profiles), users, sessionSecret: 'test-session-secret-0123456789abcdef-xyz', secureCookies: true, demo: false, now: () => clock.t, publicUrl: 'https://app.example.test', bookingTokens: new TokenStore([n8n.record, weak.record]) });
  const login = async (email: string) => (await app.request('/api/auth/login', { method: 'POST', headers: { ...J, 'x-forwarded-for': email }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie')!.split(';')[0]!;
  const admin = await login('admin@test'); const desk = await login('desk@test');
  const call = async (cookie: string, path: string, method = 'GET', body?: unknown) => {
    const r = await app.request(`/api/w/demo-physio${path}`, { method, headers: { cookie, ...J }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null };
  };
  const bot = async (path: string, method = 'GET', body?: unknown, token = n8n.token) => {
    const r = await app.request(`/api/booking${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null };
  };
  const outbox = async () => (await bot('/documents/outbox')).json.items as Array<{ link_id: string; clinic: string; phone: string; template: string; template_params: { name: string; clinic_name: string; link: string }; message_text: string }>;
  const patient = async (phone = PHONE, wanted = true, name = 'Asha Verma') => {
    const p = (await call(desk, '/patients', 'POST', { name, phone })).json as { patientId: string };
    if (!wanted) await call(desk, `/documents/consent/${p.patientId}`, 'PUT', { agreed: false });   // otherwise nothing is ticked: every patient is included
    return p.patientId;
  };
  const on = () => call(admin, '/documents/settings', 'PUT', { enabled: true });
  const invoice = async (patientId: string) => (await call(desk, '/invoices', 'POST', { patientId, date: '2026-10-07', lines: [{ description: 'Session', qty: 1, unitPaise: 80000 }], discountPaise: 0, applyTax: false, notes: '', idemKey: `k-${Math.random().toString(36).slice(2, 12)}` })).json.invoice.invoiceNo as string;
  const rxBody = (patientId: string, diagnosis = 'Strain') => ({ patientId, rxDate: '2026-10-07', treatingPhysio: '', bp: '', vitals: '', history: '', examination: '', diagnosis, treatmentPlan: '', exercises: '', advice: '', followUpOn: null });
  const links = () => tables[DOC_LINKS]!.map((r: GristRecord) => r.fields);
  const open = (url: string) => { const m = /\/d\/([^/]+)\/(.+)$/.exec(url)!; return app.request(`/api/public/documents/${m[1]}/${m[2]}`); };
  return { app, clock, tables, admin, desk, call, bot, outbox, patient, on, invoice, rxBody, links, open, weak: weak.token };
}

describe('who gets a document', () => {
  it('nothing is queued while the clinic switch is off (the default); only an admin turns it on', async () => {
    const x = await build(); const p = await x.patient(); const no = await x.invoice(p);
    expect(x.links()).toHaveLength(0); expect(await x.outbox()).toEqual([]);
    expect((await x.call(x.desk, `/documents/invoice/${no}`)).json).toMatchObject({ enabled: false, canSwitch: false, consent: true, blocker: '' });
    expect((await x.call(x.desk, `/documents/invoice/${no}/send`, 'POST', {})).status).toBe(409);
    expect((await x.call(x.desk, '/documents/settings', 'PUT', { enabled: true })).status).toBe(403);
    expect((await x.on()).status).toBe(200);
    expect(x.links()).toHaveLength(0);   // turning it on does not send old documents
  });

  it('a new invoice and a new prescription are queued once each; editing a prescription is not', async () => {
    const x = await build(); await x.on(); const p = await x.patient(); const no = await x.invoice(p);
    const rx = (await x.call(x.desk, '/prescriptions', 'POST', x.rxBody(p))).json as { rxId: string };
    expect((await x.call(x.desk, `/prescriptions/${rx.rxId}`, 'PUT', { ...x.rxBody(p, 'Changed'), baseVersion: 1 })).status).toBe(200);
    await x.call(x.desk, `/documents/invoice/${no}/send`, 'POST', {});   // already waiting: not queued twice
    expect(x.links().map((l) => [l.Doc_Type, l.Doc_No, l.Send_Status])).toEqual([['invoice', no, 'pending'], ['prescription', rx.rxId, 'pending']]);
    const items = await x.outbox();
    expect(items.map((i) => [i.template, i.phone, i.clinic, i.template_params.name])).toEqual([['invoice_ready', PHONE, 'demo-physio', 'Asha'], ['prescription_ready', PHONE, 'demo-physio', 'Asha']]);
    expect(items[0]!.template_params.link).toMatch(/^https:\/\/app\.example\.test\/d\/demo-physio\/DOC-000001\.[A-Za-z0-9_-]{43}$/);
    expect(items[0]!.message_text).not.toContain('http');
  });

  it('every patient is included without anyone ticking anything', async () => {
    const x = await build(); await x.on(); const p = await x.patient(); await x.invoice(p);
    expect(x.tables.Document_Consent).toHaveLength(0);
    expect(x.links().map((l) => l.Send_Status)).toEqual(['pending']);
    expect((await x.call(x.desk, `/documents/consent/${p}`)).json).toEqual({ agreed: true });
  });

  it('never when switched off for the patient, without a valid number, or after an opt-out; the screen says why', async () => {
    const x = await build(); await x.on();
    const quiet = await x.patient('+919812345001', false, 'Said No');
    const noPhone = await x.patient('', true, 'No Phone');
    const out = await x.patient('+919812345002', true, 'Opted Out');
    x.tables.LEADS!.push({ id: 9001, fields: { Phone: '+919812345002', Opted_Out: true } });
    const nos = [await x.invoice(quiet), await x.invoice(noPhone), await x.invoice(out)];
    expect(x.links()).toHaveLength(0);
    const why = await Promise.all(nos.map(async (n) => (await x.call(x.desk, `/documents/invoice/${n}`)).json.blocker));
    expect(why).toEqual(['sending is switched off for this patient', 'no valid mobile number', 'the patient opted out of WhatsApp messages']);
    for (const n of nos) expect((await x.call(x.desk, `/documents/invoice/${n}/send`, 'POST', {})).status).toBe(409);
  });

  it('re-checks at send time: opt-out, switching the patient off and a voided invoice cancel; a taken-over chat and night-time wait', async () => {
    const x = await build(); await x.on(); const p = await x.patient(); const no = await x.invoice(p);
    x.tables.Conversations!.push({ id: 9001, fields: { Phone: PHONE, Automation_Paused: true } });
    expect(await x.outbox()).toEqual([]); expect(x.links()[0]!.Send_Status).toBe('pending');
    x.tables.Conversations!.pop();
    x.clock.t = Date.UTC(2026, 9, 7, 17, 0);   // 22:30 IST
    expect(await x.outbox()).toEqual([]); expect((await x.call(x.desk, `/documents/invoice/${no}`)).json.quietHours).toBe(true);
    x.clock.t = NOON;
    expect(await x.outbox()).toHaveLength(1);
    x.tables.LEADS!.push({ id: 9002, fields: { Phone: PHONE, Opted_Out: true } });
    expect(await x.outbox()).toEqual([]); expect([x.links()[0]!.Send_Status, x.links()[0]!.Send_Error]).toEqual(['cancelled', 'the patient opted out of WhatsApp messages']);
    x.tables.LEADS!.pop();
    const second = await x.invoice(p); await x.call(x.desk, `/documents/consent/${p}`, 'PUT', { agreed: false });
    expect(x.links().find((l) => l.Doc_No === second)!.Send_Status).toBe('cancelled');
    await x.call(x.desk, `/documents/consent/${p}`, 'PUT', { agreed: true });
    const third = await x.invoice(p); await x.call(x.admin, `/invoices/${third}/void`, 'POST', { reason: 'mistake' });
    expect(await x.outbox()).toEqual([]); expect(x.links().find((l) => l.Doc_No === third)!.Send_Status).toBe('cancelled');
  });

  it('records the result: retries five times then gives up; success is final; nothing stale is sent late; switching off cancels', async () => {
    const x = await build(); await x.on(); const p = await x.patient(); const no = await x.invoice(p);
    for (let i = 0; i < 5; i++) expect((await x.bot('/documents/DOC-000001/sent', 'POST', { ok: false, error: '132001: template not found for +919812345678 https://a.example/x' })).status).toBe(200);
    expect([x.links()[0]!.Send_Status, x.links()[0]!.Attempts]).toEqual(['failed', 5]);
    expect(x.links()[0]!.Send_Error).toBe('132001: template not found for [number] [link]');
    expect(await x.outbox()).toEqual([]);
    await x.call(x.desk, `/documents/invoice/${no}/send`, 'POST', {});
    await x.bot('/documents/DOC-000002/sent', 'POST', { ok: true });
    await x.bot('/documents/DOC-000002/sent', 'POST', { ok: false, error: 'late' });
    expect((await x.call(x.desk, `/documents/invoice/${no}`)).json.last).toMatchObject({ status: 'sent', error: '' });
    await x.call(x.desk, `/documents/invoice/${no}/send`, 'POST', {});
    x.clock.t = NOON + 25 * 3600000;
    expect(await x.outbox()).toEqual([]); expect(x.links()[2]!.Send_Status).toBe('failed');
    x.clock.t = NOON;
    await x.call(x.desk, `/documents/invoice/${no}/send`, 'POST', {});
    await x.call(x.admin, '/documents/settings', 'PUT', { enabled: false });
    expect(x.links()[3]!.Send_Status).toBe('cancelled');
  });

  it('only a token with documents:send may read the queue, and a sign-in is not enough', async () => {
    const x = await build(); await x.on(); await x.invoice(await x.patient());
    expect((await x.bot('/documents/outbox', 'GET', undefined, x.weak)).status).toBe(403);
    expect((await x.app.request('/api/booking/documents/outbox', { headers: { cookie: x.admin } })).status).toBe(401);
    expect(x.links()[0]!.Send_Status).toBe('pending');
  });
});

describe('the private link', () => {
  it('opens exactly that document with no sign-in; a changed token, a repointed row, switching off and expiry all close it', async () => {
    const x = await build(); await x.on(); const p = await x.patient(); const no = await x.invoice(p); const other = await x.invoice(await x.patient('+919812345009', true, 'Other Person'));
    const url = (await x.outbox())[0]!.template_params.link;
    const ok = await x.open(url);
    expect(ok.status).toBe(200); expect(ok.headers.get('x-robots-tag')).toContain('noindex'); expect(ok.headers.get('cache-control')).toBe('no-store'); expect(ok.headers.get('set-cookie')).toBeNull();
    const body = await ok.json() as { type: string; invoice: { invoiceNo: string }; patient: { name: string } };
    expect([body.type, body.invoice.invoiceNo, body.patient.name]).toEqual(['invoice', no, 'Asha Verma']);
    expect((await x.open(`${url.slice(0, -2)}AA`)).status).toBe(404);
    expect((await x.open(url.replace('DOC-000001', 'DOC-000002'))).status).toBe(404);   // another document's id with this signature
    x.tables[DOC_LINKS]![0]!.fields.Doc_No = other;                                     // someone edits the row in Grist
    expect((await x.open(url)).status).toBe(404);
    x.tables[DOC_LINKS]![0]!.fields.Doc_No = no;
    x.clock.t = NOON + 31 * 86400000; expect((await x.open(url)).status).toBe(404);
    x.clock.t = NOON; expect((await x.open(url)).status).toBe(200);
    await x.call(x.desk, `/documents/invoice/${no}/stop`, 'POST', {});
    expect((await x.open(url)).status).toBe(404);
    expect((await x.app.request('/api/w/demo-physio/invoices')).status).toBe(401);       // the link gives no other access
  });

  it('serves only that prescription’s photos', async () => {
    const x = await build(); await x.on(); const p = await x.patient();
    const rx = (await x.call(x.desk, '/prescriptions', 'POST', x.rxBody(p))).json as { rxId: string };
    const url = (await x.outbox())[0]!.template_params.link; const [, ws, token] = /\/d\/([^/]+)\/(.+)$/.exec(url)!;
    expect((await (await x.open(url)).json() as { prescription: { rxId: string } }).prescription.rxId).toBe(rx.rxId);
    expect((await x.app.request(`/api/public/documents/${ws}/${token}/images/IMG-999999`)).status).toBe(404);
  });
});

describe('where it is not set up', () => {
  it('every other page works, creating an invoice still works, and there is no document route', async () => {
    const x = await build({ tables: false }); const p = await x.patient(PHONE, false);
    expect(await x.invoice(p)).toMatch(/-000001$/);
    expect((await x.call(x.admin, '/documents/settings')).status).toBe(404);
    expect((await x.bot('/documents/outbox')).status).toBe(503);
    expect((await x.app.request(`/api/public/documents/demo-physio/DOC-000001.${'a'.repeat(43)}`)).status).toBe(404);
  });
  it('the two tables are documented and optional', () => {
    const md = readFileSync(new URL('../../grist/clinic-records-schema.md', import.meta.url), 'utf8');
    for (const t of DOCUMENT_TABLE_NAMES) {
      const section = md.split(/^## /m).find((s) => s.startsWith(`${t}\n`));
      expect(section, t).toBeTruthy();
      for (const [c] of DOCUMENT_COLUMNS[t]) expect(section!, `${t}.${c}`).toMatch(new RegExp(`\\b${c}\\b`));
      expect((RECORD_TABLE_NAMES as string[]).includes(t)).toBe(false);
    }
  });
});
