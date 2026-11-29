// The clinic's expense register: S.No, date, spending for, amount, signature. Built for a phone first (one hand, a finger signature).
// Entries are only added. A wrong one is cancelled by an admin and stays on the list, struck through (the server enforces all of this).
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, Eraser, Plus, Printer, Wallet } from 'lucide-react';
import type { Expense, ExpenseMonth } from '@core/clinical';
import { parseRupees } from '@core/money';
import { api, ApiError, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { Page } from '../components/layout/Shell';
import { AddButton, Button, Card, Input, Textarea } from '../components/ui/primitives';
import { EmptyState, ErrorState, Modal, SkeletonRows, useToast } from '../components/ui/feedback';
import { Field, csvCell, errText, fdate, newKey, rs, useToday, useUnsavedGuard } from './common';
import { monthName } from './Collections';

const addMonths = (m: string, n: number) => { const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
// 16px text on a phone, so iOS does not zoom the page when a box is tapped
const BIG = 'max-sm:h-11 max-sm:text-[16px]';

export function useExpenses(month: string) {
  const { ws } = useWs();
  return useQuery({ queryKey: ['expenses', ws.id, month], queryFn: () => api<ExpenseMonth>(wsPath(ws.id, `/expenses?month=${month}`)), placeholderData: keepPreviousData });
}
const signatureUrl = (wsId: string, id: string) => `/api${wsPath(wsId, `/expenses/${id}/signature`)}`;

function downloadCsv(d: ExpenseMonth) {
  const money = (p: number) => (p / 100).toFixed(2);
  const lines: unknown[][] = [['Expenses', monthName(d.month)], [], ['S.No', 'Date', 'Spending for', 'Amount (INR)', 'Signed by', 'Status', 'Cancel reason', 'Entered by'],
    ...d.rows.map((r) => [r.serialNo, r.date, r.spentOn, money(r.amountPaise), r.signedBy, r.cancelled ? 'Cancelled' : 'Saved', r.cancelReason, r.createdBy]), [], ['', '', 'Total (cancelled left out)', money(d.totalPaise)]];
  const blob = new Blob([`﻿${lines.map((r) => r.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });   // the BOM makes Excel read names as UTF-8
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `expenses-${d.month}.csv`; a.click(); URL.revokeObjectURL(a.href);
}

export default function Expenses() {
  const { ws } = useWs(); const qc = useQueryClient(); const today = useToday(); const [sp, setSp] = useSearchParams();
  const thisMonth = today.slice(0, 7); const asked = sp.get('month') || ''; const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : thisMonth;
  const [adding, setAdding] = useState(false); const [openId, setOpenId] = useState('');
  const list = useExpenses(month);
  const d = list.data?.month === month ? list.data : undefined;   // never show (or export) another month's figures under this one
  const go = (m: string) => setSp(m === thisMonth ? {} : { month: m }, { replace: true });
  const refresh = () => qc.invalidateQueries({ queryKey: ['expenses', ws.id] });
  const open = d?.rows.find((r) => r.expenseId === openId);
  const newest = d ? [...d.rows].reverse() : [];
  const exports = (cls: string) => (
    <>
      <Link to={`/w/${ws.id}/print/expenses/${month}?auto=1`} className={cls}><Button variant="secondary" className="max-md:h-11 max-md:w-full" icon={<Printer className="h-4 w-4" />} disabled={!d}>Print register</Button></Link>
      <Button variant="secondary" className={cn(cls, 'max-md:h-11')} icon={<Download className="h-4 w-4" />} disabled={!d} onClick={() => downloadCsv(d!)}>Download CSV</Button>
    </>
  );
  return (
    <Page title="Expenses" subtitle={<><span className="max-md:hidden">Everything the clinic spends, with a signature for each entry. Entries cannot be edited or deleted.</span><span className="md:hidden">Money the clinic has spent</span></>} wide compactActions
      actions={<>{exports('max-md:hidden')}<AddButton label="Add expense" icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)} /></>}>
      <div className="mb-3 flex w-full items-center gap-1 md:w-auto">
        <Button variant="ghost" className="max-md:h-11 max-md:w-11" onClick={() => go(addMonths(month, -1))} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></Button>
        <span className="min-w-[150px] flex-1 text-center text-sm font-semibold md:flex-none" aria-live="polite">{monthName(month)}</span>
        <Button variant="ghost" className="max-md:h-11 max-md:w-11" onClick={() => go(addMonths(month, 1))} aria-label="Next month" disabled={month >= thisMonth}><ChevronRight className="h-4 w-4" /></Button>
        {month !== thisMonth && <Button size="sm" onClick={() => go(thisMonth)}>This month</Button>}
      </div>

      {list.error ? <Card><ErrorState error={list.error} retry={() => list.refetch()} /></Card> : !d ? <Card><SkeletonRows rows={5} /></Card> : (
        <div className="space-y-3">
          <Card className="px-4 py-3.5">
            <div className="num-display text-[30px] leading-none">{rs(d.totalPaise)}</div>
            <div className="label mt-1.5">Spent in {monthName(month)} · {d.count} {d.count === 1 ? 'entry' : 'entries'}</div>
          </Card>
          <div className="grid grid-cols-2 gap-2 md:hidden">{exports('block w-full')}</div>
          <Card className="overflow-hidden">
            {!d.rows.length ? <EmptyState icon={<Wallet className="h-5 w-5" />} title="No expenses in this month" body={month === thisMonth ? 'Add the first one with the + button.' : 'Choose another month.'} /> : (
              <>
                <ul className="divide-y divide-line/60 md:hidden" aria-label="Expenses">
                  {newest.map((r) => (
                    <li key={r.expenseId}>
                      <button type="button" onClick={() => setOpenId(r.expenseId)} className="row-tap flex w-full items-start gap-3 px-3.5 py-3 text-left" aria-label={`S.No ${r.serialNo}, ${r.spentOn}, ${rs(r.amountPaise)}${r.cancelled ? ', cancelled' : ''}`}>
                        <span className="num mt-0.5 flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full bg-sage/60 px-1.5 text-[12px] font-semibold text-fg-2">{r.serialNo}</span>
                        <span className="min-w-0 flex-1">
                          <span className={cn('line-clamp-2 break-words text-[15px] font-medium', r.cancelled && 'text-muted line-through')}>{r.spentOn}</span>
                          <span className="block truncate text-[12.5px] text-muted">{fdate(r.date)} · {r.signedBy}{r.cancelled && <span className="font-semibold text-bad"> · Cancelled</span>}</span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className={cn('num block text-[15px] font-semibold', r.cancelled && 'text-muted line-through')}>{rs(r.amountPaise)}</span>
                          {r.hasSignature && <Signature src={signatureUrl(ws.id, r.expenseId)} by={r.signedBy} className="ml-auto mt-1 h-7 w-16" />}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[720px] text-left text-[13px]">
                    <thead><tr className="border-b border-line bg-sage/40 text-[12.5px] text-fg-2">{['S.No', 'Date', 'Spending for', 'Amount', 'Signature'].map((h) => <th key={h} className={cn('px-3 py-2.5 font-semibold first:pl-4', h === 'Amount' && 'text-right')}>{h}</th>)}<th className="px-4 py-2.5"><span className="sr-only">Details</span></th></tr></thead>
                    <tbody>
                      {d.rows.map((r) => (
                        <tr key={r.expenseId} className="border-b border-line/60 last:border-0">
                          <td className="num py-2 pl-4 pr-3">{r.serialNo}</td>
                          <td className="whitespace-nowrap px-3 py-2">{fdate(r.date)}</td>
                          <td className="max-w-[420px] break-words px-3 py-2"><span className={cn(r.cancelled && 'text-muted line-through')}>{r.spentOn}</span>{r.cancelled && <div className="text-[12px] font-semibold text-bad">Cancelled: {r.cancelReason}</div>}</td>
                          <td className={cn('num px-3 py-2 text-right font-medium', r.cancelled && 'text-muted line-through')}>{rs(r.amountPaise)}</td>
                          <td className="px-3 py-2"><div className="flex items-center gap-2">{r.hasSignature && <Signature src={signatureUrl(ws.id, r.expenseId)} by={r.signedBy} className="h-9 w-24" />}<span>{r.signedBy}</span></div></td>
                          <td className="px-4 py-2 text-right"><button type="button" onClick={() => setOpenId(r.expenseId)} className="text-[12px] text-muted underline hover:text-fg" aria-label={`Details of S.No ${r.serialNo}`}>Details</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Card>
        </div>
      )}
      {adding && <AddDialog today={today} onClose={() => setAdding(false)} onChanged={refresh} onSaved={(date) => { setAdding(false); go(date.slice(0, 7)); refresh(); }} />}
      {open && d && <DetailDialog expense={open} canCancel={d.canCancel} onClose={() => setOpenId('')} onCancelled={refresh} />}
    </Page>
  );
}

// Always dark ink on a white tile, so it reads the same in the dark theme.
function Signature({ src, by, className }: { src: string; by: string; className?: string }) {
  return <img src={src} alt={`Signature of ${by}`} loading="lazy" className={cn('block rounded border border-line bg-white object-contain', className)} />;
}

// A finger or mouse signature. The drawing surface has a fixed size, so turning the phone never wipes or stretches it.
const PAD_W = 600; const PAD_H = 240;
const MIN_INK = 60;   // a single tap or a tiny flick is not a signature
function SignaturePad({ onChange }: { onChange: (png: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const ink = useRef(0);
  const [drawn, setDrawn] = useState(false);
  const ctx = () => ref.current?.getContext('2d') || null;
  const blank = () => { const g = ctx(); if (!g) return; g.fillStyle = '#fff'; g.fillRect(0, 0, PAD_W, PAD_H); };
  useEffect(blank, []);
  const at = (e: React.PointerEvent) => { const b = ref.current!.getBoundingClientRect(); return { x: ((e.clientX - b.left) * PAD_W) / b.width, y: ((e.clientY - b.top) * PAD_H) / b.height }; };
  const line = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const g = ctx(); if (!g) return;
    g.strokeStyle = '#0b1f3a'; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(from.x, from.y); g.lineTo(to.x, to.y); g.stroke();
  };
  const down = (e: React.PointerEvent) => { if (e.button !== 0) return; e.preventDefault(); ref.current!.setPointerCapture(e.pointerId); const p = at(e); last.current = p; line(p, { x: p.x + 0.1, y: p.y }); setDrawn(true); };
  const move = (e: React.PointerEvent) => { if (!last.current) return; const p = at(e); line(last.current, p); ink.current += Math.hypot(p.x - last.current.x, p.y - last.current.y); last.current = p; };
  const up = () => { if (!last.current) return; last.current = null; onChange(ink.current >= MIN_INK ? ref.current!.toDataURL('image/png') : ''); };
  const clear = () => { blank(); ink.current = 0; last.current = null; setDrawn(false); onChange(''); };
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[12.5px] font-medium text-fg-2">Signature <span className="text-bad">*</span></span>
        <button type="button" onClick={clear} disabled={!drawn} className="press -my-2 inline-flex items-center gap-1 px-2 py-2 text-[13px] text-blue-soft disabled:opacity-40"><Eraser className="h-3.5 w-3.5" />Clear</button>
      </div>
      <div className="relative">
        <canvas ref={ref} width={PAD_W} height={PAD_H} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} role="img" aria-label="Signature box: sign here with a finger or mouse"
          className="block w-full cursor-crosshair rounded-xl border border-dashed border-line-2 bg-white" style={{ aspectRatio: `${PAD_W} / ${PAD_H}`, touchAction: 'none' }} />
        {!drawn && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[14px] text-slate-400">Sign here</span>}
      </div>
    </div>
  );
}

function AddDialog({ today, onClose, onSaved, onChanged }: { today: string; onClose: () => void; onSaved: (date: string) => void; onChanged: () => void }) {
  const { ws } = useWs(); const toast = useToast();
  const [date, setDate] = useState(today); const [spentOn, setSpentOn] = useState(''); const [amount, setAmount] = useState(''); const [signedBy, setSignedBy] = useState(''); const [sig, setSig] = useState(''); const [err, setErr] = useState('');
  const key = useRef(newKey());   // one per form: tapping Save twice, or again after a weak signal, cannot create a second entry
  const dirty = !!(spentOn || amount || signedBy || sig);
  useUnsavedGuard(dirty);
  const save = useMutation({
    mutationFn: (paise: number) => api<{ expense: Expense; duplicate: boolean }>(wsPath(ws.id, '/expenses'), { method: 'POST', body: { date, spentOn, amountPaise: paise, signedBy, signature: sig, idemKey: key.current } }),
    onSuccess: (r) => { toast('ok', `Saved as S.No ${r.expense.serialNo}`); onSaved(r.expense.date); },
    onError: (e) => {
      if (e instanceof ApiError) { setErr(errText(e)); if (e.code === 'already_saved') onChanged(); }
      else setErr('Could not reach the server. What you typed is still here: tap Save again. It will not be saved twice.');
    },
  });
  const close = () => { if (!dirty || window.confirm('Discard this entry? It has not been saved.')) onClose(); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (save.isPending) return;
    if (!date || date > today) { setErr('Choose a date that is not in the future'); return; }
    if (spentOn.trim().length < 2) { setErr('Write what the money was spent on'); return; }
    const paise = amount.trim() ? parseRupees(amount) : null;
    if (!paise || paise <= 0) { setErr('Enter an amount like 500 or 500.50'); return; }
    if (!signedBy.trim()) { setErr('Write the name of the person signing'); return; }
    if (!sig) { setErr('Please sign in the signature box'); return; }
    save.mutate(paise);
  };
  return (
    <Modal open onClose={close} label="Add expense" className="w-[min(480px,96vw)]">
      <form className="space-y-3.5 p-5 sm:max-h-[80vh] sm:overflow-y-auto" onSubmit={submit} noValidate>
        <div><h2 className="text-lg font-semibold">Add expense</h2><p className="text-[13px] text-fg-2">S.No is given when you save. A saved entry cannot be edited, so check it first.</p></div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" required><Input type="date" className={BIG} value={date} max={today} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Amount (₹)" required><Input className={BIG} value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0" autoComplete="off" /></Field>
        </div>
        <Field label="Spending for" required><Textarea className="max-sm:text-[16px]" value={spentOn} onChange={(e) => setSpentOn(e.target.value)} rows={2} maxLength={300} placeholder="e.g. Electricity bill" /></Field>
        <Field label="Name of the person signing" required hint="Whoever spent or received the money"><Input className={BIG} value={signedBy} onChange={(e) => setSignedBy(e.target.value)} maxLength={80} autoComplete="off" /></Field>
        <SignaturePad onChange={(png) => { setSig(png); if (png) setErr(''); }} />
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="sheet-actions sm:flex sm:justify-end sm:gap-2">
          <Button type="button" className="max-sm:h-11" onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" className="max-sm:h-11" loading={save.isPending}>Save expense</Button>
        </div>
      </form>
    </Modal>
  );
}

function DetailDialog({ expense: x, canCancel, onClose, onCancelled }: { expense: Expense; canCancel: boolean; onClose: () => void; onCancelled: () => void }) {
  const { ws } = useWs(); const toast = useToast();
  const [asking, setAsking] = useState(false); const [reason, setReason] = useState(''); const [err, setErr] = useState('');
  const cancel = useMutation({
    mutationFn: () => api(wsPath(ws.id, `/expenses/${x.expenseId}/cancel`), { method: 'POST', body: { reason } }),
    onSuccess: () => { toast('ok', `S.No ${x.serialNo} cancelled`); onCancelled(); onClose(); },
    onError: (e) => setErr(errText(e)),
  });
  const when = (t: string | null) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: ws.timezone }) : '');
  return (
    <Modal open onClose={onClose} label={`Expense S.No ${x.serialNo}`} className="w-[min(460px,96vw)]">
      <form className="space-y-3.5 p-5" onSubmit={(e) => { e.preventDefault(); setErr(''); if (reason.trim().length < 3) { setErr('Give a reason'); return; } cancel.mutate(); }}>
        <div>
          <p className="text-[12.5px] text-muted">S.No {x.serialNo} · {fdate(x.date)}</p>
          <h2 className={cn('break-words text-lg font-semibold', x.cancelled && 'line-through')}>{x.spentOn}</h2>
          <p className={cn('num-display mt-1 text-[26px] leading-none', x.cancelled && 'text-muted line-through')}>{rs(x.amountPaise)}</p>
        </div>
        <div>
          {x.hasSignature && <Signature src={signatureUrl(ws.id, x.expenseId)} by={x.signedBy} className="h-28 w-full" />}
          <p className="mt-1 text-[13.5px]">Signed by <b>{x.signedBy}</b></p>
          <p className="text-[12.5px] text-muted">Entered by {x.createdBy}{x.createdAt ? ` on ${when(x.createdAt)}` : ''}</p>
        </div>
        {x.cancelled && <p className="rounded-lg bg-bad/10 px-3 py-2 text-[13px] text-fg-2"><b className="text-bad">Cancelled</b> by {x.cancelledBy}{x.cancelledAt ? ` on ${when(x.cancelledAt)}` : ''}: {x.cancelReason}</p>}
        {asking && <Field label="Why is this entry being cancelled?" required hint="It stays on the register, struck through, and leaves the total. This cannot be undone."><Textarea className="max-sm:text-[16px]" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={300} autoFocus /></Field>}
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="modal-actions flex justify-end gap-2">
          {asking ? <><Button type="button" className="max-sm:h-11" onClick={() => { setAsking(false); setErr(''); }}>Keep it</Button><Button type="submit" variant="danger" className="max-sm:h-11" loading={cancel.isPending}>Cancel entry</Button></>
            : <>{canCancel && !x.cancelled && <Button type="button" variant="danger" className="max-sm:h-11" onClick={(e) => { e.preventDefault(); setAsking(true); }}>Cancel entry</Button>}<Button type="button" className="max-sm:h-11" onClick={onClose}>Close</Button></>}
        </div>
      </form>
    </Modal>
  );
}
