const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function load(file) {
  const context = { exports: {}, Intl, Date };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, context);
  return context.exports;
}
const { buildLocalJournalEntries } = load('src/utils/journal-posting.ts');

const candy = { id: 'p1', name: 'Candy', category: 'snacks', unitPriceCentavos: 1500, costCentavos: 1000, stock: 15, expirationDate: '',
  openingQuantity: 20, openingCostCentavos: 1000, createdAt: '2026-12-01T02:00:00.000Z' };
const legacy = { id: 'p0', name: 'Old', category: 'snacks', unitPriceCentavos: 1500, costCentavos: 1000, stock: 7, expirationDate: '' };
const sale = { id: 'sale-12345678', ownerId: 'TH-MA-0001', occurredAt: '2026-12-02T02:00:00.000Z', customerId: null,
  items: { p1: { productId: 'p1', itemName: 'Candy', unitPriceCentavos: 1500, quantity: 5 } },
  totalCentavos: 7500, remainingCentavos: 0, paymentStatus: 'paid',
  payment: { appliedCentavos: 7500, cashChangeCentavos: 0, tenders: [{ method: 'cash', receivedCentavos: 7500, reference: null }] } };
const input = (over) => ({ sales: [], quickAddRecords: [], receivablePayments: [], payablePayments: [], products: [candy, legacy], cashAddedCentavos: 0, cashAddedAt: '2026-12-01T00:00:00.000Z', ...over });
const net = (entries, account, sign = 1) => sign * entries.flatMap(e => e.lines).filter(l => l.accountId === account).reduce((sum, l) => sum + l.debit - l.credit, 0);

test('adding 20 pcs at P10 posts Dr Paninda / Cr Puhunan P200, dated the day it was added', () => {
  const entries = buildLocalJournalEntries(input());
  const opening = entries.filter(e => e.id.startsWith('openstock-'));
  assert.equal(opening.length, 1); // the legacy product has no opening data and posts nothing
  assert.equal(opening[0].id, 'openstock-p1');
  assert.equal(opening[0].date, '2026-12-01');
  assert.deepEqual(JSON.parse(JSON.stringify(opening[0].lines)), [
    { accountId: 'inventory', debit: 20000, credit: 0 }, { accountId: 'capital', debit: 0, credit: 20000 }]);
});

test('after selling 5: Paninda is P150 and Puhunan is +P200', () => {
  const entries = buildLocalJournalEntries(input({ sales: [sale] }));
  assert.equal(net(entries, 'inventory'), 15000);
  assert.equal(net(entries, 'capital', -1), 20000);
});

test('no starting quantity, or zero cost, posts no opening entry', () => {
  const none = buildLocalJournalEntries(input({ products: [{ ...candy, openingQuantity: 0 }, { ...candy, id: 'p2', openingCostCentavos: 0 }] }));
  assert.equal(none.length, 0);
});
