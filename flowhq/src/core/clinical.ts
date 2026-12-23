// Shapes shared by the server and the clinical screens: patient register, prescriptions, invoices, payments, visits.
import type { PaymentStatus } from './money';

export const SEXES = ['Male', 'Female', 'Other'] as const;
export const PATIENT_STATUSES = ['Active', 'Completed', 'Inactive'] as const;
export const PAYMENT_METHODS = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'] as const;
export const VISIT_STATUSES = ['Attended', 'Missed', 'Cancelled'] as const;
export type Sex = (typeof SEXES)[number];
export type PatientStatus = (typeof PATIENT_STATUSES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export interface Patient {
  patientId: string; serialNo: number; name: string; phone: string; address: string; age: string; sex: Sex | ''; referredBy: string; occupation: string;
  mainComplaint: string; registeredOn: string | null; status: PatientStatus; followUpOn: string | null; sourceLeadId: string; notes: string; createdAt: string | null;
}
export interface PatientRow extends Patient { billedPaise: number; paidPaise: number; outstandingPaise: number; latestVisit: string | null; attendance?: Record<string, VisitStatus> }
export interface PatientList { rows: PatientRow[]; total: number; page: number; pageSize: number; totals: { billedPaise: number; paidPaise: number; outstandingPaise: number } }

export interface RxImage { imageId: string; rxId: string; mime: string; bytes: number; caption: string; createdAt: string | null }
export interface Prescription {
  rxId: string; version: number; patientId: string; patientName: string; rxDate: string | null; treatingPhysio: string; bp: string; vitals: string; history: string; examination: string;
  diagnosis: string; treatmentPlan: string; exercises: string; advice: string; followUpOn: string | null; createdAt: string | null; createdBy: string; images: RxImage[];
}
export type PrescriptionInput = Omit<Prescription, 'rxId' | 'version' | 'patientName' | 'createdAt' | 'createdBy' | 'images'> & { rxId?: string; baseVersion?: number };

export interface InvoiceLine { lineNo: number; description: string; qty: number; unitPaise: number; totalPaise: number }
export interface Payment { paymentId: string; invoiceNo: string; patientId: string; paidOn: string | null; amountPaise: number; method: PaymentMethod; reference: string; notes: string; voided: boolean; voidReason: string; createdAt: string | null; createdBy: string }
export interface Invoice {
  invoiceNo: string; patientId: string; patientName: string; date: string | null; status: 'issued' | 'void'; subtotalPaise: number; discountPaise: number; taxLabel: string; taxRateBp: number; taxPaise: number;
  totalPaise: number; paidPaise: number; balancePaise: number; paymentStatus: PaymentStatus; notes: string; voidReason: string; createdAt: string | null; createdBy: string; lines: InvoiceLine[]; payments: Payment[];
  sessionFrom: string | null; sessionTo: string | null;   // treatment period; when set, the first line is the per-day charge
}
export const MAX_SESSION_DAYS = 366;
// calendar days from one YYYY-MM-DD to another, counting both; 0 when either is missing or the end is before the start
export function daysInclusive(from: string, to: string): number {
  const n = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
  return n > 0 ? n : 0;
}
export interface InvoiceInput { sessionFrom?: string; sessionTo?: string; patientId: string; doctor?: string; date: string; lines: Array<{ description: string; qty: number; unitPaise: number }>; discountPaise: number; applyTax: boolean; notes: string; idemKey: string;
  payment?: { amountPaise: number; method: PaymentMethod; reference: string; paidOn: string } }

// ---- money received in one calendar month, by payment date. Voided payments are never counted (net).
export const OTHER_COLLECTOR = 'Other (front desk / admin)';
export interface CollectionRow { paymentId: string; paidOn: string; invoiceNo: string; patientId: string; patientName: string; doctor: string; method: PaymentMethod; reference: string; amountPaise: number }
export interface Collections { month: string; totalPaise: number; doctors: Array<{ name: string; count: number; amountPaise: number; byMethod: Partial<Record<PaymentMethod, number>> }>; rows: CollectionRow[] }
// appointment payments by UPI QR (Payment Management): a separate record, never added to the invoice totals
export interface QrCollections { month: string; totalPaise: number; doctors: Array<{ name: string; count: number; amountPaise: number }> }

export interface Visit { patientId: string; date: string; status: VisitStatus; notes: string }
export interface VisitWeek { weekStart: string; days: string[]; rows: Array<{ patientId: string; name: string; phone: string; cells: Record<string, { status: VisitStatus; notes: string } | null> }> }

// ---- staff attendance (the clinic's own people, not patients). Stored in the optional Staff_Attendance table.
export const STAFF_STATUSES = ['Present', 'Absent', 'Half day', 'Leave'] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];
export const STAFF_GLYPH: Record<StaffStatus, string> = { Present: 'P', Absent: 'A', 'Half day': 'H', Leave: 'L' };   // the one-letter mark used in the register grids, the CSV and on paper
export interface StaffMark { status: StaffStatus; notes: string }   // no clock times: a day is only Present, Absent, Half day or Leave
export interface StaffWeek {
  weekStart: string; days: string[]; today: string;
  canMarkOthers: boolean;                                          // false for a doctor's own login: it sees and marks only itself
  canManageTeam: boolean;                                          // add / remove people by name (admin and front desk)
  lockPasswordSet: boolean;                                        // false: marked days are locked for everyone until an admin sets the edit password
  canSetLockPassword: boolean;                                     // admins only
  // former: no longer on the team list, kept because they have marks in this week. removable: someone added by name on the page (logins and doctors are not)
  rows: Array<{ key: string; name: string; isMe: boolean; former: boolean; removable: boolean; cells: Record<string, StaffMark | null> }>;
}
export interface StaffMonth {
  month: string;   // YYYY-MM
  days: string[];  // every date of the month, in order (YYYY-MM-DD)
  today: string;   // the clinic's today, so a register can tell a day not yet come from a day nobody marked
  // cells: each day's mark (null = not marked), for the month register on screen, on paper and in the CSV
  rows: Array<{ key: string; name: string; present: number; halfDay: number; absent: number; leave: number; cells: Record<string, StaffMark | null> }>;
}
// A day that already has a mark is locked: changing or clearing it needs editPassword (the first mark of a day does not)
export interface StaffMarkInput { staffKey: string; date: string; status: StaffStatus | null; notes?: string; editPassword?: string }
export interface StaffMember { key: string; name: string }

// ---- invoices and prescriptions on WhatsApp (private link, sent by n8n through W12)
export const LINK_DAYS = 30;
export type DocType = 'invoice' | 'prescription';
export interface DocumentStatus {
  enabled: boolean; canSwitch: boolean;                              // the clinic-wide switch; only an admin turns it
  patientId: string; consent: boolean; phone: string;                // phone: masked
  blocker: string;                                                   // why it cannot be sent to this patient ('' = it can)
  paused: boolean; quietHours: boolean; linkLive: boolean;
  last: { status: 'pending' | 'sent' | 'failed' | 'cancelled'; error: string; sentAt: string | null; createdAt: string | null; createdBy: string; revoked: boolean } | null;
}
export interface DocumentOutboxItem { link_id: string; clinic: string; phone: string; template: string; template_params: { name: string; clinic_name: string; link: string }; message_text: string }
export type SharedDocument = { clinic: ClinicProfile; patient: Pick<Patient, 'name' | 'patientId' | 'age' | 'sex' | 'phone'> } & ({ type: 'invoice'; invoice: Invoice } | { type: 'prescription'; prescription: Prescription });

// ---- clinic expenses: a register that is only ever added to. A wrong entry is cancelled (it stays, struck through), never edited or deleted.
export const MAX_SIGNATURE_BYTES = 200 * 1024;
export interface Expense {
  expenseId: string; serialNo: number; date: string; spentOn: string; amountPaise: number; signedBy: string; hasSignature: boolean;
  cancelled: boolean; cancelReason: string; cancelledBy: string; cancelledAt: string | null; createdBy: string; createdAt: string | null;
}
export interface ExpenseMonth { month: string; today: string; canCancel: boolean; totalPaise: number; count: number; rows: Expense[] }   // totals leave cancelled entries out
export interface ExpenseInput { date: string; spentOn: string; amountPaise: number; signedBy: string; signature: string; idemKey: string }   // signature: a PNG data URL

// ---- daily payments: money a doctor takes from a patient day by day, without an invoice (one line per payment). Kept apart from invoices:
// never added to the invoice totals, Monthly collections or the patient register's dues. Only added to; a wrong line is cancelled (it stays, struck through).
export interface DailyPayment {
  entryId: string; date: string; patientId: string; patientName: string; amountPaise: number; method: PaymentMethod; doctor: string; notes: string;
  cancelled: boolean; cancelReason: string; cancelledBy: string; cancelledAt: string | null; createdBy: string; createdAt: string | null;
  invoiceNo: string; paymentId: string;   // set when this money settles an invoice (taken on the invoice, or "settle invoice" here): the two stay linked
  hasProof: boolean;                      // a photo of the payment (UPI screen, cheque, receipt) is attached
  canCancel: boolean;   // for the person looking: an admin always; whoever entered it, on the day they entered it (a line linked to an invoice: admin only)
  canAddProof: boolean; // the same people may attach or replace the photo
}
// One month, a date range (a day or a week), or one patient's whole history. Every total leaves cancelled lines out.
export interface DailyPaymentList {
  month: string | null; from: string | null; to: string | null; patientId: string | null; today: string; totalPaise: number; count: number;
  byMethod: Partial<Record<PaymentMethod, number>>;
  doctors: Array<{ name: string; count: number; amountPaise: number }>;   // per doctor; empty for a doctor's own login
  rows: DailyPayment[];                                                     // oldest first
}
export interface DailyPaymentInput { date: string; patientId: string; amountPaise: number; method: PaymentMethod; notes: string; doctor?: string; idemKey: string; settleInvoice?: string }   // settleInvoice: also record it as a payment on that invoice
export const MAX_PROOF_BYTES = 5 * 1024 * 1024;   // a payment photo; the page shrinks it on the phone first (normally well under 1 MB)
// What copying the invoice payments into the daily payment book would do (or did). Dry run unless applied.
export interface BookSync {
  applied: boolean;
  copy: Array<{ paymentId: string; invoiceNo: string; patientId: string; date: string; amountPaise: number; method: PaymentMethod }>;
  skipped: Array<{ paymentId: string; invoiceNo: string; patientId: string; date: string; amountPaise: number; looksLike: string }>;   // looksLike: the daily line it seems to be already
  cancel: Array<{ entryId: string; paymentId: string }>;   // copies whose invoice payment was voided later
  alreadyLinked: number;
}

export interface PatientProfile { patient: PatientRow; prescriptions: Prescription[]; invoices: Invoice[]; payments: Payment[]; visits: Visit[] }

export interface ClinicProfile {
  name: string; tagline: string; address: string; phones: string[]; timings: string; runBy: string;
  clinicians: Array<{ name: string; qualifications: string; regNo: string; mobile: string; title?: string }>;   // title: printed after the name on the letterhead only, e.g. "(PT)"
  tax: { label: string; ratePercent: number } | null;
}

// The doctor's overview for the dashboard (computed from the clinic records; nothing here is stored).
// Every tile: its value for the chosen range, the same measure for the period just before it (null when the records
// do not reach back that far, or the measure has no history), and one value per day for the last 7 days.
export type TileKey = 'seen' | 'followUps' | 'active' | 'newPatients' | 'prescriptions' | 'collected' | 'outstanding' | 'visits';
export interface DoctorTile { value: number; previous: number | null; series: number[] }
export interface DoctorSummary {
  today: string; days: number; seriesDays: string[];
  tiles: Record<TileKey, DoctorTile>;
  collectedTodayPaise: number;
  followUps: Array<{ patientId: string; name: string; phone: string; complaint: string; followUpOn: string; overdueDays: number }>;
  todaysVisits: Array<{ patientId: string; name: string; status: VisitStatus }>;
  recentPrescriptions: Array<{ rxId: string; patientId: string; patientName: string; rxDate: string | null; diagnosis: string }>;
  owing: Array<{ patientId: string; name: string; outstandingPaise: number }>;
  attendance: Array<{ date: string; attended: number }>;
  byDoctor?: Array<{ name: string; outstandingPaise: number; collectedPaise: number; prescriptions: number }>;   // admin only, when not looking at one doctor
}
