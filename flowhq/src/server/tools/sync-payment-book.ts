// Copies the payments taken on invoices into ONE clinic's daily payment book (Daily_Payments), so the book holds every rupee. Dry run unless --apply.
//   npm run sync-payment-book -- <clinic-slug>                          list what would be copied, and what is skipped as "looks already entered"
//   npm run sync-payment-book -- <clinic-slug> --apply                  copy them
//   npm run sync-payment-book -- <clinic-slug> --apply --include=PAY-000004,PAY-000009   also copy these skipped ones (after checking them)
// Safe to run again: a payment already in the book is never copied twice. Reads GRIST_BASE_URL, GRIST_API_KEY, GRIST_REGISTRY_DOC_ID
// (and FLOWHQ_CLINIC_FILE, FLOWHQ_TIMEZONE) from the environment. Prints no secrets and no patient names (only IDs and amounts).
import path from 'node:path';
import { GristClient } from '../grist';
import { loadClinicConfig } from '../clinic';
import { RecordsService } from '../records/service';

const [slug, ...flags] = process.argv.slice(2);
const apply = flags.includes('--apply');
const include = (flags.find((f) => f.startsWith('--include='))?.slice('--include='.length) || '').split(',').map((x) => x.trim()).filter(Boolean);
const { GRIST_BASE_URL: base, GRIST_API_KEY: key, GRIST_REGISTRY_DOC_ID: registry } = process.env;
if (!slug || !base || !key || !registry) { console.error('Usage: npm run sync-payment-book -- <clinic-slug> [--apply] [--include=PAY-000001,...]   (needs GRIST_BASE_URL, GRIST_API_KEY, GRIST_REGISTRY_DOC_ID)'); process.exit(2); }

const grist = new GristClient(base, key);
const reg = (await grist.records(registry, 'Clinics')).find((r) => String(r.fields.Clinic_Slug).trim() === slug);
const doc = reg ? String(reg.fields.Grist_Doc_ID || '').trim() : '';
if (!doc) { console.error(`No clinic "${slug}" with a Grist_Doc_ID in the registry`); process.exit(1); }

const clinic = loadClinicConfig(process.env.FLOWHQ_CLINIC_FILE || path.resolve('config/clinic.json'));
const svc = new RecordsService(grist, doc, { tz: process.env.FLOWHQ_TIMEZONE || 'Asia/Kolkata', clinic: () => clinic(slug, String(reg!.fields.Clinic_Name || slug)) });
const out = await svc.syncPaymentBook(apply, { email: 'system:sync-payment-book', name: 'Payment book sync', role: 'admin' }, include);

const rupees = (p: number) => `Rs ${(p / 100).toFixed(2)}`;
console.log(`Already in the book: ${out.alreadyLinked} invoice payment(s).`);
console.log(`${apply ? 'Copied' : 'Would copy'}: ${out.copy.length}`);
for (const c of out.copy) console.log(`  ${c.paymentId}  ${c.invoiceNo}  ${c.patientId}  ${c.date}  ${rupees(c.amountPaise)}  ${c.method}`);
console.log(`Skipped, looks already entered by hand: ${out.skipped.length}`);
for (const c of out.skipped) console.log(`  ${c.paymentId}  ${c.invoiceNo}  ${c.patientId}  ${c.date}  ${rupees(c.amountPaise)}  (same as ${c.looksLike})`);
if (out.cancel.length) { console.log(`${apply ? 'Cancelled' : 'Would cancel'} (their invoice payment was voided): ${out.cancel.length}`); for (const c of out.cancel) console.log(`  ${c.entryId}  from ${c.paymentId}`); }
if (!apply) console.log(out.copy.length || out.cancel.length ? 'Dry run only. Run again with --apply to do this. To also copy a skipped one, add --include=PAY-...' : 'Nothing to copy.');
else console.log('Done.');
