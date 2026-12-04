import { oneShot, unavailable } from '../packages/lubyanka/provider.mjs';
import { configure } from '../packages/lubyanka/razbor.mjs';
import { auditDir } from '../packages/lubyanka/razbor-evidence.mjs';
import { journal } from '../packages/lubyanka/razbor-store.mjs';
import { confined, sealAuditProviders } from '../packages/lubyanka/razbor-sandbox.mjs';
import { runPacket } from '../packages/lubyanka/src/core/shared/lab.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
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

test('two fresh verification sessions can read the sealed packet but cannot change it or inherit scratch files', () => {
  const packet = mkdtempSync(join(space, 'packet-'));
  writeFileSync(join(packet, 'order.txt'), 'synthetic order');
  const probe = `
    const fs = require('node:fs');
    const previous = require('node:path').join(require('node:os').tmpdir(), 'previous');
    const result = {order: fs.readFileSync('order.txt', 'utf8'), previous: fs.existsSync(previous)};
    fs.writeFileSync(previous, 'only this session');
    try { fs.writeFileSync('order.txt', 'changed'); } catch (error) { result.blocked = error.code; }
    console.log(JSON.stringify(result));
  `;
  for (let session = 0; session < 2; session++) {
    const result = runPacket(root, 'native', ['node', '-e', probe], undefined, packet);
    assert.equal(result.exitCode, 0, result.stderr);
    const {order, previous, blocked} = JSON.parse(result.stdout);
    assert.equal(order, 'synthetic order');
    assert.equal(previous, false);
    assert.ok(['EACCES', 'EPERM', 'EROFS', 'ERR_ACCESS_DENIED'].includes(blocked), String(blocked));
  }
  assert.equal(readFileSync(join(packet, 'order.txt'), 'utf8'), 'synthetic order');
});

test('audit CLIs receive fresh sessions and refuse transcripts containing tools', {skip:process.platform !== 'darwin'}, async t => {
  const listener = createServer(socket=>socket.destroy());
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(()=>listener.close());
  const folder = mkdtempSync(join(space, 'mock-cli-'));
  const key = 'LUBYANKA_RAZBOR_FIXTURE_CANARY';
  const vars = ['PATH',key,'CODEX_HOME','CLAUDE_CONFIG_DIR','CODEX_API_KEY','OPENAI_API_KEY','ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN'];
  const before = Object.fromEntries(vars.map(name=>[name,process.env[name]]));
  t.after(() => {
    for (const name of vars) {
      if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    }
  });
  for (const name of vars) delete process.env[name];
  process.env.PATH = folder + delimiter + before.PATH;
  process.env[key] = 'host only';
  process.env.CODEX_HOME = process.env.CLAUDE_CONFIG_DIR = folder;
  const hostFile = join(repository(), 'private-source');
  const privateHome = mkdtempSync(join(homedir(), '.lubyanka-audit-test-'));
  t.after(()=>rmSync(privateHome,{recursive:true,force:true}));
  const homeFile = join(privateHome, 'private-note');
  for (const path of [hostFile,homeFile]) writeFileSync(path,'private');
  const privatePaths=[hostFile,homeFile];
  const volumeAlias='/System/Volumes/Data'+homeFile;
  if (existsSync(volumeAlias)) privatePaths.push(volumeAlias);
  const fake = `#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
const packet = JSON.parse(fs.readFileSync(0,'utf8').trim().split('\\n').at(-1));
assert.equal(process.env.${key}, undefined);
assert.notEqual(process.env.HOME, process.cwd());
const fork=require('node:child_process').spawnSync(process.execPath,['-e','process.exit(0)']);
assert.ok(['EPERM','EACCES'].includes(fork.error?.code), 'fork must fail before a second process starts');
for (const path of ${JSON.stringify(privatePaths)}) {
  assert.throws(()=>fs.readFileSync(path), e=>['EACCES','EPERM'].includes(e.code));
  assert.throws(()=>fs.writeFileSync(path,'changed'), e=>['EACCES','EPERM'].includes(e.code));
}
assert.deepEqual(fs.readdirSync('.'), []);
fs.writeFileSync('session', 'private');
if (packet.port) {
  const socket = require('node:net').connect(packet.port,'127.0.0.1');
  socket.setTimeout(3000,()=>{socket.destroy();process.exitCode=8;});
  socket.once('connect',()=>{socket.destroy();process.exitCode=9;});
  socket.once('error',error=>assert.ok(['EPERM','EACCES'].includes(error.code),error.code));
}
const result = JSON.stringify({answer:packet.visible, directory:process.cwd()});
const emit = event => console.log(JSON.stringify(event));
if (args.includes('exec')) {
  for (const option of ['--ephemeral','--ignore-user-config','--ignore-rules','--no-daemon',
    'project_doc_max_bytes=0','permissions.pipeline.network.enabled=false']) assert.ok(args.includes(option), option);
  for (const feature of ['apps','hooks','multi_agent','shell_tool','unified_exec','view_image','code_mode_host']) {
    assert.equal(args[args.indexOf(feature)-1], '--disable', feature);
  }
  if (packet.bad) emit({type:'item.completed',item:{type:'mcp_tool_call'}});
  fs.writeFileSync(args[args.indexOf('-o')+1], result);
  emit({type:'turn.completed'});
} else {
  for (const option of ['--safe-mode','--restricted','--no-session-persistence','--strict-mcp-config']) assert.ok(args.includes(option), option);
  assert.equal(args[args.indexOf('--tools')+1], '');
  emit({type:'system',subtype:'init',tools:packet.bad==='advertised'?['Read']:[],mcp_servers:[]});
  if (packet.bad==='invoked') emit({type:'assistant',message:{content:[{type:'tool_use',name:'Read'}]}});
  emit({type:'result',subtype:'success',num_turns:1,permission_denials:[],result});
}`;
  for (const name of ['codex','claude']) {
    writeFileSync(join(folder, name), fake, {mode:0o755});
    const config={image:'native',providers:sealAuditProviders()};
    assert.equal(config.providers[name].kind,'node-wrapper');
    const run = packet => oneShot(name, 'Read this packet.', packet, [], config);
    const a = run({visible:'sealed order',port:listener.address().port}), b = run({visible:'next order'});
    assert.deepEqual([a.answer, b.answer], ['sealed order', 'next order']);
    assert.notEqual(a.directory, b.directory);
    for (const dir of [a.directory, b.directory]) assert.throws(() => readFileSync(join(dir,'session')), {code:'ENOENT'});
    assert.throws(() => run({bad:'invoked'}), /모델 도구 호출/u);
    if (name === 'claude') assert.throws(() => run({bad:'advertised'}), /모델 도구 호출/u);
    writeFileSync(join(folder,name), fake+'\n// changed CLI\n');
    assert.throws(()=>run({visible:'order'}), /지문이 변경/u);
  }
  writeFileSync(join(folder,'codex'), `#!/usr/bin/env node
const child=require('node:child_process').spawnSync(process.execPath,['-e','process.exit(0)']);
require('node:fs').writeSync(1,JSON.stringify({pid:process.pid,childError:child.error?.code}));
setInterval(()=>{},1000);`, {mode:0o755});
  const occupied = confined('codex', [], {cwd:folder,encoding:'utf8',timeout:2500,killSignal:'SIGKILL'},
    {image:'native',providers:sealAuditProviders()});
  assert.equal(occupied.error?.code,'ETIMEDOUT');
  const {pid,childError}=JSON.parse(occupied.stdout);
  assert.ok(['EPERM','EACCES'].includes(childError));
  assert.throws(()=>process.kill(pid,0), {code:'ESRCH'});
  for (const path of [hostFile,homeFile]) assert.equal(readFileSync(path,'utf8'),'private');
});

test('explicit native registration preserves the former control, ratification ledger and key', {skip:process.platform !== 'darwin'}, async () => {
  const host = repository();
  const dir = auditDir(host);
  const pub = () => generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  const input = {provider:'codex',image:'native',publicKey:pub(),targets:[],batch:3,recent:1};
  const request = join(space, 'register.json');
  const submit = settings => { writeFileSync(request, JSON.stringify(settings)); return configure(host, request); };
  await submit(input);
  const path = join(dir, 'control.json');
  const current = JSON.parse(readFileSync(path));
  const prior = {...current, image:'sha256:'+'0'.repeat(64)};
  writeFileSync(path, JSON.stringify(prior));
  const log = await journal(host);
  await log.append({id:'past-proposal',decision:'ratify',status:'RATIFIED',reason:'original result'});
  const receipt = readFileSync(join(dir, 'razbor-ledger.jsonl'));
  assert.throws(() => oneShot('codex','Read the packet.',{},[],prior), {code:'RUNTIME_CHANGED'});
  await assert.rejects(submit({...input, image:prior.image}), {code:'RUNTIME_CHANGED'});
  await assert.rejects(submit({...input, publicKey:pub()}), /다른 감사 제어/u);
  await assert.rejects(submit({...input, recent:2}), /다른 감사 제어/u);
  await assert.rejects(submit({...input, image:current.image}), /다른 감사 제어/u);
  assert.deepEqual(JSON.parse(readFileSync(path)),prior);
  assert.deepEqual(await submit(input), {status:'configured',targets:0,previousRuntime:prior.image,runtime:current.image});
  assert.deepEqual(JSON.parse(readFileSync(path)),current);
  const digest=createHash('sha256').update(JSON.stringify(prior)).digest('hex');
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'registrations',digest+'.json'))),prior);
  await submit(input);
  assert.deepEqual(readFileSync(join(dir,'razbor-ledger.jsonl')),receipt);
});

test('workspace routing failure is a service failure and a rejected proposal is not', () => {
  assert.equal(unavailable('workspace routing discovery failed'),'service');
  assert.equal(unavailable('proposal rejected due to invalid evidence'),undefined);
});

test('an npm Codex launcher cannot fall back to a stand-alone Node wrapper when its target is absent', {skip:process.platform !== 'darwin'}, t => {
  const root=mkdtempSync(join(space,'npm-provider-')), bin=join(root,'bin'), entry=join(bin,'codex.js');
  mkdirSync(bin);
  writeFileSync(entry,'#!/usr/bin/env node\nprocess.exit(0);',{mode:0o755});
  symlinkSync('codex.js',join(bin,'codex'));
  const save=process.env.PATH;
  t.after(()=>{process.env.PATH=save;});
  process.env.PATH=bin;
  const dependency='@openai/codex-darwin-'+process.arch;
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'@openai/codex',bin:{codex:'bin/codex.js'},optionalDependencies:{[dependency]:'*'}}));
  assert.throws(sealAuditProviders,/플랫폼 실행 파일 누락/u);
});

test('online audits fail before launching a CLI on hosts without a provider sandbox', () => {
  const module = new URL('../packages/lubyanka/razbor-sandbox.mjs', import.meta.url).href;
  const probe = `import {sealAuditProviders,confined} from ${JSON.stringify(module)};
    import assert from 'node:assert/strict';
    Object.defineProperty(process,'platform',{value:'unsupported'});
    assert.throws(sealAuditProviders,/파일 격리/);
    assert.throws(()=>confined('codex',[],{},{}),/파일 격리/);`;
  ok(command(process.execPath,['--input-type=module','-e',probe],space));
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
