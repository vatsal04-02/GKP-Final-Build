// The doctor's part of the dashboard: who is coming back, who was seen, what was prescribed, what is owed.
// Shown only for workspaces that have the clinic records; every number comes from /clinic-summary (nothing is invented here).
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, ClipboardList, FileText, UserCheck, Users, Wallet } from 'lucide-react';
import type { DoctorSummary, DoctorTile, TileKey } from '@core/clinical';
import type { Booking } from '@core/domain';
import { api, ws as wsPath } from '../lib/api';
import { useWs } from '../lib/workspace';
import { cn } from '../lib/cn';
import { initials, time } from '../lib/format';
import { Avatar, Card, CardHeader } from '../components/ui/primitives';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/feedback';
import { fdate, rs } from './common';
import type { Invoice } from '@core/clinical';
import { FollowUpList } from './FollowUpList';
import { TodaysAppointments } from './TodaysAppointments';
import { QuickActions } from './QuickActions';
import { WhatsAppButton } from './WhatsAppButton';
import { followUpMessage } from './whatsapp';
import { PatientsToReview } from './PatientsToReview';
import { dayOf, moneyNote, moneyState, type MoneyState } from './dashboardLogic';
import { DoctorFilter, type DoctorFilterState } from './DoctorFilter';

// true when this workspace keeps clinic records (the dashboard then leads with the doctor's view)
export function useHasDoctorOverview() { return useWs().has('patients'); }

// Whose prescriptions and dues are on screen: in the title row on a laptop, with the numbers on a phone.
export function DoctorScope({ doc, className }: { doc: DoctorFilterState; className?: string }) {
  if (!doc.show && !doc.own) return null;
  return (
    <div className={cn('min-w-0 flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2.5', className)}>
      {doc.own ? <span className="text-[12.5px] text-fg-2">Showing <b className="font-medium text-fg">{doc.own}</b>'s own prescriptions and dues. Patients and attendance are shared.</span>
        : <><span className="text-[12.5px] text-fg-2">Prescriptions and dues for</span><DoctorFilter f={doc} /></>}
    </div>
  );
}

// Home screen money: whole rupees read without the ".00"; paise still show when there are any.
const homeRs = (paise: number) => rs(paise).replace(/\.00$/, '');

const link = 'card-link';
type Status = 'ok' | 'warn' | 'bad' | undefined;
// one muted palette for status, used for accents only: soft green = healthy, soft amber = needs attention, soft red = overdue
const TEXT: Record<'ok' | 'warn' | 'bad', string> = { ok: 'text-ok', warn: 'text-warn', bad: 'text-bad' };
const CHIP: Record<'ok' | 'warn' | 'bad', string> = { ok: 'border-ok/25 bg-ok/10 text-ok', warn: 'border-warn/25 bg-warn/10 text-warn', bad: 'border-bad/25 bg-bad/10 text-bad' };
const delay = (i: number): CSSProperties => ({ ['--d' as string]: `${i * 12}ms` });
const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// counts up from 0 (600ms, ease-out) whenever the value changes; instant when the user prefers reduced motion
function useCountUp(value: number) {
  const [shown, setShown] = useState(reduced() ? value : 0);
  useEffect(() => {
    if (reduced()) { setShown(value); return; }
    const t0 = performance.now(); let raf = 0;
    const step = (t: number) => { const k = Math.min(1, (t - t0) / 600); setShown(value * (1 - Math.pow(1 - k, 3))); if (k < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return Math.abs(shown - value) < 0.5 ? value : shown;
}
const Count = ({ value, format }: { value: number; format: (n: number) => string }) => <>{format(Math.round(useCountUp(value)))}</>;

function Spark({ values, tone }: { values: number[]; tone?: Status }) {
  const W = 64; const H = 20; const max = Math.max(...values, 0);
  const cls = cn('h-5 w-16 shrink-0', tone ? TEXT[tone] : 'text-fg-2');
  if (!values.length || max === 0) return <svg viewBox={`0 0 ${W} ${H}`} className={cn(cls, 'opacity-40')} aria-hidden="true"><line x1="1" y1={H - 2} x2={W - 1} y2={H - 2} stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" strokeLinecap="round" /></svg>;
  const pts = values.map((v, i) => `${(1 + (i * (W - 2)) / Math.max(1, values.length - 1)).toFixed(1)},${(H - 2 - (v / max) * (H - 5)).toFixed(1)}`).join(' ');
  return <svg viewBox={`0 0 ${W} ${H}`} className={cls} aria-hidden="true"><polyline points={pts} pathLength={1} className="fhq-draw" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" /></svg>;
};

interface TileSpec { key: TileKey; label: string; money?: boolean; empty: string; emptyTone?: 'ok'; goodWhen?: 'up' | 'down'; status: (t: DoctorTile, d: DoctorSummary) => Status; sub: (range: string) => string }
const SPECS: TileSpec[] = [
  { key: 'seen', label: 'Patients seen', empty: 'No one seen yet', goodWhen: 'up', status: () => undefined, sub: (r) => r },
  { key: 'followUps', label: 'Follow-ups due', empty: 'All caught up', emptyTone: 'ok', status: (t, d) => (t.value === 0 ? 'ok' : d.followUps.some((f) => f.overdueDays > 0) ? 'bad' : 'warn'), sub: () => 'due today or overdue' },
  { key: 'active', label: 'Active patients', empty: 'No active patients', status: () => undefined, sub: () => 'under treatment' },
  { key: 'newPatients', label: 'New patients', empty: 'None registered', goodWhen: 'up', status: () => undefined, sub: (r) => r },
  { key: 'prescriptions', label: 'Prescriptions', empty: 'None written', goodWhen: 'up', status: () => undefined, sub: (r) => r },
  { key: 'collected', label: 'Collected', money: true, empty: 'Nothing collected', goodWhen: 'up', status: (t) => (t.value > 0 ? 'ok' : undefined), sub: (r) => r },
  { key: 'outstanding', label: 'Outstanding dues', money: true, empty: 'All settled', emptyTone: 'ok', goodWhen: 'down', status: (t) => (t.value > 0 ? 'warn' : 'ok'), sub: () => 'to collect' },
  { key: 'visits', label: 'Visits attended', empty: 'No visits yet', goodWhen: 'up', status: () => undefined, sub: (r) => r },
];

const PRIMARY: TileKey[] = ['seen', 'followUps', 'active', 'outstanding'];
const money = (spec: TileSpec, tile: DoctorTile, state: MoneyState) => (spec.money ? moneyNote(tile.value, state) : null);

// A zero in a money figure is only shown as a zero when invoices exist: otherwise it says what is missing.
// One cell of the numbers panel. The first four ("lead") are larger and carry the trend line; a cell that goes somewhere is a link
// ("#..." jumps within the dashboard, anything else opens that page).
function Stat({ spec, tile, d, vs, range, state, to, lead }: { spec: TileSpec; tile: DoctorTile; d: DoctorSummary; vs: string; range: string; state: MoneyState; to?: string; lead?: boolean }) {
  const note = money(spec, tile, state);
  const status = note || !lead ? undefined : spec.status(tile, d);
  const fmt = (n: number) => (spec.money ? homeRs(n) : String(n));
  const diff = tile.previous === null ? null : tile.value - tile.previous;
  const good = diff === null || diff === 0 || !spec.goodWhen ? null : (diff > 0) === (spec.goodWhen === 'up');
  const empty = lead && tile.value === 0;
  const body = (
    <>
      <span className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-fg-2">
        {spec.label}
        {to && <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-blue-bright" />}
      </span>
      <span className={cn('mt-1.5 flex items-end justify-between gap-2', lead ? 'min-h-[32px]' : 'min-h-[24px]')}>
        {note ? <span className="text-[13.5px] font-medium leading-tight text-muted">{note}</span> : empty ? (
          <span className={cn('flex items-center gap-1.5 text-[14px] font-medium leading-tight', spec.emptyTone === 'ok' ? TEXT.ok : 'text-muted')}>{spec.emptyTone === 'ok' && <CheckCircle2 className="h-4 w-4" />}{spec.empty}</span>
        ) : (
          <span className={cn('num-display min-w-0 break-words leading-none', lead ? 'text-[28px] lg:text-[32px]' : 'text-[20px]', status ? TEXT[status] : 'text-fg')}><Count value={tile.value} format={fmt} /></span>
        )}
        {lead && !note && <span className="hidden xl:block"><Spark values={tile.series} tone={status} /></span>}
      </span>
      <span className="mt-1.5 text-[12px] leading-4 text-muted">
        {note || diff === null ? spec.sub(range) : diff === 0 ? `same as ${vs}` : (
          <><span className={cn('num font-medium', good === null ? 'text-fg-2' : good ? 'text-ok' : 'text-bad')}>{diff > 0 ? '+' : '-'}{fmt(Math.abs(diff))}</span> vs {vs}</>
        )}
      </span>
    </>
  );
  const cell = 'flex min-w-0 flex-col bg-surface px-4 py-3.5 lg:px-5';
  if (!to) return <div className={cell}>{body}</div>;
  const link = cn(cell, 'group row-tap transition-colors hover:bg-surface-2 focus-visible:!outline-offset-[-2px]');
  return to.startsWith('#') ? <a href={to} className={link}>{body}</a> : <Link to={to} className={link}>{body}</Link>;
}

// Money in one card: what came in over the period, what is still owed, and who owes the most.
function MoneyCard({ d, state, range, base, has }: { d: DoctorSummary; state: MoneyState; range: string; base: string; has: (m: string) => boolean }) {
  const col = d.tiles.collected; const out = d.tiles.outstanding;
  const total = (label: string, hint: string, v: number, tone: Status) => {
    const note = moneyNote(v, state);
    return (
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium text-fg-2">{label}</div>
        {note ? <div className="mt-1 text-[14px] font-medium text-muted">{note}</div> : <div className={cn('num-display mt-1 break-words text-[26px] leading-tight', tone ? TEXT[tone] : 'text-fg')}>{homeRs(v)}</div>}
        <div className="mt-0.5 text-[12px] text-muted">{hint}</div>
      </div>
    );
  };
  return (
    <Card>
      <CardHeader title="Money" subtitle="Collected and still owed" icon={<Wallet className="h-4 w-4" />}
        action={has('invoices') ? <Link to={`${base}/invoices`} className={cn(link, 'shrink-0')}>Invoices <ArrowRight className="h-3 w-3" /></Link> : undefined} />
      <div className="grid grid-cols-2 gap-4 px-4 pb-4 pt-3 sm:px-5">
        {total('Collected', range, col.value, col.value > 0 ? 'ok' : undefined)}
        {total('Outstanding', 'all unpaid balances today', out.value, out.value > 0 ? 'warn' : 'ok')}
      </div>
      <div className="border-t border-line px-4 pb-3 pt-3 sm:px-5">
        {d.owing.length ? (
          <>
            <h4 className="text-[12.5px] font-medium text-fg-2">Largest balances first</h4>
            <ul className="mt-1 divide-y divide-line">
              {d.owing.map((o) => (
                <li key={o.patientId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5">
                  <Link to={`${base}/patients/${o.patientId}`} className="min-w-0 flex-1 break-words text-[13.5px] font-medium hover:text-blue-bright">{o.name}</Link>
                  <span className={cn('num shrink-0 text-[13.5px] font-semibold', TEXT.warn)}>{homeRs(o.outstandingPaise)}</span>
                </li>
              ))}
            </ul>
          </>
        ) : state === 'yes' ? <p className="flex items-center gap-2.5 py-1 text-[13px] text-fg-2"><CheckCircle2 className="h-4 w-4 shrink-0 text-ok" /><span><span className="font-medium text-fg">All settled</span> · no patient owes a balance</span></p>
          : <EmptyState className="py-5" icon={<Wallet className="h-5 w-5" />} title={state === 'none' ? 'No invoices yet' : 'Not confirmed yet'} body={state === 'none' ? 'Dues appear here once an invoice is raised.' : 'The invoice list could not be checked, so no balance is claimed either way.'} />}
      </div>
    </Card>
  );
}

const quiet = 'text-[12.5px] leading-snug text-[rgb(var(--side-fg))]';
const cellLink = 'press flex h-full min-w-0 flex-col justify-center gap-1 px-5 py-4 transition-colors hover:bg-white/[0.06] focus-visible:!outline-offset-[-2px] lg:px-6';

// The next appointment still to come today (same list, and the same cache, as the "Today's appointments" card).
function NextAppointment({ base }: { base: string }) {
  const { ws, f, t } = useWs();
  const q = useQuery({ queryKey: ['bookings-today', ws.id], queryFn: () => api<Booking[]>(wsPath(ws.id, '/bookings?view=upcoming')), refetchInterval: 60000 });
  const day = new Date().toLocaleDateString('en-CA', { timeZone: ws.timezone });
  const mine = (q.data || []).filter((b) => dayOf(b.start, ws.timezone) === day && (b.status === 'scheduled' || b.status === 'rescheduled'));
  const now = new Date().toISOString();
  const next = mine.filter((b) => !b.needsOutcome && (b.start || '') >= now).sort((a, b) => ((a.start || '') < (b.start || '') ? -1 : 1))[0];
  const waiting = mine.filter((b) => b.needsOutcome).length;
  const head = 'font-display text-[19px] font-semibold leading-tight';
  return (
    <Link to={`${base}/bookings`} className={cellLink}>
      {q.isLoading ? <span className={quiet}>Checking today's appointments…</span> : q.error ? <span className={quiet}>Appointments could not be loaded</span> : next ? (
        <>
          <span className={cn(head, 'break-words')}><span className="num">{time(f, next.start)}</span> <span className="max-sm:mt-0.5 max-sm:block max-sm:text-[15px]">{next.contactName || t('contact.singular')}</span></span>
          <span className={cn(quiet, 'break-words')}>Next up{next.owner ? ` · ${next.owner}` : ''}</span>
        </>
      ) : (
        <>
          <span className={head}>No more today</span>
          <span className={quiet}>{waiting ? `${waiting} still to be marked completed or no-show` : 'No appointment is waiting'}</span>
        </>
      )}
    </Link>
  );
}

// The top of the home screen: who to message, who is next, what has come in today.
function Today({ d, base, has, state }: { d: DoctorSummary; base: string; has: (m: string) => boolean; state: MoneyState }) {
  const due = d.tiles.followUps.value;
  const next = d.followUps.find((f) => f.followUpOn <= d.today);
  const callable = d.followUps.find((f) => f.followUpOn <= d.today && f.phone);
  const bookings = has('bookings');
  const collected = d.collectedTodayPaise;
  const note = moneyNote(collected, state);
  const collectedCell = (
    <>
      <span className={cn('leading-tight', note ? 'text-[15px] font-medium' : 'num-display text-[24px]')}>{note || <Count value={collected} format={homeRs} />}</span>
      <span className={quiet}>Collected today</span>
    </>
  );
  return (
    <section aria-label="Today" className={cn('today-panel fhq-rise grid grid-cols-2', bookings ? 'lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,0.7fr)]' : 'lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]')}>
      <div className="col-span-2 flex min-w-0 flex-col justify-center gap-3.5 px-5 py-5 lg:col-span-1 lg:px-6">
        {due > 0 ? (
          <>
            <div>
              <h2 className="flex items-baseline gap-2.5">
                <span className="num-display text-[52px] font-bold leading-[0.95]"><Count value={due} format={String} /></span>
                <span className="text-[19px] font-semibold leading-tight">follow-up{due === 1 ? '' : 's'} due</span>
              </h2>
              {next && <p className="mt-2 text-[13.5px] leading-snug text-[rgb(var(--side-fg))]"><span className="font-semibold text-white">{next.name}</span> is first{next.overdueDays > 0 && <> · <span className="font-semibold text-[rgb(var(--side-alert))]">{next.overdueDays} day{next.overdueDays === 1 ? '' : 's'} overdue</span></>}</p>}
            </div>
            <div className="flex items-center gap-4">
              {callable && <WhatsAppButton size="lg" className="max-sm:flex-1 !bg-white !text-blue-bright hover:!bg-sage" phone={callable.phone} name={callable.name} label="Message now" message={(clinic) => followUpMessage({ name: callable.name, clinic, followUpOn: callable.followUpOn, today: d.today })} />}
              <a href="#follow-ups" className="press inline-flex items-center py-2 text-[13.5px] font-medium text-[rgb(var(--side-fg))] underline decoration-white/30 underline-offset-4 hover:text-white hover:decoration-white">See the list</a>
            </div>
          </>
        ) : (
          <div>
            <h2 className="flex items-center gap-2.5 text-[24px] font-semibold"><CheckCircle2 className="h-6 w-6 text-[rgb(var(--side-ok))]" />All caught up</h2>
            <p className="mt-1.5 text-[13.5px] text-[rgb(var(--side-fg))]">No follow-up is due today.</p>
          </div>
        )}
      </div>
      {bookings && <div className="min-w-0 border-t border-white/10 lg:border-l lg:border-t-0"><NextAppointment base={base} /></div>}
      <div className={cn('min-w-0 border-t border-white/10 lg:border-l lg:border-t-0', bookings ? 'border-l' : 'col-span-2 lg:col-span-1')}>
        {has('invoices') ? <Link to={`${base}/invoices`} className={cellLink}>{collectedCell}</Link> : <div className={cellLink}>{collectedCell}</div>}
      </div>
    </section>
  );
}

// 7 (or 30) daily bars, today highlighted; drawn with plain divs so it needs no chart library
function AttendanceBars({ data, today }: { data: DoctorSummary['attendance']; today: string }) {
  const max = Math.max(...data.map((a) => a.attended));
  const long = data.length > 7;
  const label = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IN', long ? { day: 'numeric', month: 'short', timeZone: 'UTC' } : { weekday: 'short', timeZone: 'UTC' });
  if (max === 0) return <EmptyState className="py-8" icon={<ClipboardList className="h-5 w-5" />} title="No attendance recorded in this period" body="Mark attendance as patients arrive and it shows up here." />;
  const top = Math.max(4, max);
  return (
    <div className="px-5 pb-4 pt-3">
      <div className="flex h-[96px] items-end gap-1.5 sm:gap-2" role="img" aria-label="Patients attended per day">
        {data.map((a, i) => (
          <div key={a.date} className="group relative flex h-full min-w-0 flex-1 flex-col justify-end" title={`${fdate(a.date)}: ${a.attended} attended`}>
            <span className="num mb-1 text-center text-[12px] text-muted opacity-0 transition-opacity group-hover:opacity-100">{a.attended}</span>
            <div className={cn('fhq-grow w-full rounded-t-md', a.date === today ? 'bg-blue-bright' : 'bg-blue-soft/45', a.attended === 0 && 'opacity-30')}
              style={{ height: `${Math.max(a.attended === 0 ? 2 : 6, (a.attended / top) * 100)}%`, ...delay(i) }} />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-1.5 sm:gap-2">
        {data.map((a, i) => (
          <span key={a.date} className={cn('relative h-4 min-w-0 flex-1 text-[12px]', a.date === today ? 'font-semibold text-fg' : 'text-muted', long && i % 5 !== 0 && a.date !== today && 'invisible')}>
            <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{label(a.date)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function DoctorOverview({ days, doc, rangeControl }: { days: string; doc: DoctorFilterState; rangeControl: ReactNode }) {
  const { ws, has } = useWs();
  const q = useQuery({ queryKey: ['clinic-summary', ws.id, days, doc.key], queryFn: () => api<DoctorSummary>(wsPath(ws.id, `/clinic-summary?days=${days}${doc.qs}`)), refetchInterval: 60000 });
  // Does this view have any invoices at all? Decides whether a money zero is a real zero (same endpoint and doctor scope as the Invoices page).
  const inv = useQuery({ queryKey: ['invoices-any', ws.id, doc.key], queryFn: () => api<Invoice[]>(wsPath(ws.id, `/invoices${doc.qs ? `?${doc.qs.slice(1)}` : ''}`)), enabled: has('invoices'), staleTime: 60000 });
  const state: MoneyState = has('invoices') ? moneyState({ loading: inv.isLoading, error: inv.isError, count: inv.data ? inv.data.length : null }) : 'unknown';
  const d = q.data;
  const base = `/w/${ws.id}`;
  if (q.error) return <Card><ErrorState error={q.error} retry={() => q.refetch()} /></Card>;
  const range = days === '1' ? 'today' : `last ${days} days`;
  const vs = days === '1' ? 'yesterday' : days === '7' ? 'last week' : 'previous 30 days';
  const period = days === '1' ? 'today' : `in the last ${days} days`;
  const primary = PRIMARY.map((k) => SPECS.find((s) => s.key === k)!);
  const more = SPECS.filter((s) => !PRIMARY.includes(s.key));
  // where each tile leads (only for modules this workspace has)
  const dest: Partial<Record<TileKey, string>> = {
    followUps: '#follow-ups',
    seen: has('visits') ? `${base}/attendance` : undefined, visits: has('visits') ? `${base}/attendance` : undefined,
    active: has('patients') ? `${base}/patients` : undefined, newPatients: has('patients') ? `${base}/patients` : undefined,
    prescriptions: has('prescriptions') ? `${base}/prescriptions` : undefined,
    outstanding: has('invoices') ? `${base}/invoices` : undefined, collected: has('invoices') ? `${base}/invoices` : undefined,
  };
  return (
    <div className="flex flex-col gap-4 lg:gap-6">
      <div className="max-lg:order-2"><QuickActions base={base} /></div>
      <div className="max-lg:order-1">{!d ? <div className="today-panel h-[297px] animate-pulse lg:h-[170px]" aria-busy="true" aria-label="Loading today" /> : <Today d={d} base={base} has={has} state={state} />}</div>

      {/* what needs doing: follow-ups beside today's diary */}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 max-lg:order-3 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_24rem] [&>*]:min-w-0">
        <div id="follow-ups" className="scroll-mt-4"><FollowUpList d={d} base={base} hasPatients={has('patients')} /></div>
        <div className="space-y-4 lg:space-y-6 [&_h3+p]:whitespace-normal">
          {has('bookings') && <TodaysAppointments base={base} />}
          {has('patients') && <PatientsToReview base={base} today={d?.today} />}
        </div>
      </div>

      <Card className="overflow-hidden max-lg:order-4">
        <div className="flex flex-col gap-2.5 px-4 py-3 lg:flex-row lg:items-center lg:justify-between lg:px-5">
          <h2 className="text-[15px] font-semibold">Clinic numbers</h2>
          <div className="flex min-w-0 flex-col gap-2">{rangeControl}<DoctorScope doc={doc} className="flex lg:hidden" /></div>
        </div>
        <section aria-label="Key numbers" className="grid grid-cols-2 gap-px border-t border-line bg-line lg:grid-cols-4">
          {!d ? Array.from({ length: 8 }, (_, i) => <div key={i} className="bg-surface px-4 py-3.5 lg:px-5"><Skeleton className="h-3 w-24" /><Skeleton className="mt-3 h-7 w-16" /></div>)
            : [...primary, ...more].map((s) => <Stat key={s.key} spec={s} tile={d.tiles[s.key]} d={d} vs={vs} range={range} state={state} to={dest[s.key]} lead={PRIMARY.includes(s.key)} />)}
        </section>
      </Card>

      {/* the record of the work: money and who came in on the right (first on a narrow screen), what was written and attendance on the left */}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 max-lg:order-5 lg:gap-6 xl:grid-cols-[minmax(0,1fr)_24rem] [&>*]:min-w-0">
        <div className="space-y-4 lg:space-y-6">
          <Card>
            <CardHeader title="Recent prescriptions" subtitle={`Written ${period}`} icon={<FileText className="h-4 w-4" />}
              action={has('prescriptions') ? <Link to={`${base}/prescriptions`} className={cn(link, 'shrink-0')}>All <ArrowRight className="h-3 w-3" /></Link> : undefined} />
            <div className="px-4 pb-3 pt-1 sm:px-5">
              {!d ? <Skeleton className="h-32" /> : d.recentPrescriptions.length ? (
                <ul className="divide-y divide-line">
                  {d.recentPrescriptions.map((r) => (
                    <li key={r.rxId} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5">
                      <div className="min-w-[10rem] flex-1">
                        <Link to={`${base}/prescriptions/${r.rxId}`} className="block break-words text-[13.5px] font-medium leading-snug hover:text-blue-bright">{r.patientName || r.patientId}</Link>
                        <p className="mt-0.5 break-words text-[12px] text-fg-2">{r.diagnosis || 'No diagnosis entered'}</p>
                      </div>
                      <span className="num shrink-0 text-[12px] text-muted">{fdate(r.rxDate)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="flex items-center gap-2.5 py-3 text-[13px] text-fg-2"><FileText className="h-4 w-4 shrink-0 text-muted" /><span><span className="font-medium text-fg">No prescriptions {`${period}`}</span></span></p>}
            </div>
          </Card>

          <Card>
            <CardHeader title={`Patients attended, last ${d ? d.attendance.length : 7} days`} subtitle="Today is highlighted" icon={<ClipboardList className="h-4 w-4" />} />
            {!d ? <Skeleton className="mx-5 mb-4 h-[150px]" /> : <AttendanceBars data={d.attendance} today={d.today} />}
          </Card>
        </div>
        <div className="space-y-4 max-xl:order-first lg:space-y-6">
          {!d ? <Card className="p-5"><Skeleton className="h-20" /></Card> : <MoneyCard d={d} state={state} range={range} base={base} has={has} />}
          <Card>
            <CardHeader title="Today's patients" subtitle={d ? `${d.todaysVisits.length} marked in attendance` : ' '} icon={<UserCheck className="h-4 w-4" />}
              action={has('visits') ? <Link to={`${base}/attendance`} className={cn(link, 'shrink-0')}>Attendance <ArrowRight className="h-3 w-3" /></Link> : undefined} />
            <div className="px-4 pb-3 pt-1 sm:px-5">
              {!d ? <Skeleton className="h-32" /> : d.todaysVisits.length ? (
                <ul className="divide-y divide-line">
                  {d.todaysVisits.map((v) => (
                    <li key={v.patientId} className="flex items-center justify-between gap-3 py-2.5">
                      <Link to={`${base}/patients/${v.patientId}`} className="min-w-0 flex-1 break-words text-[13.5px] font-medium hover:text-blue-bright">{v.name}</Link>
                      <span className={cn('shrink-0 rounded-md border px-1.5 text-[11.5px] font-medium leading-[20px]', v.status === 'Attended' ? CHIP.ok : CHIP.bad)}>{v.status}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="flex items-center gap-2.5 py-3 text-[13px] text-fg-2"><UserCheck className="h-4 w-4 shrink-0 text-muted" /><span><span className="font-medium text-fg">No one marked yet</span> · mark attendance as patients arrive</span></p>}
            </div>
          </Card>
        </div>
      </div>

      {d?.byDoctor && d.byDoctor.length > 0 && (
        <div className="max-lg:order-6">
          <Card>
            <CardHeader title="By doctor" subtitle={`Dues, collections and prescriptions ${period}`} icon={<Users className="h-4 w-4" />} />
            <div className="px-4 pb-3 pt-1 sm:px-5">
              <ul className="divide-y divide-line sm:hidden">
                {d.byDoctor.map((r) => (
                  <li key={r.name} className="py-2.5">
                    <div className="flex items-center gap-2.5 text-[13.5px] font-medium"><Avatar text={r.name.startsWith('Other') ? 'FD' : initials(r.name.replace(/^Dr\.?\s+/i, ''))} size={24} tone={r.name.startsWith('Other') ? 'neutral' : 'blue'} /><span className="min-w-0 break-words">{r.name}</span></div>
                    <dl className="mt-1.5 grid grid-cols-3 gap-2 pl-[34px] text-[12px]">
                      <div><dt className="text-muted">Dues</dt><dd className={cn('num font-medium', r.outstandingPaise > 0 && TEXT.warn)}>{homeRs(r.outstandingPaise)}</dd></div>
                      <div><dt className="text-muted">Collected</dt><dd className="num font-medium">{homeRs(r.collectedPaise)}</dd></div>
                      <div><dt className="text-muted">Prescriptions</dt><dd className="num font-medium">{r.prescriptions}</dd></div>
                    </dl>
                  </li>
                ))}
                <li className="py-2.5 text-[12.5px] font-semibold">All doctors: {homeRs(d.byDoctor.reduce((t, r) => t + r.outstandingPaise, 0))} due · {homeRs(d.byDoctor.reduce((t, r) => t + r.collectedPaise, 0))} collected · {d.byDoctor.reduce((t, r) => t + r.prescriptions, 0)} prescriptions</li>
              </ul>
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left text-[12.5px] text-muted"><th className="py-2 pr-3 font-medium">Doctor</th><th className="px-3 py-2 text-right font-medium">Dues</th><th className="px-3 py-2 text-right font-medium">Collected</th><th className="py-2 pl-3 text-right font-medium">Prescriptions</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {d.byDoctor.map((r) => (
                      <tr key={r.name}>
                        <td className="py-2.5 pr-3 font-medium"><span className="inline-flex items-center gap-2.5"><Avatar text={r.name.startsWith('Other') ? 'FD' : initials(r.name.replace(/^Dr\.?\s+/i, ''))} size={24} tone={r.name.startsWith('Other') ? 'neutral' : 'blue'} />{r.name}</span></td>
                        <td className={cn('num px-3 py-2.5 text-right', r.outstandingPaise > 0 && TEXT.warn)}>{homeRs(r.outstandingPaise)}</td>
                        <td className="num px-3 py-2.5 text-right">{homeRs(r.collectedPaise)}</td>
                        <td className="num py-2.5 pl-3 text-right">{r.prescriptions}</td>
                      </tr>
                    ))}
                    <tr className="font-semibold"><td className="py-2.5 pr-3">All doctors</td><td className="num px-3 py-2.5 text-right">{homeRs(d.byDoctor.reduce((t, r) => t + r.outstandingPaise, 0))}</td><td className="num px-3 py-2.5 text-right">{homeRs(d.byDoctor.reduce((t, r) => t + r.collectedPaise, 0))}</td><td className="num py-2.5 pl-3 text-right">{d.byDoctor.reduce((t, r) => t + r.prescriptions, 0)}</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
