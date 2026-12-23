// An admin's permanent deletes: a patient with every record kept for them, a payment, an invoice. Only an admin; a typed confirmation for a
// patient (the name) and an invoice (the number); nothing of another patient is touched; the audit log keeps IDs and counts only.
import { describe, expect, it } from 'vitest';
import { GristClient, memoryGrist, type GristRecord } from '../src/server/grist';
import { RecordsService, type Actor } from '../src/server/records/service';
import { DAILY_PAYMENTS, DAILY_PAYMENT_COLUMNS, DOC_CONSENT, DOCUMENT_COLUMNS, RECORD_TABLE_NAMES, RT, colNames } from '../src/server/records/schema';
import type { InvoiceInput } from '../src/core/clinical';

const NOW = Date.UTC(2026, 9, 7, 6, 30);
const ADMIN: Actor = { email: 'admin@test', name: 'Admin', role: 'admin' };
const DESK: Actor = { email: 'desk@test', name: 'Desk', role: 'staff' };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]);
const key = () => `key-${Math.random().toString(36).slice(2, 12)}`;
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e as { code?: string }).code || String(e));

function setup() {
  const docs: Record<string, Record<string, GristRecord[]>> = { D: { ...Object.fromEntries(RECORD_TABLE_NAMES.map((t) => [t, [] as GristRecord[]])), [DAILY_PAYMENTS]: [], [DOC_CONSENT]: [] } };
  const mem = memoryGrist(docs, { columns: { ...Object.fromEntries(RECORD_TABLE_NAMES.map((t) => [t, colNames(t)])), [DAILY_PAYMENTS]: DAILY_PAYMENT_COLUMNS.map(([c]) => c), [DOC_CONSENT]: DOCUMENT_COLUMNS[DOC_CONSENT].map(([c]) => c) } });
  const svc = new RecordsService(new GristClient('http://memory', '', mem), 'D', { tz: 'Asia/Kolkata', clinic: () => ({ idPrefix: 'GK', name: 'Test', tagline: '', address: '', phones: [], timings: '', runBy: '', clinicians: [{ name: 'Dr A', qualifications: '', regNo: '', mobile: '' }], tax: null }), now: () => NOW });
  return { svc, docs, t: (name: string) => docs.D![name]! };
}
const inv = (patientId: string, over: Partial<InvoiceInput> = {}): InvoiceInput => ({ patientId, date: '2026-10-05', lines: [{ description: 'Session', qty: 2, unitPaise: 50000 }], discountPaise: 0, applyTax: false, notes: '', idemKey: key(), ...over });

async function patientWithEverything(svc: RecordsService) {
  const a = (await svc.createPatient({ name: 'Asha Rao', phone: '9876543210' }, ADMIN)).patientId;
  const b = (await svc.createPatient({ name: 'Vijay Das', phone: '9876543211' }, ADMIN, true)).patientId;
  for (const id of [a, b]) {
    const rx = await svc.savePrescription({ patientId: id, rxDate: '2026-10-06', treatingPhysio: 'Dr A', bp: '', vitals: '', history: 'h', examination: 'e', diagnosis: 'd', treatmentPlan: 't', exercises: '', advice: '', followUpOn: null }, ADMIN);
    await svc.addImage(rx.rxId, { bytes: JPEG, name: 'x.jpg' }, ADMIN);
    await svc.createInvoice(inv(id, { payment: { amountPaise: 40000, method: 'Cash', reference: '', paidOn: '2026-10-05' } }), ADMIN);
    await svc.addDailyPayment({ date: '2026-10-07', patientId: id, amountPaise: 50000, method: 'UPI', notes: '', idemKey: key() }, ADMIN);
    await svc.setVisit({ patientId: id, date: '2026-10-06', status: 'Attended' }, ADMIN);
  }
  return [a, b] as const;
}

describe('deleting a patient', () => {
  it('shows what goes with them, then removes the patient and all of it, and nothing of anyone else', async () => {
    const x = setup(); const [a, b] = await patientWithEverything(x.svc);
    expect(await x.svc.patientDeletePreview(a)).toEqual({ patientId: a, name: 'Asha Rao', prescriptions: 1, photos: 1, invoices: 1, payments: 2, visits: 1 });
    expect(await code(x.svc.deletePatient(a, 'Asha Rao', DESK))).toBe('forbidden');
    expect(await code(x.svc.deletePatient(a, 'Asha', ADMIN))).toBe('confirm_mismatch');
    const out = await x.svc.deletePatient(a, ' asha rao ', ADMIN);   // case and spaces need not match exactly
    expect(out.removed).toMatchObject({ prescriptions: 1, photos: 1, invoices: 1, invoiceLines: 1, invoicePayments: 1, dailyPayments: 2, visits: 1 });
    for (const t of [RT.patients, RT.prescriptions, RT.rxImages, RT.invoices, RT.payments, RT.visits, DAILY_PAYMENTS]) expect(x.t(t).some((r) => r.fields.Patient_ID === a), t).toBe(false);
    expect(x.t(RT.invoiceLines)).toHaveLength(1);   // only Vijay's invoice line is left
    expect((await x.svc.listPatients({})).rows.map((p) => p.patientId)).toEqual([b]);
    expect((await x.svc.profile(b))!.patient).toMatchObject({ billedPaise: 100000, paidPaise: 90000 });   // the other patient is untouched
    const log = x.t(RT.audit).map((r) => r.fields).filter((f) => f.Action === 'patient.delete');
    expect(log).toHaveLength(1); expect(log[0]).toMatchObject({ User: 'admin@test', Record: a });
    expect(String(log[0]!.Summary)).not.toMatch(/Asha/);   // IDs and counts only
    expect(await code(x.svc.deletePatient(a, 'Asha Rao', ADMIN))).toBe('not_found');
  });
});

describe('deleting a payment or an invoice', () => {
  it('a payment: admin only; one that settles an invoice takes the invoice payment with it', async () => {
    const x = setup(); const [a] = await patientWithEverything(x.svc);
    const copy = x.t(DAILY_PAYMENTS).find((r) => r.fields.Patient_ID === a && r.fields.Payment_ID)!;
    expect(await code(x.svc.deleteDailyPayment(String(copy.fields.Entry_ID), DESK))).toBe('forbidden');
    await x.svc.deleteDailyPayment(String(copy.fields.Entry_ID), ADMIN);
    expect(x.t(DAILY_PAYMENTS).some((r) => r.id === copy.id)).toBe(false);
    expect(x.t(RT.payments).some((r) => r.fields.Payment_ID === copy.fields.Payment_ID)).toBe(false);
    const invoice = (await x.svc.listInvoices({ patientId: a }))[0]!;
    expect([invoice.paidPaise, invoice.paymentStatus]).toEqual([0, 'unpaid']);
    expect((await x.svc.collections('2026-10')).totalPaise).toBe(40000 + 50000 + 50000);   // a's UPI line, and b's two
  });

  it('an invoice: admin only, typed number; its lines, payments and money book lines go too', async () => {
    const x = setup(); const [a, b] = await patientWithEverything(x.svc);
    const no = (await x.svc.listInvoices({ patientId: a }))[0]!.invoiceNo;
    expect(await code(x.svc.deleteInvoice(no, no, DESK))).toBe('forbidden');
    expect(await code(x.svc.deleteInvoice(no, 'GK-2026-9', ADMIN))).toBe('confirm_mismatch');
    await x.svc.deleteInvoice(no, no.toLowerCase(), ADMIN);
    expect(await x.svc.getInvoice(no)).toBeNull();
    for (const t of [RT.invoiceLines, RT.payments, DAILY_PAYMENTS]) expect(x.t(t).some((r) => r.fields.Invoice_No === no), t).toBe(false);
    expect(x.t(DAILY_PAYMENTS).filter((r) => r.fields.Patient_ID === a)).toHaveLength(1);   // the payment with no invoice stays
    expect((await x.svc.listInvoices({ patientId: b }))).toHaveLength(1);
  });
});
