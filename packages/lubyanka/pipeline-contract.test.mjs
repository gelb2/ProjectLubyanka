import assert from 'node:assert/strict';
import test from 'node:test';
import { validateGost, validateScope, validateVerdict, offersDocumentsOnly } from './pipeline-contract.mjs';

const gost = { version: 1, method_locks: ['기준 보존'], forbidden_shortcuts: [],
  protected_paths: ['tests/reference.json'], visual_tokens: {} };
const scope = { write: ['src/a.js'], read: [], snapshots: [], intentional_constraints: [] };

test('공통 계약은 상위 보호 규칙을 완화하거나 판정 근거를 생략할 수 없다', () => {
  assert.equal(validateGost(gost), gost);
  assert.equal(validateScope(scope, gost), scope);
  for (const path of ['tests', 'Tests/reference.json', 'tests/reference.json/x', '../out', '.Git/HEAD']) {
    assert.throws(() => validateScope({ ...scope, write: [path] }, gost));
  }
  assert.throws(() => validateScope({ ...scope, protected_paths: [] }, gost));
  assert.throws(() => validateGost({ ...gost, version: 2 }));
  const pass = { verdict: 'PASS', category: 'NONE', evidence: 'src/a.js:1' };
  assert.equal(validateVerdict(pass), pass);
  for (const change of [{ evidence: '' }, { category: 'CHEAT' }, { verdict: 'REJECT' }]) {
    assert.throws(() => validateVerdict({ ...pass, ...change }));
  }
});

test('빈 변경은 승인 문서가 바뀐 초회 후보에서만 후보가 된다', () => {
  const changed = [{ path: 'docs/a.md', changed: true }], same = [{ path: 'docs/a.md', changed: false }];
  assert.equal(offersDocumentsOnly([], changed, false), true);
  assert.equal(offersDocumentsOnly([], [...same, ...changed], false), true);
  // No approved document changed: there is nothing to offer.
  assert.equal(offersDocumentsOnly([], same, false), false);
  assert.equal(offersDocumentsOnly([], [], false), false);
  assert.equal(offersDocumentsOnly([], undefined, false), false);
  // A correction round that corrects nothing offers nothing.
  assert.equal(offersDocumentsOnly([], changed, true), false);
  // An answer with changes goes through the candidate builder, and a malformed one is not an empty answer.
  assert.equal(offersDocumentsOnly([{ path: 'src/a.js', text: 'x' }], changed, false), false);
  assert.equal(offersDocumentsOnly(undefined, changed, false), false);
  assert.equal(offersDocumentsOnly({}, changed, false), false);
});
