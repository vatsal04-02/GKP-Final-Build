// Daily payments: the doctor's payment book. One line each time a patient pays, with no invoice (an invoice is made separately, if the patient asks).
// Three views, one tap apart: Day (today by default), Month (the monthly total) and Patient (everything one patient has paid).
// Built for a phone first. Lines are only added; a wrong one is cancelled and stays, struck through (the server enforces all of this).
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, HandCoins, Plus, Printer } from 'lucide-react';
import { PAYMENT_METHODS, type DailyPayment, type DailyPaymentList, type PaymentMethod } from '@core/clinical';
import { parseRupees } from '@core/money';
import { api, ApiError, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { Page } from '../components/layout/Shell';
import { AddButton, Button, Card, Input, Segmented, Select, Textarea } from '../components/ui/primitives';
import { EmptyState, ErrorState, Modal, SkeletonRows, useToast } from '../components/ui/feedback';
import { Field, PatientPicker, csvCell, errText, fdate, newKey, rs, useClinic, useToday, useUnsavedGuard } from './common';
import { monthName } from './Collections';

type View = 'day' | 'month' | 'patient';
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const addMonths = (m: string, n: number) => { const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const BIG = 'max-sm:h-11 max-sm:text-[16px]';   // 16px on a phone, so iOS does not zoom when a box is tapped
const NO_DOCTOR = 'Front desk / admin';
const methodLine = (by: DailyPaymentList['byMethod']) => PAYMENT_METHODS.filter((m) => by[m]).map((m) => `${m} ${rs(by[m]!)}`).join(' · ');

export function useDailyPayments(q: { month?: string; patient?: string }) {
  const { ws } = useWs();
  const qs = q.patient ? `patient=${encodeURIComponent(q.patient)}` : `month=${q.month || ''}`;
  return useQuery({ queryKey: ['daily-payments', ws.id, qs], queryFn: () => api<DailyPaymentList>(wsPath(ws.id, `/daily-payments?${qs}`)), placeholderData: keepPreviousData, enabled: !!(q.patient || q.month) });
}

function downloadCsv(d: DailyPaymentList, title: string, file: string) {
  const money = (p: number) => (p / 100).toFixed(2);
  const lines: unknown[][] = [['Daily payments', title], [], ['Date', 'Patient ID', 'Patient', 'Amount (INR)', 'Method', 'Doctor', 'Notes', 'Status', 'Cancel reason', 'Entered by'],
    ...d.rows.map((r) => [r.date, r.patientId, r.patientName, money(r.amountPaise), r.method, r.doctor || NO_DOCTOR, r.notes, r.cancelled ? 'Cancelled' : 'Saved', r.cancelReason, r.createdBy]),
    [], ['', '', 'Total (cancelled left out)', money(d.totalPaise)]];
  const blob = new Blob([`﻿${lines.map((r) => r.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });   // the BOM makes Excel read names as UTF-8
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; a.click(); URL.revokeObjectURL(a.href);
}

export default function DailyPayments() {
  const { ws, me } = useWs(); const qc = useQueryClient(); const today = useToday(); const [sp, setSp] = useSearchParams();
  const thisMonth = today.slice(0, 7);
  const view: View = sp.get('view') === 'month' ? 'month' : sp.get('view') === 'patient' ? 'patient' : 'day';
  const askedDate = sp.get('date') || ''; const date = DATE_RE.test(askedDate) && askedDate <= today ? askedDate : today;
  const askedMonth = sp.get('month') || ''; const month = MONTH_RE.test(askedMonth) && askedMonth <= thisMonth ? askedMonth : thisMonth;
  const patientId = sp.get('patient') || '';
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [adding, setAdding] = useState(false); const [openId, setOpenId] = useState('');
  const isDoctor = !!me.user.clinician;

  // the dashboard's "Add payment" opens the form straight away
  useEffect(() => { if (sp.get('add') === '1') { setAdding(true); const n = new URLSearchParams(sp); n.delete('add'); setSp(n, { replace: true }); } }, [sp, setSp]);

  const go = (next: Record<string, string>) => setSp(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  const dayList = useDailyPayments({ month: view === 'day' ? date.slice(0, 7) : view === 'month' ? month : '' });
  const patList = useDailyPayments({ patient: view === 'patient' ? patientId : '' });
  const list = view === 'patient' ? patList : dayList;
  const wantKey = view === 'patient' ? patientId : view === 'day' ? date.slice(0, 7) : month;
  const d = list.data && (view === 'patient' ? list.data.patientId === patientId : list.data.month === wantKey) ? list.data : undefined;   // never show another month's figures under this one
  const refresh = () => qc.invalidateQueries({ queryKey: ['daily-payments', ws.id] });
  const open = d?.rows.find((r) => r.entryId === openId);
  const showPatient = (p: { id: string; name: string }) => { setPatient(p); setOpenId(''); go({ view: 'patient', patient: p.id }); };
  const known = patient && patient.id === patientId ? patient : d && view === 'patient' && d.rows[0] ? { id: patientId, name: d.rows[0].patientName } : patientId ? { id: patientId, name: 'Patient' } : null;

  const dayRows = d && view === 'day' ? d.rows.filter((r) => r.date === date) : [];
  const dayLive = dayRows.filter((r) => !r.cancelled);
  const dayTotal = dayLive.reduce((t, r) => t + r.amountPaise, 0);
  const dayBy: DailyPaymentList['byMethod'] = {}; for (const r of dayLive) dayBy[r.method] = (dayBy[r.method] || 0) + r.amountPaise;

  return (
    <Page title="Daily payments" compactActions wide
      subtitle={<><span className="max-md:hidden">Money taken from patients day by day, without an invoice. Invoices are made separately, whenever a patient asks.</span><span className="md:hidden">Payments without an invoice</span></>}
      actions={<AddButton label="Add payment" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)} />}>
      <div className="mb-3">
        <Segmented fill value={view} onChange={(v) => { const m = view === 'day' ? date.slice(0, 7) : month; go(v === 'day' ? {} : v === 'month' ? { view: 'month', month: m === thisMonth ? '' : m } : { view: 'patient', patient: patientId }); }}
          options={[{ value: 'day', label: 'Day' }, { value: 'month', label: 'Month' }, { value: 'patient', label: 'Patient' }]} />
      </div>

      {view === 'day' && (
        <>
          <Stepper label={date === today ? `Today · ${dayName(date)}` : dayName(date)} onPrev={() => go({ date: addDays(date, -1) })} onNext={() => { const n = addDays(date, 1); go({ date: n >= today ? '' : n }); }} nextDisabled={date >= today}
            back={date !== today ? { label: 'Today', onClick: () => go({}) } : undefined} />
          {list.error ? <Card><ErrorState error={list.error} retry={() => list.refetch()} /></Card> : !d ? <Card><SkeletonRows rows={4} /></Card> : (
            <div className="space-y-3">
              <Total paise={dayTotal} label={`${date === today ? 'Collected today' : `Collected on ${fdate(date)}`} · ${dayLive.length} payment${dayLive.length === 1 ? '' : 's'}`} sub={methodLine(dayBy)} />
              <Card className="overflow-hidden">
                {!dayRows.length ? <EmptyState icon={<HandCoins className="h-5 w-5" />} title={date === today ? 'No payments yet today' : 'No payments on this day'} body={<span>Tap <b>Add payment</b> each time a patient pays.</span>} /> : (
                  <Rows rows={[...dayRows].reverse()} onOpen={setOpenId} showDate={false} />
                )}
              </Card>
            </div>
          )}
        </>
      )}

      {view === 'month' && (
        <>
          <Stepper label={monthName(month)} onPrev={() => go({ view: 'month', month: addMonths(month, -1) })} onNext={() => { const n = addMonths(month, 1); go({ view: 'month', month: n >= thisMonth ? '' : n }); }} nextDisabled={month >= thisMonth}
            back={month !== thisMonth ? { label: 'This month', onClick: () => go({ view: 'month' }) } : undefined} />
          {list.error ? <Card><ErrorState error={list.error} retry={() => list.refetch()} /></Card> : !d ? <Card><SkeletonRows rows={5} /></Card> : (
            <div className="space-y-3">
              <Total paise={d.totalPaise} label={`Collected in ${monthName(month)} · ${d.count} payment${d.count === 1 ? '' : 's'}`} sub={methodLine(d.byMethod)} />
              {!isDoctor && d.doctors.filter((x) => x.count).length > 1 && (
                <Card className="overflow-hidden"><ul className="divide-y divide-line/60" aria-label="Collected per doctor">{d.doctors.filter((x) => x.count).map((x) => (
                  <li key={x.name} className="flex items-center justify-between gap-3 px-4 py-2.5"><span className="min-w-0 truncate">{x.name} <span className="text-[12.5px] text-muted">· {x.count}</span></span><span className="num shrink-0 font-semibold">{rs(x.amountPaise)}</span></li>))}</ul></Card>
              )}
              <div className="grid grid-cols-2 gap-2 md:flex md:justify-end">
                <Link to={`/w/${ws.id}/print/daily-payments/${month}?auto=1`} className="block"><Button variant="secondary" className="max-md:h-11 max-md:w-full" icon={<Printer className="h-4 w-4" />}>Print</Button></Link>
                <Button variant="secondary" className="max-md:h-11" icon={<Download className="h-4 w-4" />} onClick={() => downloadCsv(d, monthName(month), `daily-payments-${month}.csv`)}>Download CSV</Button>
              </div>
              {!d.rows.length ? <Card><EmptyState icon={<HandCoins className="h-5 w-5" />} title="No payments in this month" body={month === thisMonth ? 'Add the first one with Add payment.' : 'Choose another month.'} /></Card>
                : byDay(d.rows).map(([day, rows]) => {
                  const live = rows.filter((r) => !r.cancelled);
                  return (
                    <Card key={day} className="overflow-hidden">
                      <button type="button" onClick={() => go({ date: day === today ? '' : day })} className="row-tap flex w-full items-center justify-between gap-3 border-b border-line bg-sage/40 px-4 py-2 text-left text-[13px]" aria-label={`Open ${dayName(day)}`}>
                        <span className="font-semibold">{dayName(day)}</span><span className="num font-semibold">{rs(live.reduce((t, r) => t + r.amountPaise, 0))}</span>
                      </button>
                      <Rows rows={rows} onOpen={setOpenId} showDate={false} />
                    </Card>
                  );
                })}
            </div>
          )}
        </>
      )}

      {view === 'patient' && (
        <div className="space-y-3">
          <div className="max-w-[460px]"><Field label="Patient"><PatientPicker value={known} onChange={(p) => { if (p) showPatient(p); else { setPatient(null); go({ view: 'patient' }); } }} /></Field></div>
          {!patientId ? <Card><EmptyState icon={<HandCoins className="h-5 w-5" />} title="Choose a patient" body="See every payment they have made: the date and the amount. Useful when they ask for an invoice." /></Card>
            : list.error ? <Card><ErrorState error={list.error} retry={() => list.refetch()} /></Card> : !d ? <Card><SkeletonRows rows={4} /></Card> : (
              <>
                <Total paise={d.totalPaise} label={`Paid in total · ${d.count} payment${d.count === 1 ? '' : 's'}${d.count ? ` · ${fdate(d.rows.find((r) => !r.cancelled)?.date)} to ${fdate([...d.rows].reverse().find((r) => !r.cancelled)?.date)}` : ''}`} sub={methodLine(d.byMethod)} />
                {d.rows.length > 0 && <div className="flex justify-end"><Button variant="secondary" className="max-md:h-11 max-md:w-full" icon={<Download className="h-4 w-4" />} onClick={() => downloadCsv(d, `${known?.name || patientId} (${patientId})`, `daily-payments-${patientId}.csv`)}>Download CSV</Button></div>}
                <Card className="overflow-hidden">
                  {!d.rows.length ? <EmptyState icon={<HandCoins className="h-5 w-5" />} title="No payments recorded for this patient" body="Payments added with Add payment appear here." />
                    : <Rows rows={[...d.rows].reverse()} onOpen={setOpenId} showDate hidePatient />}
                </Card>
              </>
            )}
        </div>
      )}

      {adding && <AddDialog today={today} initialDate={view === 'day' ? date : today} initialPatient={view === 'patient' ? known : null} onClose={() => setAdding(false)} onChanged={refresh}
        onSaved={(p, again) => { refresh(); if (!again) { setAdding(false); if (view !== 'patient' || p.patientId !== patientId) go({ date: p.date === today ? '' : p.date }); } }} />}
      {open && <DetailDialog p={open} onClose={() => setOpenId('')} onCancelled={refresh} onPatient={view === 'patient' ? undefined : () => showPatient({ id: open.patientId, name: open.patientName })} />}
    </Page>
  );
}

function byDay(rows: DailyPayment[]): Array<[string, DailyPayment[]]> {
  const m = new Map<string, DailyPayment[]>();
  for (const r of rows) m.set(r.date, [...(m.get(r.date) || []), r]);
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));   // newest day first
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
      {sub && <div className="mt-1 text-[12.5px] text-muted">{sub}</div>}
    </Card>
  );
}

function Rows({ rows, onOpen, showDate, hidePatient }: { rows: DailyPayment[]; onOpen: (id: string) => void; showDate: boolean; hidePatient?: boolean }) {
  return (
    <ul className="divide-y divide-line/60" aria-label="Payments">
      {rows.map((r) => (
        <li key={r.entryId}>
          <button type="button" onClick={() => onOpen(r.entryId)} className="row-tap flex w-full items-center gap-3 px-4 py-3 text-left" aria-label={`${hidePatient ? fdate(r.date) : r.patientName}, ${rs(r.amountPaise)}, ${r.method}${r.cancelled ? ', cancelled' : ''}`}>
            <span className="min-w-0 flex-1">
              <span className={cn('block truncate text-[15px] font-medium', r.cancelled && 'text-muted line-through')}>{hidePatient ? dayName(r.date) : r.patientName}</span>
              <span className="block truncate text-[12.5px] text-muted">{[showDate && !hidePatient ? fdate(r.date) : '', r.method, r.doctor || NO_DOCTOR, r.notes].filter(Boolean).join(' · ')}{r.cancelled && <span className="font-semibold text-bad"> · Cancelled</span>}</span>
            </span>
            <span className={cn('num shrink-0 text-[15px] font-semibold', r.cancelled && 'text-muted line-through')}>{rs(r.amountPaise)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function AddDialog({ today, initialDate, initialPatient, onClose, onSaved, onChanged }: { today: string; initialDate: string; initialPatient: { id: string; name: string } | null; onClose: () => void; onSaved: (p: DailyPayment, again: boolean) => void; onChanged: () => void }) {
  const { ws, me } = useWs(); const toast = useToast(); const clinic = useClinic();
  const doctors = (clinic.data?.clinicians || []).map((c) => c.name).filter(Boolean);
  const isDoctor = !!me.user.clinician;
  const [patient, setPatient] = useState(initialPatient); const [amount, setAmount] = useState(''); const [method, setMethod] = useState<PaymentMethod>('Cash');
  const [date, setDate] = useState(initialDate); const [notes, setNotes] = useState(''); const [doctor, setDoctor] = useState<string | null>(null); const [err, setErr] = useState('');
  // one doctor in the clinic: already chosen; otherwise the doctor this device picked last time (front desk usually works for the same one)
  const remembered = (() => { try { return localStorage.getItem(`flowhq:${ws.id}:daily-doctor`); } catch { return null; } })();
  const chosenDoctor = doctor ?? (doctors.length === 1 ? doctors[0]! : remembered !== null && (remembered === '' || doctors.includes(remembered)) ? remembered : '');
  const pickDoctor = (v: string) => { setDoctor(v); try { localStorage.setItem(`flowhq:${ws.id}:daily-doctor`, v); } catch { /* private window: just not remembered */ } };
  const key = useRef(newKey());   // one per form: tapping Save twice, or again after a weak signal, cannot save a second line
  const amountRef = useRef<HTMLInputElement>(null);
  const dirty = !!(amount || notes || (patient && patient !== initialPatient));
  useUnsavedGuard(dirty);
  // already paid on this day? (a gentle warning against entering the same payment twice; it never blocks)
  const sameMonth = useDailyPayments({ month: DATE_RE.test(date) ? date.slice(0, 7) : '' });
  const already = patient && sameMonth.data?.month === date.slice(0, 7) ? sameMonth.data.rows.filter((r) => !r.cancelled && r.patientId === patient.id && r.date === date) : [];
  const againRef = useRef(false);
  const save = useMutation({
    mutationFn: (paise: number) => api<{ payment: DailyPayment; duplicate: boolean }>(wsPath(ws.id, '/daily-payments'), { method: 'POST', body: { date, patientId: patient!.id, amountPaise: paise, method, notes, idemKey: key.current, ...(isDoctor || !chosenDoctor ? {} : { doctor: chosenDoctor }) } }),
    onSuccess: (r) => {
      toast('ok', `Saved ${rs(r.payment.amountPaise)} from ${r.payment.patientName}`);
      const again = againRef.current;
      if (again) { key.current = newKey(); setPatient(null); setAmount(''); setNotes(''); setErr(''); }   // ready for the next patient; date, method and doctor stay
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
    if (!date || date > today) { setErr('Choose a date that is not in the future'); return; }
    save.mutate(paise);
  };
  return (
    <Modal open onClose={close} label="Add payment" className="w-[min(480px,96vw)]">
      <form className="space-y-3.5 p-5 sm:max-h-[85vh] sm:overflow-y-auto" onSubmit={(e) => { e.preventDefault(); submit(false); }} noValidate>
        <div><h2 className="text-lg font-semibold">Add payment</h2><p className="text-[13px] text-fg-2">No invoice is made. A saved payment cannot be edited, so check it first.</p></div>
        <Field label="Patient" required hint={patient ? undefined : <>Not in the list? <Link className="underline" to={`/w/${ws.id}/patients?new=1`}>Register the patient</Link> first.</>}>
          <PatientPicker value={patient} onChange={(p) => { setPatient(p); if (p) setTimeout(() => amountRef.current?.focus(), 0); }} />
        </Field>
        {already.length > 0 && <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-fg-2" role="status">Already recorded for {patient!.name} on {fdate(date)}: <b>{already.map((r) => `${rs(r.amountPaise)} (${r.method})`).join(', ')}</b>. Save again only if this is a second payment.</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount (₹)" required><Input ref={amountRef} className={cn(BIG, 'num text-[18px] font-semibold')} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" /></Field>
          <Field label="Date" required><Input type="date" className={BIG} value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <div>
          <span className="mb-1 block text-[12.5px] font-medium text-fg-2">Paid by</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Paid by">
            {PAYMENT_METHODS.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={method === m} onClick={() => setMethod(m)}
                className={cn('press h-10 rounded-full border px-3.5 text-[13.5px] font-medium transition-colors', method === m ? 'border-blue bg-blue text-white' : 'border-line bg-surface text-fg-2 hover:border-line-2')}>{m}</button>
            ))}
          </div>
        </div>
        {!isDoctor && doctors.length > 0 && (
          <Field label="Doctor">
            <Select className={BIG} value={chosenDoctor} onChange={(e) => pickDoctor(e.target.value)}>
              {doctors.map((n) => <option key={n} value={n}>{n}</option>)}
              <option value="">{NO_DOCTOR} (no doctor)</option>
            </Select>
          </Field>
        )}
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

function DetailDialog({ p: x, onClose, onCancelled, onPatient }: { p: DailyPayment; onClose: () => void; onCancelled: () => void; onPatient?: () => void }) {
  const { ws } = useWs(); const toast = useToast();
  const [asking, setAsking] = useState(false); const [reason, setReason] = useState(''); const [err, setErr] = useState('');
  const cancel = useMutation({
    mutationFn: () => api(wsPath(ws.id, `/daily-payments/${x.entryId}/cancel`), { method: 'POST', body: { reason } }),
    onSuccess: () => { toast('ok', 'Payment cancelled'); onCancelled(); onClose(); },
    onError: (e) => setErr(errText(e)),
  });
  const when = (t: string | null) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: ws.timezone }) : '');
  return (
    <Modal open onClose={onClose} label={`Payment from ${x.patientName}`} className="w-[min(460px,96vw)]">
      <form className="space-y-3.5 p-5" onSubmit={(e) => { e.preventDefault(); setErr(''); if (reason.trim().length < 3) { setErr('Give a reason'); return; } cancel.mutate(); }}>
        <div>
          <p className="text-[12.5px] text-muted">{dayName(x.date)} · {x.entryId}</p>
          <h2 className={cn('break-words text-lg font-semibold', x.cancelled && 'line-through')}>{x.patientName} <span className="text-[13px] font-normal text-muted">{x.patientId}</span></h2>
          <p className={cn('num-display mt-1 text-[26px] leading-none', x.cancelled && 'text-muted line-through')}>{rs(x.amountPaise)}</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13.5px]">
          <dt className="text-muted">Paid by</dt><dd>{x.method}</dd>
          <dt className="text-muted">Doctor</dt><dd>{x.doctor || NO_DOCTOR}</dd>
          {x.notes && <><dt className="text-muted">Note</dt><dd className="break-words">{x.notes}</dd></>}
          <dt className="text-muted">Entered by</dt><dd className="break-words">{x.createdBy}{x.createdAt ? ` · ${when(x.createdAt)}` : ''}</dd>
        </dl>
        {x.cancelled && <p className="rounded-lg bg-bad/10 px-3 py-2 text-[13px] text-fg-2"><b className="text-bad">Cancelled</b> by {x.cancelledBy}{x.cancelledAt ? ` on ${when(x.cancelledAt)}` : ''}: {x.cancelReason}</p>}
        {onPatient && <button type="button" onClick={onPatient} className="text-[13.5px] text-blue-soft underline">See all payments of {x.patientName}</button>}
        {asking && <Field label="Why is this payment being cancelled?" required hint="It stays on the list, struck through, and leaves the totals. This cannot be undone."><Textarea className="max-sm:text-[16px]" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} autoFocus /></Field>}
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="modal-actions flex justify-end gap-2">
          {asking ? <><Button type="button" className="max-sm:h-11" onClick={() => { setAsking(false); setErr(''); }}>Keep it</Button><Button type="submit" variant="danger" className="max-sm:h-11" loading={cancel.isPending}>Cancel payment</Button></>
            : <>{x.canCancel && <Button type="button" variant="danger" className="max-sm:h-11" onClick={(e) => { e.preventDefault(); setAsking(true); }}>Cancel payment</Button>}<Button type="button" className="max-sm:h-11" onClick={onClose}>Close</Button></>}
        </div>
      </form>
    </Modal>
  );
}
