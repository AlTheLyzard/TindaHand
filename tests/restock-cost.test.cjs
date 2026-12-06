const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function load(file) {
  const context = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context);
  return context.exports;
}
const { restockTotalCentavos } = load('src/utils/restock-cost.ts');
const { parsePaymentAmount } = load('src/utils/pos-payment.ts');

test('10 pcs at P12.00 each sends a P120.00 total', () => {
  assert.equal(parsePaymentAmount('12.00'), 1200);
  assert.equal(restockTotalCentavos(1200, 10), 12000);
});

test('missing or invalid unit cost or quantity sends null so the backend falls back', () => {
  assert.equal(restockTotalCentavos(null, 10), null);
  assert.equal(restockTotalCentavos(0, 10), null);
  assert.equal(restockTotalCentavos(1200, 0), null);
  assert.equal(restockTotalCentavos(Number.MAX_SAFE_INTEGER, 2), null);
});
