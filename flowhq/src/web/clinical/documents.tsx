// Printable A4 documents: the prescription / treatment sheet and the invoice. Plain black-on-white (readable in black-and-white
// printing); the page chrome (buttons, nav) is never part of these components. Clinic identity comes from the server (config/clinic.json).
import type { ReactNode } from 'react';
import { STAFF_GLYPH, type ClinicProfile, type Collections, type DailyPaymentList, type ExpenseMonth, type Invoice, type Patient, type Prescription, type QrCollections, type StaffMonth } from '@core/clinical';
import { amountInWords } from '@core/money';
import { fdate, rs } from './common';

// Change this whenever a file in public/brand changes: the server lets browsers keep brand images for a day, so a new picture under the same name would not show.
const BRAND_V = '20261122b';

function Letterhead({ clinic, title, big }: { clinic: ClinicProfile; title?: string; big?: boolean }) {
  return (
    <header className={big ? 'keep mb-2' : 'keep'}>
      <div className="flex items-center gap-6">
        {big
          ? <div className="shrink-0 text-center"><img src={`/brand/gkp-logo-light.png?v=${BRAND_V}`} alt="" className="h-[18mm] w-auto" /><div className="mt-0.5 text-[9.5pt] font-bold uppercase tracking-[0.18em]">Since 2004</div></div>
          : <img src={`/brand/gkp-logo-light.png?v=${BRAND_V}`} alt="" className="h-[20mm] w-auto shrink-0" />}
        {big
          ? <img src={`/brand/gkp-name-cross.png?v=${BRAND_V}`} alt={clinic.name} className="h-auto max-h-[26mm] min-w-0 flex-1 object-contain" />
          : <div className="min-w-0 flex-1 text-center">
              <h1 className="font-display text-[18pt] font-bold uppercase leading-none tracking-wide">{clinic.name}</h1>
              <div className="mt-1 text-[9pt] font-semibold uppercase tracking-[0.2em]">Consultant Physiotherapist</div>
            </div>}
      </div>
      {clinic.clinicians.length > 0 && (
        <div className="mt-3 flex flex-wrap justify-between gap-x-6 gap-y-2 text-[9.5pt] leading-tight">
          {clinic.clinicians.map((c, i) => (
            <div key={c.regNo || c.name} className={i % 2 ? 'text-right [@media_screen_and_(max-width:640px)]:!text-left' : ''}>
              <div className="text-[11.5pt] font-bold">{c.name}{c.title ? ` ${c.title}` : ''}</div>
              <div>{c.qualifications}</div>
              {c.regNo && <div>Regd. No.: {c.regNo}</div>}
              {c.mobile && <div>Mob.: {c.mobile}</div>}
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 border-y-2 border-black py-1 text-center text-[11pt] font-bold uppercase tracking-wide">{title || clinic.tagline}</div>
    </header>
  );
}

function Footer({ clinic, rich }: { clinic: ClinicProfile; rich?: boolean }) {
  const lines = (
    <>
      {rich && <div className="font-semibold">www.geetakrishnaphysiotherapy.co.in</div>}
      <div>{clinic.address}</div>
      {clinic.timings && <div>{clinic.timings}</div>}
      {clinic.phones.length > 0 && <div>Mobile: {clinic.phones.join(', ')}</div>}
      {clinic.runBy && <div>{clinic.runBy}</div>}
    </>
  );
  return (
    <footer className="keep mt-3 border-t border-black pt-1.5 text-center text-[9.5pt] leading-snug">
      {rich ? (
        <div className="flex items-center justify-center gap-4">
          <div className="min-w-0 flex-1">{lines}</div>
          <div className="shrink-0 text-center"><img src={`/brand/locate-us-qr.png?v=${BRAND_V}`} alt="QR code: locate us on Google Maps" className="h-[19mm] w-[19mm]" /><div className="mt-0.5 text-[8pt] font-bold uppercase tracking-wider">Locate us</div></div>
        </div>
      ) : lines}
    </footer>
  );
}

const Cell = ({ k, v }: { k: string; v: ReactNode }) => <div className="flex min-w-0 gap-1.5 border-b border-dotted border-black/60 pb-0.5"><span className="shrink-0 font-semibold">{k}</span><span className="min-w-0 break-words">{v || ''}</span></div>;
// A heading with nothing under it is not printed: the sheet shows only what the doctor wrote.
function Section({ label, text }: { label: string; text: string }) {
  if (!text.trim()) return null;
  return (
    <section className="keep mt-3">
      <h3 className="border-b border-black pb-1 text-[10pt] font-bold uppercase tracking-wider">{label}</h3>
      <div className="min-h-[8mm] whitespace-pre-wrap break-words pt-1.5 text-[11pt] leading-loose">{text}</div>
    </section>
  );
}

export function PrescriptionDocument({ clinic, rx, patient, imageUrl }: { clinic: ClinicProfile; rx: Prescription; patient: Pick<Patient, 'name' | 'patientId' | 'age' | 'sex' | 'phone'>; imageUrl: (imageId: string) => string }) {
  return (
    <article className="paper flex flex-col text-[10.5pt] print:min-h-[262mm]" aria-label="Prescription">
      <Letterhead clinic={clinic} big />
      <div className="keep mt-4 grid grid-cols-2 gap-x-5 gap-y-3 text-[10.5pt] print:grid-cols-[1.35fr_1.2fr_0.95fr] sm:grid-cols-[1.35fr_1.2fr_0.95fr]">
        <Cell k="Name:" v={patient.name} /><Cell k="Age / Sex:" v={[patient.age, patient.sex].filter(Boolean).join(' / ')} /><Cell k="Date:" v={fdate(rx.rxDate)} />
        <Cell k="Patient ID:" v={patient.patientId} /><Cell k="Contact:" v={patient.phone} /><Cell k="Rx No.:" v={rx.rxId} />
        {rx.bp.trim() && <Cell k="B.P.:" v={rx.bp} />}{rx.vitals.trim() && <div className="col-span-2"><Cell k="Other vitals:" v={rx.vitals} /></div>}
      </div>
      <Section label="History" text={rx.history} />
      <Section label="O/E (clinical examination)" text={rx.examination} />
      <Section label="Diagnosis" text={rx.diagnosis} />
      <Section label="Physiotherapy treatment" text={[rx.treatmentPlan, rx.exercises && `Exercises / instructions:\n${rx.exercises}`].filter(Boolean).join('\n\n')} />
      <Section label="Advice" text={[rx.advice, rx.followUpOn && `Follow-up: ${fdate(rx.followUpOn)}`].filter(Boolean).join('\n\n')} />
      {rx.images.length > 0 && (
        <section className="keep mt-2.5">
          <h3 className="border-b border-black pb-0.5 text-[9.5pt] font-bold uppercase tracking-wider">Attached photographs</h3>
          <div className="mt-2 grid grid-cols-2 gap-3">
            {rx.images.map((im) => <figure key={im.imageId} className="keep m-0"><img src={imageUrl(im.imageId)} alt={im.caption || 'Clinical photograph'} className="max-h-[52mm] w-full border border-black/50 object-contain" />{im.caption && <figcaption className="mt-0.5 text-[9pt]">{im.caption}</figcaption>}</figure>)}
          </div>
        </section>
      )}
      <div className="keep mt-auto pt-3">
        <div className="flex justify-end"><div className="w-[68mm] max-w-full text-center text-[10pt]"><div className="h-[8mm] border-b border-black" /><div className="mt-1 font-semibold">{rx.treatingPhysio || 'Treating physiotherapist'}</div></div></div>
        <Footer clinic={clinic} rich />
      </div>
    </article>
  );
}

// The invoice prints as the clinic's receipt-book slip: a little under half an A4 sheet (so two fit on one page), every field filled from the saved record.
// It says RECEIPT ("received with thanks") only when money was actually received; otherwise it is an INVOICE for the amount due.
const Line = ({ k, v }: { k?: string; v: ReactNode }) => <div className="flex min-h-[7mm] items-start gap-2">{k && <span className="shrink-0 pt-[2mm]">{k}</span>}<span className="min-w-0 flex-1 break-words border-b border-dotted border-black px-1 pt-[2mm] font-semibold">{v || '\u00a0'}</span></div>;
// What the bill is for, one entry per printed line. The invoice's note is part of the first line (there is no separate Note line):
// "<note>, from <date> to <date>, <n> days × <rate>" (a single day prints "on <date>"). Without a note the service name takes its place.
export function onAccountOf(inv: Invoice): string[] {
  const note = inv.notes.replace(/\s+/g, ' ').trim().replace(/[.,;]+$/, '');
  const items = inv.lines.map((l, i) => (i === 0 && inv.sessionFrom
    ? `${note || l.description}, ${inv.sessionFrom === inv.sessionTo ? `on ${fdate(inv.sessionFrom)}` : `from ${fdate(inv.sessionFrom)} to ${fdate(inv.sessionTo)}`}, ${l.qty} day${l.qty === 1 ? '' : 's'} × ${rs(l.unitPaise)}`
    : `${i === 0 && note ? `${note}, ` : ''}${l.description} (${l.qty} × ${rs(l.unitPaise)})`));
  if (inv.discountPaise > 0) items.push(`Less discount ${rs(inv.discountPaise)}`);
  if (inv.taxPaise > 0) items.push(`${inv.taxLabel || 'Tax'} (${inv.taxRateBp / 100}%) ${rs(inv.taxPaise)}`);
  return items;
}
type InvoiceProps = { clinic: ClinicProfile; inv: Invoice; patient: Pick<Patient, 'name' | 'patientId'>; printedBy?: string };
// Two different invoices on one A4 sheet: the cutting line falls exactly at the middle of the paper (148.5mm less the 10mm print margin).
export function InvoicePairDocument({ clinic, printedBy, slips }: { clinic: ClinicProfile; printedBy?: string; slips: Array<Pick<InvoiceProps, 'inv' | 'patient'>> }) {
  return (
    <div className="paper receipt">
      {slips.map((s, i) => <div key={s.inv.invoiceNo} className={i === 0 ? 'keep min-h-[138.5mm] border-b border-dashed border-black/60 pb-3' : 'keep pt-[10mm]'}><InvoiceDocument clinic={clinic} printedBy={printedBy} {...s} bare /></div>)}
    </div>
  );
}
// bare: only the slip, for use inside a sheet that already has its own paper and cutting line
export function InvoiceDocument({ clinic, inv, patient, printedBy, bare }: InvoiceProps & { bare?: boolean }) {
  const isVoid = inv.status === 'void';
  const received = !isVoid && inv.paidPaise > 0;
  const amount = received ? inv.paidPaise : inv.totalPaise;
  const words = amountInWords(amount);
  const live = inv.payments.filter((p) => !p.voided);
  const doctor = clinic.clinicians.find((c) => c.name.trim().toLowerCase() === inv.createdBy.trim().toLowerCase())?.name || '';
  const items = onAccountOf(inv);
  return (
    <article className={`${bare ? '' : 'paper receipt '}relative text-[10pt]`} aria-label={received ? 'Receipt' : 'Invoice'}>
      <div className={`flex min-h-[118mm] flex-col${bare ? '' : ' border-b border-dashed border-black/60 pb-3'}`}>
        <header className="keep flex items-center justify-center gap-3 text-center">
          <img src={`/brand/gkp-cross.png?v=${BRAND_V}`} alt="" className="h-[11mm] w-auto shrink-0" />
          <h1 className="font-display text-[17pt] font-bold uppercase leading-none tracking-wide">{clinic.name}</h1>
        </header>
        <div className="mt-1 text-center text-[9pt] font-semibold leading-snug">Address: {clinic.address}{clinic.phones.length > 0 && <><br />Mobile: {clinic.phones.join(', ')}</>}</div>
        <div className="keep mt-1.5 text-center"><span className="inline-block rounded border-2 border-black px-3 py-0.5 text-[10pt] font-bold uppercase tracking-[0.2em]">{isVoid ? 'Void' : received ? 'Receipt' : 'Invoice'}</span></div>
        <div className="mt-2 flex items-end justify-between gap-4"><span>{received ? 'Receipt' : 'Invoice'} No.: <b>{inv.invoiceNo}</b></span><span>Date: <b>{fdate(inv.date)}</b></span></div>
        <Line k={received ? 'Received with thanks from' : 'Amount due from'} v={`${patient.name} (${patient.patientId})`} />
        <Line k="Rupees (in words)" v={words?.replace(/ Rupees?(?= )/, '')} />
        <Line k="On account of" v={items[0]} />
        {items.slice(1).map((t, i) => <Line key={i} v={t} />)}
        {received && <Line k="Paid by" v={live.map((p) => `${p.method}${p.reference ? ` (${p.reference})` : ''} ${rs(p.amountPaise)} on ${fdate(p.paidOn)}`).join(', ')} />}
        {isVoid && <p className="mt-2 font-bold">This invoice has been voided{inv.voidReason ? `: ${inv.voidReason}` : ''}. It is not a valid receipt.</p>}
        <div className="keep mt-auto flex items-end justify-between gap-4 pt-4">
          <div>
            {/* only when the whole bill is settled: a part payment never gets the stamp */}
            {received && inv.paymentStatus === 'paid' && <div className="mb-[4mm] ml-[6mm]"><span aria-label="Paid in full" className="inline-block -rotate-[8deg] rounded-md border-[3px] border-double border-[#1e3a8a] px-4 py-0.5 font-display text-[18pt] font-bold uppercase leading-tight tracking-[0.18em] text-[#1e3a8a] [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">Paid</span></div>}
            <div className="inline-flex items-stretch border-2 border-black text-[12pt] font-bold"><span className="bg-black px-2 py-1 text-white [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">Rs.</span><span className="num min-w-[34mm] px-3 py-1">{rs(amount).replace('₹', '')}</span></div>
            {received && inv.balancePaise > 0 && <div className="mt-1 text-[9pt] font-semibold">Balance due: {rs(inv.balancePaise)} (bill total {rs(inv.totalPaise)})</div>}
          </div>
          <div className="w-[74mm] max-w-full text-center text-[9pt]">
            <div className="font-bold uppercase">{clinic.name}</div>
            <div className="h-[11mm] border-b border-black" />
            <div className="mt-1">Authorised Signatory</div>
            {doctor && <div className="font-semibold">{doctor}</div>}
            {printedBy && printedBy.trim().toLowerCase() !== doctor.toLowerCase() && <div className="text-[8pt]">Printed by: {printedBy}</div>}
          </div>
        </div>
      </div>
      {isVoid && <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center"><span className="-rotate-[18deg] border-[6px] border-black/25 px-8 py-2 font-display text-[54pt] font-bold tracking-widest text-black/20">VOID</span></div>}
    </article>
  );
}

export function CollectionsDocument({ clinic, title, data, qr }: { clinic: ClinicProfile; title: string; data: Collections; qr: QrCollections | null }) {
  const head = 'border-y-2 border-black text-left text-[9.5pt] uppercase tracking-wide'; const row = 'keep border-b border-black/30 align-top';
  return (
    <article className="paper text-[10.5pt]" aria-label="Monthly collections">
      <Letterhead clinic={clinic} big />
      <div className="keep mt-2 text-center text-[12pt] font-bold uppercase tracking-[0.2em]">Collections: {title}</div>
      <table className="mt-3 w-full border-collapse">
        <thead><tr className={head}><th className="py-1.5">Doctor</th><th className="w-24 py-1.5 text-right">Payments</th><th className="w-36 py-1.5 text-right">Net collected</th></tr></thead>
        <tbody>{data.doctors.map((d) => <tr key={d.name} className={row}><td className="py-1.5">{d.name}</td><td className="num py-1.5 text-right">{d.count}</td><td className="num py-1.5 text-right">{rs(d.amountPaise)}</td></tr>)}
          <tr className="keep border-b-2 border-black font-bold"><td className="py-1.5">Total</td><td className="num py-1.5 text-right">{data.rows.length}</td><td className="num py-1.5 text-right">{rs(data.totalPaise)}</td></tr></tbody>
      </table>
      {qr && qr.doctors.length > 0 && <div className="keep mt-3 text-[10pt]"><b>Appointment payments by UPI QR (separate, not included above):</b> {qr.doctors.map((d) => `${d.name} ${rs(d.amountPaise)}`).join(' · ')}</div>}
      {data.rows.length > 0 && <table className="mt-4 w-full border-collapse text-[9.5pt]">
        <thead><tr className={head}><th className="py-1">Date</th><th className="py-1">Invoice</th><th className="py-1">Patient</th><th className="py-1">Doctor</th><th className="py-1">Method</th><th className="py-1 text-right">Amount</th></tr></thead>
        <tbody>{data.rows.map((r) => <tr key={r.paymentId} className={row}><td className="py-1 pr-2">{fdate(r.paidOn)}</td><td className="py-1 pr-2">{r.invoiceNo}</td><td className="py-1 pr-2">{r.patientName}</td><td className="py-1 pr-2">{r.doctor}</td><td className="py-1 pr-2">{r.method}</td><td className="num py-1 text-right">{rs(r.amountPaise)}</td></tr>)}</tbody>
      </table>}
    </article>
  );
}

// The expense register on paper: S.No, date, spending for, amount, signature. Headings repeat on every page and a row is never split.
export function ExpensesDocument({ clinic, title, data, signatureSrc }: { clinic: ClinicProfile; title: string; data: ExpenseMonth; signatureSrc: (expenseId: string) => string }) {
  const cell = 'border border-black px-1.5 py-1 align-middle [@media_screen_and_(max-width:640px)]:px-0.5';
  return (
    <article className="paper text-[10.5pt]" aria-label="Expense register">
      <Letterhead clinic={clinic} big />
      <div className="keep mt-2 text-center text-[12pt] font-bold uppercase tracking-[0.2em]">Expenses: {title}</div>
      <table className="mt-3 w-full table-fixed border-collapse text-[10pt] [@media_screen_and_(max-width:640px)]:text-[10px]">
        <colgroup><col style={{ width: '8%' }} /><col style={{ width: '19%' }} /><col style={{ width: '33%' }} /><col style={{ width: '18%' }} /><col style={{ width: '22%' }} /></colgroup>
        <thead><tr className="text-left uppercase">{['S.No', 'Date', 'Spending for', 'Amount', 'Signature'].map((h) => <th key={h} className={`${cell} font-bold ${h === 'Amount' ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
        <tbody>
          {data.rows.map((x) => (
            <tr key={x.expenseId} className="keep">
              <td className={`${cell} num text-center`}>{x.serialNo}</td>
              <td className={`${cell} whitespace-nowrap`}>{fdate(x.date)}</td>
              <td className={`${cell} break-words`}><span className={x.cancelled ? 'line-through' : undefined}>{x.spentOn}</span>{x.cancelled && <div className="text-[8.5pt] font-bold">Cancelled: {x.cancelReason}</div>}</td>
              <td className={`${cell} num text-right ${x.cancelled ? 'line-through' : ''}`}>{rs(x.amountPaise)}</td>
              <td className={`${cell} text-center`}>{x.hasSignature && <img src={signatureSrc(x.expenseId)} alt={`Signature of ${x.signedBy}`} className="mx-auto h-[11mm] max-w-full object-contain" />}<div className="text-[8.5pt] leading-tight">{x.signedBy}</div></td>
            </tr>
          ))}
          {data.rows.length > 0 && <tr className="keep font-bold"><td className={cell} colSpan={3}>Total ({data.count} {data.count === 1 ? 'entry' : 'entries'})</td><td className={`${cell} num text-right`}>{rs(data.totalPaise)}</td><td className={cell} /></tr>}
        </tbody>
      </table>
      {!data.rows.length && <p className="mt-3 text-center">No expenses recorded in this month.</p>}
    </article>
  );
}

// The daily payment book on paper, for one month: date, patient, paid by, doctor, amount. Cancelled lines stay, struck through, and are left out of the total.
export function DailyPaymentsDocument({ clinic, title, data }: { clinic: ClinicProfile; title: string; data: DailyPaymentList }) {
  const cell = 'border border-black px-1.5 py-1 align-middle [@media_screen_and_(max-width:640px)]:px-0.5';
  const methods = Object.entries(data.byMethod).map(([m, p]) => `${m} ${rs(p)}`).join(' · ');
  return (
    <article className="paper text-[10.5pt]" aria-label="Daily payments">
      <Letterhead clinic={clinic} big />
      <div className="keep mt-2 text-center text-[12pt] font-bold uppercase tracking-[0.2em]">Daily payments: {title}</div>
      <table className="mt-3 w-full table-fixed border-collapse text-[10pt] [@media_screen_and_(max-width:640px)]:text-[10px]">
        <colgroup><col style={{ width: '15%' }} /><col style={{ width: '33%' }} /><col style={{ width: '13%' }} /><col style={{ width: '22%' }} /><col style={{ width: '17%' }} /></colgroup>
        <thead><tr className="text-left uppercase">{['Date', 'Patient', 'Paid by', 'Doctor', 'Amount'].map((h) => <th key={h} className={`${cell} font-bold ${h === 'Amount' ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
        <tbody>
          {data.rows.map((x) => (
            <tr key={x.entryId} className="keep">
              <td className={`${cell} whitespace-nowrap`}>{fdate(x.date)}</td>
              <td className={`${cell} break-words`}><span className={x.cancelled ? 'line-through' : undefined}>{x.patientName}</span>{x.cancelled && <div className="text-[8.5pt] font-bold">Cancelled: {x.cancelReason}</div>}</td>
              <td className={cell}>{x.method}</td>
              <td className={`${cell} break-words`}>{x.doctor || 'Front desk / admin'}</td>
              <td className={`${cell} num text-right ${x.cancelled ? 'line-through' : ''}`}>{rs(x.amountPaise)}</td>
            </tr>
          ))}
          {data.rows.length > 0 && <tr className="keep font-bold"><td className={cell} colSpan={4}>Total ({data.count} {data.count === 1 ? 'payment' : 'payments'}){methods ? ` · ${methods}` : ''}</td><td className={`${cell} num text-right`}>{rs(data.totalPaise)}</td></tr>}
        </tbody>
      </table>
      {!data.rows.length && <p className="mt-3 text-center">No payments recorded in this month.</p>}
    </article>
  );
}

// The staff attendance register for one month on A4 landscape: one line per person, one column per day (Sundays shaded), totals at the end,
// a key and two signature lines. It uses the patient register's print styles (rp-*), so both registers look the same on paper.
export function StaffAttendanceDocument({ clinic, title, data, printedOn }: { clinic: ClinicProfile; title: string; data: StaffMonth; printedOn: string }) {
  const wd = (d: string) => ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][new Date(`${d}T00:00:00Z`).getUTCDay()];
  const sun = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() === 0 ? 'sun' : '');
  const days = (r: StaffMonth['rows'][number]) => { const n = r.present + r.halfDay / 2; return Number.isInteger(n) ? String(n) : n.toFixed(1); };
  return (
    <article className="paper register-print staff-register" aria-label="Staff attendance register">
      <div className="rp-head">
        <div className="flex items-center gap-3">
          <img src={`/brand/gkp-logo-light.png?v=${BRAND_V}`} alt="" className="h-[11mm] w-auto" />
          <div><div className="rp-name">{clinic.name}</div><div className="rp-title">Staff attendance register · {title}</div></div>
        </div>
        <div className="rp-date">Printed {fdate(printedOn)}</div>
      </div>
      <table className="rp-table">
        <colgroup><col style={{ width: '36mm' }} />{data.days.map((d) => <col key={d} />)}<col style={{ width: '7mm' }} /><col style={{ width: '7mm' }} /><col style={{ width: '7mm' }} /><col style={{ width: '7mm' }} /><col style={{ width: '10mm' }} /></colgroup>
        <thead><tr>
          <th>Staff</th>
          {data.days.map((d) => <th key={d} className={`c ${sun(d)}`}>{wd(d)}<br />{Number(d.slice(8))}</th>)}
          <th className="c" title="Present">P</th><th className="c" title="Half day">H</th><th className="c" title="Absent">A</th><th className="c" title="Leave">L</th><th className="c">Days</th>
        </tr></thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.key}>
              <td className="b">{r.name}</td>
              {data.days.map((d) => { const c = r.cells[d]; return <td key={d} className={`c b ${sun(d)}`}>{c ? STAFF_GLYPH[c.status] : ''}</td>; })}
              <td className="c">{r.present}</td><td className="c">{r.halfDay}</td><td className="c">{r.absent}</td><td className="c">{r.leave}</td><td className="c b">{days(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!data.rows.length && <p className="mt-3 text-center">No staff on the list for this month.</p>}
      <p className="mt-2">Key: P Present · A Absent · H Half day (half a day worked) · L Leave · blank = not marked. Days = present days plus half of each half day. Sundays are shaded.</p>
      <div className="keep mt-10 flex justify-between gap-10">
        <div className="w-[70mm] border-t border-black pt-1 text-center">Prepared by</div>
        <div className="w-[70mm] border-t border-black pt-1 text-center">Checked by (doctor / admin)</div>
      </div>
    </article>
  );
}
