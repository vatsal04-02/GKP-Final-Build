// The patient register: a clean spreadsheet-style version of the clinic's paper register, plus the patient's record.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CalendarDays, ChevronLeft, ChevronRight, Download, Phone, Plus, Printer, Search, UserRound, X } from 'lucide-react';
import { PATIENT_STATUSES, SEXES, type Patient, type PatientList, type PatientProfile, type PatientRow, type VisitStatus } from '@core/clinical';
import { api, ApiError, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { Page } from '../components/layout/Shell';
import { Facts, AddButton, Avatar, Badge, Button, Card, FilterChip, Input, Segmented, Select, Textarea } from '../components/ui/primitives';
import { Drawer, EmptyState, ErrorState, Modal, Sheet, SkeletonRows, useToast } from '../components/ui/feedback';
import { initials } from '../lib/format';
import { useDailyPayments } from './DailyPayments';
import { ConfirmDelete } from './common';
import { csvCell, Field, PaymentBadge, errText, fdate, rs, useDebounced, useToday } from './common';
import { RegisterPrint } from './RegisterPrint';

type SortKey = 'serial' | 'name' | 'registered' | 'billed' | 'outstanding' | 'latestVisit' | 'followUp';
const MARK: Record<VisitStatus, { glyph: string; cls: string; label: string }> = { Attended: { glyph: '✓', cls: 'text-ok', label: 'Attended' }, Missed: { glyph: '✗', cls: 'text-bad', label: 'Missed' }, Cancelled: { glyph: '–', cls: 'text-muted', label: 'Cancelled' } };
const DAY = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

export default function Register() {
  const { ws } = useWs();
  const { patientId } = useParams();
  const nav = useNavigate();
  const today = useToday();
  const toast = useToast();
  const [q, setQ] = useState(''); const dq = useDebounced(q);
  const [status, setStatus] = useState(''); const [followUp, setFollowUp] = useState(false); const [owing, setOwing] = useState(false);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');   // registration date range (the month picker and the chips just set these two)
  const [sort, setSort] = useState<SortKey>('serial'); const [dir, setDir] = useState<'asc' | 'desc'>('asc'); const [page, setPage] = useState(1);
  const [weekOn, setWeekOn] = useState(false); const [week, setWeek] = useState(() => mondayOf(today));
  const [sp] = useSearchParams(); const [creating, setCreating] = useState(sp.get('new') === '1');   // the dashboard's "Register patient" opens the form straight away
  const [exporting, setExporting] = useState(false); const [dateSheet, setDateSheet] = useState(false);
  const qs = (extra = '') => `/patients?q=${encodeURIComponent(dq)}${status ? `&status=${status}` : ''}${followUp ? '&followUp=1' : ''}${owing ? '&owing=1' : ''}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}&sort=${sort}&dir=${dir}${weekOn ? `&week=${week}` : ''}${extra}`;
  const list = useQuery({ queryKey: ['register', ws.id, dq, status, followUp, owing, from, to, sort, dir, page, weekOn ? week : ''], queryFn: () => api<PatientList>(wsPath(ws.id, qs(`&page=${page}&pageSize=50`))), placeholderData: keepPreviousData });
  const reset = () => setPage(1);
  const monthRange = (y: number, m: number) => ({ from: `${y}-${String(m).padStart(2, '0')}-01`, to: `${y}-${String(m).padStart(2, '0')}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}` });
  const setMonth = (v: string) => { if (!v) { setFrom(''); setTo(''); } else { const r = monthRange(Number(v.slice(0, 4)), Number(v.slice(5, 7))); setFrom(r.from); setTo(r.to); } reset(); };
  const thisMonth = (back: number) => { const y = Number(today.slice(0, 4)); const m = Number(today.slice(5, 7)) - back; const d = new Date(Date.UTC(y, m - 1, 1)); return monthRange(d.getUTCFullYear(), d.getUTCMonth() + 1); };
  const pickRange = (r: { from: string; to: string }) => { setFrom(r.from); setTo(r.to); reset(); };
  const monthValue = from && to && from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01') && to === monthRange(Number(from.slice(0, 4)), Number(from.slice(5, 7))).to ? from.slice(0, 7) : '';
  const dated = !!(from || to);
  const sortBy = (k: SortKey) => { if (sort === k) setDir((d) => (d === 'asc' ? 'desc' : 'asc')); else { setSort(k); setDir('asc'); } reset(); };
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows: PatientRow[] = []; let p = 1;
      for (;;) { const r = await api<PatientList>(wsPath(ws.id, qs(`&page=${p}&pageSize=200`).replace(/&week=[^&]*/, ''))); rows.push(...r.rows); if (rows.length >= r.total || !r.rows.length) break; p++; }
      const head = ['S.No', 'Patient ID', 'Name', 'Address', 'Contact', 'Referred by', 'Occupation', 'Complaint', 'Registered', 'Billed (INR)', 'Paid (INR)', 'Balance (INR)', 'Last visit', 'Follow-up', 'Status'];
      const body = rows.map((r) => [r.serialNo, r.patientId, r.name, r.address, r.phone, r.referredBy, r.occupation, r.mainComplaint, r.registeredOn, (r.billedPaise / 100).toFixed(2), (r.paidPaise / 100).toFixed(2), (r.outstandingPaise / 100).toFixed(2), r.latestVisit, r.followUpOn, r.status]);
      const blob = new Blob([[head, ...body].map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `patient-register-${today}.csv`; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { toast('bad', `Export failed: ${errText(e)}`); } finally { setExporting(false); }
  };

  // Printing: fetch EVERY patient in the current view (all pages, same filters and sort), then print them one per line.
  const [printData, setPrintData] = useState<{ rows: PatientRow[]; totals: PatientList['totals'] } | null>(null);
  const [printing, setPrinting] = useState(false);
  const printAll = async () => {
    setPrinting(true);
    try {
      const rows: PatientRow[] = []; let p = 1; let totals: PatientList['totals'] = { billedPaise: 0, paidPaise: 0, outstandingPaise: 0 };
      for (;;) { const r = await api<PatientList>(wsPath(ws.id, qs(`&page=${p}&pageSize=200`))); rows.push(...r.rows); totals = r.totals; if (rows.length >= r.total || !r.rows.length) break; p++; }
      setPrintData({ rows, totals });
    } catch (e) { toast('bad', `Could not prepare the print: ${errText(e)}`); } finally { setPrinting(false); }
  };
  useEffect(() => {
    if (!printData) return;
    const done = () => setPrintData(null);
    window.addEventListener('afterprint', done);
    const t = setTimeout(() => window.print(), 200);   // let the print sheet render first
    return () => { clearTimeout(t); window.removeEventListener('afterprint', done); };
  }, [printData]);
  const filterSummary = [dq && `search “${dq}”`, status, followUp && 'follow-up due', owing && 'balance due', dated && `registered ${from ? fdate(from) : 'start'} – ${to ? fdate(to) : 'today'}`].filter(Boolean).join(' · ');

  const th = (label: string, k?: SortKey, cls = '') => (
    <th className={cn('sticky top-0 z-[2] whitespace-nowrap border-b border-line-2 bg-[rgb(235_242_238)] px-3 py-2.5 text-left text-[13px] font-semibold text-fg-2', cls)} aria-sort={k && sort === k ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      {k ? <button type="button" onClick={() => sortBy(k)} className={cn('inline-flex items-center gap-1 rounded transition-colors hover:text-fg', sort === k && 'text-fg')}>{label}{sort === k && (dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}</button> : label}
    </th>
  );
  const td = 'border-b border-line/60 px-3 py-2.5 align-middle';
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  const stats = list.data ? ([['Patients', String(list.data.total), ''], ['Billed', rs(list.data.totals.billedPaise), ''], ['Collected', rs(list.data.totals.paidPaise), 'text-ok'], ['Balance due', rs(list.data.totals.outstandingPaise), list.data.totals.outstandingPaise > 0 ? 'text-bad' : '']] as const) : null;

  return (<>
    <Page className="print:hidden" title="Patient register" subtitle={<><span className="max-sm:hidden">Every patient the clinic has registered, with billing and attendance at a glance.</span><span className="sm:hidden">{list.data ? `${list.data.total} registered` : ' '}</span></>} wide compactActions
      actions={<><Button className="max-md:hidden" variant="secondary" icon={<Download className="h-4 w-4" />} onClick={exportCsv} loading={exporting}>Export CSV</Button><Button className="max-md:hidden" variant="secondary" icon={<Printer className="h-4 w-4" />} onClick={printAll} loading={printing} title="Prints every patient in this view, one per line, on A4 landscape">Print register</Button><AddButton label="Add patient" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)} /></>}>
      <section aria-label="Register totals" className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line lg:grid-cols-4 lg:gap-3 lg:overflow-visible lg:rounded-none lg:border-0 lg:bg-transparent">
        {stats ? stats.map(([k, v, c]) => <Card key={k} className="px-4 py-3 max-lg:rounded-none max-lg:border-0 max-lg:shadow-none"><div className="label">{k}</div><div className={cn('num-display mt-1 text-[24px] font-semibold leading-tight', c)}>{v}</div></Card>)
          : Array.from({ length: 4 }, (_, i) => <Card key={i} className="px-4 py-3 max-lg:rounded-none max-lg:border-0 max-lg:shadow-none"><div className="skeleton h-3 w-16" /><div className="skeleton mt-2 h-6 w-24" /></Card>)}
      </section>
      <div className="mb-3 flex flex-wrap items-center gap-2.5 max-md:sticky max-md:top-0 max-md:z-10 max-md:-mx-4 max-md:mb-2 max-md:block max-md:space-y-2 max-md:bg-bg max-md:px-4 max-md:pb-2 max-md:pt-2 print:hidden">
        <div className="w-full max-w-sm max-md:max-w-none"><Input icon={<Search className="h-4 w-4" />} placeholder="Search name, phone or patient ID" value={q} onChange={(e) => { setQ(e.target.value); reset(); }} aria-label="Search patients" /></div>
        <div className="hscroll hscroll-bleed items-center md:contents">
        <Segmented value={status || 'all'} onChange={(v) => { setStatus(v === 'all' ? '' : v); reset(); }} options={[{ value: 'all', label: 'All' }, ...PATIENT_STATUSES.map((s) => ({ value: s as string, label: s }))]} />
        <FilterChip on={followUp} onClick={() => { setFollowUp((v) => !v); reset(); }}>Follow-up due</FilterChip>
        <FilterChip on={owing} onClick={() => { setOwing((v) => !v); reset(); }}>Balance due</FilterChip>
        <FilterChip className="md:hidden" on={dated} icon={<CalendarDays className="h-3.5 w-3.5" />} onClick={() => setDateSheet(true)}>{dated ? 'Dates set' : 'Dates'}</FilterChip>
        <FilterChip className="max-md:hidden" on={weekOn} onClick={() => setWeekOn((v) => !v)}>Weekly attendance</FilterChip>
        </div>
        {weekOn && <div className="flex items-center gap-1 max-md:hidden"><Button size="sm" variant="ghost" onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></Button><span className="min-w-[132px] text-center text-[13px] text-fg-2">{fdate(week)} – {fdate(addDays(week, 6))}</span><Button size="sm" variant="ghost" onClick={() => setWeek(addDays(week, 7))} aria-label="Next week"><ChevronRight className="h-4 w-4" /></Button></div>}
      </div>
      <div className="mb-4 hidden flex-wrap items-end gap-x-4 gap-y-2.5 rounded-xl border border-line bg-surface px-4 py-3 shadow-card md:flex print:hidden" role="group" aria-label="Filter by registration date">
        <span className="flex items-center gap-2 self-center text-[13px] font-medium text-fg-2"><CalendarDays className="h-4 w-4 text-blue-bright" />Registered</span>
        <label className="block"><span className="mb-1 block text-[12px] text-muted">Month</span><Input type="month" value={monthValue} max={today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} className="w-[10.5rem]" aria-label="Filter by month" /></label>
        <label className="block"><span className="mb-1 block text-[12px] text-muted">From date</span><Input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); reset(); }} className="w-[10.5rem]" /></label>
        <label className="block"><span className="mb-1 block text-[12px] text-muted">To date</span><Input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); reset(); }} className="w-[10.5rem]" /></label>
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterChip size="sm" on={monthValue === thisMonth(0).from.slice(0, 7)} onClick={() => pickRange(thisMonth(0))}>This month</FilterChip>
          <FilterChip size="sm" on={monthValue === thisMonth(1).from.slice(0, 7)} onClick={() => pickRange(thisMonth(1))}>Last month</FilterChip>
          <FilterChip size="sm" on={!monthValue && from === addDays(today, -29) && to === today} onClick={() => pickRange({ from: addDays(today, -29), to: today })}>Last 30 days</FilterChip>
          {dated && <Button size="sm" variant="ghost" icon={<X className="h-3.5 w-3.5" />} onClick={() => pickRange({ from: '', to: '' })}>Clear dates</Button>}
        </div>
      </div>

      <Card className="overflow-hidden">
        {list.isLoading ? <SkeletonRows rows={10} /> : list.error ? <ErrorState error={list.error} retry={() => list.refetch()} /> : !list.data?.rows.length ? (
          <EmptyState icon={<UserRound className="h-5 w-5" />} title="No patients found" body={q || status || followUp || owing || dated ? 'Try clearing the search or filters.' : 'Register the first patient to start the register.'} action={!q && !status && !dated ? <Button variant="primary" onClick={() => setCreating(true)} icon={<Plus className="h-4 w-4" />}>Add patient</Button> : undefined} />
        ) : (
          <>
          {/* Phone: one card per patient instead of a 14-column table */}
          <ul className="md:hidden" aria-label="Patients">
            {list.data.rows.map((p) => {
              const call = p.phone ? p.phone.replace(/[^\d+]/g, '') : '';
              const due = !!p.followUpOn && p.followUpOn <= today && p.status === 'Active';
              return (
                <li key={p.patientId} className="relative flex items-stretch after:absolute after:bottom-0 after:left-[68px] after:right-0 after:h-px after:bg-line/70 last:after:hidden">
                  <Link to={`/w/${ws.id}/patients/${p.patientId}`} className={cn('row-tap flex min-w-0 flex-1 items-center gap-3 py-3 pl-4', !call && 'pr-4', p.patientId === patientId && 'bg-sage/60')}>
                    <Avatar text={initials(p.name)} size={40} tone={p.status === 'Active' ? 'blue' : 'neutral'} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2"><span className="truncate text-[15px] font-medium text-fg">{p.name}</span>{p.outstandingPaise > 0 && <span className="num shrink-0 text-[13px] font-semibold text-bad">{rs(p.outstandingPaise)} due</span>}</div>
                      <div className="mt-0.5 truncate text-[13px] text-fg-2">{p.mainComplaint || [p.age, p.sex].filter(Boolean).join(' · ') || p.patientId}</div>
                      <div className="mt-0.5 truncate text-[12px] text-muted">{p.status !== 'Active' && <>{p.status} · </>}{due ? <span className="font-medium text-warn">Follow-up {fdate(p.followUpOn)}</span> : p.latestVisit ? <>Last visit {fdate(p.latestVisit)}</> : <>Registered {fdate(p.registeredOn)}</>}</div>
                    </div>
                  </Link>
                  {call && <a href={`tel:${call}`} aria-label={`Call ${p.name}`} className="press row-tap flex w-14 shrink-0 items-center justify-center text-blue-bright"><Phone className="h-5 w-5" strokeWidth={1.75} /></a>}
                </li>
              );
            })}
            <li className="bg-[rgb(235_242_238)] px-4 py-2.5 text-[13px] font-semibold">{list.data.total} patient{list.data.total === 1 ? '' : 's'} · Billed {rs(list.data.totals.billedPaise)} · Paid {rs(list.data.totals.paidPaise)} · Due {rs(list.data.totals.outstandingPaise)}</li>
          </ul>
          <div className="hidden max-h-[calc(100vh-20rem)] min-h-[320px] overflow-auto md:block">
            <table className={cn('w-full border-separate border-spacing-0 text-[13px]', weekOn ? 'min-w-[1500px]' : 'min-w-[1280px]')}>
              <thead><tr>
                {th('S.No', 'serial', 'w-14')}{th('Patient ID', undefined, 'w-[104px]')}{th('Name', 'name', 'min-w-[170px]')}{th('Address & contact', undefined, 'min-w-[210px]')}{th('Referred by')}{th('Occupation')}{th('Disorder / complaint')}{th('Registered', 'registered')}
                {th('Billed', 'billed', 'text-right')}{th('Paid', undefined, 'text-right')}{th('Balance', 'outstanding', 'text-right')}{th('Last visit', 'latestVisit')}{th('Follow-up', 'followUp')}{th('Status')}
                {weekOn && days.map((d, i) => <th key={d} title={fdate(d)} className="sticky top-0 z-[2] w-9 border-b border-line-2 bg-[rgb(235_242_238)] px-1 py-2 text-center text-[12px] font-semibold text-fg-2">{DAY[i]}<div className="text-[11px] font-normal text-muted">{d.slice(8)}</div></th>)}
              </tr></thead>
              <tbody>
                {list.data.rows.map((p) => (
                  <tr key={p.patientId} onClick={() => nav(`/w/${ws.id}/patients/${p.patientId}`)} className={cn('group cursor-pointer transition-colors even:bg-surface-2/60 hover:bg-sage/40', p.patientId === patientId && '!bg-sage/60')}>
                    <td className={cn(td, 'num text-muted')}>{p.serialNo}</td>
                    <td className={cn(td, 'whitespace-nowrap font-mono text-[12px] text-fg-2')}>{p.patientId}</td>
                    <td className={cn(td, 'font-medium')}>
                      <div className="flex items-center gap-2.5"><Avatar text={initials(p.name)} size={30} tone={p.status === 'Active' ? 'blue' : 'neutral'} />
                        <div className="min-w-0"><Link to={`/w/${ws.id}/patients/${p.patientId}`} onClick={(e) => e.stopPropagation()} className="block truncate text-fg group-hover:text-blue-bright hover:underline">{p.name}</Link>{(p.age || p.sex) && <div className="text-[12px] font-normal text-muted">{[p.age, p.sex].filter(Boolean).join(' · ')}</div>}</div></div>
                    </td>
                    <td className={cn(td, 'max-w-[220px]')}><div className="truncate">{p.address || '—'}</div><div className="num text-[12px] text-muted">{p.phone || '—'}</div></td>
                    <td className={cn(td, 'max-w-[140px] truncate')}>{p.referredBy || '—'}</td>
                    <td className={cn(td, 'max-w-[130px] truncate')}>{p.occupation || '—'}</td>
                    <td className={cn(td, 'max-w-[220px]')}><div className="line-clamp-2">{p.mainComplaint || '—'}</div></td>
                    <td className={cn(td, 'whitespace-nowrap')}>{fdate(p.registeredOn)}</td>
                    <td className={cn(td, 'num whitespace-nowrap text-right')}>{rs(p.billedPaise)}</td>
                    <td className={cn(td, 'num whitespace-nowrap text-right')}>{rs(p.paidPaise)}</td>
                    <td className={cn(td, 'num whitespace-nowrap text-right font-medium', p.outstandingPaise > 0 ? 'text-bad' : 'text-muted')}>{rs(p.outstandingPaise)}</td>
                    <td className={cn(td, 'whitespace-nowrap')}>{fdate(p.latestVisit)}</td>
                    <td className={cn(td, 'whitespace-nowrap', p.followUpOn && p.followUpOn <= today && p.status === 'Active' && 'font-medium text-warn')}>{fdate(p.followUpOn)}</td>
                    <td className={td}><Badge tone={p.status === 'Active' ? 'green' : 'neutral'}>{p.status}</Badge></td>
                    {weekOn && days.map((d) => { const s = p.attendance?.[d]; return <td key={d} className={cn(td, 'text-center text-[15px] font-semibold', s && MARK[s].cls)} title={s ? MARK[s].label : undefined}>{s ? MARK[s].glyph : ''}</td>; })}
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="font-semibold [&>td]:sticky [&>td]:bottom-0 [&>td]:z-[2] [&>td]:border-t [&>td]:border-line-2 [&>td]:bg-[rgb(235_242_238)]">
                <td className="px-3 py-2.5" colSpan={8}>Totals for {list.data.total} patient{list.data.total === 1 ? '' : 's'} in this view</td>
                <td className="num px-3 py-2.5 text-right">{rs(list.data.totals.billedPaise)}</td><td className="num px-3 py-2.5 text-right">{rs(list.data.totals.paidPaise)}</td><td className="num px-3 py-2.5 text-right">{rs(list.data.totals.outstandingPaise)}</td><td colSpan={weekOn ? 10 : 3} />
              </tr></tfoot>
            </table>
          </div>
          </>
        )}
      </Card>
      {list.data && pages > 1 && (
        <div className="mt-3 flex items-center justify-between text-[13px] text-fg-2 print:hidden">
          <span>Page {list.data.page} of {pages}</span>
          <div className="flex gap-2 max-sm:flex-1 max-sm:[&>*]:flex-1"><Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button><Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button></div>
        </div>
      )}

      <Sheet open={dateSheet} onClose={() => setDateSheet(false)} title="Registered between" footer={<div className="flex gap-2"><Button className="flex-1" variant="ghost" onClick={() => { pickRange({ from: '', to: '' }); }} disabled={!dated}>Clear dates</Button><Button className="flex-1" variant="primary" onClick={() => setDateSheet(false)}>Show patients</Button></div>}>
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <Button variant={monthValue === thisMonth(0).from.slice(0, 7) ? 'subtle' : 'secondary'} onClick={() => pickRange(thisMonth(0))}>This month</Button>
            <Button variant={monthValue === thisMonth(1).from.slice(0, 7) ? 'subtle' : 'secondary'} onClick={() => pickRange(thisMonth(1))}>Last month</Button>
            <Button variant="secondary" onClick={() => pickRange({ from: addDays(today, -29), to: today })}>30 days</Button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From date"><Input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); reset(); }} /></Field>
            <Field label="To date"><Input type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); reset(); }} /></Field>
          </div>
        </div>
      </Sheet>
      <PatientForm open={creating} onClose={() => setCreating(false)} onSaved={(p) => { setCreating(false); nav(`/w/${ws.id}/patients/${p.patientId}`); }} />
      <Drawer open={!!patientId} onClose={() => nav(`/w/${ws.id}/patients`)} title="Patient record" width={720}>{patientId && <Profile id={patientId} />}</Drawer>
    </Page>
    {printData && <RegisterPrint rows={printData.rows} totals={printData.totals} days={weekOn ? days : null} summary={filterSummary} />}
  </>);
}

// ---------------------------------------------------------------- add / edit
const blank = { name: '', phone: '', age: '', sex: '' as Patient['sex'], address: '', referredBy: '', occupation: '', mainComplaint: '', registeredOn: '', status: 'Active' as Patient['status'], followUpOn: '', notes: '' };
export function PatientForm({ open, onClose, onSaved, patient }: { open: boolean; onClose: () => void; onSaved: (p: PatientRow) => void; patient?: PatientRow }) {
  const { ws } = useWs();
  const qc = useQueryClient(); const toast = useToast();
  const init = useMemo(() => (patient ? { ...blank, ...patient, registeredOn: patient.registeredOn || '', followUpOn: patient.followUpOn || '' } : blank), [patient, open]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = useState(init);
  const [dups, setDups] = useState<Array<{ patientId: string; name: string; phone: string }>>([]);
  const [err, setErr] = useState<{ field?: string; text: string } | null>(null);
  const [seen, setSeen] = useState(open);
  // invoices and prescriptions go to every patient's WhatsApp unless unticked here. Shown only where sending is set up.
  const waOn = useQuery({ queryKey: ['wa-settings', ws.id], queryFn: () => api<{ enabled: boolean }>(wsPath(ws.id, '/documents/settings')), enabled: open, retry: false });
  const waNow = useQuery({ queryKey: ['wa-consent', ws.id, patient?.patientId], queryFn: () => api<{ agreed: boolean }>(wsPath(ws.id, `/documents/consent/${patient!.patientId}`)), enabled: open && !!patient && !!waOn.data, retry: false });
  const [waTick, setWaTick] = useState<boolean | null>(null);   // null: not touched
  if (open !== seen) { setSeen(open); if (open) { setF(init); setDups([]); setErr(null); setWaTick(null); } }
  const set = <K extends keyof typeof blank>(k: K, v: (typeof blank)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: (confirmDuplicate: boolean) => {
      const body = { name: f.name, phone: f.phone, age: f.age, sex: f.sex, address: f.address, referredBy: f.referredBy, occupation: f.occupation, mainComplaint: f.mainComplaint, registeredOn: f.registeredOn || null, status: f.status, followUpOn: f.followUpOn || null, notes: f.notes, ...(confirmDuplicate ? { confirmDuplicate: true } : {}) };
      const saved = patient ? api<PatientRow>(wsPath(ws.id, `/patients/${patient.patientId}`), { method: 'PATCH', body }) : api<PatientRow>(wsPath(ws.id, '/patients'), { method: 'POST', body });
      return saved.then(async (p) => {
        if (waTick !== null) {
          try { await api(wsPath(ws.id, `/documents/consent/${p.patientId}`), { method: 'PUT', body: { agreed: waTick } }); void qc.invalidateQueries({ queryKey: ['wa-consent', ws.id] }); }
          catch (e) { toast('bad', `Saved, but the WhatsApp choice was not: ${errText(e)}`); }
        }
        return p;
      });
    },
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['register', ws.id] }); qc.invalidateQueries({ queryKey: ['patient', ws.id] }); toast('ok', patient ? 'Patient details saved' : `Patient registered as ${p.patientId}`); onSaved(p); },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'possible_duplicate') { setDups(((e.data?.matches as typeof dups) || [])); setErr(null); return; }
      setErr({ field: e instanceof ApiError && e.code === 'invalid_phone' ? 'phone' : undefined, text: errText(e) });
    },
  });
  return (
    <Modal open={open} onClose={onClose} label={patient ? 'Edit patient' : 'Add patient'} className="w-[min(680px,96vw)]">
      <form onSubmit={(e) => { e.preventDefault(); setErr(null); setDups([]); if (!f.name.trim()) { setErr({ field: 'name', text: 'Enter the patient’s name' }); return; } save.mutate(false); }} className="p-5 sm:max-h-[80vh] sm:overflow-y-auto">
        <h2 className="mb-4 text-lg font-semibold">{patient ? `Edit ${patient.name}` : 'Add patient'}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Patient name" required error={err?.field === 'name' ? err.text : undefined} className="sm:col-span-2"><Input value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus maxLength={120} autoComplete="off" autoCapitalize="words" enterKeyHint="next" /></Field>
          <Field label="Mobile number" error={err?.field === 'phone' ? err.text : undefined} hint="Indian mobile, or + and the country code for a number abroad"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} inputMode="tel" autoComplete="tel" maxLength={30} /></Field>
          <div className="grid grid-cols-2 gap-3"><Field label="Age"><Input value={f.age} onChange={(e) => set('age', e.target.value)} maxLength={20} inputMode="numeric" /></Field>
            <Field label="Sex"><Select value={f.sex} onChange={(e) => set('sex', e.target.value as Patient['sex'])}><option value="">—</option>{SEXES.map((s) => <option key={s}>{s}</option>)}</Select></Field></div>
          {waOn.data && (
            <label className="flex items-start gap-2.5 py-1 text-[13px] sm:col-span-2">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[#0E7A6D]" checked={waTick ?? waNow.data?.agreed ?? true} onChange={(e) => setWaTick(e.target.checked)} />
              <span>Send invoices and prescriptions to this WhatsApp number</span>
            </label>
          )}
          <Field label="Address" className="sm:col-span-2"><Input value={f.address} onChange={(e) => set('address', e.target.value)} maxLength={400} /></Field>
          <Field label="Referred by (doctor)"><Input value={f.referredBy} onChange={(e) => set('referredBy', e.target.value)} maxLength={120} /></Field>
          <Field label="Occupation"><Input value={f.occupation} onChange={(e) => set('occupation', e.target.value)} maxLength={120} /></Field>
          <Field label="Disorder / main complaint" className="sm:col-span-2" hint="As recorded by the clinician"><Textarea value={f.mainComplaint} onChange={(e) => set('mainComplaint', e.target.value)} rows={2} maxLength={500} /></Field>
          <Field label="Registration date"><Input type="date" value={f.registeredOn} onChange={(e) => set('registeredOn', e.target.value)} /></Field>
          <Field label="Next follow-up"><Input type="date" value={f.followUpOn} onChange={(e) => set('followUpOn', e.target.value)} /></Field>
          <Field label="Status"><Select value={f.status} onChange={(e) => set('status', e.target.value as Patient['status'])}>{PATIENT_STATUSES.map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Notes" className="sm:col-span-2"><Textarea value={f.notes} onChange={(e) => set('notes', e.target.value)} rows={2} maxLength={2000} /></Field>
        </div>
        {dups.length > 0 && (
          <div className="mt-4 rounded-xl border border-warn/40 bg-warn/10 p-3 text-[13px]" role="alert">
            <div className="font-medium text-warn">This may be a patient who is already registered:</div>
            <ul className="mt-1.5 space-y-0.5">{dups.map((d) => <li key={d.patientId}><Link className="underline" to={`/w/${ws.id}/patients/${d.patientId}`} onClick={onClose}>{d.name}</Link> · {d.patientId}{d.phone ? ` · ${d.phone}` : ''}</li>)}</ul>
            <Button type="button" size="sm" className="mt-2" loading={save.isPending} onClick={() => save.mutate(true)}>{patient ? 'Save anyway' : 'Register as a new patient anyway'}</Button>
          </div>
        )}
        {err && !err.field && <p className="mt-3 text-[13px] text-bad" role="alert">{err.text}</p>}
        <div className="sheet-actions mt-5 flex justify-end gap-2"><Button type="button" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={save.isPending}>{patient ? 'Save changes' : 'Register patient'}</Button></div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- the patient's record
function Profile({ id }: { id: string }) {
  const { ws, has, isAdmin } = useWs(); const nav = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const preview = useQuery({ queryKey: ['patient-delete', ws.id, id], queryFn: () => api<{ name: string; prescriptions: number; photos: number; invoices: number; payments: number; visits: number }>(wsPath(ws.id, `/patients/${id}/delete-preview`)), enabled: deleting && isAdmin, staleTime: 0 });
  const book = has('daily_payments');   // the money book: every payment this patient made, entered there or taken on an invoice
  const paidList = useDailyPayments({ patient: book ? id : '' });
  const qc = useQueryClient(); const toast = useToast(); const today = useToday();
  const [tab, setTab] = useState<'overview' | 'rx' | 'billing' | 'visits'>('overview'); const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ['patient', ws.id, id], queryFn: () => api<PatientProfile>(wsPath(ws.id, `/patients/${id}`)) });
  const mark = useMutation({
    mutationFn: (status: VisitStatus) => api(wsPath(ws.id, '/visits'), { method: 'PUT', body: { patientId: id, date: today, status } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['patient', ws.id, id] }); qc.invalidateQueries({ queryKey: ['register', ws.id] }); toast('ok', 'Attendance saved'); },
    onError: (e) => toast('bad', errText(e)),
  });
  if (q.isLoading) return <div className="p-5"><SkeletonRows rows={6} /></div>;
  if (q.error || !q.data) return <ErrorState error={q.error || new Error('Not found')} retry={() => q.refetch()} />;
  const { patient: p, prescriptions, invoices, payments, visits } = q.data;
  return (
    <div className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h3 className="font-display text-xl font-semibold">{p.name}</h3><div className="mt-0.5 text-[13px] text-muted">{p.patientId} · Serial {p.serialNo} · {p.phone || 'no phone'}</div></div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto"><Button size="sm" className="max-sm:order-3 max-sm:col-span-2" onClick={() => setEditing(true)}>Edit details</Button><Link to={`/w/${ws.id}/prescriptions/new?patient=${p.patientId}`} className="contents"><Button size="sm" variant="primary">New prescription</Button></Link><Link to={`/w/${ws.id}/invoices/new?patient=${p.patientId}`} className="contents"><Button size="sm" variant="primary">New invoice</Button></Link></div>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2.5">
        {([['Billed', p.billedPaise, ''], ['Paid', p.paidPaise, ''], ['Balance due', p.outstandingPaise, p.outstandingPaise > 0 ? 'text-bad' : '']] as const).map(([k, v, c]) => <Card key={k} className="min-w-0 px-2.5 py-3 sm:px-3.5"><div className="text-[13px] text-muted">{k}</div><div className={cn('num mt-1 break-words text-[15px] font-semibold sm:text-lg', c)}>{rs(v)}</div></Card>)}
      </div>
      <div className="mt-5"><Segmented fill value={tab} onChange={setTab} options={[{ value: 'overview', label: 'Details' }, { value: 'rx', label: <><span className="sm:hidden">Rx</span><span className="max-sm:hidden">Prescriptions</span></>, count: prescriptions.length }, { value: 'billing', label: <><span className="sm:hidden">Invoices</span><span className="max-sm:hidden">Invoices &amp; payments</span></>, count: invoices.length }, { value: 'visits', label: 'Attendance', count: visits.length }]} /></div>
      <div className="mt-4">
        {tab === 'overview' && <Facts groups={[   // phone: grouped, treatment first; `order` keeps the two-column order on wider screens
          { title: 'Treatment', items: [{ k: 'Disorder / complaint', v: p.mainComplaint, order: 7 }, { k: 'Notes', v: p.notes, order: 10 }, { k: 'Status', v: p.status, order: 2 }] },
          { title: 'Visits', items: [{ k: 'Next follow-up', v: fdate(p.followUpOn), order: 9 }, { k: 'Latest visit', v: fdate(p.latestVisit), order: 8 }, { k: 'Registered', v: fdate(p.registeredOn), order: 6 }] },
          { title: 'Personal', items: [{ k: 'Age / sex', v: [p.age, p.sex].filter(Boolean).join(' · '), order: 1 }, { k: 'Address', v: p.address, order: 3 }, { k: 'Occupation', v: p.occupation, order: 5 }, { k: 'Referred by', v: p.referredBy, order: 4 }] },
        ]} />}
        {tab === 'rx' && (prescriptions.length ? <ul className="divide-y divide-line/70 rounded-xl border border-line">{prescriptions.map((r) => <li key={r.rxId}><Link to={`/w/${ws.id}/prescriptions/${r.rxId}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-surface-2"><span><span className="font-medium">{r.rxId}</span> · {fdate(r.rxDate)}<span className="block text-[13px] text-muted">{r.diagnosis || 'No diagnosis recorded'}</span></span><span className="text-[12px] text-muted">{r.images.length ? `${r.images.length} photo${r.images.length > 1 ? 's' : ''} · ` : ''}v{r.version}</span></Link></li>)}</ul> : <p className="text-sm text-fg-2">No prescriptions yet.</p>)}
        {tab === 'billing' && (
          <div className="space-y-4">
            {invoices.length ? <ul className="divide-y divide-line/70 rounded-xl border border-line">{invoices.map((i) => <li key={i.invoiceNo}><Link to={`/w/${ws.id}/invoices/${i.invoiceNo}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-surface-2"><span><span className="font-medium">{i.invoiceNo}</span> · {fdate(i.date)}<span className="block text-[13px] text-muted">{i.lines.map((l) => l.description).join(', ')}</span></span><span className="flex items-center gap-2"><span className="num text-[13px]">{rs(i.totalPaise)}</span><PaymentBadge status={i.paymentStatus} /></span></Link></li>)}</ul> : <p className="text-sm text-fg-2">No invoices yet.</p>}
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3"><span className="label">Payment history</span>{book && <Link to={`/w/${ws.id}/daily-payments?view=patient&patient=${encodeURIComponent(id)}`} className="card-link">All payments</Link>}</div>
              {book ? (paidList.isLoading ? <SkeletonRows rows={2} /> : paidList.data?.rows.length ? (
                <table className="w-full text-[13px]"><tbody>{[...paidList.data.rows].reverse().map((x) => <tr key={x.entryId} className={cn('border-b border-line/60', x.cancelled && 'text-muted line-through')}><td className="py-1.5">{fdate(x.date)}</td><td>{x.method}{x.doctor ? ` · ${x.doctor}` : ''}</td><td className="text-fg-2">{x.invoiceNo || 'No invoice'}</td><td className="num text-right">{rs(x.amountPaise)}</td></tr>)}</tbody></table>
              ) : <p className="text-sm text-fg-2">No payments recorded.</p>)
                : payments.length ? <table className="w-full text-[13px]"><tbody>{payments.map((x) => <tr key={x.paymentId} className={cn('border-b border-line/60', x.voided && 'text-muted line-through')}><td className="py-1.5">{fdate(x.paidOn)}</td><td>{x.method}{x.reference ? ` · ${x.reference}` : ''}</td><td className="text-fg-2">{x.invoiceNo}</td><td className="num text-right">{rs(x.amountPaise)}</td></tr>)}</tbody></table> : <p className="text-sm text-fg-2">No payments recorded.</p>}
            </div>
          </div>
        )}
        {tab === 'visits' && (
          <div>
            <div className="mb-3 grid grid-cols-3 gap-2 text-[13px] sm:flex sm:flex-wrap sm:items-center"><span className="col-span-3 text-fg-2">Today ({fdate(today)}):</span>{(['Attended', 'Missed', 'Cancelled'] as const).map((s) => <Button key={s} size="sm" disabled={mark.isPending} onClick={() => mark.mutate(s)}>{s}</Button>)}</div>
            {visits.length ? <ul className="divide-y divide-line/70 rounded-xl border border-line">{visits.map((v) => <li key={v.date} className="flex items-center justify-between px-3.5 py-2 text-[13px]"><span>{fdate(v.date)}{v.notes ? <span className="text-muted"> · {v.notes}</span> : null}</span><span className={MARK[v.status].cls}>{MARK[v.status].glyph} {v.status}</span></li>)}</ul> : <p className="text-sm text-fg-2">No visits recorded.</p>}
            <p className="mt-2 text-[12px] text-muted">The Attendance page shows the whole week, Monday to Sunday.</p>
          </div>
        )}
      </div>
      <PatientForm open={editing} patient={p} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />
      {isAdmin && <div className="mt-8 border-t border-line pt-4"><Button size="sm" variant="danger" onClick={() => setDeleting(true)}>Delete patient</Button><p className="mt-1.5 text-[12px] text-muted">Removes the patient and everything recorded for them, for good.</p></div>}
      {deleting && <ConfirmDelete title={`Delete ${p.name}?`} typeLabel={`Type the patient's name (${p.name}) to confirm`} matches={(t) => t.trim().toLowerCase() === p.name.trim().toLowerCase()} confirmLabel="Delete patient"
        body={preview.data ? <>Also removed: {[['prescriptions', preview.data.prescriptions], ['photos', preview.data.photos], ['invoices', preview.data.invoices], ['payments', preview.data.payments], ['visits', preview.data.visits]].filter(([, n]) => n).map(([k, n]) => `${n} ${n === 1 ? String(k).replace(/s$/, '') : k}`).join(', ') || 'nothing else (no records yet)'}.</> : preview.error ? 'Could not count their records.' : 'Counting their records…'}
        onClose={() => setDeleting(false)}
        onConfirm={async () => { await api(wsPath(ws.id, `/patients/${id}`), { method: 'DELETE', body: { confirm: p.name } }); for (const k of ['register', 'patient', 'daily-payments', 'invoices', 'invoice', 'clinic-summary', 'prescriptions']) void qc.invalidateQueries({ queryKey: [k, ws.id] }); toast('ok', `${p.name} deleted`); nav(`/w/${ws.id}/patients`); }} />}
    </div>
  );
}
