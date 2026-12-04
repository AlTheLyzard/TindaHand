const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/components/ui/animated-value-format.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const context = { exports: {} };
vm.runInNewContext(code, context);
const { formatAnimatedValue } = context.exports;

test('animated monetary values preserve peso formatting and compact whole pesos', () => {
  assert.equal(formatAnimatedValue(123456, 'peso'), '₱1,234.56');
  assert.equal(formatAnimatedValue(120000, 'peso', true), '₱1,200');
  assert.equal(formatAnimatedValue(120050, 'peso', true), '₱1,200.50');
});

test('animated percent and integer formats retain their existing output', () => {
  assert.equal(formatAnimatedValue(0, 'percent'), '0%');
  assert.equal(formatAnimatedValue(1234, 'percent'), '12.34%');
  assert.equal(formatAnimatedValue(1234, 'integer'), '1234');
});
