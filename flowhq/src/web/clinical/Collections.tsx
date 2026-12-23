// Money received in one month, per doctor: on screen, as CSV, and on paper. The server limits a doctor's login to their own.
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer, Receipt } from 'lucide-react';
import type { Collections as Data, QrCollections } from '@core/clinical';
import { api, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { Page } from '../components/layout/Shell';
import { Button, Card, CardHeader, Input } from '../components/ui/primitives';
import { EmptyState, ErrorState, SkeletonRows } from '../components/ui/feedback';
import { Field, csvCell, fdate, rs, useToday } from './common';

export const monthName = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : m);

export function useCollections(month: string) {
  const { ws } = useWs(); const qrOn = ws.modules.includes('payments');
  const inv = useQuery({ queryKey: ['invoices', ws.id, 'collections', month], queryFn: () => api<Data>(wsPath(ws.id, `/collections?month=${month}`)) });
  const qr = useQuery({ queryKey: ['sched', ws.id, 'payment-collections', month], enabled: qrOn, queryFn: () => api<QrCollections>(wsPath(ws.id, `/schedule/payments/collections?month=${month}`)) });
  return { inv, qr, qrOn };
}

const money = (p: number) => (p / 100).toFixed(2);
function downloadCsv(d: Data, qr: QrCollections | null) {
  const lines: unknown[][] = [['Collections', monthName(d.month)], [], ['Doctor', 'Payments', 'Net collected (INR)'], ...d.doctors.map((x) => [x.name, x.count, money(x.amountPaise)]), ['Total', d.rows.length, money(d.totalPaise)]];
  if (qr && qr.doctors.length) lines.push([], ['Appointment payments by UPI QR (separate, not included above)'], ['Doctor', 'Payments', 'Amount (INR)'], ...qr.doctors.map((x) => [x.name, x.count, money(x.amountPaise)]), ['Total', qr.doctors.reduce((t, x) => t + x.count, 0), money(qr.totalPaise)]);
  lines.push([], ['Date', 'Invoice', 'Patient ID', 'Patient', 'Doctor', 'Method', 'Reference', 'Amount (INR)'], ...d.rows.map((r) => [r.paidOn, r.invoiceNo, r.patientId, r.patientName, r.doctor, r.method, r.reference, money(r.amountPaise)]));
  const blob = new Blob([`﻿${lines.map((r) => r.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });   // the BOM makes Excel read names as UTF-8
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `collections-${d.month}.csv`; a.click(); URL.revokeObjectURL(a.href);
}

// With the daily payment book (the clinic's money book) the collection for a day, a week or a month is shown there; this page is kept for clinics without it.
export default function Collections() {
  const { ws, has } = useWs(); const today = useToday(); const [sp] = useSearchParams();
  const thisMonth = today.slice(0, 7); const asked = sp.get('month') || ''; const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : thisMonth;
  if (has('daily_payments')) return <Navigate to={`/w/${ws.id}/daily-payments?view=month${month === thisMonth ? '' : `&month=${month}`}`} replace />;
  return <InvoiceCollections month={month} />;
}

function InvoiceCollections({ month }: { month: string }) {
  const { ws, me } = useWs(); const today = useToday(); const [sp, setSp] = useSearchParams(); void sp;
  const thisMonth = today.slice(0, 7);
  const { inv, qr, qrOn } = useCollections(month);
  const d = inv.data; const q = qrOn ? qr.data || null : null; const ready = !!d && (!qrOn || !!qr.data);
  const own = !!me.user.clinician;
  return (
    <Page title="Monthly collections" subtitle={own ? 'Money received on your invoices, by payment date. Voided payments are left out.' : 'Money received on invoices, by payment date and doctor. Voided payments are left out.'} wide
      actions={<><Link to={`/w/${ws.id}/invoices`} className="max-md:hidden"><Button variant="ghost">All invoices</Button></Link>
        <Button icon={<Download className="h-4 w-4" />} disabled={!ready} onClick={() => downloadCsv(d!, q)}>Download CSV</Button>
        <Link to={`/w/${ws.id}/print/collections/${month}?auto=1`}><Button variant="primary" icon={<Printer className="h-4 w-4" />} disabled={!ready}>Print</Button></Link></>}>
      <div className="mb-3 max-w-[220px]"><Field label="Month"><Input type="month" value={month} max={thisMonth} onChange={(e) => setSp(e.target.value ? { month: e.target.value } : {}, { replace: true })} /></Field></div>
      {inv.isLoading ? <Card><SkeletonRows rows={5} /></Card> : inv.error || !d ? <Card><ErrorState error={inv.error || new Error('Not found')} retry={() => inv.refetch()} /></Card> : (
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <div className="border-b border-line px-4 py-3.5"><div className="num-display text-[30px] leading-none">{rs(d.totalPaise)}</div><div className="label mt-1.5">Net collected in {monthName(month)} · {d.rows.length} payment{d.rows.length === 1 ? '' : 's'}</div></div>
            <ul className="divide-y divide-line/60" aria-label="Collected per doctor">{d.doctors.map((x) => (
              <li key={x.name} className="flex items-start justify-between gap-3 px-4 py-3">
                <div className="min-w-0"><div className="font-medium">{x.name}</div><div className="text-[13px] text-muted">{x.count ? Object.entries(x.byMethod).map(([m, p]) => `${m} ${rs(p)}`).join(' · ') : 'Nothing received'}</div></div>
                <div className="num shrink-0 font-semibold">{rs(x.amountPaise)}</div>
              </li>))}</ul>
          </Card>
          {qrOn && <Card>
            <CardHeader title="Appointment payments by UPI QR" subtitle="From Payment Management, by the QR the money went into. Shown separately and not added to the total above." />
            <div className="px-5 py-3 text-[14px]">{qr.isLoading ? 'Loading…' : qr.error ? <ErrorState error={qr.error} retry={() => qr.refetch()} /> : !q?.doctors.length ? <span className="text-fg-2">None marked paid this month.</span> : (
              <ul className="divide-y divide-line/60">{q.doctors.map((x) => <li key={x.name} className="flex justify-between gap-3 py-2"><span>{x.name} <span className="text-muted">· {x.count}</span></span><span className="num font-medium">{rs(x.amountPaise)}</span></li>)}</ul>)}</div>
          </Card>}
          <Card className="overflow-hidden">
            {!d.rows.length ? <EmptyState icon={<Receipt className="h-5 w-5" />} title="No payments in this month" body="Choose another month." /> : (
              <>
                <ul className="divide-y divide-line/60 md:hidden" aria-label="Payments received">{d.rows.map((r) => (
                  <li key={r.paymentId}><Link to={`/w/${ws.id}/invoices/${r.invoiceNo}`} className="row-tap flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0"><div className="truncate text-[15px] font-medium">{r.patientName || r.patientId}</div><div className="truncate text-[13px] text-muted">{fdate(r.paidOn)} · {r.method} · {r.doctor}</div></div><div className="num shrink-0 font-semibold">{rs(r.amountPaise)}</div>
                  </Link></li>))}</ul>
                <div className="hidden overflow-x-auto md:block"><table className="w-full min-w-[760px] text-left text-[13px]">
                  <thead><tr className="border-b border-line bg-sage/40 text-[13px] text-fg-2">{['Date', 'Invoice', 'Patient', 'Doctor', 'Method'].map((h) => <th key={h} className="px-3 py-2.5 font-semibold first:pl-4">{h}</th>)}<th className="px-4 py-2.5 text-right font-semibold">Amount</th></tr></thead>
                  <tbody>{d.rows.map((r) => <tr key={r.paymentId} className="border-b border-line/60 last:border-0"><td className="whitespace-nowrap py-2.5 pl-4 pr-3">{fdate(r.paidOn)}</td><td className="px-3 py-2.5 font-mono text-[12px]"><Link className="underline" to={`/w/${ws.id}/invoices/${r.invoiceNo}`}>{r.invoiceNo}</Link></td><td className="px-3 py-2.5">{r.patientName || r.patientId}</td><td className="px-3 py-2.5">{r.doctor}</td><td className="px-3 py-2.5">{r.method}{r.reference ? ` · ${r.reference}` : ''}</td><td className="num px-4 py-2.5 text-right">{rs(r.amountPaise)}</td></tr>)}</tbody>
                </table></div>
              </>
            )}
          </Card>
        </div>
      )}
    </Page>
  );
}
