const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const context = { exports: {}, Date, Intl, Map, require: name => load((name.startsWith('@/') ? name.replace('@/', 'src/') : path.join(path.dirname(file), name)) + '.ts') };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context);
  cache.set(file, context.exports);
  return context.exports;
}
const f = load('src/utils/financial.ts');
const j = load('src/utils/journal-posting.ts');

test('partial POS sale posts exactly sale then COGS, no initial-payment entry', () => {
  const at = '2026-12-05T02:00:00.000Z';
  const sale = { id: 'sale-abc', occurredAt: at, totalCentavos: 18500, remainingCentavos: 10000, items: { p: { productId: 'p', quantity: 1 } },
    payment: { tenders: [{ method: 'cash', receivedCentavos: 8500 }], appliedCentavos: 8500, cashChangeCentavos: 0 } };
  const entries = j.buildLocalJournalEntries({ sales: [sale], quickAddRecords: [],
    receivablePayments: [{ id: 'initial-payment-sale-abc', debtId: 'd', amountCentavos: 8500, occurredAt: at }],
    payablePayments: [], products: [{ id: 'p', costCentavos: 15300 }], cashAddedCentavos: 0, cashAddedAt: at });
  assert.equal(entries.length, 2);
  const data = { accounts: [], entries: [entries[1], entries[0]] };
  const result = f.calculateFinancialReport(data, 'general-journal', { preset: 'custom', from: '2026-12-05', to: '2026-12-05' }, at);
  const day = result.journal.days[0];
  assert.deepEqual([...day.entries.map(e => e.id)], ['local-sale-sale-abc', 'local-cogs-sale-abc']);
  assert.equal(day.debit, 33800);
});
