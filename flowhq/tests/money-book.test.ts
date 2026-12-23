// The money book: once a clinic has the Daily_Payments table, it holds every rupee received and every "collected" figure is read from it.
// A payment taken on an invoice is copied in (linked), Daily payments can settle an invoice, dues = billed minus paid, the payment photo,
// date ranges for the week view, and the catch-up sync for old invoice payments. In-memory Grist (it rejects unknown columns). Synthetic data only.
import { describe, expect, it } from 'vitest';
import { GristClient, memoryGrist, type GristRecord } from '../src/server/grist';
import { RecordsService, type Actor } from '../src/server/records/service';
import { DAILY_PAYMENTS, DAILY_PAYMENT_COLUMNS, RECORD_TABLE_NAMES, RT, colNames } from '../src/server/records/schema';
import type { DailyPaymentInput, InvoiceInput } from '../src/core/clinical';

const NOW = Date.UTC(2026, 9, 7, 6, 30);          // 2026-10-07 12:00 IST
const ADMIN: Actor = { email: 'admin@test', name: 'Admin', role: 'admin' };
const DESK: Actor = { email: 'desk@test', name: 'Desk', role: 'staff' };
const DR_A: Actor = { email: 'a@test', name: 'A', role: 'staff', clinician: 'Dr A' };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6]);

function setup(withBook = true) {
  const docs: Record<string, Record<string, GristRecord[]>> = { D: Object.fromEntries(RECORD_TABLE_NAMES.map((t) => [t, [] as GristRecord[]])) };
  if (withBook) docs.D![DAILY_PAYMENTS] = [];
  const columns = { ...Object.fromEntries(RECORD_TABLE_NAMES.map((t) => [t, colNames(t)])), [DAILY_PAYMENTS]: DAILY_PAYMENT_COLUMNS.map(([c]) => c) };
  const mem = memoryGrist(docs, { columns });
  const clinicians = ['Dr A', 'Dr B'].map((name) => ({ name, qualifications: '', regNo: '', mobile: '' }));
  const svc = new RecordsService(new GristClient('http://memory', '', mem), 'D', { tz: 'Asia/Kolkata', clinic: () => ({ idPrefix: 'GK', name: 'Test', tagline: '', address: '', phones: [], timings: '', runBy: '', clinicians, tax: null }), now: () => NOW });
  return { svc, docs, mem, book: () => docs.D![DAILY_PAYMENTS] || [] };
}
const key = () => `key-${Math.random().toString(36).slice(2, 12)}`;
const inv = (patientId: string, over: Partial<InvoiceInput> = {}): InvoiceInput => ({ patientId, date: '2026-10-05', lines: [{ description: 'Session', qty: 4, unitPaise: 50000 }], discountPaise: 0, applyTax: false, notes: '', idemKey: key(), doctor: 'Dr A', ...over });
const dp = (patientId: string, over: Partial<DailyPaymentInput> = {}): DailyPaymentInput => ({ date: '2026-10-07', patientId, amountPaise: 50000, method: 'Cash', notes: '', idemKey: key(), ...over });
const code = async (p: Promise<unknown>) => p.then(() => 'ok', (e) => (e as { code?: string }).code || String(e));
async function twoPatients(svc: RecordsService) {
  const a = await svc.createPatient({ name: 'Asha Rao', phone: '9876543210' }, ADMIN);
  const b = await svc.createPatient({ name: 'Vijay Das', phone: '9876543211' }, ADMIN, true);
  return [a.patientId, b.patientId] as const;
}

describe('a payment taken on an invoice lands in the money book', () => {
  it('copies it, linked, under the invoice doctor; voiding the payment cancels the copy', async () => {
    const x = setup(); const [p1] = await twoPatients(x.svc);
    const made = await x.svc.createInvoice(inv(p1, { payment: { amountPaise: 80000, method: 'UPI', reference: 'UTR123', paidOn: '2026-10-05' } }), DESK);
    expect(x.book()).toHaveLength(1);
    const line = x.book()[0]!.fields;
    expect([line.Entry_ID, line.Invoice_No, line.Payment_ID, line.Amount_Paise, line.Method, line.Doctor, line.Patient_Name]).toEqual(['DP-000001', made.invoice.invoiceNo, 'PAY-000001', 80000, 'UPI', 'Dr A', 'Asha Rao']);
    expect(line.Notes).toBe(`Invoice ${made.invoice.invoiceNo} · ref UTR123`);
    await x.svc.addPayment(made.invoice.invoiceNo, { amountPaise: 20000, method: 'Cash', reference: '', paidOn: '2026-10-06', idemKey: 'second-payment' }, DESK);
    await x.svc.addPayment(made.invoice.invoiceNo, { amountPaise: 20000, method: 'Cash', reference: '', paidOn: '2026-10-06', idemKey: 'second-payment' }, DESK);   // sent twice
    expect(x.book()).toHaveLength(2);
    await x.svc.voidPayment('PAY-000002', 'wrong amount', ADMIN);
    expect(x.book()[1]!.fields).toMatchObject({ Cancelled: true, Cancel_Reason: 'Invoice payment voided: wrong amount' });
    const month = await x.svc.dailyPayments({ month: '2026-10' }, ADMIN);
    expect([month.count, month.totalPaise]).toEqual([1, 80000]);
  });

  it('a clinic without the book keeps the old rule (invoice payments) and nothing is copied', async () => {
    const x = setup(false); const [p1] = await twoPatients(x.svc);
    await x.svc.createInvoice(inv(p1, { payment: { amountPaise: 80000, method: 'UPI', reference: '', paidOn: '2026-10-05' } }), DESK);
    expect((await x.svc.collections('2026-10')).totalPaise).toBe(80000);
    expect((await x.svc.listPatients({})).totals).toEqual({ billedPaise: 200000, paidPaise: 80000, outstandingPaise: 120000 });
  });
});

describe('patients from abroad', () => {
  it('registers a foreign number in international form, and an Indian number written locally as before', async () => {
    const x = setup();
    expect((await x.svc.createPatient({ name: 'Emma Clarke', phone: '+44 7700 900123' }, ADMIN)).phone).toBe('+447700900123');
    expect((await x.svc.createPatient({ name: 'Ravi Kumar', phone: '98765 43210' }, ADMIN)).phone).toBe('+919876543210');
    expect(await code(x.svc.createPatient({ name: 'Bad Number', phone: '+44 12' }, ADMIN))).toBe('invalid_phone');
  });
});

describe('every money figure is read from the book', () => {
  it('collections, the register, the patient and the dashboard all count money entered in Daily payments; dues = billed minus paid', async () => {
    const x = setup(); const [p1, p2] = await twoPatients(x.svc);
    await x.svc.createInvoice(inv(p1, { payment: { amountPaise: 50000, method: 'UPI', reference: '', paidOn: '2026-10-05' } }), DESK);   // billed 2000, paid 500 on the invoice
    await x.svc.addDailyPayment(dp(p1, { amountPaise: 70000, doctor: 'Dr A' }), DESK);            // paid 700 more in Daily payments
    await x.svc.addDailyPayment(dp(p2, { amountPaise: 30000 }), DESK);                             // a session paid with no invoice at all
    expect((await x.svc.collections('2026-10')).totalPaise).toBe(150000);
    const reg = await x.svc.listPatients({});
    expect(reg.totals).toEqual({ billedPaise: 200000, paidPaise: 150000, outstandingPaise: 80000 });
    expect(reg.rows.find((r) => r.patientId === p2)).toMatchObject({ billedPaise: 0, paidPaise: 30000, outstandingPaise: 0 });   // paid more than billed: owes nothing, never negative
    expect((await x.svc.profile(p1))!.patient).toMatchObject({ billedPaise: 200000, paidPaise: 120000, outstandingPaise: 80000 });
    const sum = await x.svc.doctorSummary(7, undefined, true);
    expect([sum.collectedTodayPaise, sum.tiles.collected.value, sum.tiles.outstanding.value]).toEqual([100000, 150000, 80000]);
    expect(sum.owing).toEqual([{ patientId: p1, name: 'Asha Rao', outstandingPaise: 80000 }]);
    expect(sum.byDoctor!.map((d) => [d.name, d.collectedPaise, d.outstandingPaise])).toEqual([['Dr A', 120000, 80000], ['Dr B', 0, 0], ['Other (front desk / admin)', 30000, 0]]);
    // a doctor's own view: the invoices they raised and the money they took
    const mine = await x.svc.doctorSummary(7, { only: 'Dr A' });
    expect([mine.tiles.collected.value, mine.tiles.outstanding.value]).toEqual([120000, 80000]);
  });

  it('a cancelled line is left out of every figure', async () => {
    const x = setup(); const [p1] = await twoPatients(x.svc);
    const a = await x.svc.addDailyPayment(dp(p1, { amountPaise: 99900 }), DESK);
    await x.svc.cancelDailyPayment(a.payment.entryId, 'typed twice', DESK);
    expect((await x.svc.collections('2026-10')).totalPaise).toBe(0);
    expect((await x.svc.doctorSummary(7)).collectedTodayPaise).toBe(0);
  });
});

describe('settling an invoice from Daily payments', () => {
  it('records the invoice payment and the linked line once; the invoice shows Paid; refuses too much or another patient', async () => {
    const x = setup(); const [p1, p2] = await twoPatients(x.svc);
    const { invoice } = await x.svc.createInvoice(inv(p1, { doctor: 'Dr B' }), DESK);
    expect(await code(x.svc.addDailyPayment(dp(p1, { amountPaise: 200001, settleInvoice: invoice.invoiceNo }), DESK))).toBe('overpayment');
    expect(await code(x.svc.addDailyPayment(dp(p2, { settleInvoice: invoice.invoiceNo }), DESK))).toBe('unknown_invoice');
    expect(await code(x.svc.addDailyPayment(dp(p1, { settleInvoice: invoice.invoiceNo }), DR_A, { only: 'Dr A' }))).toBe('unknown_invoice');   // not Dr A's invoice
    const k = key();
    const made = await x.svc.addDailyPayment(dp(p1, { amountPaise: 200000, settleInvoice: invoice.invoiceNo, idemKey: k }), DESK);
    await x.svc.addDailyPayment(dp(p1, { amountPaise: 200000, settleInvoice: invoice.invoiceNo, idemKey: k }), DESK);   // sent twice
    expect([made.payment.invoiceNo, made.payment.paymentId, made.payment.doctor]).toEqual([invoice.invoiceNo, 'PAY-000001', 'Dr B']);   // follows the invoice's doctor
    expect(x.book()).toHaveLength(1); expect(x.docs.D![RT.payments]).toHaveLength(1);
    expect((await x.svc.getInvoice(invoice.invoiceNo))!.paymentStatus).toBe('paid');
    expect((await x.svc.collections('2026-10')).totalPaise).toBe(200000);   // counted once
  });

  it('only an admin cancels a line that settles an invoice, and that voids the invoice payment too', async () => {
    const x = setup(); const [p1] = await twoPatients(x.svc);
    const { invoice } = await x.svc.createInvoice(inv(p1), DESK);
    const made = await x.svc.addDailyPayment(dp(p1, { amountPaise: 100000, settleInvoice: invoice.invoiceNo }), DESK);
    expect(made.payment.canCancel).toBe(false);
    expect(await code(x.svc.cancelDailyPayment(made.payment.entryId, 'wrong', DESK))).toBe('forbidden');
    await x.svc.cancelDailyPayment(made.payment.entryId, 'wrong patient', ADMIN);
    const after = (await x.svc.getInvoice(invoice.invoiceNo))!;
    expect([after.paidPaise, after.paymentStatus, after.payments[0]!.voided]).toEqual([0, 'unpaid', true]);
  });
});

describe('the payment photo', () => {
  it('can be attached by whoever entered the line that day (or an admin), is checked, and is served back', async () => {
    const x = setup(); const [p1] = await twoPatients(x.svc);
    const { payment } = await x.svc.addDailyPayment(dp(p1, { method: 'UPI' }), DESK);
    expect([payment.hasProof, payment.canAddProof]).toEqual([false, true]);
    expect(await code(x.svc.addDailyProof(payment.entryId, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), DESK))).toBe('invalid_file_type');
    expect(await code(x.svc.addDailyProof(payment.entryId, JPEG, { ...DESK, email: 'someone@test' }))).toBe('forbidden');
    expect((await x.svc.addDailyProof(payment.entryId, JPEG, DESK)).hasProof).toBe(true);
    const got = await x.svc.readDailyProof(payment.entryId);
    expect([got!.mime, Array.from(got!.bytes)]).toEqual(['image/jpeg', Array.from(JPEG)]);
    expect((await x.svc.dailyPayments({ month: '2026-10' }, ADMIN)).rows[0]!.hasProof).toBe(true);
    expect(await x.svc.readDailyProof(payment.entryId, { only: 'Dr A' })).toBeNull();   // another doctor's line
  });
});

describe('date ranges (the week view)', () => {
  it('lists a range of days, refuses ranges over 62 days by falling back to the month', async () => {
    const x = setup(); const [p1] = await twoPatients(x.svc);
    for (const date of ['2026-09-30', '2026-10-01', '2026-10-04', '2026-10-05']) await x.svc.addDailyPayment(dp(p1, { date }), DESK);
    const wk = await x.svc.dailyPayments({ from: '2026-09-28', to: '2026-10-04' }, ADMIN);
    expect([wk.from, wk.to, wk.month, wk.count, wk.totalPaise]).toEqual(['2026-09-28', '2026-10-04', null, 3, 150000]);
    expect((await x.svc.dailyPayments({ from: '2026-01-01', to: '2026-10-04' }, ADMIN)).month).toBe('2026-10');
  });
});

describe('copying the old invoice payments in (sync)', () => {
  it('dry run lists, skips what looks already entered, apply copies once, and is safe to run again', async () => {
    const x = setup(); const [p1, p2] = await twoPatients(x.svc);
    // old data: invoice payments made before the book existed, and one of them also typed into Daily payments by hand
    const { invoice: i1 } = await x.svc.createInvoice(inv(p1), DESK);
    const { invoice: i2 } = await x.svc.createInvoice(inv(p2), DESK);
    const saved = x.docs.D![DAILY_PAYMENTS]!; delete x.docs.D![DAILY_PAYMENTS];   // the book does not exist yet
    await x.svc.addPayment(i1.invoiceNo, { amountPaise: 50000, method: 'Cash', reference: '', paidOn: '2026-10-05', idemKey: 'old-pay-1' }, DESK);
    await x.svc.addPayment(i2.invoiceNo, { amountPaise: 70000, method: 'UPI', reference: '', paidOn: '2026-10-06', idemKey: 'old-pay-2' }, DESK);
    x.docs.D![DAILY_PAYMENTS] = saved;
    await x.svc.addDailyPayment(dp(p2, { date: '2026-10-06', amountPaise: 70000 }), DESK);   // the same money as old-2, entered by hand
    const dry = await x.svc.syncPaymentBook(false, ADMIN);
    expect([dry.applied, dry.copy.map((c) => c.paymentId), dry.skipped.map((c) => [c.paymentId, c.looksLike]), dry.alreadyLinked]).toEqual([false, ['PAY-000001'], [['PAY-000002', 'DP-000001']], 0]);
    expect(x.book()).toHaveLength(1);   // a dry run writes nothing
    const done = await x.svc.syncPaymentBook(true, ADMIN);
    expect(done.copy).toHaveLength(1); expect(x.book()).toHaveLength(2);
    expect(x.book()[1]!.fields).toMatchObject({ Payment_ID: 'PAY-000001', Invoice_No: i1.invoiceNo, Amount_Paise: 50000 });
    const again = await x.svc.syncPaymentBook(true, ADMIN);
    expect([again.copy.length, again.alreadyLinked, again.skipped.length]).toEqual([0, 1, 1]);
    const forced = await x.svc.syncPaymentBook(true, ADMIN, ['PAY-000002']);   // checked: it really is separate money
    expect(forced.copy.map((c) => c.paymentId)).toEqual(['PAY-000002']); expect(x.book()).toHaveLength(3);
  });
});
