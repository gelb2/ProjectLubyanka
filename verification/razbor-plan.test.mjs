import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const baseline = '8a0e4f53b22ad4a05d1e75fee13e1e6182323447';
const manuscript = 'notes-research/manuscripts/originals/0007/chat.txt';
const plan = readFileSync(join(root, 'notes-research/module-plans/RAZBOR.md'), 'utf8');
const space = realpathSync(mkdtempSync(join(tmpdir(), 'razbor-plan-')));
const pkg = join(space, 'notes-research/oracle-scaffold');
let gosplan;

function command(program, args, cwd, input) {
  const result = spawnSync(program, args, {
    cwd, input, timeout: 30000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  return result;
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

function git(dir, args, input) {
  return ok(command('git', args, dir, input)).toString().trimEnd();
}

function repository() {
  const dir = mkdtempSync(join(space, 'host-'));
  git(dir, ['init', '-q', '-b', 'develop']);
  git(dir, ['config', 'user.name', 'Fixture']);
  git(dir, ['config', 'user.email', 'fixture@example.invalid']);
  return dir;
}

function cli(...args) {
  return command(process.execPath, [join(pkg, 'managed.mjs'), ...args], space);
}

before(async () => {
  const archive = ok(command('git', ['archive', baseline, 'notes-research/oracle-scaffold'], root));
  ok(command('tar', ['-xf', '-'], space, archive));
  gosplan = await import(pathToFileURL(join(pkg, 'gosplan.mjs')));
});

after(() => rmSync(space, { recursive: true, force: true }));

test('0007 matches the recorded bytes and every source line maps to one acceptance case', () => {
  const bytes = readFileSync(join(root, manuscript));
  assert.deepEqual(bytes, ok(command('git', ['show', baseline + ':' + manuscript], root)));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'cf0d9dc00ffa4d001e4345e0dbbc910cbda4097376cc6ceadfd6d2d997a7727a');
  const lines = bytes.toString().split('\n');
  function checkCoverage(body) {
    const rows = [...body.matchAll(/^\| R(\d{2}) \| (\d+)–(\d+) \| ([^\n]+) \|$/gmu)];
    let next = 1;
    for (const [index, row] of rows.entries()) {
      assert.equal(Number(row[1]), index + 1);
      assert.equal(Number(row[2]), next);
      assert.ok(Number(row[3]) >= next && row[4].trim());
      next = Number(row[3]) + 1;
    }
    assert.equal(next, lines.length + 1);
    assert.equal(rows.length, 16);
  }
  checkCoverage(plan);
  for (const id of ['R10', 'R15']) {
    const incomplete = plan.split('\n').filter(line => !line.startsWith('| ' + id + ' |')).join('\n');
    assert.throws(() => checkCoverage(incomplete), assert.AssertionError);
  }
});

test('archived CLI source accepts GOST v1 and rejects the extra registry', () => {
  const path = join(space, 'gost.json');
  const v1 = { version: 1, method_locks: [], forbidden_shortcuts: [], protected_paths: [], visual_tokens: {} };
  writeFileSync(path, JSON.stringify(v1));
  assert.deepEqual(JSON.parse(ok(cli('contract', path))), { status: 'valid', version: 1 });
  writeFileSync(path, JSON.stringify({ ...v1, ssot_docs: [] }));
  const rejected = cli('contract', path);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr.toString(), /미등록 필드 · ssot_docs/u);
});

test('baseline CLI has no Razbor entry point', () => {
  const result = cli('razbor', repository(), 'status');
  assert.equal(result.status, 1);
  assert.match(result.stderr.toString(), /lubyanka gosplan/u);
});

test('direct recover produces a terminal revision and a repeat cannot duplicate it', async () => {
  const dir = repository();
  const task = { id: 'TASK-01', state: 'PURGING' };
  const first = await gosplan.publish(dir, { version: 1, revision: 0, tasks: [task] });
  const result = cli('recover', dir);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).state, 'QUARANTINED');
  const terminal = await gosplan.latest(dir);
  assert.equal(terminal.tasks[0].state, 'QUARANTINED');
  assert.equal(terminal.revision, first.revision + 1);
  assert.equal(cli('recover', dir).status, 1);
  assert.deepEqual(await gosplan.latest(dir), terminal);
  const previous = JSON.parse(readFileSync(join(gosplan.recordDir(dir, first.revision), 'ledger.json')));
  assert.equal(previous.tasks[0].state, 'PURGING');
});

test('concurrent publication has one winner and keeps the successful evidence intact', async () => {
  const dir = repository();
  const origin = { version: 1, revision: 0, tasks: [{ id: 'TASK-01', state: 'DONE' }] };
  const writers = ['left', 'right'];
  const results = await Promise.allSettled(writers.map(id =>
    gosplan.publish(dir, origin, { 'evidence.txt': id })));
  const winner = results.findIndex(r => r.status === 'fulfilled');
  assert.ok(winner >= 0);
  assert.equal(results[1 - winner].status, 'rejected');
  assert.match(results[1 - winner].reason.message, /같은 원장 판본/u);
  assert.equal((await gosplan.latest(dir)).revision, 1);
  assert.equal(readFileSync(join(gosplan.recordDir(dir, 1), 'evidence.txt'), 'utf8'), writers[winner]);
});

test('deleting the last candidate ref allows Git to prune its evidence', () => {
  const dir = repository();
  const blob = git(dir, ['hash-object', '-w', '--stdin'], 'failed candidate only\n');
  const tree = git(dir, ['mktree'], '100644 blob ' + blob + '\tfailed.txt\n');
  const ref = 'refs/lubyanka/candidates/failed';
  git(dir, ['update-ref', ref, tree]);
  git(dir, ['prune', '--expire=now']);
  assert.equal(gosplan.baseFile(dir, tree, 'failed.txt').toString(), 'failed candidate only\n');
  git(dir, ['update-ref', '-d', ref]);
  git(dir, ['prune', '--expire=now']);
  assert.notEqual(command('git', ['cat-file', '-e', blob], dir).status, 0);
  assert.notEqual(command('git', ['cat-file', '-e', tree], dir).status, 0);
});

test('baseline tree resolver distinguishes an existing file from a missing or symlink target', () => {
  const dir = repository();
  writeFileSync(join(dir, 'contract.md'), 'old rule\n');
  symlinkSync('contract.md', join(dir, 'alias'));
  git(dir, ['add', 'contract.md', 'alias']);
  const tree = git(dir, ['write-tree']);
  assert.equal(gosplan.baseFile(dir, tree, 'contract.md').toString(), 'old rule\n');
  assert.throws(() => gosplan.baseFile(dir, tree, 'missing.md'), /기준 커밋에 일반 파일/u);
  assert.throws(() => gosplan.baseFile(dir, tree, 'alias'), /일반 파일 외/u);
});

test('two fresh containers can read the sealed packet but cannot change it or inherit temporary state', () => {
  const packet = mkdtempSync(join(space, 'packet-'));
  writeFileSync(join(packet, 'order.txt'), 'synthetic order');
  const image = ok(command('docker', [
    'image', 'inspect', '--format', '{{.Id}}', 'node:22-bookworm-slim',
  ], space)).toString().trim();
  const probe = [
    "const fs = require('node:fs');",
    "const order = fs.readFileSync('/input/order.txt', 'utf8');",
    "const previous = fs.existsSync('/tmp/previous');",
    "fs.writeFileSync('/tmp/previous', 'only this session');",
    "let blocked;",
    "try { fs.writeFileSync('/input/order.txt', 'changed'); } catch (error) { blocked = error.code; }",
    "console.log(JSON.stringify({ order, previous, blocked }));",
  ].join('\n');
  for (let session = 0; session < 2; session++) {
    const result = command('docker', [
      'run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--tmpfs', '/tmp:rw,noexec,nosuid',
      '--mount', 'type=bind,source=' + packet + ',target=/input,readonly',
      image, 'node', '-e', probe,
    ], space);
    assert.deepEqual(JSON.parse(ok(result)), { order: 'synthetic order', previous: false, blocked: 'EROFS' });
  }
  assert.equal(readFileSync(join(packet, 'order.txt'), 'utf8'), 'synthetic order');
});

test('a concrete document patch dry-runs against its old text and fails on changed input', () => {
  const dir = repository();
  const path = join(dir, 'rule.md');
  writeFileSync(path, 'old rule\n');
  git(dir, ['add', 'rule.md']);
  git(dir, ['commit', '-qm', 'baseline']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  writeFileSync(path, 'new rule\n');
  const patch = ok(command('git', ['diff', '--', 'rule.md'], dir));
  writeFileSync(path, 'old rule\n');
  ok(command('git', ['apply', '--check', '-'], dir, patch));
  assert.equal(readFileSync(path, 'utf8'), 'old rule\n');
  writeFileSync(path, 'changed independently\n');
  assert.notEqual(command('git', ['apply', '--check', '-'], dir, patch).status, 0);
  assert.notEqual(command('git', ['apply', '--check', '-'], dir, 'Improve the document.').status, 0);
  assert.equal(readFileSync(path, 'utf8'), 'changed independently\n');
  assert.equal(git(dir, ['rev-parse', 'HEAD']), head);
});
