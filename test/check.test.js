import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkHandoff } from '../bin/check.js';

const complete = {
  task: 'Verify sample checkout', status: 'done',
  evidence: 'npm test: 2 tests passed', uncertainty: 'No real payment attempted',
  next_action: 'Review staging smoke test'
};
const text = overrides => JSON.stringify({ ...complete, ...overrides });
const run = (args, input) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/check.js', import.meta.url)), ...args], { input, encoding: 'utf8' });

test('complete contract is valid and structurally ready', () => assert.deepEqual(checkHandoff(text()), { valid: true, ready: true, status: 'done', issues: [] }));
for (const status of ['blocked', 'needs_input', 'needs_review']) {
  test('honest ' + status + ' is valid but never ready', () => {
    const r = checkHandoff(text({ status, evidence: 'No test: sandbox unavailable', uncertainty: 'No staging access' }));
    assert.equal(r.valid, true); assert.equal(r.ready, false);
  });
}
for (const field of Object.keys(complete)) {
  test('missing ' + field + ' is invalid', () => {
    const b = { ...complete }; delete b[field];
    assert.match(checkHandoff(JSON.stringify(b)).issues.join(' '), new RegExp('Missing field: ' + field));
  });
  test('blank ' + field + ' is invalid', () => assert.match(checkHandoff(text({ [field]: ' \t\n' })).issues.join(' '), new RegExp('Empty field: ' + field)));
}
test('duplicate contradictory status does not silently become the last value', () => {
  const r = checkHandoff(text().replace('"status":"done"', '"status":"done","status":"blocked"'));
  assert.equal(r.valid, false); assert.match(r.issues.join(), /Duplicate field: status/);
});
test('escaped duplicate key is also rejected', () => {
  const r = checkHandoff(text().replace('"status":"done"', '"status":"done","st\\u0061tus":"done"'));
  assert.equal(r.valid, false); assert.match(r.issues.join(), /Duplicate field: status/);
});
test('unknown field is rejected without echoing its contents', () => {
  const r = checkHandoff(text({ 'untrusted-sensitive-name': 'UNTRUSTED_VALUE' }));
  assert.equal(r.valid, false); assert.doesNotMatch(JSON.stringify(r), /untrusted-sensitive-name|UNTRUSTED_VALUE/);
});
test('prototype-like unknown field is rejected', () => assert.equal(checkHandoff(text().replace('{', '{"__proto__":"bad",')).valid, false));
for (const status of ['DONE', 'done-ish', 'done ', 'success', '']) {
  test('status enum is exact (' + JSON.stringify(status) + ')', () => assert.equal(checkHandoff(text({ status })).valid, false));
}
for (const bad of [null, [], 42, true, { command: 'npm test' }]) {
  test('non-string evidence rejected (' + JSON.stringify(bad) + ')', () => assert.equal(checkHandoff(text({ evidence: bad })).valid, false));
}
for (const bad of ['{', '[]', text() + ' garbage', text().replace(/}$/, ',}'), text().replace('Verify sample checkout', 'raw\nnewline'), text().replace('Verify sample checkout', 'invalid\\qescape')]) {
  test('malformed JSON rejected (' + bad.slice(0, 20) + ')', () => assert.equal(checkHandoff(bad).valid, false));
}
test('escaped quotes, Unicode and newlines are valid JSON strings', () => assert.equal(checkHandoff(text({ evidence: 'npm "test"\n✓ passed: café' })).valid, true));
test('done with no evidence placeholder is invalid', () => assert.equal(checkHandoff(text({ evidence: 'not verified' })).valid, false));
test('blocked claiming no uncertainty is invalid', () => assert.equal(checkHandoff(text({ status: 'blocked', uncertainty: 'none' })).valid, false));
test('bounded input', () => assert.equal(checkHandoff(' '.repeat(65_537)).valid, false));
test('CLI reads stdin and emits JSON', () => {
  const p = run(['--json', '-'], text()); assert.equal(p.status, 0);
  assert.deepEqual(JSON.parse(p.stdout), checkHandoff(text()));
});
test('CLI returns 3 for valid blocked handoff', () => assert.equal(run(['-'], text({ status: 'blocked', uncertainty: 'No access' })).status, 3));
test('CLI returns 1 for duplicate fields', () => assert.equal(run(['-'], '{"status":"done","status":"blocked"}').status, 1));
test('CLI returns 2 on unreadable file or unrecognized option', () => {
  assert.equal(run(['./not-a-real-file.json']).status, 2); assert.equal(run(['--wat']).status, 2);
});
test('CLI returns 2 on invalid UTF-8', () => assert.equal(run(['-'], Buffer.from([0xC0, 0xAF])).status, 2));
test('CLI returns 1 on oversized input', () => assert.equal(run(['-'], ' '.repeat(70000)).status, 1));
test('CLI help returns 0', () => {
  const p = run(['--help']); assert.equal(p.status, 0); assert.match(p.stdout, /Usage:/);
});
test('CLI reads example file', () => {
  const example = fileURLToPath(new URL('../examples/done.json', import.meta.url));
  assert.equal(run([example]).status, 0);
});
