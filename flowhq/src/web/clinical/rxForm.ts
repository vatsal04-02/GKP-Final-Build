// The prescription form's data and its pure helpers (kept apart from the page so they can be tested on their own).
import type { Prescription } from '@core/clinical';

export type Form = { patient: { id: string; name: string } | null; rxDate: string; treatingPhysio: string; bp: string; vitals: string; history: string; examination: string; diagnosis: string; treatmentPlan: string; exercises: string; advice: string; followUpOn: string };

export const blankForm = (today: string, patient: Form['patient'] = null): Form => ({ patient, rxDate: today, treatingPhysio: '', bp: '', vitals: '', history: '', examination: '', diagnosis: '', treatmentPlan: '', exercises: '', advice: '', followUpOn: '' });
// a saved sheet in the form: the old separate Exercises box is shown inside the treatment box
export const fromRx = (r: Prescription): Form => ({ patient: { id: r.patientId, name: r.patientName }, rxDate: r.rxDate || '', treatingPhysio: r.treatingPhysio, bp: r.bp, vitals: r.vitals, history: r.history, examination: r.examination, diagnosis: r.diagnosis, treatmentPlan: [r.treatmentPlan, r.exercises].filter(Boolean).join('\n\n'), exercises: '', advice: r.advice, followUpOn: r.followUpOn || '' });

// "Copy from last visit": on a NEW prescription, the patient's previous sheet fills the boxes that are still empty (never over what the doctor typed).
// BP, other vitals, the date and the follow-up are left alone: they belong to this visit.
const COPIED: Array<[keyof Form, string]> = [['history', 'history'], ['examination', 'examination'], ['diagnosis', 'diagnosis'], ['treatmentPlan', 'treatment'], ['advice', 'advice']];
export function copyFromLast(f: Form, last: Prescription): { form: Form; filled: string[] } {
  const src = fromRx(last); const form = { ...f }; const filled: string[] = [];
  for (const [k, label] of COPIED) if (!String(f[k] || '').trim() && String(src[k] || '').trim()) { (form as Record<string, unknown>)[k] = src[k]; filled.push(label); }
  return { form, filled };
}
export const lastPrescription = (list: Prescription[]): Prescription | null =>
  [...list].sort((a, b) => ((a.rxDate || '') === (b.rxDate || '') ? ((a.createdAt || '') < (b.createdAt || '') ? 1 : -1) : (a.rxDate || '') < (b.rxDate || '') ? 1 : -1))[0] || null;
