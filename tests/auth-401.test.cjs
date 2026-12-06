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
const { reauthReasonFor } = load('src/utils/auth-401.ts');

test('token problems ask for an unlock; the reason says whether a token was sent', () => {
  assert.equal(reauthReasonFor(401, 'Could not validate credentials', true), 'expired');
  assert.equal(reauthReasonFor(401, 'Not authenticated', true), 'expired');
  assert.equal(reauthReasonFor(401, 'Not authenticated', false), 'no-token');
});

test('wrong-PIN and other 401s stay ordinary errors', () => {
  assert.equal(reauthReasonFor(401, 'Incorrect PIN. Please try again.', true), null);
  assert.equal(reauthReasonFor(401, 'Current PIN is incorrect', true), null);
  assert.equal(reauthReasonFor(401, 'Unknown role', true), null);
});

test('non-401 statuses never trigger an unlock', () => {
  assert.equal(reauthReasonFor(403, 'Not authenticated', true), null);
  assert.equal(reauthReasonFor(429, 'Could not validate credentials', true), null);
  assert.equal(reauthReasonFor(422, 'Not authenticated', false), null);
});
