// Staff attendance: the clinic's own people (doctors, front desk, anyone added by name), Monday to Sunday. Not the patients' sheet (that is Attendance.tsx).
// A day is only Present, Absent, Half day or Leave (plus a note). Every mark is saved to the clinic's Grist (Staff_Attendance) and logged in the audit log.
// Two views: the week (mark and check) and the month register (every day of the month, like the paper register), each downloadable as CSV and printable.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, KeyRound, Lock, Printer, UserCheck, UserPlus } from 'lucide-react';
import { STAFF_GLYPH, STAFF_STATUSES, type StaffMark, type StaffMonth, type StaffStatus, type StaffWeek } from '@core/clinical';
import { api, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { Page } from '../components/layout/Shell';
import { Button, Card, Input, Segmented, Textarea } from '../components/ui/primitives';
import { EmptyState, ErrorState, Modal, SkeletonRows, useToast } from '../components/ui/feedback';
import { Field, csvCell, errText, fdate, useToday } from './common';

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
const addMonths = (m: string, n: number) => { const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
export const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHORT = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const dow = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;   // 0 = Monday … 6 = Sunday
const LOOK: Record<StaffStatus, { glyph: string; cls: string }> = {
  Present: { glyph: STAFF_GLYPH.Present, cls: 'bg-ok/[0.12] text-ok' },
  Absent: { glyph: STAFF_GLYPH.Absent, cls: 'bg-bad/[0.09] text-bad' },
  'Half day': { glyph: STAFF_GLYPH['Half day'], cls: 'bg-warn/[0.14] text-warn' },
  Leave: { glyph: STAFF_GLYPH.Leave, cls: 'bg-sage text-blue-bright' },
};
// the solid tint of a table heading (sage over white), so a sticky heading or name column hides what scrolls under it
const HEAD = 'bg-[rgb(235_242_238)]';
const SUN_HEAD = 'bg-[rgb(222_232_226)]';
type Row = StaffWeek['rows'][number];
type Target = { row: Row; date: string };

// Days worked: a half day counts as half.
const credit = (c: StaffMark | null | undefined) => (c?.status === 'Present' ? 1 : c?.status === 'Half day' ? 0.5 : 0);
export const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export const daysWorked = (r: { present: number; halfDay: number }) => r.present + r.halfDay / 2;
const inOn = (rows: Array<{ cells: Record<string, StaffMark | null> }>, d: string) => rows.filter((r) => credit(r.cells[d]) > 0).length;

export function useStaffMonth(month: string, enabled = true) {
  const { ws } = useWs();
  return useQuery({ queryKey: ['staff-att', ws.id, 'month', month], queryFn: () => api<StaffMonth>(wsPath(ws.id, `/staff-attendance/month?month=${month}`)), enabled: enabled && /^\d{4}-\d{2}$/.test(month), placeholderData: keepPreviousData });
}

function saveCsv(lines: unknown[][], file: string) {
  const blob = new Blob([`\uFEFF${lines.map((r) => r.map(csvCell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });   // the BOM makes Excel read names as UTF-8
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file; a.click(); URL.revokeObjectURL(a.href);
}
const KEY_ROW = ['Key', 'P = Present', 'A = Absent', 'H = Half day (half a day worked)', 'L = Leave', 'Blank = not marked'];
function downloadMonthCsv(m: StaffMonth) {
  const head = ['Staff', ...m.days.map((d) => `${SHORT[dow(d)]} ${d.slice(8)}`), 'Present', 'Half day', 'Absent', 'Leave', 'Days worked'];
  const body = m.rows.map((r) => [r.name, ...m.days.map((d) => { const c = r.cells[d]; return c ? STAFF_GLYPH[c.status] : ''; }), r.present, r.halfDay, r.absent, r.leave, fmtDays(daysWorked(r))]);
  const notes = m.rows.flatMap((r) => m.days.filter((d) => r.cells[d]?.notes).map((d) => [fdate(d), r.name, r.cells[d]!.status, r.cells[d]!.notes]));
  saveCsv([['Staff attendance', monthLabel(m.month)], [], head, ...body, [], KEY_ROW, ...(notes.length ? [[], ['Notes'], ['Date', 'Staff', 'Status', 'Note'], ...notes] : [])], `staff-attendance-${m.month}.csv`);
}
function downloadWeekCsv(w: StaffWeek) {
  const head = ['Staff', ...w.days.map((d, i) => `${NAMES[i]} ${fdate(d)}`), 'Days worked'];
  const body = w.rows.map((r) => [r.name, ...w.days.map((d) => { const c = r.cells[d]; return c ? `${c.status}${c.notes ? ` (${c.notes})` : ''}` : ''; }), fmtDays(w.days.reduce((n, d) => n + credit(r.cells[d]), 0))]);
  saveCsv([['Staff attendance', `Week ${fdate(w.days[0])} to ${fdate(w.days[6])}`], [], head, ...body, [], ['Blank = not marked. A half day counts as half a day worked.']], `staff-attendance-week-${w.weekStart}.csv`);
}

// One day of one person: the coloured letter, a dash for a past day nobody marked, nothing for a day still to come. A dot in the corner means there is a note.
function DayCell({ c, date, today, name, onOpen, className }: { c: StaffMark | null | undefined; date: string; today: string; name: string; onOpen?: () => void; className?: string }) {
  const future = date > today;
  const label = `${name}, ${fdate(date)}: ${c ? `${c.status}${c.notes ? `, note: ${c.notes}` : ''}, locked` : future ? 'not yet' : 'not marked'}`;
  return (
    <button type="button" disabled={future || !onOpen} onClick={onOpen} aria-label={label} title={c?.notes || undefined}
      className={cn('relative inline-flex w-full items-center justify-center rounded-md font-semibold leading-none transition-colors disabled:cursor-default',
        c ? LOOK[c.status].cls : future ? '' : 'text-muted/50 enabled:hover:bg-sage/50 enabled:hover:text-blue-bright', className)}>
      {c ? LOOK[c.status].glyph : future ? '' : '–'}
      {c?.notes && <span aria-hidden className="absolute right-[3px] top-[3px] h-[5px] w-[5px] rounded-full bg-current opacity-70" />}
    </button>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12px] text-fg-2" aria-label="Key">
      {STAFF_STATUSES.map((s) => <span key={s} className="inline-flex items-center gap-1.5"><span className={cn('inline-flex h-5 w-5 items-center justify-center rounded-md text-[11px] font-semibold', LOOK[s].cls)}>{LOOK[s].glyph}</span>{s}</span>)}
      <span className="inline-flex items-center gap-1.5"><span className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-line text-[12px] text-muted">–</span>Not marked</span>
      <span className="inline-flex items-center gap-1.5"><span className="relative inline-flex h-5 w-5 items-center justify-center rounded-md bg-bg-2/70"><span className="absolute right-[3px] top-[3px] h-[5px] w-[5px] rounded-full bg-fg-2" /></span>Has a note</span>
      <span className="inline-flex items-center gap-1.5 text-muted"><Lock className="h-3.5 w-3.5" />A marked day is locked</span>
    </div>
  );
}

// The week as a grid: on a phone it sits under the day picker as an at-a-glance view (names pinned while it scrolls); on a computer it is where marks are made.
function WeekGrid({ w, today, canRemove, onOpen, onRemove }: { w: StaffWeek; today: string; canRemove: boolean; onOpen: (t: Target) => void; onRemove: (r: Row) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[13px] md:min-w-[760px]">
        <thead><tr>
          <th className={cn('sticky left-0 z-[2] w-[118px] min-w-[118px] border-b border-r border-line/70 px-3 py-2 text-left font-semibold text-fg-2 md:w-[260px]', HEAD)}>Staff</th>
          {w.days.map((d, i) => (
            <th key={d} className={cn('min-w-[38px] border-b border-l border-line/50 px-0.5 py-2 text-center text-[12px] font-semibold', d === today ? 'bg-sage text-blue-bright' : cn(HEAD, 'text-fg-2'))}>
              {NAMES[i]}<div className={cn('num font-normal', d === today ? 'text-blue-bright' : 'text-muted')}>{d.slice(8)}/{d.slice(5, 7)}</div>
            </th>
          ))}
          <th className={cn('w-[88px] min-w-[64px] border-b border-l border-line/70 px-3 py-2 text-right text-[12px] font-semibold text-fg-2', HEAD)} title="Present + half of each half day">Days<span className="max-md:hidden"> worked</span></th>
        </tr></thead>
        <tbody>
          {w.rows.map((r) => (
            <tr key={r.key}>
              <td className={cn('sticky left-0 z-[1] border-b border-r border-line/60 px-3 py-1.5', r.isMe ? 'bg-[rgb(244_248_246)]' : 'bg-surface')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate"><span className="font-medium">{r.name}</span>{r.isMe && <span className="ml-1.5 text-[12px] text-muted">(you)</span>}</span>
                  {r.removable && canRemove && <button type="button" onClick={() => onRemove(r)} className="shrink-0 text-[12px] text-muted underline hover:text-bad max-md:hidden" aria-label={`Remove ${r.name} from the list`}>Remove</button>}
                </div>
                {r.former && <div className="text-[12px] text-muted">No longer on the team list</div>}
              </td>
              {w.days.map((d) => (
                <td key={d} className={cn('border-b border-l border-line/50 p-1 text-center', d === today && 'bg-sage/25')}>
                  <DayCell c={r.cells[d]} date={d} today={w.today} name={r.name} onOpen={() => onOpen({ row: r, date: d })} className="h-8 text-[14px] md:h-10 md:text-[15px]" />
                </td>
              ))}
              <td className="num border-b border-l border-line/60 px-3 text-right font-semibold">{fmtDays(w.days.reduce((n, d) => n + credit(r.cells[d]), 0))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr className={cn('text-[12px] font-semibold text-fg-2')}>
          <td className={cn('sticky left-0 z-[1] border-r border-line/60 px-3 py-2', HEAD)}>In<span className="max-md:hidden"> (present + half day)</span></td>
          {w.days.map((d) => <td key={d} className={cn('num border-l border-line/50 px-1 py-2 text-center', d === today ? 'bg-sage' : HEAD)}>{d > w.today ? '' : inOn(w.rows, d)}</td>)}
          <td className={HEAD} />
        </tr></tfoot>
      </table>
    </div>
  );
}

// The month register: one row per person, one column per day (Sundays shaded, today highlighted), and the totals at the end of the row.
function MonthRegister({ m, onOpen }: { m: StaffMonth; onOpen?: (t: Target) => void }) {
  const sun = (d: string) => dow(d) === 6;
  // Opened on the current month, the register scrolls so today is in view (on a phone the month is wider than the screen).
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current; const th = el?.querySelector<HTMLElement>('th[data-today]'); if (!el || !th) return;
    const names = el.querySelector<HTMLElement>('th')?.offsetWidth || 0;
    if (th.offsetLeft + th.offsetWidth > el.clientWidth) el.scrollLeft = th.offsetLeft - names - (el.clientWidth - names) * 0.6;
  }, [m.month]);
  const totals: Array<[string, string, (r: StaffMonth['rows'][number]) => string]> = [['P', 'Present', (r) => String(r.present)], ['H', 'Half day', (r) => String(r.halfDay)], ['A', 'Absent', (r) => String(r.absent)], ['L', 'Leave', (r) => String(r.leave)]];
  return (
    <div ref={box} className="overflow-x-auto">
      <table className="w-full border-collapse text-[12px]">
        <thead><tr>
          <th className={cn('sticky left-0 z-[2] w-[140px] min-w-[104px] border-b border-r border-line/70 px-3 py-2 text-left text-[13px] font-semibold text-fg-2', HEAD)}>Staff</th>
          {m.days.map((d) => (
            <th key={d} data-today={d === m.today || undefined} className={cn('min-w-[25px] border-b border-line/70 px-0 py-1.5 text-center font-semibold', d === m.today ? 'bg-sage text-blue-bright' : sun(d) ? cn(SUN_HEAD, 'text-fg-2') : cn(HEAD, 'text-fg-2'))}>
              <div className={cn('text-[10.5px] font-medium', d === m.today ? 'text-blue-bright' : 'text-muted')}>{SHORT[dow(d)]}</div><div className="num">{Number(d.slice(8))}</div>
            </th>
          ))}
          {totals.map(([k, full], i) => <th key={k} title={full} className={cn('min-w-[34px] border-b border-line/70 px-1 py-2 text-right font-semibold text-fg-2', HEAD, i === 0 && 'border-l')}>{k}<span className="sr-only"> ({full})</span></th>)}
          <th title="Days worked: present + half of each half day" className={cn('min-w-[48px] border-b border-line/70 px-2 py-2 text-right font-semibold text-fg', HEAD)}>Days</th>
        </tr></thead>
        <tbody>
          {m.rows.map((r) => {
            const row: Row = { key: r.key, name: r.name, isMe: false, former: false, removable: false, cells: r.cells };
            return (
              <tr key={r.key}>
                <td className="sticky left-0 z-[1] max-w-[120px] truncate border-b border-r border-line/60 bg-surface px-3 py-1 text-[13px] font-medium md:max-w-[160px]">{r.name}</td>
                {m.days.map((d) => (
                  <td key={d} className={cn('border-b border-line/60 p-[2px] text-center', d === m.today ? 'bg-sage/25' : sun(d) && 'bg-bg-2/45')}>
                    <DayCell c={r.cells[d]} date={d} today={m.today} name={r.name} onOpen={onOpen && (() => onOpen({ row, date: d }))} className="h-7 text-[12px]" />
                  </td>
                ))}
                {totals.map(([k, , v], i) => <td key={k} className={cn('num border-b border-line/60 px-1 text-right text-fg-2', i === 0 && 'border-l')}>{v(r)}</td>)}
                <td className="num border-b border-line/60 px-2 text-right text-[13px] font-semibold">{fmtDays(daysWorked(r))}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr className="text-[12px] font-semibold text-fg-2">
          <td className={cn('sticky left-0 z-[1] border-r border-line/60 px-3 py-2', HEAD)}>In</td>
          {m.days.map((d) => <td key={d} className={cn('num px-0 py-2 text-center', d === m.today ? 'bg-sage' : sun(d) ? SUN_HEAD : HEAD)}>{d > m.today ? '' : inOn(m.rows, d)}</td>)}
          <td colSpan={5} className={HEAD} />
        </tr></tfoot>
      </table>
    </div>
  );
}

export default function StaffAttendance() {
  const { ws } = useWs(); const go = useNavigate(); const [sp] = useSearchParams();
  const qc = useQueryClient(); const today = useToday();
  const askedMonth = sp.get('month') || ''; const startMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(askedMonth) && askedMonth <= today.slice(0, 7) ? askedMonth : today.slice(0, 7);
  const [week, setWeek] = useState(() => mondayOf(today)); const [tab, setTab] = useState<'week' | 'month'>(() => (sp.get('tab') === 'month' ? 'month' : 'week')); const [month, setMonth] = useState(startMonth);
  const [day, setDay] = useState(''); const [target, setTarget] = useState<Target | null>(null); const [adding, setAdding] = useState(false); const [removing, setRemoving] = useState<Row | null>(null); const [settingPw, setSettingPw] = useState(false);
  const data = useQuery({ queryKey: ['staff-att', ws.id, 'week', week], queryFn: () => api<StaffWeek>(wsPath(ws.id, `/staff-attendance?week=${week}`)), placeholderData: keepPreviousData });
  const sum = useStaffMonth(month, tab === 'month');
  const refresh = () => qc.invalidateQueries({ queryKey: ['staff-att', ws.id] });
  const w = data.data; const rows = w?.rows || [];
  const sel = w && (w.days.includes(day) ? day : w.days.includes(today) ? today : w.days[0]! > today ? w.days[0]! : w.days[w.days.length - 1]!);
  const printMonth = tab === 'week' ? (sel || week).slice(0, 7) : month;
  const nav = tab === 'week'
    ? <div className="flex w-full items-center gap-1 md:w-auto"><Button size="sm" variant="ghost" onClick={() => setWeek(addDays(week, -7))} aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></Button><span className="num min-w-[150px] flex-1 text-center text-sm font-medium md:flex-none">{fdate(week)} – {fdate(addDays(week, 6))}</span><Button size="sm" variant="ghost" onClick={() => setWeek(addDays(week, 7))} aria-label="Next week"><ChevronRight className="h-4 w-4" /></Button><Button size="sm" onClick={() => setWeek(mondayOf(today))} disabled={week === mondayOf(today)}>This week</Button></div>
    : <div className="flex w-full items-center gap-1 md:w-auto"><Button size="sm" variant="ghost" onClick={() => setMonth(addMonths(month, -1))} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></Button><span className="min-w-[150px] flex-1 text-center text-sm font-medium md:flex-none">{monthLabel(month)}</span><Button size="sm" variant="ghost" onClick={() => setMonth(addMonths(month, 1))} aria-label="Next month" disabled={month >= today.slice(0, 7)}><ChevronRight className="h-4 w-4" /></Button><Button size="sm" onClick={() => setMonth(today.slice(0, 7))} disabled={month === today.slice(0, 7)}>This month</Button></div>;
  const csvReady = tab === 'week' ? !!w?.rows.length : !!sum.data?.rows.length && sum.data.month === month;

  return (
    <Page title="Staff attendance" subtitle={<><span className="max-md:hidden">Mark each person Present, Absent, Half day or Leave. Every change is saved to the clinic's records and logged.</span><span className="md:hidden">Pick a day, then tap a person to mark them.</span></>} wide actions={nav}>
      <div className="mb-3 hscroll hscroll-bleed items-center md:flex-wrap md:overflow-visible">
        <Segmented value={tab} onChange={setTab} options={[{ value: 'week', label: 'Week' }, { value: 'month', label: <><span className="md:hidden">Month</span><span className="max-md:hidden">Month register</span></> }]} />
        {/* Print and download come right after the view switch on a phone (so they are on screen), and sit at the far right on a computer. */}
        <div className="flex gap-2 md:order-last md:ml-auto">
          <Button size="sm" icon={<Printer className="h-4 w-4" />} onClick={() => go(`/w/${ws.id}/print/staff-attendance/${printMonth}?auto=1`)} title={`Prints the register for ${monthLabel(printMonth)} on A4 landscape`}>{tab === 'week' ? 'Print month' : 'Print'}</Button>
          <Button size="sm" icon={<Download className="h-4 w-4" />} disabled={!csvReady} onClick={() => (tab === 'week' ? w && downloadWeekCsv(w) : sum.data && downloadMonthCsv(sum.data))}>Download CSV</Button>
        </div>
        {w?.canManageTeam && <Button size="sm" icon={<UserPlus className="h-4 w-4" />} onClick={() => setAdding(true)}>Add staff</Button>}
        {w?.canSetLockPassword && <Button size="sm" icon={<KeyRound className="h-4 w-4" />} onClick={() => setSettingPw(true)}>{w.lockPasswordSet ? 'Change edit password' : 'Set edit password'}</Button>}
      </div>
      <div className="mb-3"><Legend /></div>

      {w && !w.lockPasswordSet && <p className="mb-3 flex items-start gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-[13px] text-fg-2" role="status"><Lock className="mt-0.5 h-4 w-4 shrink-0 text-warn" /><span>A marked day is locked, and no edit password has been set yet, so nobody can change a mark. {w.canSetLockPassword ? 'Use "Set edit password" above so mistakes can be corrected.' : 'Ask the admin to set the attendance edit password.'}</span></p>}
      {tab === 'week' ? (
        data.isLoading ? <Card><SkeletonRows rows={6} /></Card> : data.error ? <Card><ErrorState error={data.error} retry={() => data.refetch()} /></Card> : !rows.length ? <Card><EmptyState icon={<UserCheck className="h-5 w-5" />} title="No staff to show" body="People with a FLOW HQ login and the doctors in the clinic details appear here automatically. Use Add staff for anyone else." /></Card> : (
          <>
            <div className="mb-5 md:hidden">
              <div className="hscroll hscroll-bleed pb-1 pt-0.5" role="group" aria-label="Day of the week">
                {w!.days.map((d, i) => (
                  <button key={d} type="button" onClick={() => setDay(d)} aria-pressed={d === sel} className={cn('press flex h-[64px] w-[54px] flex-col items-center justify-center rounded-2xl border text-center', d === sel ? 'border-blue bg-blue text-white' : 'border-line bg-surface text-fg', d > today && d !== sel && 'opacity-55')}>
                    <span className={cn('text-[12px]', d === sel ? 'text-white/85' : 'text-fg-2')}>{NAMES[i]}</span>
                    <span className="num text-[18px] font-semibold leading-tight">{d.slice(8)}</span>
                  </button>
                ))}
              </div>
              <div className="mt-2 flex items-center justify-between px-0.5 pb-2 text-[13px] text-fg-2"><span className="font-medium text-fg">{fdate(sel)}{sel === today ? ' · Today' : ''}</span><span><b className="num font-semibold text-ok">{sel ? inOn(rows, sel) : 0}</b> in</span></div>
              <ul className="divide-y divide-line/60 rounded-xl border border-line bg-surface" aria-label="Staff">
                {rows.map((r) => {
                  const c = sel ? r.cells[sel] : undefined; const future = !!sel && sel > w!.today;
                  return (
                    <li key={r.key} className={cn('flex items-center gap-3 py-2 pl-4 pr-3', r.isMe && 'bg-sage/15')}>
                      <div className="min-w-0 flex-1"><div className="truncate text-[15px] font-medium">{r.name}{r.isMe && <span className="ml-1.5 text-[12px] font-normal text-muted">(you)</span>}</div>{r.former && <div className="text-[12px] text-muted">No longer on the team list</div>}{c?.notes && <div className="truncate text-[12px] text-muted">{c.notes}</div>}</div>
                      {r.removable && w!.canManageTeam && <button type="button" onClick={() => setRemoving(r)} className="shrink-0 px-1 text-[13px] text-muted underline" aria-label={`Remove ${r.name} from the list`}>Remove</button>}
                      <button type="button" disabled={future || !sel} onClick={() => sel && setTarget({ row: r, date: sel })} aria-label={`${r.name}, ${fdate(sel)}: ${c ? `${c.status}, locked` : 'not marked'}`}
                        className={cn('press flex h-11 min-w-[104px] shrink-0 items-center justify-center gap-1.5 rounded-xl border text-[14px] font-semibold', c ? `${LOOK[c.status].cls} border-current` : 'border-line-2 bg-surface text-fg', future && 'opacity-50')}>
                        {c ? <>{c.status}<Lock className="h-3 w-3 opacity-60" aria-hidden /></> : 'Mark'}
                      </button>
                    </li>
                  );
                })}
              </ul>
              <h2 className="label mb-1.5 mt-5 px-1">The week at a glance</h2>
            </div>
            <Card className="overflow-hidden">
              <WeekGrid w={w!} today={today} canRemove={w!.canManageTeam} onOpen={setTarget} onRemove={setRemoving} />
            </Card>
          </>
        )
      ) : (
        <Card className="overflow-hidden">
          {sum.isLoading ? <SkeletonRows rows={6} /> : sum.error ? <ErrorState error={sum.error} retry={() => sum.refetch()} /> : !sum.data?.rows.length ? <EmptyState icon={<UserCheck className="h-5 w-5" />} title="No staff to show" /> : (
            <>
              <MonthRegister m={sum.data} onOpen={w ? setTarget : undefined} />
              <p className="border-t border-line/60 px-3 py-2 text-[12px] text-muted">Days = present days plus half of each half day. A day nobody marked is not counted. Tap a day to mark or correct it.</p>
            </>
          )}
        </Card>
      )}
      {target && w && <MarkDialog target={target} lockSet={w.lockPasswordSet} canSetPassword={w.canSetLockPassword} onSetPassword={() => { setTarget(null); setSettingPw(true); }} onClose={() => setTarget(null)} onSaved={() => { refresh(); setTarget(null); }} />}
      {settingPw && w && <PasswordDialog changing={w.lockPasswordSet} onClose={() => setSettingPw(false)} onSaved={() => { refresh(); setSettingPw(false); }} />}
      {adding && <AddDialog onClose={() => setAdding(false)} onSaved={() => { refresh(); setAdding(false); }} />}
      {removing && <RemoveDialog row={removing} onClose={() => setRemoving(null)} onDone={() => { refresh(); setRemoving(null); }} />}
    </Page>
  );
}

function MarkDialog({ target, lockSet, canSetPassword, onSetPassword, onClose, onSaved }: { target: Target; lockSet: boolean; canSetPassword: boolean; onSetPassword: () => void; onClose: () => void; onSaved: () => void }) {
  const { ws } = useWs(); const toast = useToast();
  const { row, date } = target; const cur = row.cells[date];
  const [status, setStatus] = useState<StaffStatus>(cur?.status || 'Present'); const [notes, setNotes] = useState(cur?.notes || ''); const [pw, setPw] = useState(''); const [err, setErr] = useState('');
  const marked = !!cur;                                   // a marked day is locked: changing or clearing it needs the edit password (the server enforces this)
  const save = useMutation({
    mutationFn: (clear: boolean) => api(wsPath(ws.id, '/staff-attendance'), { method: 'PUT', body: { staffKey: row.key, date, status: clear ? null : status, ...(clear ? {} : { notes }), ...(marked ? { editPassword: pw } : {}) } }),
    onSuccess: (_r, clear) => { toast('ok', clear ? 'Mark cleared' : 'Attendance saved'); onSaved(); },
    onError: (e) => setErr(errText(e)),
  });
  const go = (clear: boolean) => { setErr(''); if (marked && !pw) { setErr('Enter the attendance edit password'); return; } save.mutate(clear); };
  if (marked && !lockSet) return (
    <Modal open onClose={onClose} label="Marked day is locked" className="w-[min(460px,96vw)]">
      <div className="space-y-3.5 p-5">
        <div><h2 className="flex items-center gap-2 text-lg font-semibold"><Lock className="h-4 w-4" />{row.name}</h2><p className="text-[13px] text-fg-2">{fdate(date)} · marked <b>{cur!.status}</b></p></div>
        <p className="text-[13px] text-fg-2">This day is already marked, so it is locked. No attendance edit password has been set yet, so it cannot be changed.{canSetPassword ? ' Set one now to be able to correct marks.' : ' Ask the admin to set the attendance edit password.'}</p>
        <div className="modal-actions flex justify-end gap-2"><Button type="button" onClick={onClose}>Close</Button>{canSetPassword && <Button type="button" variant="primary" onClick={onSetPassword}>Set edit password</Button>}</div>
      </div>
    </Modal>
  );
  return (
    <Modal open onClose={onClose} label="Mark attendance" className="w-[min(460px,96vw)]">
      <form className="space-y-3.5 p-5" onSubmit={(e) => { e.preventDefault(); go(false); }}>
        <div><h2 className="text-lg font-semibold">{row.name}</h2><p className="text-[13px] text-fg-2">{fdate(date)}</p></div>
        {marked && <p className="flex items-start gap-2 rounded-lg bg-warn/10 px-3 py-2 text-[13px] text-fg-2"><Lock className="mt-0.5 h-4 w-4 shrink-0 text-warn" /><span>This day is already marked <b>{cur!.status}</b> and is locked. Enter the attendance edit password to change or clear it.</span></p>}
        <Field label="Status"><Segmented value={status} onChange={setStatus} options={STAFF_STATUSES.map((s) => ({ value: s, label: s }))} /></Field>
        <Field label="Note (optional)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={500} /></Field>
        {marked && <Field label="Attendance edit password" required><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" autoFocus /></Field>}
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="flex items-center justify-between gap-2">
          <div>{marked && <Button type="button" variant="danger" onClick={() => go(true)} disabled={save.isPending}>Clear mark</Button>}</div>
          <div className="flex gap-2"><Button type="button" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={save.isPending}>{marked ? 'Unlock and save' : 'Save'}</Button></div>
        </div>
      </form>
    </Modal>
  );
}

function PasswordDialog({ changing, onClose, onSaved }: { changing: boolean; onClose: () => void; onSaved: () => void }) {
  const { ws } = useWs(); const toast = useToast();
  const [cur, setCur] = useState(''); const [pw, setPw] = useState(''); const [again, setAgain] = useState(''); const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () => api(wsPath(ws.id, '/staff-attendance/edit-password'), { method: 'PUT', body: { password: pw, ...(changing ? { currentPassword: cur } : {}) } }),
    onSuccess: () => { toast('ok', changing ? 'Edit password changed' : 'Edit password set'); onSaved(); },
    onError: (e) => setErr(errText(e)),
  });
  return (
    <Modal open onClose={onClose} label="Attendance edit password" className="w-[min(440px,96vw)]">
      <form className="space-y-3.5 p-5" onSubmit={(e) => { e.preventDefault(); setErr(''); if (changing && !cur) { setErr('Enter the current edit password'); return; } if (pw.length < 8) { setErr('Use at least 8 characters'); return; } if (pw !== again) { setErr('The two passwords are not the same'); return; } save.mutate(); }}>
        <div><h2 className="text-lg font-semibold">{changing ? 'Change edit password' : 'Set edit password'}</h2><p className="text-[13px] text-fg-2">Once a day is marked it is locked. This password is needed to change or clear a mark. Only you and the people you tell will know it. It is stored only as a hash, never as text.</p></div>
        {changing && <Field label="Current edit password" required><Input type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="off" autoFocus /></Field>}
        <Field label="New password" required hint="At least 8 characters"><Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" autoFocus={!changing} /></Field>
        <Field label="Type it again" required><Input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" /></Field>
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="modal-actions flex justify-end gap-2"><Button type="button" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={save.isPending}>{changing ? 'Change password' : 'Set password'}</Button></div>
      </form>
    </Modal>
  );
}

function AddDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { ws } = useWs(); const toast = useToast();
  const [name, setName] = useState(''); const [err, setErr] = useState('');
  const add = useMutation({
    mutationFn: () => api<{ member: { name: string }; reactivated: boolean }>(wsPath(ws.id, '/staff-attendance/members'), { method: 'POST', body: { name } }),
    onSuccess: (r) => { toast('ok', r.reactivated ? `${r.member.name} is back on the list` : `${r.member.name} added`); onSaved(); },
    onError: (e) => setErr(errText(e)),
  });
  return (
    <Modal open onClose={onClose} label="Add staff" className="w-[min(440px,96vw)]">
      <form className="space-y-3.5 p-5" onSubmit={(e) => { e.preventDefault(); setErr(''); if (!name.trim()) { setErr('Enter the name'); return; } add.mutate(); }}>
        <div><h2 className="text-lg font-semibold">Add staff</h2><p className="text-[13px] text-fg-2">For people who do not have a FLOW HQ login, such as a receptionist or helper.</p></div>
        <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus placeholder="e.g. Priya Sharma" /></Field>
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="modal-actions flex justify-end gap-2"><Button type="button" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={add.isPending}>Add</Button></div>
      </form>
    </Modal>
  );
}

function RemoveDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const { ws } = useWs(); const toast = useToast(); const [err, setErr] = useState('');
  const rm = useMutation({
    mutationFn: () => api(wsPath(ws.id, `/staff-attendance/members/${encodeURIComponent(row.key)}`), { method: 'DELETE' }),
    onSuccess: () => { toast('ok', `${row.name} removed from the list`); onDone(); },
    onError: (e) => setErr(errText(e)),
  });
  return (
    <Modal open onClose={onClose} label="Remove from the list" className="w-[min(440px,96vw)]">
      <div className="space-y-3.5 p-5">
        <h2 className="text-lg font-semibold">Remove {row.name}?</h2>
        <p className="text-[13px] text-fg-2">They will no longer be listed. Their past attendance stays saved and still shows in the weeks it covers. Adding the same name again brings them back.</p>
        {err && <p className="text-[13px] text-bad" role="alert">{err}</p>}
        <div className="modal-actions flex justify-end gap-2"><Button type="button" onClick={onClose}>Keep</Button><Button type="button" variant="danger" loading={rm.isPending} onClick={() => { setErr(''); rm.mutate(); }}>Remove</Button></div>
      </div>
    </Modal>
  );
}
