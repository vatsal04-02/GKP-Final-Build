// Daily payments: the clinic's money book. Every rupee received is one line here: payments entered on this page, and payments taken on an invoice
// (copied in automatically, marked with the invoice number). Every "collected" figure in FLOW HQ is read from it.
// Four views, one tap apart: Day (today by default), Week, Month and Patient, each with its total, cash / UPI split, per-doctor amounts, print and CSV.
// Built for a phone first. Lines are only added; a wrong one is cancelled and stays, struck through (the server enforces all of this).
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, ChevronLeft, ChevronRight, Download, HandCoins, ImageIcon, Plus, Printer, Receipt, X } from 'lucide-react';
import { MAX_PROOF_BYTES, PAYMENT_METHODS, type DailyPayment, type DailyPaymentList, type Invoice, type PaymentMethod } from '@core/clinical';
import { parseRupees } from '@core/money';
import { api, apiUpload, ApiError, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { Page } from '../components/layout/Shell';
import { AddButton, Button, Card, Input, Segmented, Select, Textarea } from '../components/ui/primitives';
import { EmptyState, ErrorState, Modal, SkeletonRows, useToast } from '../components/ui/feedback';
import { ConfirmDelete, Field, PatientPicker, csvCell, errText, fdate, newKey, rs, useClinic, useToday, useUnsavedGuard } from './common';
import { monthName } from './Collections';
import { dataUrl, shrinkPhoto } from './photo';

type View = 'day' | 'week' | 'month' | 'patient';
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const addMonths = (m: string, n: number) => { const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const weekLabel = (from: string, to: string) => `${fdate(from)} to ${fdate(to)}`;
const BIG = 'max-sm:h-11 max-sm:text-[16px]';   // 16px on a phone, so iOS does not zoom when a box is tapped
const NO_DOCTOR = 'Front desk / admin';
const methodLine = (by: DailyPaymentList['byMethod']) => PAYMENT_METHODS.filter((m) => by[m]).map((m) => `${m} ${rs(by[m]!)}`).join(' · ');
const proofUrl = (wsId: string, entryId: string) => `/api${wsPath(wsId, `/daily-payments/${entryId}/proof`)}`;

// one month, a range of days (a day or a week), or one patient's whole history
export function useDailyPayments(q: { month?: string; patient?: string; from?: string; to?: string }) {
  const { ws } = useWs();
  const qs = q.patient ? `patient=${encodeURIComponent(q.patient)}` : q.from && q.to ? `from=${q.from}&to=${q.to}` : `month=${q.month || ''}`;
  return useQuery({ queryKey: ['daily-payments', ws.id, qs], queryFn: () => api<DailyPaymentList>(wsPath(ws.id, `/daily-payments?${qs}`)), placeholderData: keepPreviousData, enabled: !!(q.patient || q.month || (q.from && q.to)) });
}

function downloadCsv(d: DailyPaymentList, title: string, file: string) {
  const money = (p: number) => (p / 100).toFixed(2);
  const lines: unknown[][] = [['Daily payments', title], [], ['Date', 'Patient ID', 'Patient', 'Amount (INR)', 'Method', 'Doctor', 'Invoice', 'Notes', 'Photo', 'Status', 'Cancel reason', 'Entered by'],
    ...d.rows.map((r) => [r.date, r.patientId, r.patientName, money(r.amountPaise), r.method, r.doctor || NO_DOCTOR, r.invoiceNo, r.notes, r.hasProof ? 'Yes' : '', r.cancelled ? 'Cancelled' : 'Saved', r.cancelReason, r.createdBy]),
    [], ['', '', 'Total (cancelled left out)', money(d.totalPaise)], ...PAYMENT_METHODS.filter((m) => d.byMethod[m]).map((m) => ['', '', m, money(d.byMethod[m]!)]),
    ...(d.doctors.some((x) => x.count) ? [[], ['', '', 'Per doctor'], ...d.doctors.filter((x) => x.count).map((x) => ['', '', x.name, money(x.amountPaise), `${x.count} payment${x.count === 1 ? '' : 's'}`])] : [])];
  const blob = new Blob([`﻿${lines.map((r) => r.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });   // the BOM makes Excel read names as UTF-8
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; a.click(); URL.revokeObjectURL(a.href);
}

export default function DailyPayments() {
  const { ws, me } = useWs(); const qc = useQueryClient(); const today = useToday(); const [sp, setSp] = useSearchParams();
  const thisMonth = today.slice(0, 7); const thisWeek = mondayOf(today);
  const view: View = (['week', 'month', 'patient'] as const).find((v) => v === sp.get('view')) || 'day';
  const askedDate = sp.get('date') || ''; const date = DATE_RE.test(askedDate) && askedDate <= today ? askedDate : today;
  const askedWeek = sp.get('week') || ''; const week = DATE_RE.test(askedWeek) && askedWeek <= today ? mondayOf(askedWeek) : thisWeek;
  const askedMonth = sp.get('month') || ''; const month = MONTH_RE.test(askedMonth) && askedMonth <= thisMonth ? askedMonth : thisMonth;
  const patientId = sp.get('patient') || '';
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [adding, setAdding] = useState(false); const [openId, setOpenId] = useState('');
  const isDoctor = !!me.user.clinician;

  // the dashboard's "Add payment" opens the form straight away
  useEffect(() => { if (sp.get('add') === '1') { setAdding(true); const n = new URLSearchParams(sp); n.delete('add'); setSp(n, { replace: true }); } }, [sp, setSp]);

  const go = (next: Record<string, string>) => setSp(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  const weekEnd = addDays(week, 6);
  const range = view === 'day' ? { from: date, to: date } : view === 'week' ? { from: week, to: weekEnd } : null;
  const rangeList = useDailyPayments(range || {});
  const monthList = useDailyPayments({ month: view === 'month' ? month : '' });
  const patList = useDailyPayments({ patient: view === 'patient' ? patientId : '' });
  const list = view === 'patient' ? patList : view === 'month' ? monthList : rangeList;
  // never show another period's figures under this one while the next one loads
  const d = list.data && (view === 'patient' ? list.data.patientId === patientId : view === 'month' ? list.data.month === month : list.data.from === range!.from && list.data.to === range!.to) ? list.data : undefined;
  // money changed: the book, and everything read from it (invoices it settles, the register's paid and dues, the dashboard)
  const refresh = () => { for (const k of ['daily-payments', 'invoices', 'invoice', 'register', 'patient', 'clinic-summary']) void qc.invalidateQueries({ queryKey: [k, ws.id] }); };
  const open = d?.rows.find((r) => r.entryId === openId);
  const showPatient = (p: { id: string; name: string }) => { setPatient(p); setOpenId(''); go({ view: 'patient', patient: p.id }); };
  const known = patient && patient.id === patientId ? patient : d && view === 'patient' && d.rows[0] ? { id: patientId, name: d.rows[0].patientName } : patientId ? { id: patientId, name: 'Patient' } : null;
  const periodMonth = view === 'day' ? date.slice(0, 7) : view === 'week' ? week.slice(0, 7) : month;
  const switchTo = (v: View) => go(v === 'day' ? {} : v === 'week' ? { view: 'week', week: mondayOf(view === 'day' ? date : today) === thisWeek ? '' : mondayOf(view === 'day' ? date : today) } : v === 'month' ? { view: 'month', month: periodMonth === thisMonth ? '' : periodMonth } : { view: 'patient', patient: patientId });
  const printRange = (from: string, to: string) => `/w/${ws.id}/print/daily-payments/range?from=${from}&to=${to}&auto=1`;
  const loading = list.error ? <Card><ErrorState error={list.error} retry={() => list.refetch()} /></Card> : <Card><SkeletonRows rows={4} /></Card>;

  return (
    <Page title="Daily payments" compactActions wide
      subtitle={<><span className="max-md:hidden">Every payment the clinic receives: entered here, or taken on an invoice. All money figures in FLOW HQ come from this book.</span><span className="md:hidden">Every payment received</span></>}
      actions={<AddButton label="Add payment" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)} />}>
      <div className="mb-3">
        <Segmented fill value={view} onChange={switchTo} options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'patient', label: 'Patient' }]} />
      </div>

      {view === 'day' && (
        <>
          <Stepper label={date === today ? `Today · ${dayName(date)}` : dayName(date)} onPrev={() => go({ date: addDays(date, -1) })} onNext={() => { const n = addDays(date, 1); go({ date: n >= today ? '' : n }); }} nextDisabled={date >= today}
            back={date !== today ? { label: 'Today', onClick: () => go({}) } : undefined} />
          {!d ? loading : (
            <div className="space-y-3">
              <Summary d={d} isDoctor={isDoctor} label={`${date === today ? 'Collected today' : `Collected on ${fdate(date)}`} · ${d.count} payment${d.count === 1 ? '' : 's'}`}
                print={printRange(date, date)} onCsv={() => downloadCsv(d, fdate(date), `daily-payments-${date}.csv`)} />
              <Card className="overflow-hidden">
                {!d.rows.length ? <EmptyState icon={<HandCoins className="h-5 w-5" />} title={date === today ? 'No payments yet today' : 'No payments on this day'} body={<span>Tap <b>Add payment</b> each time a patient pays.</span>} /> : (
                  <Rows rows={[...d.rows].reverse()} onOpen={setOpenId} showDate={false} />
                )}
              </Card>
            </div>
          )}
        </>
      )}

      {view === 'week' && (
        <>
          <Stepper label={week === thisWeek ? `This week · ${weekLabel(week, weekEnd)}` : weekLabel(week, weekEnd)} onPrev={() => go({ view: 'week', week: addDays(week, -7) })} onNext={() => { const n = addDays(week, 7); go({ view: 'week', week: n >= thisWeek ? '' : n }); }} nextDisabled={week >= thisWeek}
            back={week !== thisWeek ? { label: 'This week', onClick: () => go({ view: 'week' }) } : undefined} />
          {!d ? loading : (
            <div className="space-y-3">
              <Summary d={d} isDoctor={isDoctor} label={`Collected this week · ${d.count} payment${d.count === 1 ? '' : 's'}`} print={printRange(week, weekEnd)} onCsv={() => downloadCsv(d, `Week ${weekLabel(week, weekEnd)}`, `daily-payments-week-${week}.csv`)} />
              <Days d={d} today={today} onOpen={setOpenId} onDay={(day) => go({ date: day === today ? '' : day })} emptyBody="Choose another week." />
            </div>
          )}
        </>
      )}

      {view === 'month' && (
        <>
          <Stepper label={monthName(month)} onPrev={() => go({ view: 'month', month: addMonths(month, -1) })} onNext={() => { const n = addMonths(month, 1); go({ view: 'month', month: n >= thisMonth ? '' : n }); }} nextDisabled={month >= thisMonth}
            back={month !== thisMonth ? { label: 'This month', onClick: () => go({ view: 'month' }) } : undefined} />
          {!d ? loading : (
            <div className="space-y-3">
              <Summary d={d} isDoctor={isDoctor} label={`Collected in ${monthName(month)} · ${d.count} payment${d.count === 1 ? '' : 's'}`} print={`/w/${ws.id}/print/daily-payments/${month}?auto=1`} onCsv={() => downloadCsv(d, monthName(month), `daily-payments-${month}.csv`)} />
              <Days d={d} today={today} onOpen={setOpenId} onDay={(day) => go({ date: day === today ? '' : day })} emptyBody={month === thisMonth ? 'Add the first one with Add payment.' : 'Choose another month.'} />
            </div>
          )}
        </>
      )}

      {view === 'patient' && (
        <div className="space-y-3">
          <div className="max-w-[460px]"><Field label="Patient"><PatientPicker value={known} onChange={(p) => { if (p) showPatient(p); else { setPatient(null); go({ view: 'patient' }); } }} /></Field></div>
          {!patientId ? <Card><EmptyState icon={<HandCoins className="h-5 w-5" />} title="Choose a patient" body="See every payment they have made: the date and the amount. Useful when they ask for an invoice." /></Card>
            : !d ? loading : (
              <>
                <Total paise={d.totalPaise} label={`Paid in total · ${d.count} payment${d.count === 1 ? '' : 's'}${d.count ? ` · ${fdate(d.rows.find((r) => !r.cancelled)?.date)} to ${fdate([...d.rows].reverse().find((r) => !r.cancelled)?.date)}` : ''}`} sub={methodLine(d.byMethod)} />
                {d.rows.length > 0 && <div className="flex justify-end"><Button variant="secondary" className="max-md:h-11 max-md:w-full" icon={<Download className="h-4 w-4" />} onClick={() => downloadCsv(d, `${known?.name || patientId} (${patientId})`, `daily-payments-${patientId}.csv`)}>Download CSV</Button></div>}
                <Card className="overflow-hidden">
                  {!d.rows.length ? <EmptyState icon={<HandCoins className="h-5 w-5" />} title="No payments recorded for this patient" body="Payments added with Add payment, and payments taken on the patient's invoices, appear here." />
                    : <Rows rows={[...d.rows].reverse()} onOpen={setOpenId} showDate hidePatient />}
                </Card>
              </>
            )}
        </div>
      )}

      {adding && <AddDialog today={today} initialDate={view === 'day' ? date : today} initialPatient={view === 'patient' ? known : null} onClose={() => setAdding(false)} onChanged={refresh}
        onSaved={(p, again) => { refresh(); if (!again) { setAdding(false); if (view !== 'patient' || p.patientId !== patientId) go({ date: p.date === today ? '' : p.date }); } }} />}
      {open && <DetailDialog p={open} onClose={() => setOpenId('')} onChanged={refresh} onPatient={view === 'patient' ? undefined : () => showPatient({ id: open.patientId, name: open.patientName })} />}
    </Page>
  );
}

function byDay(rows: DailyPayment[]): Array<[string, DailyPayment[]]> {
  const m = new Map<string, DailyPayment[]>();
  for (const r of rows) m.set(r.date, [...(m.get(r.date) || []), r]);
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));   // newest day first
}

// a week or a month, one card per day (newest first); the day's heading opens that day
function Days({ d, today, onOpen, onDay, emptyBody }: { d: DailyPaymentList; today: string; onOpen: (id: string) => void; onDay: (day: string) => void; emptyBody: string }) {
  if (!d.rows.length) return <Card><EmptyState icon={<HandCoins className="h-5 w-5" />} title="No payments in this period" body={emptyBody} /></Card>;
  return (
    <>
      {byDay(d.rows).map(([day, rows]) => {
        const live = rows.filter((r) => !r.cancelled);
        return (
          <Card key={day} className="overflow-hidden">
            <button type="button" onClick={() => onDay(day)} className="row-tap flex w-full items-center justify-between gap-3 border-b border-line bg-sage/40 px-4 py-2 text-left text-[13px]" aria-label={`Open ${dayName(day)}`}>
              <span className="font-semibold">{dayName(day)}{day === today ? ' · Today' : ''}</span><span className="num font-semibold">{rs(live.reduce((t, r) => t + r.amountPaise, 0))}</span>
            </button>
            <Rows rows={rows} onOpen={onOpen} showDate={false} />
          </Card>
        );
      })}
    </>
  );
}

function Stepper({ label, onPrev, onNext, nextDisabled, back }: { label: string; onPrev: () => void; onNext: () => void; nextDisabled: boolean; back?: { label: string; onClick: () => void } }) {
  return (
    <div className="mb-3 flex w-full items-center gap-1 md:w-auto">
      <Button variant="ghost" className="max-md:h-11 max-md:w-11" onClick={onPrev} aria-label="Previous"><ChevronLeft className="h-4 w-4" /></Button>
      <span className="min-w-[170px] flex-1 text-center text-sm font-semibold md:flex-none" aria-live="polite">{label}</span>
      <Button variant="ghost" className="max-md:h-11 max-md:w-11" onClick={onNext} aria-label="Next" disabled={nextDisabled}><ChevronRight className="h-4 w-4" /></Button>
      {back && <Button size="sm" onClick={back.onClick}>{back.label}</Button>}
    </div>
  );
}

function Total({ paise, label, sub }: { paise: number; label: string; sub: string }) {
  return (
    <Card className="px-4 py-3.5">
      <div className="num-display text-[30px] leading-none">{rs(paise)}</div>
      <div className="label mt-1.5">{label}</div>
      {sub && <div className="mt-1 text-[13px] text-muted">{sub}</div>}
    </Card>
  );
}

// The collection for a day, a week or a month: the total, the cash / UPI split, what each doctor collected, print and CSV.
function Summary({ d, label, isDoctor, print, onCsv }: { d: DailyPaymentList; label: string; isDoctor: boolean; print: string; onCsv: () => void }) {
  const go = useNavigate();
  const doctors = d.doctors.filter((x) => x.count);
  return (
    <>
      <div className={cn('grid gap-3', !isDoctor && doctors.length > 0 && 'md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]')}>
        <Total paise={d.totalPaise} label={label} sub={methodLine(d.byMethod)} />
        {!isDoctor && doctors.length > 0 && (
          <Card className="overflow-hidden">
            <div className="label border-b border-line/60 px-4 py-2">Collected per doctor</div>
            <ul className="divide-y divide-line/60" aria-label="Collected per doctor">{doctors.map((x) => (
              <li key={x.name} className="flex items-center justify-between gap-3 px-4 py-2"><span className="min-w-0 truncate">{x.name} <span className="text-[13px] text-muted">· {x.count}</span></span><span className="num shrink-0 font-semibold">{rs(x.amountPaise)}</span></li>))}</ul>
          </Card>
        )}
      </div>
      {d.rows.length > 0 && (
        <div className="grid grid-cols-2 gap-2 md:flex md:justify-end">
          <Button variant="secondary" className="max-md:h-11" icon={<Printer className="h-4 w-4" />} onClick={() => go(print)}>Print</Button>
          <Button variant="secondary" className="max-md:h-11" icon={<Download className="h-4 w-4" />} onClick={onCsv}>Download CSV</Button>
        </div>
      )}
    </>
  );
}

function Rows({ rows, onOpen, showDate, hidePatient }: { rows: DailyPayment[]; onOpen: (id: string) => void; showDate: boolean; hidePatient?: boolean }) {
  return (
    <ul className="divide-y divide-line/60" aria-label="Payments">
      {rows.map((r) => (
        <li key={r.entryId}>
          <button type="button" onClick={() => onOpen(r.entryId)} className="row-tap flex w-full items-center gap-3 px-4 py-3 text-left" aria-label={`${hidePatient ? fdate(r.date) : r.patientName}, ${rs(r.amountPaise)}, ${r.method}${r.invoiceNo ? `, invoice ${r.invoiceNo}` : ''}${r.hasProof ? ', has a photo' : ''}${r.cancelled ? ', cancelled' : ''}`}>
            <span className="min-w-0 flex-1">
              <span className={cn('flex min-w-0 items-center gap-1.5 text-[15px] font-medium', r.cancelled && 'text-muted line-through')}>
                <span className="truncate">{hidePatient ? dayName(r.date) : r.patientName}</span>
                {r.invoiceNo && <Receipt className="h-3.5 w-3.5 shrink-0 text-blue-bright" aria-hidden />}
                {r.hasProof && <ImageIcon className="h-3.5 w-3.5 shrink-0 text-blue-bright" aria-hidden />}
              </span>
              <span className="block truncate text-[13px] text-muted">{[showDate && !hidePatient ? fdate(r.date) : '', r.method, r.doctor || NO_DOCTOR, r.invoiceNo && !r.notes.includes(r.invoiceNo) ? `Invoice ${r.invoiceNo}` : '', r.notes].filter(Boolean).join(' · ')}{r.cancelled && <span className="font-semibold text-bad"> · Cancelled</span>}</span>
            </span>
            <span className={cn('num shrink-0 text-[15px] font-semibold', r.cancelled && 'text-muted line-through')}>{rs(r.amountPaise)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// The optional payment photo: on a phone the picker offers the camera or the gallery (no "capture" attribute, so both stay possible).
function PhotoPicker({ photo, onPhoto, disabled }: { photo: { blob: Blob; url: string } | null; onPhoto: (p: { blob: Blob; url: string } | null) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const pick = async (f: File | undefined) => {
    setErr(''); if (!f) return; setBusy(true);
    try { const blob = await shrinkPhoto(f, MAX_PROOF_BYTES); onPhoto({ blob, url: await dataUrl(blob) }); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  return (
    <div>
      <span className="mb-1 block text-[13px] font-medium text-fg-2">Photo of the payment (optional)</span>
      <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files?.[0])} aria-label="Photo of the payment" />
      {photo ? (
        <div className="flex items-center gap-3">
          <img src={photo.url} alt="Payment photo to attach" className="h-16 w-16 rounded-lg border border-line object-cover" />
          <Button type="button" size="sm" onClick={() => input.current?.click()} disabled={disabled}>Change</Button>
          <Button type="button" size="sm" variant="ghost" icon={<X className="h-3.5 w-3.5" />} onClick={() => onPhoto(null)} disabled={disabled}>Remove</Button>
        </div>
      ) : (
        <Button type="button" className="max-sm:h-11" icon={<Camera className="h-4 w-4" />} loading={busy} onClick={() => input.current?.click()} disabled={disabled}>Take or choose a photo</Button>
      )}
      <p className="mt-1 text-[12px] text-muted">A UPI screen, a cheque or a receipt. Seen only by signed-in staff.</p>
      {err && <p className="mt-1 text-[13px] text-bad" role="alert">{err}</p>}
    </div>
  );
}
const uploadProof = (wsId: string, entryId: string, blob: Blob) => { const fd = new FormData(); fd.append('file', new File([blob], 'payment.jpg', { type: blob.type || 'image/jpeg' })); return apiUpload<DailyPayment>(wsPath(wsId, `/daily-payments/${entryId}/proof`), fd); };

function AddDialog({ today, initialDate, initialPatient, onClose, onSaved, onChanged }: { today: string; initialDate: string; initialPatient: { id: string; name: string } | null; onClose: () => void; onSaved: (p: DailyPayment, again: boolean) => void; onChanged: () => void }) {
  const { ws, me, has } = useWs(); const toast = useToast(); const clinic = useClinic();
  const doctors = (clinic.data?.clinicians || []).map((c) => c.name).filter(Boolean);
  const isDoctor = !!me.user.clinician;
  const [patient, setPatient] = useState(initialPatient); const [amount, setAmount] = useState(''); const [method, setMethod] = useState<PaymentMethod>('Cash');
  const [date, setDate] = useState(initialDate); const [notes, setNotes] = useState(''); const [doctor, setDoctor] = useState<string | null>(null); const [err, setErr] = useState('');
  const [settle, setSettle] = useState(''); const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  // one doctor in the clinic: already chosen; otherwise the doctor this device picked last time (front desk usually works for the same one)
  const remembered = (() => { try { return localStorage.getItem(`flowhq:${ws.id}:daily-doctor`); } catch { return null; } })();
  const chosenDoctor = doctor ?? (doctors.length === 1 ? doctors[0]! : remembered !== null && (remembered === '' || doctors.includes(remembered)) ? remembered : '');
  const pickDoctor = (v: string) => { setDoctor(v); try { localStorage.setItem(`flowhq:${ws.id}:daily-doctor`, v); } catch { /* private window: just not remembered */ } };
  const key = useRef(newKey());   // one per form: tapping Save twice, or again after a weak signal, cannot save a second line
  const amountRef = useRef<HTMLInputElement>(null);
  const dirty = !!(amount || notes || photo || (patient && patient !== initialPatient));
  useUnsavedGuard(dirty);
  // already paid on this day? (a gentle warning against entering the same payment twice; it never blocks)
  const sameDay = useDailyPayments({ from: DATE_RE.test(date) ? date : '', to: DATE_RE.test(date) ? date : '' });
  const already = patient && sameDay.data?.from === date ? sameDay.data.rows.filter((r) => !r.cancelled && r.patientId === patient.id) : [];
  // the patient's invoices that still have a balance: this money can settle one of them
  const invoices = useQuery({ queryKey: ['invoices', ws.id, 'patient', patient?.id], queryFn: () => api<Invoice[]>(wsPath(ws.id, `/invoices?patient=${encodeURIComponent(patient!.id)}`)), enabled: !!patient && has('invoices') });
  const open = (invoices.data || []).filter((i) => i.status === 'issued' && i.balancePaise > 0 && i.patientId === patient?.id);
  const settling = open.find((i) => i.invoiceNo === settle);
  // settling an invoice raised by a doctor of this clinic: the money goes under that doctor (the server does the same); otherwise the doctor is chosen as usual
  const invoiceDoctor = settling ? doctors.find((n) => n.trim().toLowerCase() === settling.createdBy.trim().toLowerCase()) : undefined;
  useEffect(() => { setSettle(''); }, [patient?.id]);
  const againRef = useRef(false);
  const save = useMutation({
    mutationFn: async (paise: number) => {
      const r = await api<{ payment: DailyPayment; duplicate: boolean }>(wsPath(ws.id, '/daily-payments'), { method: 'POST', body: { date, patientId: patient!.id, amountPaise: paise, method, notes, idemKey: key.current,
        ...(isDoctor || !chosenDoctor || invoiceDoctor ? {} : { doctor: chosenDoctor }), ...(settling ? { settleInvoice: settling.invoiceNo } : {}) } });
      let photoFailed = false;   // the payment is saved either way; a photo that did not upload can be added from the payment later
      if (photo && !r.payment.hasProof) { try { r.payment = await uploadProof(ws.id, r.payment.entryId, photo.blob); } catch { photoFailed = true; } }
      return { ...r, photoFailed };
    },
    onSuccess: (r) => {
      toast(r.photoFailed ? 'bad' : 'ok', r.photoFailed ? `Saved ${rs(r.payment.amountPaise)}, but the photo did not upload. Open the payment to add it again.` : `Saved ${rs(r.payment.amountPaise)} from ${r.payment.patientName}${r.payment.invoiceNo ? ` for ${r.payment.invoiceNo}` : ''}`);
      const again = againRef.current;
      if (again) { key.current = newKey(); setPatient(null); setAmount(''); setNotes(''); setErr(''); setSettle(''); setPhoto(null); }   // ready for the next patient; date, method and doctor stay
      onSaved(r.payment, again);
    },
    onError: (e) => {
      if (e instanceof ApiError) { setErr(errText(e)); if (e.code === 'already_saved') onChanged(); }
      else setErr('Could not reach the server. What you typed is still here: tap Save again. It will not be saved twice.');
    },
  });
  const close = () => { if (!dirty || window.confirm('Discard this payment? It has not been saved.')) onClose(); };
  const submit = (again: boolean) => {
    setErr(''); againRef.current = again;
    if (save.isPending) return;
    if (!patient) { setErr('Choose the patient'); return; }
    const paise = amount.trim() ? parseRupees(amount) : null;
    if (!paise || paise <= 0) { setErr('Enter an amount like 500 or 500.50'); amountRef.current?.focus(); return; }
    if (settling && paise > settling.balancePaise) { setErr(`That is more than the ${rs(settling.balancePaise)} due on ${settling.invoiceNo}`); return; }
    if (!date || date > today) { setErr('Choose a date that is not in the future'); return; }
    save.mutate(paise);
  };
  return (
    <Modal open onClose={close} label="Add payment" className="w-[min(480px,96vw)]">
      <form className="space-y-3.5 p-5 sm:max-h-[85vh] sm:overflow-y-auto" onSubmit={(e) => { e.preventDefault(); submit(false); }} noValidate>
        <div><h2 className="text-lg font-semibold">Add payment</h2><p className="text-[13px] text-fg-2">A saved payment cannot be edited, so check it first.</p></div>
        <Field label="Patient" required hint={patient ? undefined : <>Not in the list? <Link className="underline" to={`/w/${ws.id}/patients?new=1`}>Register the patient</Link> first.</>}>
          <PatientPicker value={patient} onChange={(p) => { setPatient(p); if (p) setTimeout(() => amountRef.current?.focus(), 0); }} />
        </Field>
        {already.length > 0 && <p className="rounded-lg bg-warn/10 px-3 py-2 text-[13px] text-fg-2" role="status">Already recorded for {patient!.name} on {fdate(date)}: <b>{already.map((r) => `${rs(r.amountPaise)} (${r.method})`).join(', ')}</b>. Save again only if this is a second payment.</p>}
        {open.length > 0 && (
          <Field label="For an invoice? (optional)" hint={settling ? `The invoice will show this payment.${invoiceDoctor ? ` Recorded under ${invoiceDoctor}, the invoice's doctor.` : ''}` : 'Choose one if this money pays an invoice, so the invoice shows it as paid.'}>
            <Select className={BIG} value={settle} onChange={(e) => { const no = e.target.value; setSettle(no); const inv = open.find((i) => i.invoiceNo === no); if (inv && !amount.trim()) setAmount(String(inv.balancePaise / 100)); }}>
              <option value="">No invoice</option>
              {open.map((i) => <option key={i.invoiceNo} value={i.invoiceNo}>{i.invoiceNo} · {fdate(i.date)} · {rs(i.balancePaise)} due</option>)}
            </Select>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₹)" required><Input ref={amountRef} className={cn(BIG, 'num text-[18px] font-semibold')} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" /></Field>
          <Field label="Date" required><Input type="date" className={BIG} value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <div>
          <span className="mb-1 block text-[13px] font-medium text-fg-2">Paid by</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Paid by">
            {PAYMENT_METHODS.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={method === m} onClick={() => setMethod(m)}
                className={cn('press h-10 rounded-full border px-3.5 text-[14px] font-medium transition-colors', method === m ? 'border-blue bg-blue text-white' : 'border-line bg-surface text-fg-2 hover:border-line-2')}>{m}</button>
            ))}
          </div>
        </div>
        {!isDoctor && !invoiceDoctor && doctors.length > 0 && (
          <Field label="Doctor">
            <Select className={BIG} value={chosenDoctor} onChange={(e) => pickDoctor(e.target.value)}>
              {doctors.map((n) => <option key={n} value={n}>{n}</option>)}
              <option value="">{NO_DOCTOR} (no doctor)</option>
            </Select>
          </Field>
        )}
        <PhotoPicker photo={photo} onPhoto={setPhoto} disabled={save.isPending} />
        <Field label="Note (optional)"><Textarea className="max-sm:text-[16px]" value={notes} onChange={(e) => setNotes(e.target.value)} rows={1} maxLength={300} placeholder="e.g. 3 sessions, advance" /></Field>
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        {/* on a phone: Save payment on its own full-width row on top, the other two side by side under it */}
        <div className="sheet-actions max-sm:flex-wrap sm:flex sm:justify-end sm:gap-2">
          <Button type="button" className="max-sm:h-11" onClick={close}>Cancel</Button>
          <Button type="button" variant="secondary" className="max-sm:h-11" loading={save.isPending && againRef.current} disabled={save.isPending} onClick={() => submit(true)}>Save, add another</Button>
          <Button type="submit" variant="primary" className="max-sm:order-first max-sm:h-12 max-sm:!basis-full" loading={save.isPending && !againRef.current} disabled={save.isPending}>Save payment</Button>
        </div>
      </form>
    </Modal>
  );
}

function DetailDialog({ p: x, onClose, onChanged, onPatient }: { p: DailyPayment; onClose: () => void; onChanged: () => void; onPatient?: () => void }) {
  const { ws, isAdmin } = useWs(); const toast = useToast(); const [deleting, setDeleting] = useState(false);
  const [asking, setAsking] = useState(false); const [reason, setReason] = useState(''); const [err, setErr] = useState('');
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null); const [stamp, setStamp] = useState(0);
  const cancel = useMutation({
    mutationFn: () => api(wsPath(ws.id, `/daily-payments/${x.entryId}/cancel`), { method: 'POST', body: { reason } }),
    onSuccess: () => { toast('ok', x.invoiceNo ? `Payment cancelled, and removed from ${x.invoiceNo}` : 'Payment cancelled'); onChanged(); onClose(); },
    onError: (e) => setErr(errText(e)),
  });
  const upload = useMutation({
    mutationFn: (blob: Blob) => uploadProof(ws.id, x.entryId, blob),
    onSuccess: () => { toast('ok', 'Photo attached'); setPhoto(null); setStamp(Date.now()); onChanged(); },
    onError: (e) => setErr(errText(e)),
  });
  useEffect(() => { if (photo) upload.mutate(photo.blob); }, [photo]);   // eslint-disable-line react-hooks/exhaustive-deps
  const when = (t: string | null) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: ws.timezone }) : '');
  const src = `${proofUrl(ws.id, x.entryId)}${stamp ? `?v=${stamp}` : ''}`;
  return (
    <Modal open onClose={onClose} label={`Payment from ${x.patientName}`} className="w-[min(460px,96vw)]">
      <form className="space-y-3.5 p-5" onSubmit={(e) => { e.preventDefault(); setErr(''); if (reason.trim().length < 3) { setErr('Give a reason'); return; } cancel.mutate(); }}>
        <div>
          <p className="text-[13px] text-muted">{dayName(x.date)} · {x.entryId}</p>
          <h2 className={cn('break-words text-lg font-semibold', x.cancelled && 'line-through')}>{x.patientName} <span className="text-[13px] font-normal text-muted">{x.patientId}</span></h2>
          <p className={cn('num-display mt-1 text-[26px] leading-none', x.cancelled && 'text-muted line-through')}>{rs(x.amountPaise)}</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[14px]">
          <dt className="text-muted">Paid by</dt><dd>{x.method}</dd>
          <dt className="text-muted">Doctor</dt><dd>{x.doctor || NO_DOCTOR}</dd>
          {x.invoiceNo && <><dt className="text-muted">Invoice</dt><dd><Link to={`/w/${ws.id}/invoices/${x.invoiceNo}`} className="text-blue-soft underline">{x.invoiceNo}</Link></dd></>}
          {x.notes && <><dt className="text-muted">Note</dt><dd className="break-words">{x.notes}</dd></>}
          <dt className="text-muted">Entered by</dt><dd className="break-words">{x.createdBy}{x.createdAt ? ` · ${when(x.createdAt)}` : ''}</dd>
        </dl>
        {(x.hasProof || stamp > 0) && <a href={src} target="_blank" rel="noreferrer" className="block w-fit" title="Open the photo"><img src={src} alt={`Photo of the payment from ${x.patientName}`} className="max-h-48 rounded-lg border border-line object-contain" /></a>}
        {x.canAddProof && !asking && (upload.isPending ? <p className="text-[13px] text-muted">Uploading the photo…</p> : <PhotoPicker photo={null} onPhoto={setPhoto} />)}
        {x.cancelled && <p className="rounded-lg bg-bad/10 px-3 py-2 text-[13px] text-fg-2"><b className="text-bad">Cancelled</b> by {x.cancelledBy}{x.cancelledAt ? ` on ${when(x.cancelledAt)}` : ''}: {x.cancelReason}</p>}
        {onPatient && <button type="button" onClick={onPatient} className="text-[14px] text-blue-soft underline">See all payments of {x.patientName}</button>}
        {asking && <Field label="Why is this payment being cancelled?" required hint={x.invoiceNo ? `It also comes off invoice ${x.invoiceNo}, which shows the balance due again. It stays on the list, struck through. This cannot be undone.` : 'It stays on the list, struck through, and leaves the totals. This cannot be undone.'}><Textarea className="max-sm:text-[16px]" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} autoFocus /></Field>}
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="modal-actions flex justify-end gap-2">
          {asking ? <><Button type="button" className="max-sm:h-11" onClick={() => { setAsking(false); setErr(''); }}>Keep it</Button><Button type="submit" variant="danger" className="max-sm:h-11" loading={cancel.isPending}>Cancel payment</Button></>
            : <>{isAdmin && <Button type="button" variant="ghost" className="mr-auto text-bad max-sm:h-11" onClick={(e) => { e.preventDefault(); setDeleting(true); }}>Delete</Button>}{x.canCancel && <Button type="button" variant="danger" className="max-sm:h-11" onClick={(e) => { e.preventDefault(); setAsking(true); }}>Cancel payment</Button>}<Button type="button" className="max-sm:h-11" onClick={onClose}>Close</Button></>}
        </div>
      </form>
      {deleting && <ConfirmDelete title={`Delete this ${rs(x.amountPaise)} payment?`} typeLabel={`Type the amount (${x.amountPaise / 100}) to confirm`} matches={(t) => Math.round(parseFloat(t.replace(/[^\d.]/g, '')) * 100) === x.amountPaise} confirmLabel="Delete payment"
        body={<>{x.patientName}, {fdate(x.date)}, {x.method}.{x.invoiceNo ? <> It also comes off invoice {x.invoiceNo}.</> : null} To keep a record of a mistake instead, use Cancel payment.</>}
        onClose={() => setDeleting(false)} onConfirm={async () => { await api(wsPath(ws.id, `/daily-payments/${x.entryId}`), { method: 'DELETE' }); toast('ok', 'Payment deleted'); onChanged(); onClose(); }} />}
    </Modal>
  );
}
