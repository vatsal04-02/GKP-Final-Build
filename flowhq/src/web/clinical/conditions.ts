// Common physiotherapy conditions offered as a typing shortcut in the prescription form. NAMES ONLY: no treatment, exercise or advice text is built in.
// What the clinic actually prescribes for a condition is learned from its own saved prescriptions (GET /prescriptions/suggestions). The doctor reviews and edits everything.
export const COMMON_CONDITIONS = [
  'Low back pain', 'Cervical spondylosis', 'Neck pain (cervicalgia)', 'Lumbar disc prolapse (slip disc)', 'Sciatica', 'Frozen shoulder (adhesive capsulitis)', 'Rotator cuff tendinopathy',
  'Knee osteoarthritis', 'Patellofemoral pain syndrome', 'Post knee replacement rehabilitation', 'ACL injury / reconstruction rehabilitation', 'Plantar fasciitis', 'Ankle sprain',
  'Tennis elbow (lateral epicondylitis)', "Golfer's elbow (medial epicondylitis)", 'Carpal tunnel syndrome', 'Cervical radiculopathy', 'Lumbar spondylosis', 'Sacroiliac joint pain',
  'Piriformis syndrome', 'Muscle strain', 'Post-fracture rehabilitation', 'Stroke (hemiplegia) rehabilitation', "Bell's palsy", 'Ankylosing spondylitis', 'TMJ dysfunction',
] as const;

// The words that say WHICH condition it is (not "right", "grade", "with" ...). Two names mean the same condition when every such word of one is in the other:
// "Knee osteoarthritis" and "Knee osteoarthritis grade II"; "Sciatica" and "Sciatica, L5-S1 radiculopathy"; "Adhesive capsulitis, right shoulder" and "Frozen shoulder (adhesive capsulitis)".
const FILLER = new Set(['and', 'with', 'the', 'of', 'right', 'left', 'both', 'bilateral', 'grade', 'stage', 'acute', 'chronic', 'post', 'pain']);
const words = (name: string) => new Set(name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !FILLER.has(w)));
export function sameCondition(a: string, b: string): boolean {
  const x = words(a); const y = words(b);
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return [...small].every((w) => big.has(w));
}

/** One list of condition shortcuts: the clinic's own (most used first), then common ones, never the same condition twice, and none the doctor has already typed. */
export function conditionChoices(learned: string[], typed: string, common: readonly string[] = COMMON_CONDITIONS): Array<{ name: string; learned: boolean }> {
  const t = typed.trim().toLowerCase();
  const fits = (n: string) => !t || n.toLowerCase().includes(t);
  const out: Array<{ name: string; learned: boolean }> = [];
  const add = (name: string, isLearned: boolean) => {
    if (!name.trim() || !fits(name) || name.trim().toLowerCase() === t || out.some((o) => sameCondition(o.name, name))) return;
    out.push({ name, learned: isLearned });
  };
  for (const n of learned) add(n, true);
  for (const n of common) add(n, false);
  return out;
}
