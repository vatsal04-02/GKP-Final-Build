// Printing invoices: one compact slip, and two different invoices on one A4 page. Runs against a FLOWHQ_DEMO=true server (in-memory data).
//   FLOWHQ_DEMO=true PORT=8787 node dist/server/index.js      then      node tests/e2e/invoice-pair.e2e.mjs   (BASE_URL, OUT_DIR optional)
import { chromium } from 'playwright';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const B = process.env.BASE_URL || 'http://localhost:8787'; const W = `${B}/w/demo-physio`;
const S = process.env.OUT_DIR || path.join(os.tmpdir(), 'gk-e2e'); fs.mkdirSync(S, { recursive: true });
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) process.exitCode = 1; };
const b = await chromium.launch(); const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); p.setDefaultTimeout(10000);
const errs = []; p.on('pageerror', (e) => errs.push(String(e))); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
const pdf = async (name) => { const f = await p.pdf({ path: `${S}/${name}.pdf`, printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true }); return (f.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length; };
const heightMm = (sel) => p.evaluate((s) => { const e = document.querySelector(s); return e.getBoundingClientRect().height * 25.4 / 96; }, sel);
const create = (body) => p.evaluate(async (d) => { const r = await fetch('/api/w/demo-physio/invoices', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-flowhq-csrf': '1' }, body: JSON.stringify(d) }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j.invoice.invoiceNo; }, body);
try {
  await p.goto(`${B}/login`); await p.fill('input[type=email]', 'staff@flowhq.demo'); await p.fill('input[type=password]', 'demo1234'); await p.click('button[type=submit]'); await p.waitForURL(/\/w\//);
  const base = { date: '2026-12-23', discountPaise: 0, applyTax: false };
  const one = await create({ ...base, patientId: 'GK-P-000001', idemKey: `pair-one-${Date.now()}`, sessionFrom: '2026-12-02', sessionTo: '2026-12-21', notes: 'Physiotherapy treatment for neck pain', lines: [{ description: 'Physiotherapy', qty: 20, unitPaise: 50000 }], payment: { amountPaise: 500000, method: 'UPI', reference: '', paidOn: '2026-12-23' } });
  const two = await create({ ...base, patientId: 'GK-P-000002', idemKey: `pair-two-${Date.now()}`, notes: '', lines: [{ description: 'Home visit', qty: 2, unitPaise: 80000 }], payment: { amountPaise: 160000, method: 'Cash', reference: '', paidOn: '2026-12-23' } });
  const long = await create({ ...base, patientId: 'GK-P-000003', idemKey: `pair-long-${Date.now()}`, notes: 'Long note '.repeat(30), discountPaise: 100, lines: Array.from({ length: 12 }, (_, i) => ({ description: `Service number ${i + 1}`, qty: 1, unitPaise: 10000 })) });
  await p.goto(`${W}/print/invoice/${one}`); await p.waitForSelector('article');
  const txt = await p.locator('article').innerText(); ok(/Physiotherapy treatment for neck pain, from 02\/12\/2026 to 21\/12\/2026/.test(txt) && !/^Note/m.test(txt), 'the note opens "On account of", then the dates; no Note line');
  ok((await pdf('invoice-single')) === 1, 'one invoice: one page');
  await p.setViewportSize({ width: 794, height: 900 }); await p.emulateMedia({ media: 'print' }); const h = await heightMm('article > div'); ok(h < 125, `one slip is ${h.toFixed(0)}mm tall (half a sheet is 138mm)`); await p.emulateMedia({ media: null }); await p.setViewportSize({ width: 1280, height: 900 });
  await p.goto(`${W}/invoices/${one}`); await p.getByRole('button', { name: 'Print 2 on one page' }).click(); await p.waitForSelector('article');
  const print = p.getByRole('button', { name: 'Print', exact: true }); ok(await print.isDisabled(), 'Print waits until the second invoice is chosen');
  const slot = p.getByRole('region', { name: 'Bottom invoice' }); await slot.getByRole('button', { name: new RegExp(two) }).waitFor();
  ok((await slot.getByRole('button', { name: new RegExp(one) }).count()) === 0, 'the same invoice cannot be picked twice'); await p.screenshot({ path: `${S}/pair-pick.png` });
  await slot.getByRole('button', { name: new RegExp(two) }).click(); await p.waitForFunction(() => document.querySelectorAll('article').length === 2); ok(await print.isEnabled(), 'Print is ready with two invoices');
  ok((await p.getByLabel('Paid in full').count()) === 1, 'only the fully paid invoice carries the PAID stamp');
  ok((await pdf('invoice-pair')) === 1, 'two different invoices print on ONE page');
  await p.setViewportSize({ width: 794, height: 1123 }); await p.emulateMedia({ media: 'print' }); await p.screenshot({ path: `${S}/pair-paper.png` }); await p.emulateMedia({ media: null });
  await p.goto(`${W}/print/invoices?a=${long}&b=${one}`); await p.waitForFunction(() => document.querySelectorAll('article').length === 2); ok((await pdf('invoice-pair-long')) === 1, 'a very long invoice is shrunk so the pair still fits ONE page');
  await p.goto(`${W}/patients`); await p.waitForTimeout(500); await pdf('control-with-browser-header');   // any other page still gets the browser's lines: proves the invoice PDFs above were made with them switched on
  await p.setViewportSize({ width: 390, height: 844 }); await p.goto(`${W}/print/invoices`); await p.getByRole('region', { name: 'Top invoice' }).getByRole('button').first().waitFor();
  ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the picker fits a phone'); await p.screenshot({ path: `${S}/pair-phone.png` });
  await p.setViewportSize({ width: 1280, height: 900 }); await p.goto(`${W}/invoices`); await p.getByRole('button', { name: 'Print 2 on one page' }).waitFor(); await p.waitForTimeout(500); await p.screenshot({ path: `${S}/pair-list.png` });
  // the New invoice form: no Services section, the bill is days × per day cost, the wording comes from the notes
  await p.goto(`${W}/invoices/new?patient=GK-P-000001`); await p.waitForSelector('text=GK-P-000001');
  ok((await p.getByText('Add another service').count()) === 0 && (await p.getByLabel('Service description').count()) === 0, 'the form has no Services section');
  await p.getByLabel(/^Doctor/).selectOption({ index: 1 }); const saveBtn = p.getByRole('button', { name: 'Save invoice' }).first(); await saveBtn.click();
  ok(await p.getByText('Choose the start date').isVisible(), 'the dates are asked for'); await p.screenshot({ path: `${S}/new-invoice-errors.png`, fullPage: true });
  await p.getByLabel('Session start date').fill('2026-12-20'); await p.getByLabel('Session end date').fill('2026-12-20'); await p.getByLabel(/^Per day cost/).fill('0'); await saveBtn.click();
  ok(await p.getByText('total must be more than zero').isVisible(), 'a zero bill is refused');
  await p.getByLabel(/^Per day cost/).fill('800'); await p.getByLabel(/^Notes/).fill('Home visit for back pain'); await p.screenshot({ path: `${S}/new-invoice.png`, fullPage: true });
  await saveBtn.click(); await p.waitForURL(/invoices\/GK-\d{4}-\d{6}/); const no = p.url().split('/').pop();
  await p.goto(`${W}/print/invoice/${no}`); await p.waitForSelector('article'); ok((await p.locator('article').innerText()).includes('Home visit for back pain, on 20/12/2026, 1 day × ₹800.00'), 'the saved bill prints the note and the date');
  ok(!errs.length, `no browser errors ${errs.join(' | ')}`);
} catch (e) { ok(false, String(e)); await p.screenshot({ path: `${S}/pair-fail.png` }); } finally { await b.close(); }
