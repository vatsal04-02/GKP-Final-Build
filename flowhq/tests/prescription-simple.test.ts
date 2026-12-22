// The simpler prescription: one list of condition shortcuts with no condition shown twice, "Copy from last visit" filling only the empty
// boxes, and the printed sheet leaving out headings that have nothing under them. Synthetic data only.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ClinicProfile, Prescription } from '../src/core/clinical';
import { conditionChoices, sameCondition } from '../src/web/clinical/conditions';
import { blankForm, copyFromLast, lastPrescription } from '../src/web/clinical/rxForm';
import { PrescriptionDocument } from '../src/web/clinical/documents';

const rx = (over: Partial<Prescription> = {}): Prescription => ({ rxId: 'RX-000001', version: 1, patientId: 'GK-P-000001', patientName: 'Asha Rao', rxDate: '2026-12-16', treatingPhysio: 'Dr A', bp: '120/80', vitals: 'Pulse 72',
  history: 'Pain for 3 weeks', examination: 'Tender L4-L5', diagnosis: 'Lumbar strain', treatmentPlan: 'Hot pack, TENS', exercises: '', advice: 'Avoid lifting', followUpOn: '2026-12-20', createdAt: '2026-12-16T10:00:00.000Z', createdBy: 'a@test', images: [], ...over });

describe('condition shortcuts: one list, never the same condition twice', () => {
  it('knows when two names are the same condition', () => {
    expect(sameCondition('Knee osteoarthritis grade II', 'Knee osteoarthritis')).toBe(true);
    expect(sameCondition('Sciatica, L5-S1 radiculopathy', 'Sciatica')).toBe(true);
    expect(sameCondition('Adhesive capsulitis, right shoulder', 'Frozen shoulder (adhesive capsulitis)')).toBe(true);
    expect(sameCondition('Lumbar strain with muscle spasm', 'Low back pain')).toBe(false);
    expect(sameCondition('Knee osteoarthritis', 'Lumbar spondylosis')).toBe(false);
    expect(sameCondition('Tennis elbow (lateral epicondylitis)', "Golfer's elbow (medial epicondylitis)")).toBe(false);
  });

  it("the clinic's own conditions come first and push out the common names for the same condition", () => {
    const learned = ['Knee osteoarthritis grade II', 'Adhesive capsulitis, right shoulder', 'Sciatica, L5-S1 radiculopathy'];
    const c = conditionChoices(learned, '');
    expect(c.slice(0, 3)).toEqual(learned.map((name) => ({ name, learned: true })));
    const names = c.map((x) => x.name);
    for (const gone of ['Knee osteoarthritis', 'Frozen shoulder (adhesive capsulitis)', 'Sciatica']) expect(names).not.toContain(gone);
    expect(names).toContain('Low back pain');
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) expect(sameCondition(names[i]!, names[j]!), `${names[i]} / ${names[j]}`).toBe(false);
  });

  it('typing narrows the list, and what is already typed is not offered again', () => {
    expect(conditionChoices([], 'knee').map((x) => x.name)).toEqual(['Knee osteoarthritis', 'Post knee replacement rehabilitation']);
    expect(conditionChoices(['Sciatica'], 'Sciatica').map((x) => x.name)).toEqual([]);
  });
});

describe('Copy from last visit', () => {
  it('fills only the empty boxes, and leaves BP, vitals, the date and the follow-up for today', () => {
    const f = { ...blankForm('2026-12-23', { id: 'GK-P-000001', name: 'Asha Rao' }), diagnosis: 'Lumbar strain, better', bp: '130/85' };
    const { form, filled } = copyFromLast(f, rx({ exercises: 'Bridging x10' }));
    expect(filled).toEqual(['history', 'examination', 'treatment', 'advice']);
    expect([form.diagnosis, form.history, form.examination, form.advice]).toEqual(['Lumbar strain, better', 'Pain for 3 weeks', 'Tender L4-L5', 'Avoid lifting']);
    expect(form.treatmentPlan).toBe('Hot pack, TENS\n\nBridging x10');   // an old sheet's separate exercises come along inside the treatment
    expect([form.bp, form.vitals, form.rxDate, form.followUpOn]).toEqual(['130/85', '', '2026-12-23', '']);
  });

  it('picks the most recent prescription (by date, then by when it was saved)', () => {
    const a = rx({ rxId: 'RX-1', rxDate: '2026-12-10' }); const b = rx({ rxId: 'RX-2', rxDate: '2026-12-16', createdAt: '2026-12-16T09:00:00.000Z' }); const c = rx({ rxId: 'RX-3', rxDate: '2026-12-16', createdAt: '2026-12-16T11:00:00.000Z' });
    expect(lastPrescription([a, c, b])?.rxId).toBe('RX-3');
    expect(lastPrescription([])).toBeNull();
  });
});

describe('the printed prescription', () => {
  const clinic: ClinicProfile = { name: 'Test Clinic', tagline: '', address: 'Somewhere', phones: [], timings: '', runBy: '', clinicians: [], tax: null };
  const html = (r: Prescription) => renderToStaticMarkup(createElement(PrescriptionDocument, { clinic, rx: r, patient: { name: 'Asha Rao', patientId: 'GK-P-000001', age: '34', sex: 'Female', phone: '' }, imageUrl: () => '' }));
  it('leaves out headings that have nothing under them', () => {
    const out = html(rx({ history: '', examination: '  ', advice: '', followUpOn: null, bp: '', vitals: ' ' }));
    expect(out).toContain('Diagnosis'); expect(out).toContain('Physiotherapy treatment');
    for (const gone of ['>History<', 'O/E (clinical examination)', '>Advice<', 'B.P.:', 'Other vitals:']) expect(out).not.toContain(gone);
  });
  it('a full sheet still prints every section, with the follow-up under Advice', () => {
    const out = html(rx());
    for (const h of ['>History<', 'O/E (clinical examination)', 'Diagnosis', 'Physiotherapy treatment', '>Advice<', 'Follow-up: 20/12/2026', 'B.P.:', 'Other vitals:']) expect(out).toContain(h);
  });
});
