#!/usr/bin/env node
// 4H: invoices and prescriptions to the patient's WhatsApp.   4H = 4G + this patch.   node n8n/final/tools/patch-4h-documents.js <4g-workflow.json> <output.json>
//
//  * W17 (new, every minute): asks FLOW HQ which documents are waiting (`/api/booking/documents/outbox`), sends each through W12 as an approved TEMPLATE
//    (`invoice_ready` / `prescription_ready`: name, clinic name, private link) and reports the result back. FLOW HQ decides WHO may be written to (the clinic
//    switch, the per-patient off switch, opt-out, a chat a person took over, quiet hours); n8n never chooses a recipient or writes a link.
//  * W12 gets the two templates and their consent purpose `patient_document`: a patient's own invoice or prescription needs no lead row or ticked consent
//    (owner's decision), and an opt-out still blocks. Ledger, allowlist, TEST_MODE, opt-out and quiet hours are the same as for every other send.
//  Both templates must be created and approved in Meta (n8n/whatsapp-templates.md). Until then Meta rejects them (132001) and nothing reaches the patient.
'use strict';
const D = '–';
const NEW_ID = 'F4hDocuments0001';
const NEW_NAME = 'FlowHQ Clinic Automation 4H candidate (4G + invoices and prescriptions on WhatsApp)';
const clone = (o) => JSON.parse(JSON.stringify(o));
const count = (s, sub) => s.split(sub).length - 1;

const TPL_OLD = "  booking_payment_pending: { params: ['name', 'clinic_name', 'date', 'time', 'doctor', 'amount', 'ref', 'minutes'] },   // 4G: image header = the doctor's payment QR\n";
const TPL_NEW = `${TPL_OLD}  invoice_ready: { params: ['name', 'clinic_name', 'link'] },        // 4H (W17)
  prescription_ready: { params: ['name', 'clinic_name', 'link'] },   // 4H (W17)
`;
const PURPOSE_OLD = "  booking_payment_pending: 'booking_transaction',\n";
const PURPOSE_NEW = `${PURPOSE_OLD}  invoice_ready: 'patient_document',
  prescription_ready: 'patient_document',
`;
const DECIDE_OLD = "  if (optedOut) return out(false, 'the lead has opted out; nothing was sent');\n";
const DECIDE_NEW = `${DECIDE_OLD}  if (purpose === 'patient_document') return out(true, 'the patient own document: FLOW HQ applies the per-patient switch');   // 4H\n`;

// ---- W17's own Code nodes
const PLAN_BODY = `// ---- this node ----
// One item per document FLOW HQ wants sent. FLOW HQ chose the patient, wrote the link and applied its own rules; here the same guard as everywhere (TEST_MODE, opt-out, quiet hours).
const clinics = $('W17 ${D} Add settings').all().map((i) => i.json);
const leadSets = $('W17 ${D} Leads').all().map((i) => i.json.records || []);
const out = [];
$input.all().forEach((answer) => {
  const resp = answer.json || {};
  const items = resp.statusCode >= 200 && resp.statusCode < 300 && Array.isArray((resp.body || {}).items) ? resp.body.items : [];   // 401 / 404 / 503: nothing to do
  for (const it of items) {
    const index = clinics.findIndex((c) => c.clinic_slug === it.clinic);   // the token belongs to ONE clinic: never send it with another clinic's number
    if (index < 0 || out.some((o) => o.json.link_id === it.link_id)) continue;
    const clinic = clinics[index];
    const phone = normalizeIndianPhone(it.phone).phone; const test_phone = normalizeIndianPhone(clinic.test_phone).phone;
    const lead = (leadSets[index] || []).find((r) => normalizeIndianPhone((r.fields || {}).Phone).phone === phone);
    const opted = !!lead && (lead.fields || {}).Opted_Out === true;
    const decision = decideSend({ kind: 'transactional', no_quiet_hours: false, flag_value: null, opted_out: opted, automation_paused: false, patient_phone: phone, test_mode: clinic.test_mode, test_phone, now_ms: Date.now() });
    out.push({ json: {
      grist_base_url: clinic.grist_base_url, doc_id: clinic.doc_id, clinic_slug: clinic.clinic_slug, clinic_name: clinic.clinic_name, wa_phone_number_id: clinic.wa_phone_number_id,
      source_workflow: 'W17-documents', audience: 'patient', message_type: '', template: it.template, template_params: it.template_params, message_text: it.message_text,
      lead_phone: phone || '', lead_row_id: lead ? lead.id : 0, idem_key: 'W17:' + it.link_id, link_id: it.link_id, decision, send: decision.send,
    } });
  }
});
return out;
`;

function patch(wf) {
  const out = clone(wf);
  if (out.nodes.some((n) => /^W17 /.test(n.name))) throw new Error('already patched');
  const by = (n) => { const f = out.nodes.filter((x) => x.name === n); if (f.length !== 1) throw new Error(`node "${n}" found ${f.length} times`); return f[0]; };

  // ---- W12: the templates and their consent purpose, in every node that carries a copy
  const hits = { tpl: 0, purpose: 0, decide: 0 };
  for (const n of out.nodes.filter((x) => x.name.startsWith('W12 ') && typeof (x.parameters || {}).jsCode === 'string')) {
    let c = n.parameters.jsCode;
    for (const [key, oldS, newS] of [['tpl', TPL_OLD, TPL_NEW], ['purpose', PURPOSE_OLD, PURPOSE_NEW], ['decide', DECIDE_OLD, DECIDE_NEW]]) {
      if (!c.includes(oldS)) continue;
      if (count(c, oldS) !== 1) throw new Error(`${n.name}: expected one occurrence of ${JSON.stringify(oldS.slice(0, 60))}`);
      c = c.replace(oldS, () => newS); hits[key]++;
    }
    n.parameters.jsCode = c;
  }
  if (!hits.tpl || !hits.purpose || !hits.decide) throw new Error(`W12 did not match: ${JSON.stringify(hits)}`);

  // ---- W17: the notifier, made from W16N's steps (same credentials, same settings reader)
  const planPrefix = by(`W16N ${D} Plan`).parameters.jsCode.split('// ---- this node ----')[0];
  if (planPrefix.length < 500) throw new Error('W16N Plan changed');
  const map = [['Every minute', 'Every minute'], ['Config', 'Config'], ['Clinics', 'Clinics'], ['Split clinics', 'Split clinics'], ['Settings', 'Settings'], ['Add settings', 'Add settings'], ['Leads', 'Leads'], ['Outbox', 'Outbox'], ['Plan', 'Plan'], ["Call 'W12 - WhatsApp send'", "Call 'W12 - WhatsApp send'"], ['Mark notified', 'Mark sent']];
  const names = map.map(([from, to]) => [`W16N ${D} ${from}`, `W17 ${D} ${to}`]);
  const lowest = Math.max(...out.nodes.map((n) => n.position[1]));
  const base = by(`W16N ${D} Every minute`).position;
  const nodes = names.map(([from, to], i) => {
    const n = clone(by(from));
    n.name = to; n.id = `f4h00000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    n.position = [n.position[0], lowest + 400 + (n.position[1] - base[1])];
    let p = JSON.stringify(n.parameters);
    for (const [a, b] of names) p = p.split(`$('${a}')`).join(`$('${b}')`).split(`$(\\"${a}\\")`).join(`$(\\"${b}\\")`);
    n.parameters = JSON.parse(p);
    delete n.webhookId;
    return n;
  });
  const w = (n) => nodes.find((x) => x.name === `W17 ${D} ${n}`);
  const outbox = w('Outbox'); const was = outbox.parameters.url;
  if (!was.endsWith('/api/booking/payments/outbox')) throw new Error('W16N Outbox url changed');
  outbox.parameters.url = was.replace('/api/booking/payments/outbox', '/api/booking/documents/outbox').split(`W16N ${D} `).join(`W17 ${D} `);
  w('Plan').parameters = { ...w('Plan').parameters, mode: 'runOnceForAllItems', jsCode: planPrefix + PLAN_BODY };
  const mark = w('Mark sent');
  mark.parameters.url = `={{ $('W17 ${D} Config').first().json.booking_api }}/api/booking/documents/{{ encodeURIComponent($json.link_id) }}/sent`;
  mark.parameters.jsonBody = "={{ JSON.stringify({ ok: $json.sent === true || $json.duplicate === true, error: String($json.send_error || '').slice(0, 500) }) }}";
  out.nodes.push(...nodes);

  const order = ['Every minute', 'Config', 'Clinics', 'Split clinics', 'Settings', 'Add settings', 'Leads', 'Outbox', 'Plan', "Call 'W12 - WhatsApp send'", 'Mark sent'];
  for (let i = 0; i + 1 < order.length; i++) out.connections[`W17 ${D} ${order[i]}`] = { main: [[{ node: `W17 ${D} ${order[i + 1]}`, type: 'main', index: 0 }]] };

  out.name = NEW_NAME; out.id = NEW_ID; out.active = false;
  return out;
}

module.exports = { patch, NEW_ID, NEW_NAME };

if (require.main === module) {
  const fs = require('fs'); const [inp, outp] = process.argv.slice(2);
  if (!inp || !outp) { console.error('usage: node n8n/final/tools/patch-4h-documents.js <4g-workflow.json> <output.json>'); process.exit(2); }
  const res = patch(JSON.parse(fs.readFileSync(inp, 'utf8')));
  fs.writeFileSync(outp, `${JSON.stringify(res, null, 2)}\n`);
  console.log(`wrote ${outp}: ${res.nodes.length} nodes, id ${res.id}, inactive`);
}
