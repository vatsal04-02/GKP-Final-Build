// Phone normaliser, international (E.164): what FLOW HQ uses for every phone number. The same rule as n8n/production/snippets/phone.js, which the
// production workflow uses, so FLOW HQ and n8n agree on every number. (normalize-phone.js next to it is the older India-only rule, kept unchanged
// because the older per-workflow exports in n8n/workflows embed it word for word.)
// Accepts: +<country><number>, 00<country><number>, and numbers written locally for the DEFAULT country (FLOWHQ_DEFAULT_COUNTRY_CODE, default
// 91 = India: a 10-digit mobile starting 6-9, with an optional leading 0 or 91). Result: { phone: '+<8-15 digits>', valid: true } or { phone: null, valid: false }.
// +91 numbers must be Indian mobiles. It checks the SHAPE only: whether a number can receive WhatsApp is up to Meta.
// In an n8n Code node: paste the function; $env supplies the default country there.

function defaultCountry() {
  const fromN8n = typeof $env !== 'undefined' && $env ? $env.FLOWHQ_DEFAULT_COUNTRY_CODE : undefined;   // eslint-disable-line no-undef
  const fromNode = typeof process !== 'undefined' && process.env ? process.env.FLOWHQ_DEFAULT_COUNTRY_CODE : undefined;
  const cc = String(fromN8n || fromNode || '');
  return /^[1-9]\d{0,2}$/.test(cc) ? cc : '91';
}

function normalizeIndianPhone(raw) {
  if (raw === null || raw === undefined) return { phone: null, valid: false };
  const s = String(raw).trim();
  const cc = defaultCountry();
  let digits = s.replace(/\D/g, '');
  if (!digits) return { phone: null, valid: false };
  if (s.startsWith('00')) digits = digits.slice(2);
  else if (!s.replace(/^\(/, '').startsWith('+')) {                // written locally: the default country
    if (cc === '91') { if (!(digits.length === 12 && digits.startsWith('91'))) { if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1); digits = `91${digits}`; } }
    else digits = `${cc}${digits.replace(/^0+/, '')}`;
  }
  let valid = /^[1-9]\d{7,14}$/.test(digits);
  if (valid && digits.startsWith('91')) valid = /^91[6-9]\d{9}$/.test(digits);   // +91 numbers are Indian mobiles
  return { phone: valid ? `+${digits}` : null, valid };
}

if (typeof module !== 'undefined') module.exports = { normalizePhone: normalizeIndianPhone, normalizeIndianPhone };
