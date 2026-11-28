// Historical measurement of the pre-amendment CLI. Keep production acceptance tests separate.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approveWorkflow, configureWorkflow } from './workflow-project.mjs';

const revision = '33577a59f2c3d5c5911e361c57eaf5753386477e';
const producer = fileURLToPath(new URL('../', import.meta.url));
const space = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-amendment-baseline-')));
const root = join(space, 'host');
const control = join(space, 'control');
const installed = join(space, 'install');
const image = process.env.LUBYANKA_TEST_IMAGE || 'node:22-bookworm-slim';
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const run = (exe, args, cwd) => execFileSync(exe, args, { cwd, env, encoding: 'utf8' });
const jsonFile = (path, value) => writeFileSync(path, JSON.stringify(value));

try {
  for (const dir of [root, control, installed]) mkdirSync(dir);
  const prefix = 'notes-research/oracle-scaffold';
  const archive = join(space, 'source.tar');
  run('git', ['archive', '--output', archive, revision, prefix], producer);
  run('tar', ['-xf', archive], space);
  const [pkg] = JSON.parse(run('npm', ['pack', '--offline', '--json', '--pack-destination', space], join(space, prefix)));
  run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', join(space, pkg.filename)], installed);
  const cliPath = join(installed, 'node_modules', pkg.name, 'managed.mjs');
  const git = (...args) => run('git', args, root).trim();
  function cli(args, status = 0) {
    const result = spawnSync(process.execPath, [cliPath, args[0], root, ...args.slice(1)], { env, encoding: 'utf8' });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return result;
  }
  const out = result => JSON.parse(result.stdout);
  git('init', '--template=', '-q', '-b', 'develop');
  writeFileSync(join(root, 'a.cjs'), "module.exports = require('./helper.cjs');\n");
  writeFileSync(join(root, 'helper.cjs'), 'module.exports = 1;\n');
  writeFileSync(join(root, 'b.cjs'), 'module.exports = 0;\n');
  writeFileSync(join(root, 'contract.md'), 'Keep the numeric interface.\n');
  const orders = '1. Change the value exported by a.\n2. Change the value exported by b.\n';
  configureWorkflow(root, cliPath, env, image, 'develop', [orders]);
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base');
  const head = git('rev-parse', 'HEAD');
  const orderPath = join(control, 'orders.md');
  writeFileSync(orderPath, 'Change the exported values.\n');
  jsonFile(join(control, 'gost.json'), { version: 1, method_locks: [], forbidden_shortcuts: [], protected_paths: ['contract.md'], visual_tokens: {} });
  const scope = path => ({ read: [], write: [path], snapshots: [], intentional_constraints: [] });
  jsonFile(join(control, 'scope.json'), { 'TASK-01': scope('a.cjs'), 'TASK-02': scope('b.cjs') });
  jsonFile(join(control, 'basis.json'), { contract: 'contract.md' });
  cli(['install-hooks']);
  cli(['gosplan', 'prepare', control], 1);
  cli(['gosplan', 'status'], 1);
  writeFileSync(orderPath, orders);
  approveWorkflow(root, cliPath, env, orderPath, join(control, 'plan.json'));
  assert.equal(out(cli(['gosplan', 'prepare', control])).tasks.length, 2);
  const dispatched = out(cli(['gosplan', 'dispatch']));
  assert.equal(existsSync(join(dispatched.lock, 'clarified_axioms.json')), false);
  assert.equal(readFileSync(join(dispatched.lock, 'raw_order.txt'), 'utf8'), orders.split('\n')[0] + '\n');
  const fixture = join(control, 'worker.json');
  const code = [
    "const assert = require('node:assert/strict');",
    "const packet = JSON.parse(require('node:fs').readFileSync(0));",
    "assert.deepEqual(Object.keys(packet.files), ['a.cjs']);",
    "assert.match(packet.files['a.cjs'].text, /helper[.]cjs/);",
    "console.log(JSON.stringify({status:'ABORT',dissent:'fixture: direct helper omitted'}));"
  ].join('\n');
  jsonFile(fixture, { image, command: ['node', '-e', code] });
  cli(['worker', 'run', fixture], 1);
  const failed = out(cli(['gosplan', 'status'])).tasks[0];
  assert.deepEqual(failed.worker.aborts, ['fixture: direct helper omitted']);
  assert.equal(failed.worker.status, 'FAILED');
  assert.equal(out(cli(['retry'], 2)).state, 'QUARANTINED');
  const result = out(cli(['execute'], 2));
  assert.deepEqual([result.status, result.id], ['pending', 'TASK-01']);
  cli(['gosplan', 'dispatch'], 1);
  const [first, second] = out(cli(['gosplan', 'status'])).tasks;
  assert.equal(first.politruk, undefined);
  assert.deepEqual([second.state, second.attempt], ['PENDING', 0]);
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('status', '--porcelain'), '');
  console.log(JSON.stringify({ revision, package: pkg.version, unnumberedPrepareExit: 1, tasks: 2,
    clarifiedAxioms: false, workerFiles: ['a.cjs'], abort: failed.worker.status, retry: first.state,
    politruk: false, execute: result.status, independentTask: [second.state, second.attempt], hostUnchanged: true }));
} finally {
  rmSync(space, { recursive: true, force: true });
}
