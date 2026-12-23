// Run: node n8n/snippets/phone-international.test.js
const assert = require('assert');
const { normalizePhone } = require('./phone-international');

const cases = [
  // Indian numbers, written every way the India-only rule accepted: unchanged results
  ['9876543210', '+919876543210'], ['+91 98765 43210', '+919876543210'], ['919876543210', '+919876543210'], ['09876543210', '+919876543210'],
  ['0091-98765-43210', '+919876543210'], ['(+91) 98765-43210', '+919876543210'],
  ['5876543210', null], ['+91 58765 43210', null], ['98765', null], ['', null], [null, null],
  // other countries: + or 00 and the country code
  ['+44 7700 900123', '+447700900123'], ['0044 7700 900123', '+447700900123'], ['+1 (415) 555-0132', '+14155550132'],
  ['+971 50 123 4567', '+971501234567'], ['+61 412 345 678', '+61412345678'], ['+6512345678', '+6512345678'],
  ['+44 12', null], ['+1234567890123456', null],
];
for (const [input, expected] of cases) assert.strictEqual(normalizePhone(input).phone, expected, `input: ${input}`);
// the default country can be changed for a clinic outside India
process.env.FLOWHQ_DEFAULT_COUNTRY_CODE = '44';
assert.strictEqual(normalizePhone('07700 900123').phone, '+447700900123');
delete process.env.FLOWHQ_DEFAULT_COUNTRY_CODE;
console.log(`All ${cases.length + 1} phone cases pass`);
