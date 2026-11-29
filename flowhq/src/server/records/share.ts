// Sending an invoice or a prescription to the patient's WhatsApp. FLOW HQ sends nothing itself: it keeps a queue, n8n (workflow group W17) asks for it
// every minute and sends through W12, the only sender, using an approved template that carries a private link.
// Every patient is included (owner's decision): queued whenever the clinic switch is on, the number is valid, the patient has not opted out and staff have
// not switched sending off for that patient.
// The link is signed (nobody can guess or alter one), expires, and can be switched off. It is never written to the inbox or the logs.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Invoice, Prescription, Patient, DocType, DocumentStatus, SharedDocument, DocumentOutboxItem } from '../../core/clinical';
import { LINK_DAYS } from '../../core/clinical';
import type { GristClient, GristRecord } from '../grist';
import { normalizePhone } from '../adapters/autopilot/shared';
import { bad, Mutex, maxSeq, pad } from './ids';
import type { Actor, RecordsService, Scope } from './service';
import { DOC_CONSENT, DOC_LINKS, RT } from './schema';

export const SWITCH_KEY = 'auto_send_documents';   // Settings row: 'on' = send documents automatically
const MAX_ATTEMPTS = 5;
const PENDING_MAX_MS = 24 * 3600 * 1000;          // a message that could not go out for a day is given up on, never sent late
const TEMPLATE: Record<DocType, string> = { invoice: 'invoice_ready', prescription: 'prescription_ready' };
const NOUN: Record<DocType, string> = { invoice: 'Invoice', prescription: 'Prescription' };

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const iso = (v: unknown) => (typeof v === 'number' && v > 0 ? new Date(v * 1000).toISOString() : null);
const quietIST = (ms: number) => { const h = new Date(ms + 5.5 * 3600 * 1000).getUTCHours(); return h >= 21 || h < 8; };   // W12 enforces the same rule again
const mask = (phone: string) => (phone ? `••••••${phone.slice(-4)}` : '');

export interface ShareDeps {
  records: RecordsService; leadsTable: string; clinicName: () => string; now?: () => number;
}
export interface LinkSigner { secret: string; workspace: string; publicUrl: string }

interface Link { rowId: number; linkId: string; docType: DocType; docNo: string; patientId: string; status: string; error: string; attempts: number; sentAt: number; expiresAt: number; revoked: boolean; createdAt: number; createdBy: string }

export class DocumentSender {
  private lock = new Mutex();
  constructor(private grist: GristClient, private docId: string, private o: ShareDeps) {}
  private now() { return this.o.now ? this.o.now() : Date.now(); }
  private ts() { return Math.floor(this.now() / 1000); }
  private rows(t: string) { return this.grist.records(this.docId, t); }
  private patch(t: string, id: number, fields: Record<string, unknown>) { return this.grist.update(this.docId, t, [{ id, fields: fields as never }]); }
  private add(t: string, fields: Record<string, unknown>) { return this.grist.add(this.docId, t, [fields as never]); }
  private async audit(who: string, action: string, record: string, summary: string) {
    try { await this.add(RT.audit, { At: this.ts(), User: who, Action: action, Record: record, Summary: summary.slice(0, 200) }); }
    catch { console.error(`FLOW HQ: audit entry not written (${action} ${record})`); }
  }
  private toLink(r: GristRecord): Link {
    const f = r.fields;
    return { rowId: r.id, linkId: s(f.Link_ID), docType: s(f.Doc_Type) === 'prescription' ? 'prescription' : 'invoice', docNo: s(f.Doc_No), patientId: s(f.Patient_ID), status: s(f.Send_Status), error: s(f.Send_Error), attempts: n(f.Attempts),
      sentAt: n(f.Sent_At), expiresAt: n(f.Expires_At), revoked: f.Revoked === true, createdAt: n(f.Created_At), createdBy: s(f.Created_By) };
  }
  private async links() { return (await this.rows(DOC_LINKS)).filter((r) => s(r.fields.Link_ID)).map((r) => this.toLink(r)); }

  // ------------------------------------------------------------------ clinic switch, and the per-patient off switch
  async enabled(): Promise<boolean> { return (await this.rows('Settings')).some((r) => s(r.fields.Key).trim() === SWITCH_KEY && s(r.fields.Value).trim().toLowerCase() === 'on'); }
  setEnabled(on: boolean, a: Actor): Promise<void> {
    return this.lock.run(async () => {
      if (a.role !== 'admin') throw bad('forbidden', 'Only an admin can turn automatic sending on or off', 403);
      const row = (await this.rows('Settings')).find((r) => s(r.fields.Key).trim() === SWITCH_KEY);
      if (row) await this.patch('Settings', row.id, { Value: on ? 'on' : 'off' }); else await this.add('Settings', { Key: SWITCH_KEY, Value: on ? 'on' : 'off' });
      if (!on) for (const l of (await this.links()).filter((x) => x.status === 'pending')) await this.patch(DOC_LINKS, l.rowId, { Send_Status: 'cancelled', Send_Error: 'automatic sending was turned off' });   // nothing stale goes out later
      await this.audit(a.email, 'whatsapp.switch', SWITCH_KEY, on ? 'automatic sending on' : 'automatic sending off');
    });
  }
  // No row = send (the default). A row with Agreed off = this patient is not to be sent anything.
  async consent(patientId: string): Promise<boolean> { return !(await this.rows(DOC_CONSENT)).some((r) => s(r.fields.Patient_ID) === patientId && r.fields.Agreed !== true); }
  setConsent(patientId: string, agreed: boolean, a: Actor): Promise<void> {
    return this.lock.run(async () => {
      await this.patientOf(patientId);
      const rows = (await this.rows(DOC_CONSENT)).filter((r) => s(r.fields.Patient_ID) === patientId);
      if (!rows.length && agreed) return;
      if (rows.length && rows.every((r) => (r.fields.Agreed === true) === agreed)) return;
      const fields = { Agreed: agreed, Updated_At: this.ts(), Updated_By: a.email };
      if (rows.length) for (const r of rows) await this.patch(DOC_CONSENT, r.id, fields); else await this.add(DOC_CONSENT, { Patient_ID: patientId, ...fields });
      if (!agreed) for (const l of (await this.links()).filter((x) => x.patientId === patientId && x.status === 'pending')) await this.patch(DOC_LINKS, l.rowId, { Send_Status: 'cancelled', Send_Error: 'sending was switched off for this patient' });
      await this.audit(a.email, 'whatsapp.consent', patientId, agreed ? 'documents on WhatsApp switched on' : 'documents on WhatsApp switched off');
    });
  }

  // ------------------------------------------------------------------ who may be written to
  private async patientOf(patientId: string): Promise<Patient> {
    const p = await this.o.records.profile(patientId);
    if (!p) throw bad('unknown_patient', 'Patient not found', 404);
    return p.patient;
  }
  private async samePhone(table: string, flag: string, phone: string): Promise<boolean> {
    try { return (await this.rows(table)).some((r) => r.fields[flag] === true && normalizePhone(s(r.fields.Phone)).phone === phone); }
    catch { throw bad('unreadable', 'Could not check whether this patient opted out, so nothing is sent', 502); }   // fail closed
  }
  // Why a document may not be sent to this patient right now ('' = it may). `phone` is the normalised number.
  private async blocker(patientId: string): Promise<{ reason: string; phone: string; patient: Patient }> {
    const patient = await this.patientOf(patientId);
    const p = normalizePhone(patient.phone || '');
    const phone = p.valid && p.phone ? p.phone : '';
    let reason = '';
    if (!phone) reason = 'no valid mobile number';
    else if (await this.samePhone(this.o.leadsTable, 'Opted_Out', phone)) reason = 'the patient opted out of WhatsApp messages';
    else if (!(await this.consent(patientId))) reason = 'sending is switched off for this patient';
    return { reason, phone, patient };
  }
  private async document(type: DocType, no: string, scope?: Scope): Promise<{ patientId: string; invoice?: Invoice; rx?: Prescription }> {
    if (type === 'invoice') { const invoice = await this.o.records.getInvoice(no, scope); if (!invoice) throw bad('not_found', 'Invoice not found', 404); return { patientId: invoice.patientId, invoice }; }
    const rx = await this.o.records.getPrescription(no, scope); if (!rx) throw bad('not_found', 'Prescription not found', 404);
    return { patientId: rx.patientId, rx };
  }

  // ------------------------------------------------------------------ queue
  private async create(type: DocType, no: string, patientId: string, who: string): Promise<void> {
    const all = await this.links();
    if (all.some((l) => l.docType === type && l.docNo === no && l.status === 'pending' && !l.revoked)) return;   // already waiting: never two in the queue for one document
    const linkId = `DOC-${pad(maxSeq(all.map((l) => l.linkId), 'DOC-') + 1)}`;
    await this.add(DOC_LINKS, { Link_ID: linkId, Doc_Type: type, Doc_No: no, Patient_ID: patientId, Send_Status: 'pending', Send_Error: '', Attempts: 0, Revoked: false, Expires_At: this.ts() + LINK_DAYS * 86400, Created_At: this.ts(), Created_By: who });
    await this.audit(who, 'whatsapp.queue', no, `${type} ${linkId}`);
  }
  // Called when a document has just been created. Quietly does nothing when it may not be sent; the screen explains why.
  autoQueue(type: DocType, no: string, a: Actor): Promise<boolean> {
    return this.lock.run(async () => {
      if (!(await this.enabled())) return false;
      const { patientId, invoice } = await this.document(type, no);
      if (invoice?.status === 'void' || (await this.links()).some((l) => l.docType === type && l.docNo === no)) return false;   // sent once, automatically
      if ((await this.blocker(patientId)).reason) return false;
      await this.create(type, no, patientId, a.email);
      return true;
    });
  }
  // The "Send" / "Send again" button.
  sendNow(type: DocType, no: string, a: Actor, scope?: Scope): Promise<void> {
    return this.lock.run(async () => {
      if (!(await this.enabled())) throw bad('sending_off', 'Automatic sending is off. An admin turns it on once Meta has approved the templates.', 409);
      const { patientId, invoice } = await this.document(type, no, scope);
      if (invoice?.status === 'void') throw bad('invoice_void', 'This invoice has been voided', 409);
      const b = await this.blocker(patientId);
      if (b.reason) throw bad('cannot_send', `Not sent: ${b.reason}`, 409);
      await this.create(type, no, patientId, a.email);
    });
  }
  // "Switch off the link": every link to this document stops working, and anything waiting is cancelled.
  stop(type: DocType, no: string, a: Actor, scope?: Scope): Promise<void> {
    return this.lock.run(async () => {
      await this.document(type, no, scope);
      for (const l of (await this.links()).filter((x) => x.docType === type && x.docNo === no && !x.revoked)) await this.patch(DOC_LINKS, l.rowId, { Revoked: true, ...(l.status === 'pending' ? { Send_Status: 'cancelled', Send_Error: 'switched off by staff' } : {}) });
      await this.audit(a.email, 'whatsapp.stop', no, `${type} links switched off`);
    });
  }
  async status(type: DocType, no: string, a: Actor, scope?: Scope): Promise<DocumentStatus> {
    const { patientId } = await this.document(type, no, scope);
    const [enabled, b, consent, links] = await Promise.all([this.enabled(), this.blocker(patientId), this.consent(patientId), this.links()]);
    const mine = links.filter((l) => l.docType === type && l.docNo === no).sort((x, y) => (x.linkId < y.linkId ? 1 : -1));
    const last = mine[0];
    const paused = b.phone ? await this.samePhone('Conversations', 'Automation_Paused', b.phone) : false;
    return { enabled, canSwitch: a.role === 'admin', patientId, consent, phone: mask(b.phone), blocker: b.reason, paused, quietHours: quietIST(this.now()),
      linkLive: mine.some((l) => !l.revoked && l.expiresAt * 1000 > this.now() && l.status !== 'cancelled'),
      last: last ? { status: last.status as 'pending' | 'sent' | 'failed' | 'cancelled', error: last.error, sentAt: iso(last.sentAt), createdAt: iso(last.createdAt), createdBy: last.createdBy, revoked: last.revoked } : null };
  }

  // ------------------------------------------------------------------ the link
  private mac(sign: LinkSigner, l: Link): string {
    return createHmac('sha256', `${sign.secret}:document-link`).update(`${sign.workspace}|${l.linkId}|${l.docType}|${l.docNo}|${l.createdAt}`).digest('base64url');
  }
  url(sign: LinkSigner, l: Link): string { return `${sign.publicUrl.replace(/\/+$/, '')}/d/${encodeURIComponent(sign.workspace)}/${l.linkId}.${this.mac(sign, l)}`; }

  // ------------------------------------------------------------------ n8n: what to send now, and what happened
  async outbox(sign: LinkSigner): Promise<DocumentOutboxItem[]> {
    return this.lock.run(async () => {
      if (!sign.publicUrl || !(await this.enabled()) || quietIST(this.now())) return [];
      const out: DocumentOutboxItem[] = [];
      for (const l of (await this.links()).filter((x) => x.status === 'pending' && !x.revoked).sort((x, y) => (x.linkId < y.linkId ? -1 : 1))) {
        if (out.length >= 10) break;
        const give = (status: 'failed' | 'cancelled', why: string) => this.patch(DOC_LINKS, l.rowId, { Send_Status: status, Send_Error: why });
        try {
          if (this.now() - l.createdAt * 1000 > PENDING_MAX_MS) { await give('failed', 'it could not be sent within 24 hours'); continue; }
          const doc = await this.document(l.docType, l.docNo);
          if (doc.invoice?.status === 'void') { await give('cancelled', 'the invoice was voided'); continue; }
          const b = await this.blocker(l.patientId);
          if (b.reason) { await give('cancelled', b.reason); continue; }
          if (await this.samePhone('Conversations', 'Automation_Paused', b.phone)) continue;   // a person has taken over this chat: wait
          out.push({ link_id: l.linkId, clinic: sign.workspace, phone: b.phone, template: TEMPLATE[l.docType],
            template_params: { name: b.patient.name.trim().split(/\s+/)[0] || 'there', clinic_name: this.o.clinicName(), link: this.url(sign, l) },
            message_text: `${NOUN[l.docType]} ${l.docNo} sent as a private link` });   // the link itself is not written to the inbox
        } catch (e) { console.error(`FLOW HQ: document ${l.linkId} not queued: ${(e as Error).message}`); }
      }
      return out;
    });
  }
  markSent(linkId: string, ok: boolean, error: string): Promise<void> {
    return this.lock.run(async () => {
      const l = (await this.links()).find((x) => x.linkId === linkId);
      if (!l) throw bad('not_found', 'No such message', 404);
      if (l.status === 'sent') return;                                       // already recorded
      if (ok) { await this.patch(DOC_LINKS, l.rowId, { Send_Status: 'sent', Send_Error: '', Sent_At: this.ts() }); await this.audit('n8n', 'whatsapp.sent', l.docNo, `${l.docType} ${l.linkId}`); return; }
      if (l.status !== 'pending') return;
      const attempts = l.attempts + 1;
      const why = error.replace(/\+?\d{8,}/g, '[number]').replace(/https?:\/\/\S+/g, '[link]').slice(0, 300) || 'WhatsApp did not accept it';
      await this.patch(DOC_LINKS, l.rowId, { Attempts: attempts, Send_Error: why, ...(attempts >= MAX_ATTEMPTS ? { Send_Status: 'failed' } : {}) });
    });
  }

  // ------------------------------------------------------------------ what the patient sees (no sign-in: the signed link is the only key)
  private async openLink(sign: LinkSigner, token: string): Promise<Link> {
    const gone = () => bad('link_unavailable', 'This link is not valid any more. Please ask the clinic to send it again.', 404);
    const m = /^(DOC-\d{6,})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) throw gone();
    const l = (await this.links()).find((x) => x.linkId === m[1]);
    if (!l) throw gone();
    const want = Buffer.from(this.mac(sign, l)); const got = Buffer.from(m[2]!);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw gone();
    if (l.revoked || l.expiresAt * 1000 <= this.now()) throw gone();
    return l;
  }
  async view(sign: LinkSigner, token: string): Promise<SharedDocument> {
    const l = await this.openLink(sign, token);
    const doc = await this.document(l.docType, l.docNo);
    if (doc.invoice?.status === 'void') throw bad('link_unavailable', 'This invoice was cancelled by the clinic.', 404);
    const p = await this.patientOf(doc.patientId);
    const patient = { name: p.name, patientId: p.patientId, age: p.age, sex: p.sex, phone: p.phone };
    const clinic = this.o.records.clinic();
    if (doc.invoice) return { type: 'invoice', clinic, patient, invoice: { ...doc.invoice, voidReason: '', payments: doc.invoice.payments.filter((x) => !x.voided).map((x) => ({ ...x, notes: '', voidReason: '' })) } };
    return { type: 'prescription', clinic, patient, prescription: doc.rx! };
  }
  async viewImage(sign: LinkSigner, token: string, imageId: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
    const l = await this.openLink(sign, token);
    return l.docType === 'prescription' ? this.o.records.readImage(l.docNo, imageId) : null;
  }
}
