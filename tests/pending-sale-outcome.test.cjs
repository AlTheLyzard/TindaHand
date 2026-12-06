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
const { pendingSaleOutcome } = load('src/utils/pending-sale-outcome.ts');

test('409 "Sale id already in use" counts as synced', () => {
  assert.equal(pendingSaleOutcome(409), 'synced');
});

test('a server verdict on the sale (422 stock, 404, 400) moves it to the failed list', () => {
  for (const status of [400, 404, 422]) assert.equal(pendingSaleOutcome(status), 'failed');
});

test('offline, expired login, timeout, rate limit and server errors keep it queued', () => {
  for (const status of [null, 401, 408, 429, 500, 503]) assert.equal(pendingSaleOutcome(status), 'stop');
});
