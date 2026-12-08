// Builds the compatibility corpus: the records that released versions 0.14.0 through 0.14.7 actually wrote.
// Each version's real CLI is taken from its tag (git archive, no network), run in a temporary Git fixture with
// stand-in providers, and the bytes it wrote are copied to verification/compat-corpus/<version>/<kind>/.
// Nothing in the corpus is written by hand. The only change made to the bytes is the replacement of the
// fixture's own absolute paths (see `normalised`), so that no local path is committed.
//
//   node verification/compat-corpus.mjs                 every version in verification/released.json
//   node verification/compat-corpus.mjs --version 0.14.3
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {configureWorkflow} from './workflow-project.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const corpusDir = join(here, 'compat-corpus');
const released = JSON.parse(readFileSync(join(here, 'released.json'), 'utf8'));
const only = process.argv.includes('--version') ? process.argv[process.argv.indexOf('--version') + 1] : undefined;
const versions = released.versions.map(row => row.version).filter(version => !only || version === only);
assert.ok(versions.length, 'no such version in released.json: ' + only);

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const at = (version, major, minor, patch) => {
  const [a, b, c] = version.split('.').map(Number);
  return a > major || (a === major && (b > minor || (b === minor && c >= patch)));
};

// The fixture's absolute paths are replaced by these fixed ones in every copied file.
const fixed = {root: '/fixture/repo', package: '/fixture/package', node: '/fixture/node', temp: '/fixture/tmp', home: '/fixture/home'};

const providerShim = '#!' + process.execPath + String.raw`
const fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length));
const file=q.scope?.write?.[0] ?? 'x.cjs';
const r=q.diff ? {verdict:'PASS',category:'NONE',evidence:file+':1 - Reviewed.'}
  : {status:'PROPOSED',changes:[{path:file,text:'exports.value=()=>1;\n'}],dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;

function fixture(version, work, options = {}) {
  const bin = join(work, 'package', 'packages', 'lubyanka', 'managed.mjs');
  const base = realpathSync(mkdtempSync(join(work, 'run-')));
  const env = {PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: base, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid'};
  const sh = (cmd, args, cwd, e = env) => {
    const r = spawnSync(cmd, args, {cwd, env: e, encoding: 'utf8', timeout: 300000});
    return {code: r.status, out: ((r.stdout || '') + (r.stderr || '')).trim(), stdout: r.stdout || ''};
  };
  const must = (r, what) => { if (r.code !== 0) throw Object.assign(Error(what + ' · ' + r.out.slice(-600)), {step: what}); return r; };
  const root = join(base, 'repo');
  mkdirSync(root);
  const git = (...a) => sh('git', a, root);
  must(git('init', '-q', '-b', 'develop'), 'init');
  const first = '1. Set x.cjs to value 1.\n', second = '1. Set y.cjs to value 1.\n';
  configureWorkflow(root, bin, env, 'native', 'develop', [first, second]);
  const settingsPath = join(root, 'lubyanka.json'), settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  settings.releaseBranch = 'main';
  if (options.reconsiderPhrases) settings.reconsiderPhrases = options.reconsiderPhrases;
  writeFileSync(settingsPath, JSON.stringify(settings));
  for (const [name, text] of [['contract.md', 'fixed\n'], ['README.md', 'a\n'], ['x.cjs', 'exports.value=()=>0;\n'], ['y.cjs', 'exports.value=()=>0;\n']]) writeFileSync(join(root, name), text);
  git('add', '.'); must(git('commit', '-qm', 'baseline'), 'baseline'); git('branch', 'main');
  const remote = join(base, 'remote.git');
  must(sh('git', ['clone', '-q', '--bare', root, remote], base), 'remote'); must(git('remote', 'add', 'origin', remote), 'origin'); must(git('fetch', '-q'), 'fetch');
  must(git('branch', '--set-upstream-to=origin/develop', 'develop'), 'track');
  const control = join(base, 'control'), providers = join(base, 'providers');
  mkdirSync(control); mkdirSync(providers);
  for (const name of ['codex', 'claude']) writeFileSync(join(providers, name), providerShim, {mode: 0o755});
  const e = {...env, PATH: providers + ':' + env.PATH};
  const run = (action, ...args) => sh(process.execPath, [bin, action, root, ...args], root, e);
  const put = (name, v) => writeFileSync(join(control, name), typeof v === 'string' ? v : JSON.stringify(v));
  // The instruction folder for one order: scope, checks (a failing build when `fails`), the v1 policy.
  const stage = (order, file, fails) => {
    put('orders.md', order);
    put('gost.json', {version: 1, method_locks: [], forbidden_shortcuts: [], visual_tokens: {}, protected_paths: ['contract.md']});
    put('basis.json', {contract: 'contract.md'}); put('intake.json', {kind: 'change'});
    put('scope.json', {'TASK-01': {read: [], write: [file], snapshots: [], intentional_constraints: []}});
    put('checks.json', {'TASK-01': {image: 'native', build: fails ? ['node', '-e', 'process.exit(1)'] : ['node', '--check', file],
      oracle: {command: ['node', '-e', 'console.log(JSON.stringify({value:require("./' + file + '").value()}))'], expected: {value: 1}}}});
  };
  return {base, root, git, run, put, control, sh, must, e, stage, first, second, bin, env: e, begun: undefined};
}

// One scenario: named steps; after each, the task state bytes and the newest ledger revision are noted.
function walk(fx, steps) {
  const stages = [];
  const state = join(fx.root, '.git', 'lubyanka');
  for (const [name, action] of steps) {
    let outcome;
    try { outcome = action(); } catch (error) { error.step ??= name; throw error; }
    const task = existsSync(join(state, 'task.json')) ? readFileSync(join(state, 'task.json')) : undefined;
    const revisions = existsSync(join(state, 'gosplan')) ? readdirSync(join(state, 'gosplan')).filter(n => /^\d{12}$/u.test(n)).map(Number).sort((a, b) => a - b) : [];
    stages.push({stage: name, outcome, task, revision: revisions.at(-1)});
  }
  return stages;
}

function planSteps(fx, version, order) {
  let begun, draft;
  const scan = () => { const r = fx.run('intake', 'scan', fx.control); if (![0, 2].includes(r.code)) fx.must(r, 'intake scan'); draft = JSON.parse(r.stdout); return r.code; };
  return [
    ['begin', () => { begun = fx.begun = JSON.parse(fx.must(fx.run('begin', join(fx.control, 'orders.md')), 'begin').stdout); }],
    ['intake-draft', scan],
    ['intake-approved', () => {
      if (draft.status !== 'approved') {
        fx.put('reply.json', {digest: draft.digest, decision: {approveDefaults: true}});
        fx.must(fx.run('intake', 'approve', join(fx.control, 'reply.json')), 'intake approve');
      }
    }],
    ['plan', () => {
      const critique = begun.selfCritique[0], quote = critique.content.trim().split('\n').find(line => line.trim());
      fx.put('plan.json', {instruction: begun.instruction, decisions: [{id: 'CONTRACT', path: critique.path, quote, decision: 'Read contract.md', reason: 'Preserve the contract.', falsifier: 'The contract is empty.'}]});
      fx.must(fx.run('plan', join(fx.control, 'plan.json')), 'plan'); fx.must(fx.run('verify', 'plan'), 'verify plan');
    }],
  ];
}

function plain(fx, version) {
  const branch = 'feature/plain';
  fx.stage(fx.first, 'x.cjs', false);
  fx.must(fx.git('switch', '-qc', branch), 'branch'); fx.must(fx.run('install-hooks'), 'install-hooks');
  return walk(fx, [
    ...planSteps(fx, version, fx.first),
    ['issued', () => { fx.must(fx.run('gosplan', 'prepare', fx.control), 'gosplan prepare'); }],
    ['dispatched', () => { fx.must(fx.run('gosplan', 'dispatch'), 'gosplan dispatch'); }],
    ['worker', () => { fx.must(fx.run('worker', 'run'), 'worker run'); }],
    ['voenpred', () => { fx.must(fx.run('voenpred'), 'voenpred'); }],
    ['politruk', () => { fx.must(fx.run('politruk'), 'politruk'); }],
    ['settled', () => { const r = fx.must(fx.run('execute'), 'execute'); assert.equal(JSON.parse(r.stdout).status, 'done', r.out.slice(-300)); }],
    ['verify-feature', () => { fx.verified = JSON.parse(fx.must(fx.run('verify', 'feature'), 'verify feature').stdout); }],
    // A finish report the host's reviewer accepts: the released `finish` writes report-<task>-feature.json.
    ['finish-feature', () => {
      const note = {status: 'retained', summary: 'Verified the fixture contract', evidence: 'Tracked contract and independent execution'};
      const record = JSON.parse(readFileSync(fx.begun.reviewPath, 'utf8'));
      record.review = {instruction: fx.begun.instruction, oracle: note, selfCritique: note, remaining: [],
        codeReview: {result: 'fixed', source: 'Contract', argument: 'The change is one line.', verification: 'Verified on the signed tree.'},
        target: {task: record.task ?? JSON.parse(readFileSync(join(fx.root, '.git', 'lubyanka', 'task.json'), 'utf8')).task, phase: 'feature', tree: fx.verified.tree},
        claims: [{id: 'CONTRACT', case: 'contract', outcome: 'verified', target: 'feature:' + fx.verified.tree, statement: 'Contract file is present',
          evidence: [{kind: 'source', path: 'contract.md', sha256: createHash('sha256').update(readFileSync(join(fx.root, 'contract.md'))).digest('hex')}]}]};
      writeFileSync(fx.begun.reviewPath, JSON.stringify(record));
      fx.must(fx.run('finish', 'feature'), 'finish feature');
    }],
    ['verify-merge', () => { fx.must(fx.run('verify', 'merge', branch), 'verify merge'); }],
  ]);
}

function quarantine(fx, version) {
  fx.stage(fx.first, 'x.cjs', true);
  fx.must(fx.git('switch', '-qc', 'feature/stuck'), 'branch'); fx.must(fx.run('install-hooks'), 'install-hooks');
  const steps = [
    ...planSteps(fx, version, fx.first),
    ['issued', () => { fx.must(fx.run('gosplan', 'prepare', fx.control), 'gosplan prepare'); }],
    ['quarantined', () => { assert.equal(fx.run('execute').code, 2, 'the retries must be exhausted'); }],
  ];
  if (at(version, 0, 14, 6)) {
    // A second order is opened while the first rests: the ledger records what is owed (0.14.6 and later).
    steps.push(['second-order', () => {
      const stuck = JSON.parse(fx.must(fx.run('gosplan', 'status'), 'status').stdout);
      assert.equal(stuck.tasks[0].halt_proof?.reason, 'PURGES_EXHAUSTED');
      fx.must(fx.git('switch', '-qc', 'feature/second', 'develop'), 'second branch');
      fx.stage(fx.second, 'y.cjs', false);
      // The first order's files are not read by the second one.
      fx.put('defer.json', {campaign: stuck.campaign, reason: 'The second order is time-sensitive.'});
      let begun, draft;
      begun = JSON.parse(fx.must(fx.run('begin', join(fx.control, 'orders.md')), 'begin second').stdout);
      const r = fx.run('intake', 'scan', fx.control); if (![0, 2].includes(r.code)) fx.must(r, 'scan second'); draft = JSON.parse(r.stdout);
      if (draft.status !== 'approved') {
        fx.put('reply.json', {digest: draft.digest, decision: {approveDefaults: true}});
        fx.must(fx.run('intake', 'approve', join(fx.control, 'reply.json')), 'approve second');
      }
      const critique = begun.selfCritique[0], quote = critique.content.trim().split('\n').find(line => line.trim());
      fx.put('plan.json', {instruction: begun.instruction, decisions: [{id: 'CONTRACT', path: critique.path, quote, decision: 'Read contract.md', reason: 'Preserve the contract.', falsifier: 'The contract is empty.'}]});
      fx.must(fx.run('plan', join(fx.control, 'plan.json')), 'plan second'); fx.must(fx.run('verify', 'plan'), 'verify plan second');
    }]);
    steps.push(['owed', () => {
      const opened = JSON.parse(fx.must(fx.run('gosplan', 'prepare', fx.control), 'prepare with defer').stdout);
      assert.ok(opened.owed, 'the ledger must record what is owed');
    }]);
  }
  return walk(fx, steps);
}

// Replace the fixture's absolute paths; refuse the file when any other local path is left in it.
function normalise(bytes, fx, work) {
  let text = bytes.toString('utf8');
  const nodeBin = realpathSync(process.execPath);
  const pairs = [[fx.root, fixed.root], [join(work, 'package', 'packages', 'lubyanka'), fixed.package], [fx.base, fixed.temp], [work, fixed.temp],
    [process.execPath, fixed.node], [nodeBin, fixed.node], [process.env.HOME, fixed.home]].filter(([from]) => from && from.length > 1).sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of pairs) text = text.split(from).join(to);
  const left = text.match(/(?<![A-Za-z])\/(?:Users|home|private|var\/folders|tmp)\/[^\s"',]*/u);
  assert.equal(left, null, 'a local path is left in a sample: ' + left?.[0]);
  return Buffer.from(text);
}

// A finish report whose draft holds a phrase the host registered for reconsideration: the released `finish` refuses it
// and writes draft-recheck-<task>.json.
function draft(fx, version) {
  fx.stage(fx.first, 'x.cjs', false);
  fx.must(fx.git('switch', '-qc', 'feature/draft'), 'branch'); fx.must(fx.run('install-hooks'), 'install-hooks');
  return walk(fx, [
    ...planSteps(fx, version, fx.first),
    ['draft-refused', () => {
      const record = JSON.parse(readFileSync(fx.begun.reviewPath, 'utf8'));
      record.review = {draft: '근거는 없습니다'};
      writeFileSync(fx.begun.reviewPath, JSON.stringify(record));
      const r = fx.run('finish', 'feature');
      assert.notEqual(r.code, 0, 'the draft must be refused');
      assert.match(r.out, /draft|초안|재검증/u);
    }],
  ]);
}

// A cancellation by the user through the session path of the version: a prompt that names the task.
function cancel(fx, version) {
  // The session path reads the policy from the repository: commit it with the order's folder files.
  writeFileSync(join(fx.root, 'gost.json'), JSON.stringify({version: 3, method_locks: [], protected_paths: ['contract.md'], ssot_docs: [], forbidden_patterns: [], verify_commands: []}));
  fx.git('add', '--', '.'); fx.must(fx.git('commit', '-qm', 'host policy'), 'policy');
  fx.must(fx.run('session-install'), 'session-install');
  const hooks = JSON.parse(readFileSync(join(fx.root, '.codex', 'hooks.json'), 'utf8')).hooks;
  const hook = (type, fields) => {
    const handler = hooks[type].flatMap(group => group.hooks)[0];
    const r = spawnSync('/bin/sh', ['-c', handler.command], {cwd: fx.root, env: fx.e, encoding: 'utf8', input: JSON.stringify({hook_event_name: type, cwd: fx.root, session_id: 'fixture', ...fields}), timeout: 120000});
    assert.equal(r.status, 0, type + ' · ' + r.stderr);
    return JSON.parse(r.stdout);
  };
  const call = (name, args) => {
    const r = spawnSync(process.execPath, [join(dirname(fx.bin), 'session.mjs'), 'serve'], {cwd: fx.root, env: fx.e, encoding: 'utf8', timeout: 120000,
      input: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}}) + '\n'});
    if (!r.stdout) throw Error('serve · ' + r.stderr.slice(-500));
    const {result} = JSON.parse(r.stdout);
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  let session, begun;
  return walk(fx, [
    ['session-prompt', () => {
      const out = hook('UserPromptSubmit', {prompt: fx.first});
      session = out.hookSpecificOutput.additionalContext.match(/Session: ([a-f0-9]{64})/u)[1];
    }],
    ['session-begin', () => {
      const args = {session, action: 'begin'};
      hook('PreToolUse', {tool_name: 'mcp__lubyanka__workflow', tool_input: args});
      begun = call('workflow', args);
    }],
    ['cancelled', () => { hook('UserPromptSubmit', {prompt: '취소 ' + begun.task + (at(version, 0, 14, 1) ? ' 시험에서 과업을 멈춘다' : '')});
      assert.ok(readdirSync(join(fx.root, '.git', 'lubyanka')).some(name => /^cancel-.+\.json$/u.test(name)), 'the cancellation receipt must exist'); }],
  ]);
}

const scenarios = {plain, quarantine, draft, cancel};

function build(version) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-compat-')));
  const samples = [], note = [];
  try {
    mkdirSync(join(work, 'package'));
    const archive = spawnSync('git', ['archive', 'v' + version, 'packages/lubyanka'], {cwd: repo, maxBuffer: 1 << 28});
    assert.equal(archive.status, 0, 'no tag v' + version + ' · ' + String(archive.stderr));
    assert.equal(spawnSync('tar', ['-x', '-C', join(work, 'package')], {input: archive.stdout}).status, 0, 'tar');
    const out = join(corpusDir, version);
    rmSync(out, {recursive: true, force: true});
    const keep = (fx, kind, name, bytes, row) => {
      const clean = normalise(bytes, fx, work);
      const file = kind + '/' + name;
      mkdirSync(dirname(join(out, file)), {recursive: true});
      writeFileSync(join(out, file), clean);
      samples.push({file, kind, ...row, sha256: sha256(clean)});
    };
    for (const [scenario, fn] of Object.entries(scenarios)) {
      const fx = fixture(version, work, scenario === 'draft' ? {reconsiderPhrases: ['근거는 없습니다']} : {});
      let stages;
      try { stages = fn(fx, version); }
      catch (error) { note.push({scenario, failedStep: error.step ?? 'script', message: String(error.message).slice(0, 400)}); continue; }
      const state = join(fx.root, '.git', 'lubyanka');
      // Task state: the mutable record, as it stood after each step that changed it.
      let previous;
      for (const row of stages) {
        if (row.task && Buffer.compare(row.task, previous ?? Buffer.alloc(0)) !== 0) keep(fx, 'task', scenario + '-' + row.stage + '.json', row.task, {scenario, stage: row.stage, ledgerRevision: row.revision});
        if (row.task) previous = row.task;
      }
      // Ledger: published revisions are append-only, so every revision is a sample; the stage names the newest one after each step.
      const gosplan = join(state, 'gosplan');
      const revisions = !existsSync(gosplan) ? [] : readdirSync(gosplan).filter(n => /^\d{12}$/u.test(n)).sort();
      const stageOf = new Map();
      for (const row of stages) if (row.revision !== undefined) stageOf.set(row.revision, [...(stageOf.get(row.revision) ?? []), row.stage]);
      // A scenario that only walks the stages keeps the revisions a stage ends on; the quarantine scenario keeps all of them, because its halt proof reads the history.
      for (const name of revisions.filter(n => scenario === 'quarantine' || (stageOf.get(Number(n)) ?? []).some(stage => ['issued', 'dispatched', 'settled'].includes(stage)))) {
        const bytes = readFileSync(join(gosplan, name, 'ledger.json'));
        const ledger = JSON.parse(bytes);
        keep(fx, 'ledger', scenario + '-' + name + '.json', bytes, {scenario, revision: Number(name), stages: stageOf.get(Number(name)) ?? [],
          states: ledger.tasks?.map(task => task.state), haltProof: ledger.tasks?.some(task => task.halt_proof) || undefined, owed: ledger.owed ? true : undefined});
      }
      // The retry budget a halt proof is checked against: the lock of each quarantined task, from the revision that sealed it.
      if (scenario === 'quarantine') {
        const done = new Set();
        for (const name of revisions) for (const task of JSON.parse(readFileSync(join(gosplan, name, 'ledger.json'))).tasks ?? []) {
          const id = task.id + '@' + task.lockRevision;
          if (task.halt_proof && !done.has(id)) {
            done.add(id);
            keep(fx, 'lock', scenario + '-' + String(task.lockRevision).padStart(12, '0') + '-' + task.id + '-retry-budget.json',
              readFileSync(join(gosplan, String(task.lockRevision).padStart(12, '0'), 'lock', task.id, 'retry-budget.json')), {scenario, lockRevision: task.lockRevision, task: task.id});
          }
        }
      }
      // The records of each revision a halt proof is checked against (the control events and the reports they cite).
      if (scenario === 'quarantine') for (const name of revisions) for (const file of ['control-event.json', 'voenpred_report.json', 'politruk_verdict.json', 'worker-drain.json', 'abort-review.json'])
        if (existsSync(join(gosplan, name, file))) keep(fx, 'journal', scenario + '-' + name + '-' + file, readFileSync(join(gosplan, name, file)), {scenario, revision: Number(name), name: file});
      // The records written once per fixture: taken at the end of the scenario.
      const files = readdirSync(state);
      const once = (kind, pattern, pick = (name, n) => name) => files.filter(n => pattern.test(n)).sort().forEach((name, n) =>
        keep(fx, kind, scenario + '-' + pick(name, n + 1), readFileSync(join(state, name)), {scenario, stage: 'end'}));
      once('evidence', /^evidence-.+\.json$/u, (name, n) => name.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/u, 'TASK' + n));
      once('report', /^report-.+\.json$/u, (name, n) => 'report-' + n + '.json');
      once('draft-recheck', /^draft-recheck-.+\.json$/u, (name, n) => 'draft-recheck-' + n + '.json');
      once('cancel', /^cancel-.+\.json$/u, (name, n) => 'cancel-' + n + '.json');
      once('review', /^review-.+\.json$/u, (name, n) => 'review-' + n + '.json');
      once('hook-receipt', /^hook-receipt\.json$/u); once('hook-origin', /^hook-origin\.json$/u);
      once('tips', /^(integration|release)-tip\.json$/u); once('remotes', /^remotes\.json$/u);
      if (existsSync(join(state, 'intake-carry'))) for (const name of readdirSync(join(state, 'intake-carry')))
        keep(fx, 'carry', scenario + '-' + name.slice(0, 12) + '.json', readFileSync(join(state, 'intake-carry', name)), {scenario, stage: 'end'});
    }
    // One scenario's samples repeat the other's records of the same kind (hooks, tips, remotes): keep the first.
    const seen = new Map(), kept = [];
    for (const row of samples) {
      const key = ['hook-receipt', 'hook-origin', 'tips', 'remotes', 'review'].includes(row.kind) ? row.kind + row.sha256 : undefined;
      if (key && seen.has(key)) { rmSync(join(out, row.file)); continue; }
      if (key) seen.set(key, row.file);
      kept.push(row);
    }
    writeFileSync(join(out, 'stages.json'), JSON.stringify({version, tag: 'v' + version, writtenBy: 'the released CLI of this version, run by verification/compat-corpus.mjs',
      normalised: fixed, notProduced: note, samples: kept}, null, 1) + '\n');
    return {version, samples: kept.length, notProduced: note};
  } finally { rmSync(work, {recursive: true, force: true}); }
}

for (const version of versions) {
  const result = build(version);
  console.log(JSON.stringify(result));
}
