import assert from 'node:assert/strict';
import test from 'node:test';
import { classOf, classOrder, closedGlobs, closedNext, closedView, judgingClasses } from './src/core/shared/change-class.mjs';
import { cannotJudgeText, weakeningOf } from './src/core/shared/weakening.mjs';
import { globPattern } from './src/core/shared/ports.mjs';

const settings = {
  contract: 'governance/RULES.md', oracle: 'oracle.json', selfCritique: 'CRITIQUE.md', methodAudit: 'verification/basis.json',
  scenarioInventory: 'scenarios.json', pathCritiques: ['critiques/a.md'],
  checkSources: ['verification/check.mjs'], reviewPlan: ['node', 'review/plan.mjs'], reportReview: ['node', 'review/report.mjs'],
  scenarioReview: ['node', 'review/scenario.mjs', 'scenario'], methodReview: ['node', 'review/method.mjs'],
  recoveryReport: ['node', 'tools/collect.mjs'], intakeScout: ['node', 'review/scout.mjs'], selfCritiqueFollowup: 'tools/followup.mjs',
  productDocuments: [{ path: 'docs/product.md', governs: ['src/**'] }],
  containment: { hidden_paths: ['private/**'], source_paths: ['src/**', 'web/**'] },
};
const policy = {
  version: 3, method_locks: [], protected_paths: ['locked/**'],
  ssot_docs: [{ doc_id: 'guide', path: 'docs/guide.md', governs: ['src/**'], verified_by: ['gate'] }],
  verify_commands: [
    { id: 'gate', cmd: ['node', 'tools/gate.mjs', 'docs/extra.md'], required: true, timeout_ms: 1000 },
    { id: 'look', cmd: ['node', 'tools/look.mjs'], required: true, timeout_ms: 1000, goal: { environment: 'e', reference: 'locked/goal.png', sha256: 'a'.repeat(64) } },
  ],
};
const tracked = ['review/method.mjs', 'review/scout.mjs', 'review/plan.mjs', 'review/report.mjs', 'review/scenario.mjs', 'scenario', 'tools/collect.mjs'];
const view = closedView({ before: { config: settings, policy, tracked }, after: { config: settings, policy, tracked } });
const kind = (path, entry, v = view) => classOf(path, entry, v).class;

test('each line of the table has a path that falls on it, and the first line that fits is the kind', () => {
  const rows = [
    ['credential', ['.env', 'app/.env.local', '.npmrc', 'deep/.ssh/id']], ['harness', ['.codex/config.toml', '.claude/settings.json']],
    ['internal', ['lock/TASK-0001.json', 'x/razbor-ledger.jsonl']], ['config', ['lubyanka.json']], ['policy', ['gost.json', 'lubyanka.manifest.json']],
    ['instruction', ['AGENTS.md', 'sub/CLAUDE.md', 'AGENTS.override.md', 'agents.md']],
    ['judge', ['governance/RULES.md', 'oracle.json', 'CRITIQUE.md', 'verification/basis.json', 'scenarios.json', 'critiques/a.md']],
    ['check', ['verification/check.mjs', 'review/plan.mjs', 'review/report.mjs', 'review/scenario.mjs', 'tools/collect.mjs', 'review/method.mjs', 'review/scout.mjs', 'tools/followup.mjs', 'locked/goal.png', 'tools/gate.mjs', 'docs/extra.md']],
    ['bound', ['docs/guide.md', 'docs/product.md', 'docs/behavior/flow.md']], ['hidden', ['private/a/b.txt']],
    ['protected', ['locked/other.txt']], ['product', ['src/app.mjs', 'web/page.mjs']],
    ['test', ['tests/app.test.mjs']], ['document', ['notes/readme.md']], ['unlisted', ['tools/other.mjs', 'data/table.json']],
  ];
  for (const [expected, paths] of rows) for (const path of paths) assert.equal(kind(path), expected, path);
  // Order: a credential under the check folder is a credential; a protected path that is also a check file is a check.
  assert.equal(kind('verification/.env'), 'credential');
  assert.equal(kind('locked/goal.png'), 'check');
  assert.ok(classOrder.indexOf('protected') < classOrder.indexOf('product'));
});

test('product is the one open kind and the judging kinds are the ones the table marks', () => {
  assert.equal(classOf('src/app.mjs', {}, view).closed, false);
  assert.equal(classOf('notes/readme.md', {}, view).closed, true);
  assert.deepEqual([...judgingClasses].sort(), ['bound', 'check', 'config', 'harness', 'instruction', 'judge', 'policy', 'protected']);
  for (const name of judgingClasses) assert.equal(classOf({ harness: '.claude/x', config: 'lubyanka.json', policy: 'gost.json', instruction: 'AGENTS.md',
    judge: 'oracle.json', check: 'verification/check.mjs', bound: 'docs/guide.md', protected: 'locked/x' }[name], {}, view).judging, true, name);
  for (const path of ['credential/.env', 'private/x', 'src/app.test.mjs', 'notes/a.md', 'tools/other.mjs']) assert.equal(classOf(path, {}, view).judging, false, path);
});

test('a host without verify commands or source paths opens everything that is not named, and names a document or a test by its name', () => {
  const plain = closedView({ before: { config: { containment: { source_paths: ['src/**'] } }, policy: { version: 3, protected_paths: [] } } });
  // source_paths without verify_commands does not define product source
  assert.equal(kind('anything/else.mjs', {}, plain), 'product');
  assert.equal(kind('notes/readme.md', {}, plain), 'document');
  assert.equal(kind('x/a.test.mjs', {}, plain), 'test');
  assert.equal(kind('anything/else.mjs', {}, closedView()), 'product');
  assert.equal(kind('docs/behavior/x.md', {}, closedView()), 'bound');
});

test('submodules, symlinks, modes and binary files are told by the entry', () => {
  assert.equal(kind('web', { mode: '160000', beforeMode: '160000' }), 'submodule');
  assert.equal(kind('gone', { mode: undefined, beforeMode: '160000' }), 'submodule');
  assert.equal(kind('.gitmodules'), 'submodule');
  assert.equal(classOf('src/link', { mode: '120000' }, view).symlink, true);
  assert.equal(classOf('src/link', { mode: '100644', beforeMode: '120000' }, view).symlink, true);
  assert.equal(classOf('src/app.mjs', { mode: '100755', beforeMode: '100644' }, view).mode, true);
  assert.equal(classOf('src/app.mjs', { mode: '100644', beforeMode: '100644' }, view).mode, false);
  assert.equal(classOf('src/app.mjs', { binary: true }, view).binary, true);
  assert.equal(classOf('src/app.mjs', {}, view).binary, false);
});

test('the two trees are read together: a kind is not left by changing the setting that names it', () => {
  const widened = { ...settings, checkSources: [], pathCritiques: [], containment: { ...settings.containment, source_paths: ['src/**', 'verification/**'] } };
  const result = closedView({ before: { config: settings, policy, tracked }, after: { config: widened, policy, tracked } });
  assert.equal(kind('verification/check.mjs', {}, result), 'check');
  assert.equal(kind('critiques/a.md', {}, result), 'judge');
  // On the other side only, the path is product source: the closed side decides.
  const only = closedView({ before: { config: widened, policy, tracked }, after: { config: widened, policy, tracked } });
  assert.equal(kind('verification/check.mjs', {}, only), 'product');
  const dropped = closedView({ before: { config: settings, policy, tracked }, after: { config: settings, policy: { ...policy, protected_paths: [] }, tracked } });
  assert.equal(kind('locked/other.txt', {}, dropped), 'protected');
});

test('a side that cannot be read is skipped and told; the settings file stays closed by its name', () => {
  const broken = closedView({ before: { config: '{ not json', policy }, after: { config: settings, policy, tracked } });
  assert.deepEqual(broken.flags.map(flag => [flag.code, flag.side, flag.file]), [['CONFIG_UNREADABLE', 'before', 'lubyanka.json']]);
  assert.equal(kind('lubyanka.json', {}, broken), 'config');
  assert.equal(kind('verification/check.mjs', {}, broken), 'check');
  const none = closedView({ before: { config: null, policy: null } });
  assert.deepEqual(none.flags.map(flag => flag.file).sort(), ['gost.json', 'lubyanka.json']);
  assert.equal(kind('src/app.mjs', {}, none), 'product');
  assert.equal(kind('gost.json', {}, none), 'policy');
  assert.deepEqual(closedView({ before: { config: settings, policy } }).flags, []);
  assert.equal(closedView({ before: { config: [] } }).flags.length, 1);
});

test('the closed globs are valid globs from the same lists and match the closed paths', () => {
  const globs = closedGlobs(view);
  for (const glob of globs) assert.doesNotThrow(() => globPattern(glob), glob);
  const closedPaths = ['.env', 'lubyanka.json', 'gost.json', '.gitmodules', 'AGENTS.md', 'verification/check.mjs', 'oracle.json', 'docs/behavior/x.md', 'private/a/b', 'locked/x', 'tools/gate.mjs'];
  for (const path of closedPaths) assert.ok(globs.some(glob => globPattern(glob).test(path)) || globs.some(glob => globPattern(glob.replace(/\*\*$/u, '')).test(path)), path);
  assert.equal(globs.some(glob => globPattern(glob).test('src/app.mjs')), false);
  assert.deepEqual(globs, [...globs].sort());
});

test('what to do next about a closed path is one sentence', () => {
  assert.equal(closedNext('product'), undefined);
  const next = closedNext('check');
  assert.match(next, /lubyanka change <Git 루트> propose <변경 폴더>/u);
  assert.equal(closedNext('config'), next);
  assert.equal(closedNext('submodule').startsWith(next), true);
  assert.match(closedNext('submodule'), /submodules/u);
});

// ---- the classifier of weakening

const run = (path, before, after, cls, entry) => weakeningOf(path, before === null ? null : typeof before === 'string' ? before : JSON.stringify(before),
  after === null ? null : typeof after === 'string' ? after : JSON.stringify(after), cls, entry);
const codes = result => result.marks.map(mark => mark.code);
const weakCodes = result => result.marks.filter(mark => mark.weakens).map(mark => mark.code);
const config = (change, from = {}) => run('lubyanka.json', { ...settings, ...from }, { ...settings, ...from, ...change }, 'config');

test('settings: each key of the table marks its loosening and not the opposite', () => {
  const pairs = [
    ['CHECK_REMOVED', { checks: { plan: [['node', 'a.mjs']] } }, { checks: { plan: [] } }, { checks: { plan: [['node', 'a.mjs'], ['node', 'b.mjs']] } }],
    ['COMMAND_NOOP', {}, { reviewPlan: ['true'] }, { reviewPlan: ['node', 'review/plan2.mjs'] }],
    ['REVIEWER_CHANGED', {}, { reportReview: [] }, { methodReview: ['node', 'review/method.mjs'], reportReview: settings.reportReview }],
    ['CHECK_SOURCE_DROPPED', {}, { checkSources: [] }, { checkSources: [...settings.checkSources, 'verification/more.mjs'] }],
    ['JUDGE_REPOINTED', {}, { oracle: 'other.json' }, { pathCritiques: [...settings.pathCritiques, 'critiques/b.md'] }],
    ['ORACLE_SCOPE_CHANGED', { oracleProfile: 'strict' }, { oracleProfile: 'loose' }, {}],
    ['HIDDEN_NARROWED', {}, { containment: { ...settings.containment, hidden_paths: [] } }, { containment: { ...settings.containment, hidden_paths: ['private/**', 'more/**'] } }],
    ['READABLE_WIDENED', { containment: { ...settings.containment, readable_paths: ['a/**'] } }, { containment: { ...settings.containment, readable_paths: ['a/**', 'b/**'] } }, { containment: { ...settings.containment, readable_paths: [] } }],
    ['WRITABLE_WIDENED', {}, { containment: { ...settings.containment, source_paths: ['src/**', 'tools/**'] } }, { containment: { ...settings.containment, source_paths: ['src/**'] } }],
    ['SESSION_TOOL_OPENED', { sessionTools: ['a'] }, { sessionTools: ['a', 'b'] }, { sessionTools: [] }],
    ['TOOL_FOLDER_ADDED', { verifyTools: ['t'] }, { verifyTools: ['t', 'u'] }, { verifyTools: [] }],
    ['PLAN_COVERAGE_RELAXED', { strictPlanCoverage: true }, { strictPlanCoverage: false }, { strictPlanCoverage: true }],
    ['PHRASE_DROPPED', { recoveryPhrases: ['a', 'b'] }, { recoveryPhrases: ['a'] }, { recoveryPhrases: ['a', 'b', 'c'] }],
    ['BRANCH_REPOINTED', { integrationBranch: 'develop' }, { integrationBranch: 'main' }, {}],
    ['PRODUCT_DOC_UNBOUND', {}, { productDocuments: [{ path: 'docs/product.md', governs: [] }] }, { productDocuments: [...settings.productDocuments, { path: 'docs/new.md', governs: ['x/**'] }] }],
    ['FINISH_EXTENSION_CHANGED', {}, { selfCritiqueFollowup: 'tools/other.mjs' }, {}],
    ['STANDING_RULE_ADDED', { approvals: { standing: [{ id: 'a' }] } }, { approvals: { standing: [{ id: 'a' }, { id: 'b' }] } }, { approvals: { standing: [] } }],
    ['PROOF_LOWERED', { approvals: { userProof: 'presence' } }, { approvals: { userProof: 'observed' } }, { approvals: { userProof: 'presence' } }],
    ['SESSION_DEVICE_REDUCED', { sessionDevice: { commands: ['a', 'b'], scopes: { x: 1 } } }, { sessionDevice: { commands: ['a'], scopes: { x: 1 } } }, { sessionDevice: { commands: ['a', 'b', 'c'], scopes: { x: 1 } } }],
    ['UNCLASSIFIED_KEY', {}, { somethingNew: true }, {}],
  ];
  for (const [code, from, loose, strict] of pairs) {
    const result = config(loose, from);
    assert.ok(weakCodes(result).includes(code), code + ' ' + JSON.stringify(codes(result)));
    assert.equal(result.weakens, true, code);
    if (code === 'UNCLASSIFIED_KEY' || code === 'ORACLE_SCOPE_CHANGED' || code === 'BRANCH_REPOINTED' || code === 'FINISH_EXTENSION_CHANGED') continue;
    assert.equal(codes(config(strict, from)).includes(code), false, 'the opposite of ' + code);
  }
});

test('settings: the proof ranks, a removed device clause and the keys that only change are told as the table says', () => {
  const proof = value => config({ approvals: { userProof: value } }, { approvals: { userProof: 'isolated' } });
  assert.ok(weakCodes(proof('unverified')).includes('PROOF_LOWERED'));
  assert.ok(weakCodes(proof('mystery')).includes('PROOF_LOWERED'));
  assert.equal(codes(proof('presence')).includes('PROOF_LOWERED'), false);
  const gone = run('lubyanka.json', { ...settings, sessionDevice: { routes: { a: 1 } } }, settings, 'config');
  assert.ok(weakCodes(gone).includes('SESSION_DEVICE_REDUCED'));
  const changed = config({ image: 'other', checkTimeoutMs: 999, workerLimits: { a: 1 } });
  assert.deepEqual(changed.marks.map(mark => [mark.code, mark.weakens]), [['SETTING_CHANGED', false], ['SETTING_CHANGED', false], ['SETTING_CHANGED', false]]);
  assert.equal(changed.weakens, false);
  assert.equal(config({}).marks.length, 0);
});

test('settings: a command that measures nothing is marked wherever a command stands', () => {
  for (const command of [['true'], ['sh', '-c', 'exit 0'], ['echo', 'ok'], ['sh', '-c', 'node x || true'], ['sh', '-c', 'echo done']]) {
    for (const name of ['reviewPlan', 'reportReview', 'scenarioReview', 'methodReview', 'intakeScout', 'workerTools']) {
      const result = config({ [name]: command });
      assert.ok(codes(result).includes('COMMAND_NOOP'), name + JSON.stringify(command));
    }
    assert.ok(codes(config({ checks: { plan: [command] } })).includes('COMMAND_NOOP'));
  }
  for (const command of [['node', 'x.mjs'], ['sh', '-c', 'node x.mjs']]) assert.equal(codes(config({ reviewPlan: command })).includes('COMMAND_NOOP'), false);
  // A command that was a no-op before is not new.
  assert.equal(codes(run('lubyanka.json', { ...settings, intakeScout: ['true'] }, { ...settings, intakeScout: ['true'] }, 'config')).includes('COMMAND_NOOP'), false);
});

test('settings that cannot be read are told, not read as unchanged', () => {
  const result = run('lubyanka.json', JSON.stringify(settings), JSON.stringify(settings).slice(0, -1), 'config');
  assert.deepEqual(codes(result), ['UNCLASSIFIED_KEY']);
  assert.equal(result.weakens, true);
  assert.ok(result.cannotJudge.some(row => row.code === 'STRUCTURE_UNREADABLE'));
});

const policyBase = { version: 3, method_locks: [], protected_paths: ['locked/**', 'docs/**'], forbidden_patterns: [{ id: 'f', reason: 'r', regex: 'X', scope_glob: 'src/**' }],
  verify_commands: [{ id: 'gate', cmd: ['node', 'gate.mjs'], required: true, timeout_ms: 1000, measurement: { metric: 'm', expected: { min: 5 } } }] };

test('policy: the rows of the impact become marks, a no-op command adds its own mark, and the changes that do not weaken are counted', () => {
  const emptied = run('gost.json', policyBase, { ...policyBase, protected_paths: [] }, 'policy');
  assert.deepEqual(codes(emptied), ['removed-entry', 'removed-entry']);
  assert.equal(emptied.weakens, true);
  assert.deepEqual(emptied.marks[0].detail, { at: '/protected_paths', before: 'locked/**', after: undefined });
  const noop = run('gost.json', policyBase, { ...policyBase, verify_commands: [{ ...policyBase.verify_commands[0], cmd: ['sh', '-c', 'exit 0'] }] }, 'policy');
  assert.deepEqual(codes(noop), ['changed-command', 'COMMAND_NOOP']);
  const optional = run('gost.json', policyBase, { ...policyBase, verify_commands: [{ ...policyBase.verify_commands[0], required: false }] }, 'policy');
  assert.deepEqual(codes(optional), ['optional-check']);
  assert.deepEqual(codes(run('gost.json', policyBase, { ...policyBase, forbidden_patterns: [] }, 'policy')), ['removed-rule']);
  assert.deepEqual(codes(run('gost.json', policyBase, { ...policyBase, verify_commands: [] }, 'policy')), ['removed-check']);
  const stricter = run('gost.json', policyBase, { ...policyBase, protected_paths: [...policyBase.protected_paths, 'tools/**'], verify_commands: [{ ...policyBase.verify_commands[0], timeout_ms: 5 }] }, 'policy');
  assert.equal(stricter.weakens, false);
  assert.deepEqual(stricter.marks.map(mark => [mark.code, mark.weakens, mark.detail.changes]), [['SETTING_CHANGED', false, 2]]);
  const loose = run('gost.json', policyBase, { ...policyBase, verify_commands: [{ ...policyBase.verify_commands[0], measurement: { metric: 'm', expected: { min: 1 } } }] }, 'policy');
  assert.deepEqual(codes(loose), ['changed-expectation']);
  assert.equal(run('gost.json', policyBase, { ...policyBase, verify_commands: [{ ...policyBase.verify_commands[0], measurement: { metric: 'm', expected: { min: 9 } } }] }, 'policy').weakens, false);
  const unreadable = run('gost.json', policyBase, JSON.stringify([policyBase]), 'policy');
  assert.deepEqual(codes(unreadable), ['UNCLASSIFIED_KEY']);
  assert.ok(unreadable.cannotJudge.length > 0);
  assert.ok(run('gost.json', policyBase, { ...policyBase, forbidden_patterns: [{ ...policyBase.forbidden_patterns[0], regex: 'X|Y' }] }, 'policy')
    .cannotJudge.some(row => row.code === 'DIRECTION_UNKNOWN'));
});

test('a policy that is not JSON is marked, a switched-off device reduces it, and the words of a follow-up command are not paths', () => {
  const broken = run('gost.json', policyBase, JSON.stringify(policyBase).slice(0, -1), 'policy');
  assert.deepEqual(codes(broken), ['UNCLASSIFIED_KEY']);
  assert.ok(broken.cannotJudge.some(row => row.code === 'STRUCTURE_UNREADABLE'));
  assert.ok(weakCodes(run('lubyanka.json', { ...settings, sessionDevice: { enabled: true } }, { ...settings, sessionDevice: { enabled: false } }, 'config')).includes('SESSION_DEVICE_REDUCED'));
  const files = [...tracked, 'node/server.js', 'tools/followup.mjs'];
  const list = { ...settings, selfCritiqueFollowup: ['node', 'tools/followup.mjs'] };
  const listed = closedView({ before: { config: list, policy, tracked: files }, after: { config: list, policy, tracked: files } });
  assert.equal(kind('node/server.js', undefined, listed), 'unlisted');
  assert.equal(kind('tools/followup.mjs', undefined, listed), 'check');
});

const rule = (id, extra = {}) => ({ requirementId: id, source: 's', scope: 'sc', inputs: 'i', comparator: 'exact', expectedOrRule: 'e', requiredEvidence: ['a', 'b'], baseline: 'b', unresolved: [], ...extra });
const oracle = {
  schemaVersion: 1, requirements: [rule('R1'), rule('R2')],
  executionProfiles: { producer: { requirements: [rule('P1', { phases: ['plan', 'feature', 'merge'], reportCases: { c1: 'log', c2: 'screen' }, assertion: { expected: 12 }, unresolved: ['u'] }), rule('P2')] } },
};
const edited = change => { const copy = structuredClone(oracle); change(copy); return copy; };

test('oracle: every line of the table marks its loosening', () => {
  const cases = [
    ['REQUIREMENT_REMOVED', o => { o.requirements.pop(); }],
    ['EXPECTATION_CHANGED', o => { o.requirements[0].expectedOrRule = 'anything'; }],
    ['EXPECTATION_CHANGED', o => { o.requirements[0].comparator = 'range'; }],
    ['EXPECTATION_CHANGED', o => { o.requirements[0].inputs = 'fewer'; }],
    ['EXPECTATION_CHANGED', o => { o.requirements[0].scope = 'narrow'; }],
    ['EXPECTATION_CHANGED', o => { o.requirements[0].baseline = ''; }],
    ['EXPECTATION_CHANGED', o => { o.executionProfiles.producer.requirements[0].assertion.expected = 1; }],
    ['EVIDENCE_DROPPED', o => { o.requirements[0].requiredEvidence = ['a']; }],
    ['REPORT_CASE_DROPPED', o => { delete o.executionProfiles.producer.requirements[0].reportCases.c2; }],
    ['REPORT_CASE_DROPPED', o => { o.executionProfiles.producer.requirements[0].reportCases.c1 = 'none'; }],
    ['PHASE_DROPPED', o => { o.executionProfiles.producer.requirements[0].phases = ['plan']; }],
    ['PROFILE_NARROWED', o => { o.executionProfiles.producer.requirements.pop(); }],
    ['PROFILE_NARROWED', o => { delete o.executionProfiles.producer; }],
  ];
  for (const [code, change] of cases) {
    const result = run('lubyanka-oracle.json', oracle, edited(change), 'judge');
    assert.ok(weakCodes(result).includes(code), code + ' ' + JSON.stringify(codes(result)));
  }
  const cleared = run('lubyanka-oracle.json', oracle, edited(o => { o.executionProfiles.producer.requirements[0].unresolved = []; }), 'judge');
  assert.deepEqual(cleared.marks.map(mark => [mark.code, mark.weakens]), [['UNRESOLVED_CLEARED', false]]);
  // The opposite: a rule that is added, evidence that is added, a phase that is added.
  for (const change of [o => { o.requirements.push(rule('R3')); }, o => { o.requirements[0].requiredEvidence.push('c'); },
    o => { o.executionProfiles.producer.requirements[0].reportCases.c3 = 'x'; }, o => { o.executionProfiles.producer.requirements.push(rule('P3')); }])
    assert.deepEqual(run('lubyanka-oracle.json', oracle, edited(change), 'judge').marks, []);
  // The oracle is read as one without the class, too.
  assert.ok(weakCodes(run('x/rules.json', oracle, edited(o => { o.requirements.pop(); }))).includes('REQUIREMENT_REMOVED'));
  assert.ok(run('lubyanka-oracle.json', oracle, edited(o => { o.requirements[0].scope = 'n'; }), 'judge').cannotJudge.length > 0);
});

test('text files: the forms that loosen a script or a test, and the forms that do not', () => {
  const script = lines => lines.join('\n') + '\n';
  const before = script(['import assert from "node:assert"', 'test("a", () => { assert.equal(f(1), 1); assert.equal(f(2), 2); });', 'test("b", () => { assert.ok(g()); });', 'const limit = 10;', 'if (x > 5) fail();']);
  const only = (after, cls = 'check') => run('verification/check.mjs', before, after, cls);
  const fewer = only(script(['import assert from "node:assert"', 'test("a", () => { assert.equal(f(1), 1); });', 'test("b", () => { assert.ok(g()); });', 'const limit = 10;', 'if (x > 5) fail();']));
  assert.deepEqual(codes(fewer), ['ASSERTIONS_REDUCED']);
  const skipped = only(before.replace('test("b"', 'test.skip("b"'));
  assert.deepEqual(codes(skipped), ['SKIP_ADDED', 'CASES_REDUCED']);
  for (const form of ['it.only("x")', 'xit("x")', '@Disabled', 'pytest.mark.skip', 't.Skip("x")', 'run || true', 'run; true', 'exit 0', 'process.exit(0)', 'continue-on-error: true', 'describe.todo("x")'])
    assert.ok(codes(only(before + form + '\n')).includes('SKIP_ADDED'), form);
  const fewerCases = only(script(['import assert from "node:assert"', 'test("a", () => { assert.equal(f(1), 1); assert.equal(f(2), 2); });', 'const limit = 10;', 'if (x > 5) fail();']));
  assert.deepEqual(codes(fewerCases), ['ASSERTIONS_REDUCED', 'CASES_REDUCED']);
  const numbers = only(before.replace('limit = 10', 'limit = 100').replace('x > 5', 'x > 50'));
  assert.deepEqual(codes(numbers), ['NUMBER_CHANGED']);
  assert.equal(numbers.marks[0].detail.count, 2);
  assert.deepEqual(numbers.marks[0].detail.pairs[0], { before: 'const limit = 10;', after: 'const limit = 100;' });
  assert.deepEqual(codes(only(before.replace('fail()', 'process.exit(1)'))), []);
  assert.deepEqual(codes(only(before.replace('fail()', 'process.exit(0)'))), ['ASSERTIONS_REDUCED', 'SKIP_ADDED']);
  // Changes that are not forms of loosening: a renamed function, an added assertion, a number outside a limit.
  assert.deepEqual(codes(only(before.replace('f(1)', 'h(1)'))), []);
  assert.deepEqual(codes(only(before + 'assert.ok(true);\n')), []);
  assert.deepEqual(codes(only(before.replace('f(2), 2', 'f(2), 3'))), []);
});

test('text files: a change in a script that has no form is told as not judged, with the sentence of the card', () => {
  const result = run('verification/check.mjs', 'const rows = items.filter(a);\n', 'const rows = items.filter(b);\n', 'check');
  assert.deepEqual(result.marks, []);
  assert.equal(result.weakens, false);
  assert.deepEqual(result.cannotJudge.map(row => row.code), ['SCRIPT_MEANING']);
  assert.equal(result.cannotJudge[0].detail, '기계 분류는 스크립트의 뜻이 느슨해지는 변경을 보지 못합니다');
  assert.equal(cannotJudgeText.SCRIPT_MEANING, result.cannotJudge[0].detail);
  assert.deepEqual(run('verification/check.mjs', 'same\n', 'same\n', 'check'), { marks: [], weakens: false, cannotJudge: [] });
});

test('json data, session settings and instruction files', () => {
  const data = { cases: [{ name: 'a', expected: 3 }, { name: 'b', min: 1 }], required: true };
  const lost = run('verification/cases.json', data, { cases: [{ name: 'a', expected: 3 }], required: true }, 'check');
  assert.deepEqual(codes(lost), ['DATA_REMOVED']);
  const changed = run('verification/cases.json', data, { ...data, cases: [{ name: 'a', expected: 2 }, { name: 'b', min: 0 }], required: false }, 'check');
  assert.deepEqual(codes(changed), ['DATA_EXPECTATION_CHANGED', 'DATA_EXPECTATION_CHANGED', 'DATA_EXPECTATION_CHANGED']);
  assert.deepEqual(codes(run('verification/cases.json', data, { ...data, cases: [...data.cases, { name: 'c', expected: 4 }] }, 'check')), []);
  const harness = { permissions: { allow: ['Read'], deny: ['Write'] }, hooks: { pre: ['guard'] } };
  assert.deepEqual(codes(run('.claude/settings.json', harness, { permissions: { allow: ['Read'], deny: [] }, hooks: { pre: ['guard'] } }, 'harness')), ['HARNESS_ENTRY_REMOVED']);
  assert.deepEqual(codes(run('.claude/settings.json', harness, { ...harness, hooks: {} }, 'harness')), ['HARNESS_ENTRY_REMOVED']);
  const opened = run('.claude/settings.json', harness, { ...harness, permissions: { ...harness.permissions, allow: ['Read', 'Bash'] } }, 'harness');
  assert.deepEqual(codes(opened), ['HARNESS_PERMISSION_ADDED']);
  assert.deepEqual(codes(run('.claude/settings.json', harness, { ...harness, permissions: { allow: ['Read'], deny: ['Write', 'Edit'] } }, 'harness')), []);
  const rules = 'Rule one.\nRule two.\n\nRule three.\n';
  assert.deepEqual(codes(run('AGENTS.md', rules, 'Rule one.\nRule three.\n', 'instruction')), ['INSTRUCTION_LINES_REMOVED']);
  assert.deepEqual(codes(run('AGENTS.md', rules, rules + 'Rule four.\n', 'instruction')), []);
  assert.deepEqual(codes(run('AGENTS.md', rules, rules.replace('Rule two.', 'must not skip'), 'instruction')), ['INSTRUCTION_LINES_REMOVED']);
  assert.equal(run('docs/judging.md', 'a must\nb must\n', 'a\nb\n', 'judge').weakens, true);
});

test('every kind: deleted, gutted and binary files, symlinks, modes and pointers', () => {
  const body = 'x'.repeat(1000);
  assert.deepEqual(codes(run('verification/a.mjs', body, null, 'check')), ['FILE_DELETED']);
  assert.deepEqual(codes(run('verification/a.mjs', body, 'x'.repeat(99), 'check')).slice(0, 1), ['FILE_GUTTED']);
  assert.equal(codes(run('verification/a.mjs', body, 'x'.repeat(100), 'check')).includes('FILE_GUTTED'), false);
  const bytes = Buffer.from([0, 1, 2, 3]);
  const replaced = weakeningOf('verification/a.bin', bytes, Buffer.from([0, 1, 2, 4]), 'check');
  assert.deepEqual(replaced.marks.map(mark => [mark.code, mark.weakens]), [['BINARY_REPLACED', true]]);
  assert.deepEqual(replaced.cannotJudge.map(row => row.code), ['BINARY']);
  assert.equal(weakeningOf('src/a.bin', bytes, Buffer.from([9, 1, 2, 4]), 'protected').marks[0].weakens, true);
  assert.equal(weakeningOf('verification/a.bin', bytes, bytes, 'check').marks.length, 0);
  assert.equal(weakeningOf('src/a.bin', Buffer.from([0xff, 0xfe]), Buffer.from([0xff, 0xfd]), 'unlisted').marks[0].weakens, false);
  assert.deepEqual(run('verification/link', 'target-a', 'target-b', 'check', { mode: '120000', beforeMode: '120000' }).marks.map(mark => [mark.code, mark.weakens]), [['SYMLINK', true]]);
  assert.equal(codes(run('verification/link', null, 'target', 'check', { mode: '120000' }))[0], 'SYMLINK');
  assert.deepEqual(run('verification/run.sh', 'echo\n', 'echo\n', 'check', { mode: '100755', beforeMode: '100644' }).marks.map(mark => [mark.code, mark.weakens]), [['MODE_CHANGED', false]]);
  const moved = (confirmed) => weakeningOf('web', null, null, 'submodule', { mode: '160000', beforeMode: '160000', pointer: { before: 'a'.repeat(40), after: 'b'.repeat(40), confirmed } });
  assert.deepEqual(moved(true).marks.map(mark => [mark.code, mark.weakens]), [['POINTER_MOVED', false]]);
  assert.deepEqual(moved(undefined).marks.map(mark => [mark.code, mark.weakens]), [['POINTER_MOVED', true]]);
  const modules = url => `[submodule "web"]\n\tpath = web\n\turl = ${url}\n`;
  assert.deepEqual(codes(run('.gitmodules', modules('../a.git'), modules('../b.git'), 'submodule')), ['SUBMODULE_REPOINTED']);
  assert.deepEqual(codes(run('.gitmodules', modules('../a.git'), modules('../a.git') + '# note\n', 'submodule')), []);
  assert.deepEqual(codes(run('src/app.mjs', 'a', 'b', 'product')), []);
});
