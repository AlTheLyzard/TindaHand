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
const { withServerCustomers } = load('src/utils/pos-customers.ts');

test('a server-backed store with no demo customers shows only the real ones', () => {
  const store = { pos: { customers: [], sales: [], debts: [] } };
  const next = withServerCustomers(store, [{ id: 'cust-1', name: 'Ana' }]);
  assert.deepEqual(Array.from(next.pos.customers, c => c.id), ['cust-1']);
});

test('a till-only customer is kept unless the server already has that name', () => {
  const store = { pos: { customers: [{ id: 'local-1', name: 'Nena' }, { id: 'local-2', name: 'ana' }], sales: [], debts: [] } };
  const next = withServerCustomers(store, [{ id: 'cust-1', name: 'Ana' }]);
  assert.deepEqual(Array.from(next.pos.customers, c => c.id), ['cust-1', 'local-1']);
});
