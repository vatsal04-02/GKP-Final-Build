// The printed invoice: the note is part of "On account of" (no separate Note line), and two different invoices share one sheet. Synthetic data only.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ClinicProfile, Invoice } from '../src/core/clinical';
import { InvoiceDocument, InvoicePairDocument, onAccountOf } from '../src/web/clinical/documents';

const inv = (over: Partial<Invoice> = {}): Invoice => ({ invoiceNo: 'GK-2026-000001', patientId: 'GK-P-000001', patientName: 'Asha Rao', date: '2026-12-23', status: 'issued', subtotalPaise: 1000000, discountPaise: 0, taxLabel: '', taxRateBp: 0, taxPaise: 0,
  totalPaise: 1000000, paidPaise: 0, balancePaise: 1000000, paymentStatus: 'unpaid', notes: 'Physiotherapy treatment for neck pain', voidReason: '', createdAt: null, createdBy: 'Dr A', payments: [],
  lines: [{ lineNo: 1, description: 'Physiotherapy', qty: 20, unitPaise: 50000, totalPaise: 1000000 }], sessionFrom: '2026-12-02', sessionTo: '2026-12-21', ...over });
const clinic: ClinicProfile = { name: 'Test Clinic', tagline: '', address: 'Somewhere', phones: [], timings: '', runBy: '', clinicians: [], tax: null };
const patient = { name: 'Asha Rao', patientId: 'GK-P-000001' };

describe('On account of', () => {
  it('starts with the note, then the dates', () => expect(onAccountOf(inv())).toEqual(['Physiotherapy treatment for neck pain, from 02/12/2026 to 21/12/2026, 20 days × ₹500.00']));
  it('uses the service name when there is no note', () => expect(onAccountOf(inv({ notes: ' ' }))[0]).toBe('Physiotherapy, from 02/12/2026 to 21/12/2026, 20 days × ₹500.00'));
  it('a single visit prints one date', () => expect(onAccountOf(inv({ sessionTo: '2026-12-02', notes: 'Home visit', lines: [{ lineNo: 1, description: 'Physiotherapy', qty: 1, unitPaise: 80000, totalPaise: 80000 }] }))[0]).toBe('Home visit, on 02/12/2026, 1 day × ₹800.00'));
  it('keeps the service and price when there are no dates', () => expect(onAccountOf(inv({ sessionFrom: null, sessionTo: null, notes: 'Home visit.\n' }))[0]).toBe('Home visit, Physiotherapy (20 × ₹500.00)'));
  it('keeps discount on its own line', () => expect(onAccountOf(inv({ discountPaise: 10000 }))[1]).toBe('Less discount ₹100.00'));
});

it('prints the note once, with no Note line', () => {
  const out = renderToStaticMarkup(createElement(InvoiceDocument, { clinic, inv: inv(), patient }));
  expect(out.split('Physiotherapy treatment for neck pain')).toHaveLength(2); expect(out).not.toContain('>Note<');
});
it('stamps PAID only on a fully paid invoice', () => {
  const html = (o: Partial<Invoice>) => renderToStaticMarkup(createElement(InvoiceDocument, { clinic, inv: inv(o), patient }));
  expect(html({ paidPaise: 1000000, balancePaise: 0, paymentStatus: 'paid' })).toContain('Paid in full');
  expect(html({ paidPaise: 500000, balancePaise: 500000, paymentStatus: 'partial' })).not.toContain('Paid in full');
  expect(html({})).not.toContain('Paid in full');
  expect(html({ status: 'void', paidPaise: 1000000, balancePaise: 0, paymentStatus: 'void' })).not.toContain('Paid in full');
});
it('puts two different invoices on one sheet', () => {
  const out = renderToStaticMarkup(createElement(InvoicePairDocument, { clinic, slips: [{ inv: inv(), patient }, { inv: inv({ invoiceNo: 'GK-2026-000002' }), patient }] }));
  expect(out.match(/class="paper/g)).toHaveLength(1); expect(out).toContain('GK-2026-000001'); expect(out).toContain('GK-2026-000002');
});
