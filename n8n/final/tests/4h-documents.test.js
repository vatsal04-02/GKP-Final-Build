#!/usr/bin/env node
// 4H checks: what the document-sending patch added and what it must NOT do, and the new / changed Code nodes actually RUN with stubbed inputs. Nothing leaves this computer.
'use strict';
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const { audit } = require('../tools/audit-credentials');
const patch = require('../tools/patch-4h-documents');
const dir = path.join(__dirname, '..', 'workflows');
const f4h = JSON.parse(fs.readFileSync(process.env.FOURH_FILE || path.join(dir, 'FlowHQ_Clinic_Automation_production_candidate4h.json'), 'utf8'));
const f4g = JSON.parse(fs.readFileSync(path.join(dir, 'FlowHQ_Clinic_Automation_production_candidate4g.json'), 'utf8'));
let failed = 0; const t = (name, fn) => { try { fn(); console.log(`  ok ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${String(e.message).split('\n')[0]}`); } };
const by = (n) => f4h.nodes.find((x) => x.name === n);
const D = '–';
// run one Code node with fake $json / $input / $('other node')
const run = (name, { json = {}, input = [json], nodes = {} } = {}) => {
  const wrap = (v) => ({ first: () => ({ json: v[0] }), all: () => v.map((j) => ({ json: j })), item: { json: v[0] } });
  const $ = (n) => { if (!(n in nodes)) throw new Error(`node ${n} did not run`); return wrap(nodes[n]); };
  return new Function('$input', '$json', '$', '$env', '$workflow', by(name).parameters.jsCode)(wrap(input), json, $, {}, { id: f4h.id });
};

t('the committed 4H file is exactly patch(4G): new id and name, inactive', () => { assert.deepStrictEqual(patch.patch(f4g), f4h); assert.strictEqual(f4h.id, patch.NEW_ID); assert.strictEqual(f4h.active, false); });
t('every Code node compiles', () => { const AF = Object.getPrototypeOf(async function () {}).constructor; for (const n of f4h.nodes) if (n.parameters && typeof n.parameters.jsCode === 'string') new AF('$input', '$json', '$', '$itemIndex', '$env', '$workflow', n.parameters.jsCode); });
t('only W12 code changed; 11 W17 nodes added; no earlier node or connection changed otherwise; no new credential', () => {
  const old = new Map(f4g.nodes.map((n) => [n.name, n]));
  assert.strictEqual(f4h.nodes.length, f4g.nodes.length + 11);
  for (const n of f4h.nodes) { const o = old.get(n.name); if (!o) { assert(n.name.startsWith(`W17 ${D} `), `unexpected new node ${n.name}`); continue; } if (JSON.stringify(n) !== JSON.stringify(o)) assert(/^W12 /.test(n.name), `unexpected change to ${n.name}`); }
  for (const [k, v] of Object.entries(f4g.connections)) assert.deepStrictEqual(f4h.connections[k], v, k);
  const creds = (wf) => [...new Set(wf.nodes.flatMap((n) => Object.values(n.credentials || {}).map((c) => c.id)))].sort();
  assert.deepStrictEqual(creds(f4h), creds(f4g)); assert(!audit(f4h).credentials.some((c) => c.shared));
  assert.strictEqual(new Set(f4h.nodes.map((n) => n.id)).size, f4h.nodes.length, 'node ids are unique');
});
t('W17 talks only to FLOW HQ and Grist (never to Meta itself) and no step still points at W16N', () => {
  for (const n of f4h.nodes.filter((x) => x.name.startsWith('W17 '))) { const s = JSON.stringify(n.parameters); assert(!/W16N [–-] /.test(s), `${n.name} refers to W16N`); assert(!/graph\.facebook|graph_base_url\s*\}\}/.test(String(n.parameters.url || '')), n.name); assert(!/\/payments\//.test(String(n.parameters.url || '')), n.name); }
  assert(by(`W17 ${D} Outbox`).parameters.url.endsWith('/api/booking/documents/outbox'));
  assert(by(`W17 ${D} Mark sent`).parameters.url.includes('/api/booking/documents/'));
});

const clinic = { clinic_slug: 'demo', clinic_name: 'Demo Physio', grist_base_url: 'http://grist', doc_id: 'D', wa_phone_number_id: '1234567890', test_mode: 'FALSE', test_phone: '' };
const item = { link_id: 'DOC-000001', clinic: 'demo', phone: '+919800000001', template: 'invoice_ready', template_params: { name: 'Asha', clinic_name: 'Demo Physio', link: 'https://example.test/d/demo/DOC-000001.abc' }, message_text: 'Invoice X sent as a private link' };
const plan = (items, leads = [], over = {}, status = 200) => run(`W17 ${D} Plan`, { json: { statusCode: status, body: { items } }, nodes: { [`W17 ${D} Add settings`]: [{ ...clinic, ...over }], [`W17 ${D} Leads`]: [{ records: leads }] } });
const atNoonIST = (fn) => { const real = Date.now; Date.now = () => Date.UTC(2026, 9, 7, 6, 30); try { fn(); } finally { Date.now = real; } };

t('W17 plan: one send per document, with its own idempotency key', () => atNoonIST(() => {
  const out = plan([item, item]);
  assert.strictEqual(out.length, 1);
  const j = out[0].json;
  assert.deepStrictEqual([j.idem_key, j.template, j.audience, j.source_workflow, j.send, j.decision.to], ['W17:DOC-000001', 'invoice_ready', 'patient', 'W17-documents', true, '+919800000001']);
  assert(!JSON.stringify(j.message_text).includes('http'));
}));
t('W17 plan: opted out, another clinic, an error answer and night-time send nothing; TEST_MODE redirects', () => {
  atNoonIST(() => {
    assert.strictEqual(plan([item], [{ id: 1, fields: { Phone: '+919800000001', Opted_Out: true } }])[0].json.send, false);
    assert.strictEqual(plan([{ ...item, clinic: 'other' }]).length, 0);
    for (const status of [401, 404, 503]) assert.strictEqual(plan([item], [], {}, status).length, 0);
    assert.strictEqual(plan([item], [], { test_mode: 'TRUE', test_phone: '+919800000009' })[0].json.decision.to, '+919800000009');
  });
  const real = Date.now; Date.now = () => Date.UTC(2026, 9, 7, 17, 0);   // 22:30 IST
  try { assert.strictEqual(plan([item])[0].json.send, false); } finally { Date.now = real; }
});

const cfg = { w12_send_mode: 'live', w12_allowlist: '', w12_graph_api_version: 'v23.0', w12_default_language: 'en', w12_uncertain_counts_as_sent: false, w12_log_to_inbox: true, w12_graph_base_url: 'https://graph.facebook.com' };
const prepare = (over = {}) => run('W12 – Prepare request', { json: { ...cfg, audience: 'patient', template: 'invoice_ready', template_params: item.template_params, wa_phone_number_id: '1234567890', lead_phone: '+919800000001', idem_key: 'W17:DOC-000001', grist_base_url: 'http://grist', doc_id: 'D', source_workflow: 'W17-documents', decision: { send: true, to: '+919800000001' }, ...over } }).json;
t('W12 builds the approved template with name, clinic, link, in that order, and asks for the consent check', () => atNoonIST(() => {
  for (const template of ['invoice_ready', 'prescription_ready']) {
    const p = prepare({ template });
    assert.strictEqual(p.prep.call_meta, true, p.prep.send_error);
    assert.strictEqual(p.prep.meta_request.template.name, template);
    assert.deepStrictEqual(p.prep.meta_request.template.components[0].parameters.map((x) => x.text), ['Asha', 'Demo Physio', item.template_params.link]);
    assert.deepStrictEqual([p.prep.purpose, p.prep.needs_consent], ['patient_document', true]);
  }
  assert.strictEqual(prepare({ template_params: { ...item.template_params, link: '' } }).prep.call_meta, false);
}));
const consent = (leads, prep = prepare) => { let out; atNoonIST(() => { const p = prep(); out = run('W12 – Consent decide', { json: { records: [] }, nodes: { 'W12 – Prepare request': [p], 'W12 – Lead consent': [{ records: leads }] } }).json; }); return out; };
t('W12 consent: a walk-in with no lead row is allowed; an opted-out lead and an unreadable lead table block', () => {
  assert.strictEqual(consent([]).consent_ok, true);
  assert(/opted out/.test(consent([{ id: 1, fields: { Phone: '+919800000001', Opted_Out: true } }]).early.send_error));
  let bad; atNoonIST(() => { bad = run('W12 – Consent decide', { json: { records: [] }, nodes: { 'W12 – Prepare request': [prepare()], 'W12 – Lead consent': [{ error: 'boom' }] } }).json; });
  assert.strictEqual(bad.early.send_status, 'blocked');
});
t('the other purposes are unchanged: an engagement template still needs a consenting lead', () => {
  const r = consent([], () => prepare({ template: 'followup_day2', template_params: { name: 'A', clinic_name: 'B', booking_link: 'C' } }));
  assert.strictEqual(r.early.send_status, 'blocked');
});
console.log(`4h-documents: ${failed ? 'FAILED' : 'all passed'}`); process.exit(failed ? 1 : 0);
