import assert from 'node:assert/strict';
import test from 'node:test';
import { impactRecord, noopCommand, policyImpact } from './src/core/shared/policy-impact.mjs';

const base = () => ({
  version: 3,
  method_locks: ['lock-a', 'lock-b'],
  protected_paths: ['docs/guide.md', 'verification/**'],
  approval_paths: ['release/**'],
  ssot_docs: [{ doc_id: 'guide', path: 'docs/guide.md', governs: ['src/**', 'lib/**'], verified_by: ['check', 'lint'] }],
  forbidden_patterns: [{ id: 'no-dummy', reason: 'dummy values', regex: 'DUMMY', scope_glob: 'src/**' }],
  verify_commands: [
    { id: 'check', cmd: ['node', 'verification/check.mjs'], required: true, timeout_ms: 60000, measurement: { metric: 'cases', expected: { min: 10, max: 20 } } },
    { id: 'lint', cmd: ['node', 'verification/lint.mjs'], required: true, timeout_ms: 30000 },
  ],
  channel_reference_paths: ['verification/channel.mjs'],
});
const clone = value => structuredClone(value);
const kinds = (impact, group = 'weakens') => impact[group].map(row => row.kind);

test('an unchanged policy has no weakening and no change', () => {
  const impact = policyImpact(base(), base());
  assert.deepEqual(impact, { weakens: [], strengthens: [], neutral: [], unjudged: [], changes: 0 });
});

test('an emptied or shrunk list of protected paths, locks and shortcuts weakens', () => {
  const after = clone(base());
  after.protected_paths = [];
  after.method_locks = ['lock-a'];
  after.approval_paths = [];
  const impact = policyImpact(base(), after);
  assert.deepEqual(impact.weakens.filter(row => row.at === '/protected_paths').map(row => row.before), ['docs/guide.md', 'verification/**']);
  assert.ok(impact.weakens.every(row => row.kind === 'removed-entry'));
  assert.deepEqual(impact.weakens.map(row => row.at).sort(), ['/approval_paths', '/method_locks', '/protected_paths', '/protected_paths']);
  // An edited entry is a removal and an addition.
  const edited = clone(base());
  edited.protected_paths = ['docs/guide.md', 'verification/lib/**'];
  const result = policyImpact(base(), edited);
  assert.deepEqual(kinds(result), ['removed-entry']);
  assert.deepEqual(kinds(result, 'strengthens'), ['added-entry']);
});

test('removed or changed forbidden patterns weaken; a new rule and a new reason do not', () => {
  const removed = clone(base());
  removed.forbidden_patterns = [];
  assert.deepEqual(kinds(policyImpact(base(), removed)), ['removed-rule']);
  for (const key of ['regex', 'scope_glob']) {
    const changed = clone(base());
    changed.forbidden_patterns[0][key] = key === 'regex' ? 'DUMMY|STUB' : 'lib/**';
    const impact = policyImpact(base(), changed);
    assert.deepEqual(kinds(impact), ['changed-rule']);
    assert.ok(impact.unjudged.some(row => row.reason === 'pattern-breadth'));
  }
  const reason = clone(base());
  reason.forbidden_patterns[0].reason = 'other words';
  const impact = policyImpact(base(), reason);
  assert.deepEqual(impact.weakens, []);
  assert.deepEqual(kinds(impact, 'neutral'), ['changed-reason']);
  const added = clone(base());
  added.forbidden_patterns.push({ id: 'no-stub', reason: 'x', regex: 'STUB', scope_glob: 'src/**' });
  assert.deepEqual(kinds(policyImpact(base(), added), 'strengthens'), ['added-rule']);
  assert.deepEqual(policyImpact(base(), added).weakens, []);
});

test('a removed check, an optional check and a changed command weaken; a no-op command is told', () => {
  const removed = clone(base());
  removed.verify_commands = removed.verify_commands.filter(row => row.id !== 'lint');
  assert.deepEqual(kinds(policyImpact(base(), removed)), ['removed-check']);
  const optional = clone(base());
  optional.verify_commands[0].required = false;
  const result = policyImpact(base(), optional);
  assert.deepEqual(kinds(result), ['optional-check']);
  assert.equal(result.weakens[0].at, '/verify_commands/check/required');
  for (const cmd of [['true'], ['/usr/bin/true'], ['sh', '-c', 'exit 0'], ['echo', 'ok'], ['sh', '-c', 'node x.mjs || true'], 'true', ':']) {
    const changed = clone(base());
    changed.verify_commands[1].cmd = cmd;
    const impact = policyImpact(base(), changed);
    assert.deepEqual(kinds(impact), ['changed-command']);
    assert.equal(impact.weakens[0].noop, true, JSON.stringify(cmd));
  }
  const real = clone(base());
  real.verify_commands[1].cmd = ['node', 'verification/lint.mjs', '--strict'];
  const stricter = policyImpact(base(), real);
  assert.deepEqual(kinds(stricter), ['changed-command']);
  assert.equal(stricter.weakens[0].noop, false);
  assert.ok(stricter.unjudged.some(row => row.reason === 'command-effect'));
});

test('what counts as a command that measures nothing', () => {
  for (const cmd of [['true'], [':'], ['exit', '0'], ['echo', 'x'], ['printf', 'x'], ['sh', '-c', 'true'], ['sh', '-c', ':'], ['bash', '-c', 'exit 0'],
    ['sh', '-c', 'echo done'], ['sh', '-c', 'node x || true'], ['sh', '-c', 'node x; exit 0'], 'node x || :', 'exit 0'])
    assert.equal(noopCommand(cmd), true, JSON.stringify(cmd));
  for (const cmd of [['node', 'x.mjs'], ['sh', '-c', 'node x.mjs'], ['sh', '-c', 'echo x | node y.mjs'], ['sh', '-c', 'exit 1'], 'node x.mjs', [], undefined])
    assert.equal(noopCommand(cmd), false, JSON.stringify(cmd));
});

test('tightened bounds strengthen, loosened bounds weaken, and a number replaced by another cannot be read', () => {
  const tighter = clone(base());
  tighter.verify_commands[0].measurement.expected = { min: 12, max: 18 };
  const strong = policyImpact(base(), tighter);
  assert.deepEqual(strong.weakens, []);
  assert.deepEqual(kinds(strong, 'strengthens'), ['tightened-expectation']);
  for (const expected of [{ min: 5, max: 20 }, { min: 10, max: 30 }, { min: 10 }, { max: 20 }]) {
    const looser = clone(base());
    looser.verify_commands[0].measurement.expected = expected;
    const impact = policyImpact(base(), looser);
    assert.deepEqual(kinds(impact), ['changed-expectation'], JSON.stringify(expected));
    assert.equal(impact.weakens[0].direction, 'looser');
  }
  const metric = clone(base());
  metric.verify_commands[0].measurement.metric = 'other';
  const moved = policyImpact(base(), metric);
  assert.deepEqual(kinds(moved), ['changed-expectation']);
  assert.ok(moved.unjudged.some(row => row.reason === 'direction-unknown'));
  const gone = clone(base());
  delete gone.verify_commands[0].measurement;
  assert.deepEqual(kinds(policyImpact(base(), gone)), ['changed-expectation']);
  const exact = clone(base());
  exact.verify_commands[0].measurement = { metric: 'cases', expected: 12 };
  assert.deepEqual(kinds(policyImpact(base(), exact)), ['changed-expectation']);
  const mixed = clone(base());
  mixed.verify_commands[0].measurement.expected = { min: 12, max: 30 };
  assert.deepEqual(kinds(policyImpact(base(), mixed)), ['changed-expectation']);
});

test('classification, goal and the time limit', () => {
  const classified = clone(base());
  classified.verify_commands[1].local_build_pattern = 'error TS';
  assert.deepEqual(kinds(policyImpact(base(), classified)), ['changed-classification']);
  const reverse = policyImpact(classified, base());
  assert.deepEqual(reverse.weakens, []);
  assert.deepEqual(kinds(reverse, 'strengthens'), ['removed-classification']);
  const goal = clone(base());
  goal.verify_commands[1].goal = { environment: 'e', reference: 'verification/ref.png', sha256: 'a'.repeat(64) };
  assert.deepEqual(kinds(policyImpact(base(), goal), 'strengthens'), ['added-goal']);
  const moved = clone(goal);
  moved.verify_commands[1].goal.sha256 = 'b'.repeat(64);
  assert.deepEqual(kinds(policyImpact(goal, moved)), ['changed-expectation']);
  // The time limit is not a weakening by the table; it is told as a change of its own with its direction.
  const longer = clone(base());
  longer.verify_commands[0].timeout_ms = 600000;
  const impact = policyImpact(base(), longer);
  assert.deepEqual(impact.weakens, []);
  assert.deepEqual(impact.neutral.map(row => [row.kind, row.longer]), [['changed-timeout', true]]);
  assert.equal(impact.changes, 1);
});

test('a required check or a stricter setting strengthens; added checks and documents are neutral', () => {
  const optional = clone(base());
  optional.verify_commands[1].required = false;
  const result = policyImpact(optional, base());
  assert.deepEqual(result.weakens, []);
  assert.deepEqual(kinds(result, 'strengthens'), ['required-check']);
  const added = clone(base());
  added.verify_commands.push({ id: 'extra', cmd: ['true'], required: true, timeout_ms: 1000 });
  added.ssot_docs.push({ doc_id: 'second', path: 'docs/second.md', governs: ['x/**'], verified_by: ['check'] });
  added.protected_paths.push('tools/**');
  const grown = policyImpact(base(), added);
  assert.deepEqual(grown.weakens, []);
  assert.deepEqual(kinds(grown, 'neutral').sort(), ['added-check', 'added-document']);
  assert.deepEqual(kinds(grown, 'strengthens'), ['added-entry']);
});

test('documents: a removed document, a narrowed binding and a moved path weaken; a wider binding does not', () => {
  const removed = clone(base());
  removed.ssot_docs = [];
  assert.deepEqual(kinds(policyImpact(base(), removed)), ['removed-document']);
  const narrow = clone(base());
  narrow.ssot_docs[0].governs = ['src/**'];
  narrow.ssot_docs[0].verified_by = ['check'];
  const impact = policyImpact(base(), narrow);
  assert.deepEqual(kinds(impact), ['narrowed-binding', 'narrowed-binding']);
  assert.deepEqual(impact.weakens.map(row => row.before), ['lib/**', 'lint']);
  const moved = clone(base());
  moved.ssot_docs[0].path = 'docs/other.md';
  assert.deepEqual(kinds(policyImpact(base(), moved)), ['moved-document']);
  const wide = clone(base());
  wide.ssot_docs[0].governs.push('tools/**');
  assert.deepEqual(policyImpact(base(), wide).weakens, []);
  assert.deepEqual(kinds(policyImpact(base(), wide), 'strengthens'), ['widened-binding']);
});

test('tokens, exemptions, version and fields the table does not know', () => {
  const tokens = { ...clone(base()), visual_tokens: { accent: '#fff', radius: '4px' } };
  const changed = clone(tokens);
  changed.visual_tokens = { accent: '#000', extra: 1 };
  const impact = policyImpact(tokens, changed);
  assert.deepEqual(impact.weakens.map(row => [row.kind, row.at]), [['changed-token', '/visual_tokens/accent'], ['changed-token', '/visual_tokens/radius']]);
  assert.deepEqual(kinds(impact, 'neutral'), ['added-token']);
  const wider = clone(base());
  wider.channel_reference_paths.push('tools/free.mjs');
  assert.deepEqual(kinds(policyImpact(base(), wider)), ['widened-exemption']);
  const narrower = clone(base());
  narrower.channel_reference_paths = [];
  assert.deepEqual(policyImpact(base(), narrower).weakens, []);
  assert.deepEqual(kinds(policyImpact(base(), narrower), 'strengthens'), ['narrowed-exemption']);
  const version = clone(base());
  version.version = 2;
  assert.deepEqual(kinds(policyImpact(base(), version)), ['changed-version']);
  const unknown = clone(base());
  unknown.freshly = { added: true };
  assert.deepEqual(kinds(policyImpact(base(), unknown), 'neutral'), ['added-field']);
  const known = { ...clone(base()), freshly: 1 };
  assert.deepEqual(kinds(policyImpact(known, base())), ['unknown-field']);
  assert.deepEqual(kinds(policyImpact(known, { ...clone(base()), freshly: 2 })), ['unknown-field']);
});

test('a policy that cannot be read as an object is told as not judged, not as unchanged', () => {
  for (const pair of [[null, base()], [base(), 'text'], [[], base()]]) {
    const impact = policyImpact(...pair);
    assert.deepEqual(impact.weakens, []);
    assert.deepEqual(impact.unjudged.map(row => row.reason), ['unreadable']);
  }
});

test('the record of a proposal binds the class and the rows by a digest', () => {
  const after = clone(base());
  after.protected_paths = [];
  const { weakens } = policyImpact(base(), after);
  const record = impactRecord('weakens', weakens);
  assert.match(record.digest, /^[0-9a-f]{64}$/u);
  assert.equal(record.digest, impactRecord('weakens', JSON.parse(JSON.stringify(weakens))).digest);
  assert.notEqual(record.digest, impactRecord('adds', weakens).digest);
  assert.notEqual(record.digest, impactRecord('weakens', weakens.slice(1)).digest);
});
