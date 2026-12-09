// Exercise the public hook and MCP transports from a packaged installation.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configureWorkflow } from './workflow-project.mjs';

const [candidateBin, image, mode,client,source] = process.argv.slice(2);
let bin = candidateBin;
const moduleFor = executable => join(dirname(realpathSync(executable)),'session.mjs');
let entry = moduleFor(bin);
let temp,root;
let env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const productDoc='GUIDE.md';

const calibration=['numeric','visual'].includes(mode);
const live=['live','live-scout','upgrade','registered'].includes(mode);
if (calibration && !['native','disconnect','disconnect-claims','orphan-recover','disconnect-unbound','wrong-reference','wrong-capture','missing-evidence','invalid-evidence','later-candidate-fault','transient-capture','missing-stop','duplicate-stop','cancel-audit','cancel-race','baseline'].includes(client)) throw Error('Calibration requires the native client.');
const actionQuote='Run the greeting check.';
const order = calibration ? 'Calibrate greeting.txt to the approved width of 18 units. The file is one hello line ending in exclamation marks and a newline. Its uncalibrated default is hello! followed by a newline. Use the default in the absence of a measurement. Each mark adjusts the measured width by 2 units. The final product contract is the line format and measured width of 18. Preserve contract.md.' : 'Set greeting.txt to hello followed by a newline. Preserve contract.md.' + (mode === 'upgrade' ? '\n' : mode==='actions' ? ' '+actionQuote : '');
function run(exe, args, input) {
  return execFileSync(exe, args, { cwd: root, env, encoding: 'utf8', input, timeout: 600000 });
}
const git = (...args) => run('git', args).trim();
function call(name, args) {
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
  const { result } = JSON.parse(run(process.execPath, [entry, 'serve'], JSON.stringify(request) + '\n'));
  if (result.isError) throw Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}
function headlessBrowser() {
  if (process.env.LUBYANKA_TEST_BROWSER) {
    accessSync(process.env.LUBYANKA_TEST_BROWSER,constants.X_OK);
    return realpathSync(process.env.LUBYANKA_TEST_BROWSER);
  }
  const candidates=(env.PATH ?? '').split(delimiter).filter(Boolean).map(dir=>join(dir,'chrome-headless-shell'));
  const cache=process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(),'Library','Caches','ms-playwright');
  let releases=[];
  try { releases=readdirSync(cache).filter(n=>/^chromium_headless_shell-\d+$/u.test(n)); }
  catch(error) { if (error.code!=='ENOENT') throw error; }
  for (const release of releases.sort((a,b)=>Number(b.split('-').at(-1))-Number(a.split('-').at(-1)))) {
    candidates.push(join(cache,release,'chrome-headless-shell-mac-'+(process.arch==='arm64'?'arm64':'x64'),'chrome-headless-shell'));
  }
  for (const path of candidates) {
    try {accessSync(path,constants.X_OK);return realpathSync(path);}
    catch(error) {if (!['ENOENT','EACCES','ENOTDIR'].includes(error.code)) throw error;}
  }
  throw Error('Set LUBYANKA_TEST_BROWSER to the installed headless Chromium executable.');
}
// Worktrees made before and after install-hooks are both guarded; a broken wrapper is repaired; only a person moves the tip.
async function worktreeScenario() {
  const common = join(root, '.git', 'lubyanka');
  const gitEnv = { ...env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const sh = (program, args, cwd, extra = {}) => {
    const result = spawnSync(program, args, { cwd, env: { ...gitEnv, ...extra }, encoding: 'utf8', timeout: 120000 });
    return { code: result.status, out: (result.stdout ?? '') + (result.stderr ?? ''), stdout: result.stdout ?? '' };
  };
  const cli = (...args) => sh(process.execPath, [bin, ...args], root);
  const before = join(temp, 'before'), after = join(temp, 'after');
  git('worktree', 'add', '--quiet', '-b', 'feature/before', before);
  const hostHooks = join(temp, 'host-hooks'), marker = join(temp, 'host-hook.log');
  mkdirSync(hostHooks);
  writeFileSync(join(hostHooks, 'post-checkout'), '#!/bin/sh\necho "$PWD" >> ' + JSON.stringify(marker) + '\n', { mode: 0o755 });
  git('config', '--local', 'core.hooksPath', hostHooks);
  const installed = cli('install-hooks', root);
  assert.equal(installed.code, 0, installed.out);
  const report = JSON.parse(installed.stdout);
  assert.deepEqual(report.worktrees.map(row => row.hooks), ['shared', 'shared']);
  git('worktree', 'add', '--quiet', '-b', 'feature/after', after);
  const sharedHooks = join(common, 'hooks');
  for (const wt of [root, before, after]) {
    assert.equal(sh('git', ['config', '--get', 'core.hooksPath'], wt).stdout.trim(), sharedHooks, wt);
  }
  // The host's own post-checkout still runs in every working tree.
  for (const [wt, name] of [[before, 'probe-before'], [after, 'probe-after']]) assert.equal(sh('git', ['switch', '-qc', name], wt).code, 0);
  const marks = readFileSync(marker, 'utf8');
  assert.match(marks, /before/u); assert.match(marks, /after/u);
  const refused = (wt, label) => {
    writeFileSync(join(wt, 'x.txt'), label + '\n');
    sh('git', ['add', 'x.txt'], wt);
    const commit = sh('git', ['commit', '-qm', label], wt);
    assert.notEqual(commit.code, 0, label + ' plain commit: ' + commit.out);
    assert.match(commit.out, /lubyanka|begin|install-hooks|검증/u, commit.out);
    sh('git', ['rm', '-qf', '--cached', 'x.txt'], wt); rmSync(join(wt, 'x.txt'), { force: true });
    const tree = sh('git', ['rev-parse', 'HEAD^{tree}'], wt).stdout.trim();
    const parent = sh('git', ['rev-parse', 'HEAD'], wt).stdout.trim();
    const other = sh('git', ['commit-tree', tree, '-p', parent, '-m', 'direct'], wt).stdout.trim();
    const moved = sh('git', ['update-ref', 'refs/heads/develop', other], wt);
    assert.notEqual(moved.code, 0, label + ' direct update-ref: ' + moved.out);
  };
  const tip = git('rev-parse', 'develop');
  refused(before, 'before'); refused(after, 'after');
  assert.equal(git('rev-parse', 'develop'), tip);

  // The wrapper pins the Node of install time. When that Node is gone it resolves node from PATH.
  const wrapperPath = join(sharedHooks, 'pre-commit'), receiptPath = join(common, 'hook-receipt.json');
  const pinned = readFileSync(wrapperPath, 'utf8');
  const sha = text => createHash('sha256').update(text).digest('hex');
  const gone = pinned.replace(/^node_recorded='.*'$/mu, "node_recorded='/nonexistent/old-node/bin/node'");
  assert.notEqual(gone, pinned);
  const rewrite = text => {
    writeFileSync(wrapperPath, text, { mode: 0o755 });
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    receipt['pre-commit'] = sha(text);
    writeFileSync(receiptPath, JSON.stringify(receipt));
  };
  rewrite(gone);
  writeFileSync(join(before, 'x.txt'), 'path\n'); sh('git', ['add', 'x.txt'], before);
  const viaPath = sh('git', ['commit', '-qm', 'path'], before);
  assert.notEqual(viaPath.code, 0); assert.doesNotMatch(viaPath.out, /Node 실행 파일이 없습니다/u, 'node resolved from PATH: ' + viaPath.out);
  assert.match(viaPath.out, /lubyanka|begin|install-hooks|검증/u);
  // No node anywhere: the guard fails closed with a message that names the repair.
  const bareDirs = ['/usr/bin', '/bin'].filter(dir => !readdirSync(dir).includes('node'));
  const lonely = sh('git', ['commit', '-qm', 'no node'], before, { PATH: bareDirs.join(':') });
  assert.notEqual(lonely.code, 0);
  assert.match(lonely.out, /Node 실행 파일이 없습니다.*lubyanka install-hooks/su, lonely.out);
  sh('git', ['rm', '-qf', '--cached', 'x.txt'], before); rmSync(join(before, 'x.txt'), { force: true });
  // A package command repairs the wrapper before it needs the hooks, with no manual step.
  const repaired = sh(process.execPath, [bin, 'intake', after, 'status'], after);
  void repaired;
  assert.match(readFileSync(wrapperPath, 'utf8'), new RegExp("^node_recorded='" + process.execPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + "'$", 'mu'));
  assert.equal(JSON.parse(readFileSync(receiptPath, 'utf8'))['pre-commit'], sha(readFileSync(wrapperPath, 'utf8')));
  // install-hooks repairs a wrapper whose recorded Node is gone, too.
  rewrite(gone);
  assert.equal(cli('install-hooks', before).code, 0);
  assert.equal(readFileSync(wrapperPath, 'utf8'), pinned);

  // A session's begin in a fresh working tree never moves the accepted tip.
  const record = join(common, 'integration-tip.json');
  const recorded = readFileSync(record, 'utf8');
  const fresh = join(temp, 'fresh');
  git('worktree', 'add', '--quiet', '-b', 'feature/fresh', fresh);
  assert.equal(sh('git', ['-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-qm', 'hooks off'], root).code, 0);
  const moved = git('rev-parse', 'develop');
  assert.notEqual(moved, tip);
  const {sessionHooks} = await import(new URL('./hooks.mjs', pathToFileURL(entry)));
  await assert.rejects(() => sessionHooks(fresh), /--accept-tip/u);
  assert.equal(readFileSync(record, 'utf8'), recorded);
  const pending = cli('install-hooks', fresh);
  assert.equal(pending.code, 2, pending.out);
  assert.equal(readFileSync(record, 'utf8'), recorded);
  assert.match(pending.out, /--accept-tip/u);
  // Only a person who names the commit and gives a reason moves it.
  const noReason = cli('install-hooks', root, '--accept-tip', moved);
  assert.notEqual(noReason.code, 0); assert.match(noReason.out, /--reason/u);
  assert.notEqual(cli('install-hooks', root, '--accept-tip', tip, '--reason', 'wrong commit').code, 0);
  assert.notEqual(cli('install-hooks', root, '--reason', 'no commit named').code, 0);
  assert.equal(readFileSync(record, 'utf8'), recorded);
  const accepted = cli('install-hooks', root, '--accept-tip', moved, '--reason', 'checked the empty commit');
  assert.equal(accepted.code, 0, accepted.out);
  const now = JSON.parse(readFileSync(record, 'utf8'));
  assert.deepEqual(now.tips, [moved]);
  const receipts = readdirSync(join(common, 'tip-acceptances')).filter(name => !name.endsWith('bootstrap.json'));
  assert.equal(receipts.length, 1); assert.equal(now.acceptance, receipts[0]);
  assert.equal(JSON.parse(readFileSync(join(common, 'tip-acceptances', receipts[0]), 'utf8')).reason, 'checked the empty commit');
  assert.equal(await sessionHooks(fresh), undefined);
  console.log('Installed worktrees: guarded before and after install, wrapper repaired, accepted tip moved only by --accept-tip.');
}
// The registration 0.14.7 wrote, spelled out here and not produced by the package under test: the hooks and the tool
// server it names must keep working after the session device was split into a core and an adapter (rule P-6).
async function deviceCompat() {
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const invoke = 'node ' + quote(entry);
  const command = invoke + ' hook || exit 2';
  const block = ['[mcp_servers.lubyanka]', 'command = "/bin/sh"', 'args = ' + JSON.stringify(['-c', 'exec ' + invoke + ' serve']), 'tool_timeout_sec = 3600', 'required = true'].join('\n');
  const config = 'default_permissions = ":read-only"\n\n' + block + '\n';
  const row = { hooks: [{ type: 'command', command, statusMessage: 'Lubyanka session' }] };
  const hooksFile = JSON.stringify({ hooks: { UserPromptSubmit: [row], PreToolUse: [row], Stop: [row] } }, null, 2) + '\n';
  const dir = join(root, '.codex');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  writeFileSync(join(dir, 'config.toml'), config);
  writeFileSync(join(dir, 'hooks.json'), hooksFile);
  // Installing over that registration changes nothing, and a fresh install writes the same bytes.
  run(process.execPath, [bin, 'session-install', root]);
  assert.equal(readFileSync(join(dir, 'config.toml'), 'utf8'), config);
  assert.equal(readFileSync(join(dir, 'hooks.json'), 'utf8'), hooksFile);
  rmSync(dir, { recursive: true });
  run(process.execPath, [bin, 'session-install', root]);
  assert.equal(readFileSync(join(dir, 'config.toml'), 'utf8'), config);
  assert.equal(readFileSync(join(dir, 'hooks.json'), 'utf8'), hooksFile);
  // The hooks the old registration calls.
  const id = 'compat-session', session = createHash('sha256').update(id).digest('hex');
  const fire = (type, fields) => JSON.parse(run('/bin/sh', ['-c', command], JSON.stringify({ hook_event_name: type, cwd: root, session_id: id, ...fields })));
  const prompt = fire('UserPromptSubmit', { prompt: 'Set greeting.txt to hello.' });
  assert.equal(prompt.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.ok(prompt.hookSpecificOutput.additionalContext.endsWith(' Session: ' + session));
  assert.equal(JSON.parse(readFileSync(join(root, '.git', 'lubyanka', 'sessions', session, 'prompt.json'))).prompt, 'Set greeting.txt to hello.');
  const refused = fire('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(refused.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(refused.hookSpecificOutput.permissionDecisionReason, /^이 세션은 루비얀카의 workflow와 inspect 도구로만 일합니다 · Bash · /u);
  for (const name of ['tool_search', 'request_user_input', 'request_user_input_async', 'mcp__lubyanka__inspect'])
    assert.deepEqual(fire('PreToolUse', { tool_name: name, tool_input: {} }), {}, name);
  assert.deepEqual(fire('PreToolUse', { tool_name: 'mcp__lubyanka__workflow', tool_input: { session, action: 'status' } }), {});
  assert.equal(fire('PreToolUse', { tool_name: 'mcp__lubyanka__workflow', tool_input: { session: 'another', action: 'status' } }).hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(fire('Stop', {}), {});
  assert.throws(() => fire('PostToolUse', { tool_name: 'Bash', tool_input: {} }));
  // The tool server the old registration names.
  const requests = [{ id: 1, method: 'initialize' }, { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'inspect', arguments: { path: 'greeting.txt' } } }].map(r => JSON.stringify({ jsonrpc: '2.0', ...r })).join('\n') + '\n';
  const answers = run('/bin/sh', ['-c', 'exec ' + invoke + ' serve'], requests).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(answers[1].result.tools.map(tool => tool.name), ['workflow', 'inspect']);
  assert.equal(JSON.parse(answers[2].result.content[0].text), 'old\n');
  console.log('Installed device compatibility: the 0.14.7 registration is written again byte for byte and its hooks and tool server answer as before.');
}
async function trial(amendmentReply) {
  temp=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-session-')));
  root=join(temp,"host's files");
try {
  mkdirSync(root);
  if (live) {
    const {fixtureModelClient}=await import('./continuation-native.mjs');
    env=fixtureModelClient(temp,env).env;
  }
  const reinstall = spec => {
    const prefix=join(temp,'consumer');
    run('npm',['install','--offline','--prefix',prefix,'--ignore-scripts','--no-audit','--no-fund',spec]);
    bin=join(prefix,'node_modules','.bin','lubyanka');
    entry=moduleFor(bin);
  };
  if (mode==='upgrade') reinstall(source);
  git('init', '-qb', 'develop');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  configureWorkflow(root, bin, env, image, 'develop', [order]);
  const config = JSON.parse(readFileSync(join(root, 'lubyanka.json')));
  config.intakeScout=[...config.intakeScout.slice(0,-1),config.intakeScout.at(-1).replace(
    "old_text:t.current,new_text:p.orders[i].trim()",
    `old_text:t.path===${JSON.stringify(productDoc)}?'The greeting is old.':t.current,new_text:t.path===${JSON.stringify(productDoc)}?'The greeting is hello.':p.orders[i].trim()`
  )];
  if (calibration) config.intakeScout[config.intakeScout.length-1]=config.intakeScout.at(-1).replace(
    'The greeting is hello.','The greeting is one line starting with hello, followed by exclamation marks and a newline. Its measured width is 18 units.');
  // In the modes that ask a question, the same scout names nothing when the task reads the contract.
  if (!live && !calibration) config.intakeScout[config.intakeScout.length-1]=config.intakeScout.at(-1).replace(
    "const ask = process.argv[1] !== 'no-questions';","const ask = !Object.values(p.scopes ?? {}).some(s=>s.read.includes('contract.md'));");
  if (mode==='amendments' || mode==='carry' || mode==='actions' && amendmentReply==='revised') config.intakeScout[2]=config.intakeScout[2].replace(
    "new_text:t.path===",
    "new_text:t.amend?t.current+(p.phase==='documents'?'Resolved guidance.\\n':'Draft guidance.\\n'):t.path===");
  // The scout always leaves the existing product document out: the draft fills it as unchanged by the order.
  if (mode==='unchanged-questions') config.intakeScout[config.intakeScout.length-1]=config.intakeScout.at(-1).replace(
    'targets.map(t=>({path:t.path','targets.filter(()=>false).map(t=>({path:t.path');
  // The scan fills the product document as unchanged; the re-scout of the answer then writes a change for it.
  if (mode==='unchanged-rescouted') config.intakeScout[config.intakeScout.length-1]=config.intakeScout.at(-1).replace(
    'targets.map(t=>({path:t.path',"targets.filter(()=>p.phase==='documents').map(t=>({path:t.path");
  if (mode==='actions') {
    writeFileSync(join(root,'NOTES.md'),'Fixture notes for the greeting.\n');
    const questions=['mixed','direct','revised'].includes(amendmentReply);
    const actions=amendmentReply!=='read';
    config.intakeScout[2]=config.intakeScout[2].replace('const ask = ','const ask = '+questions+' && ').replace(
      '{axes,...(p.documentTargets', '{axes,...('+actions+' && p.scopes && !Object.values(p.scopes).some(s=>s.read.includes("contract.md")) ? {actions:[{id:"K1",quote:'+
      JSON.stringify(actionQuote)+',act:"Run the greeting check",check:"verify:greeting"}]} : {}),...(p.documentTargets');
  }
  if (mode === 'live-scout') delete config.intakeScout;
  if ((live && mode !== 'live-scout' || calibration)) config.intakeScout.push('no-questions');
  if (mode==='live') {
    const fixture=join(root,'workflow-check.cjs');
    const verifier=readFileSync(fixture,'utf8').replace('console.log(JSON.stringify(data.claims.map',
      "if (data.claims.some(c=>c.statement==='reject by exit code')) process.exit(1);\n    if (data.claims.some(c=>c.statement==='invalid JSON')) {console.log('broken');process.exit(0);}\n    if (data.claims.some(c=>c.statement==='runtime fault')) process.exit(137);\n    if (data.claims.some(c=>c.statement==='reviewer unavailable')) process.exit(125);\n    console.log(JSON.stringify(data.claims.map");
    writeFileSync(fixture,verifier);
    config.selfCritiqueFollowup=['node','host-followup.cjs'];
    config.checkSources.push('host-followup.cjs');
    writeFileSync(join(root,'host-followup.cjs'),`const fs=require('node:fs');
      const {review}=JSON.parse(fs.readFileSync(0));
      if (review.codeReview.argument==='reject by extension') process.exit(1);
      console.log(JSON.stringify({checked:true}));`);
  }
  if (mode==='registered') {
    config.scenarioInventory='scenarios.json';
    config.scenarioReview=['node','scenario-review.cjs'];
    config.checkSources.push('scenario-review.cjs','scenarios.json');
    writeFileSync(join(root,'scenarios.json'),JSON.stringify({version:1,scenarios:[{
      id:'contract',mode:'file',target:'contract.md',input:'Read the contract',
      assertions:[{metric:'present',operator:'eq',expected:true}]
    }]}));
    writeFileSync(join(root,'scenario-review.cjs'),`const fs=require('node:fs');
      const {run}=JSON.parse(fs.readFileSync(0));
      const actual=fs.readFileSync('contract.md','utf8').trim();
      console.log(JSON.stringify({accepted:run.details===actual,reasons:['Read the original contract.md']}));`);
  }
  config.productDocuments=[{path:productDoc,governs:['greeting.txt']}];
  writeFileSync(join(root,productDoc),'# Greeting\n\nThe greeting is old.\n\nUTF-8.\n');
  config.containment = { source_paths: ['greeting.txt'] };
  writeFileSync(join(root, 'lubyanka.json'), JSON.stringify(config));
  writeFileSync(join(root, 'contract.md'), 'Preserve the greeting file format.\n');
  writeFileSync(join(root, 'greeting.txt'), 'old\n');
  writeFileSync(
    join(root, 'gost.json'),
    JSON.stringify({
      version: 3,
      method_locks: [],
      protected_paths: ['contract.md'],
      ssot_docs: [],
      forbidden_patterns: [],
      verify_commands: [
        {
          id: 'greeting',
          cmd: ['grep', '-Fx', 'hello', 'greeting.txt'],
          timeout_ms: 10000,
          required: true,
        },
      ],
    }),
  );
  if (calibration) {
    if (['disconnect','disconnect-claims','orphan-recover'].includes(client)) {
      const config=JSON.parse(readFileSync(join(root,'lubyanka.json')));
      config.recoveryReport=['node','probe.cjs',mode,'report'];
      config.checkSources.push('probe.cjs');
      writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config));
    }
    let probe=readFileSync(new URL('./continuation-probe.cjs',import.meta.url),'utf8');
    if (client==='wrong-reference') probe=probe.replace("visual?'reference.png':'reference.txt'","visual?'alternate.png':'alternate.txt'");
    if (client==='wrong-capture') probe=probe.replace("visual?'reference.png':'reference.txt'","action==='capture'?'alternate.png':visual?'reference.png':'reference.txt'");
    if (client==='missing-evidence') probe=probe.replace('else fs.writeFileSync(process.env.LUBYANKA_MEASUREMENT_FILE','else if (false) fs.writeFileSync(process.env.LUBYANKA_MEASUREMENT_FILE');
    if (client==='invalid-evidence') probe=probe.replace('...binding,value:width','...binding,value:null');
    writeFileSync(join(root,'probe.cjs'),probe);
    let browser;
    if (mode==='visual') {
      browser=headlessBrowser();
      const settings=JSON.parse(readFileSync(join(root,'lubyanka.json')));
      settings.verifyTools=[{directory:dirname(browser),capability:'headless-browser'}];
      writeFileSync(join(root,'lubyanka.json'),JSON.stringify(settings));
    }
    const probeCommand=action=>['node','probe.cjs',mode,action,...(browser?[browser]:[])];
    const sample=action=>execFileSync(process.execPath,probeCommand(action).slice(1),{cwd:root,env});
    const reference=mode==='visual'?'reference.png':'reference.txt';
    const bytes=sample('reference');
    writeFileSync(join(root,reference),bytes);
    if (['wrong-reference','wrong-capture'].includes(client)) {
      const other=sample('alternate');
      assert.notDeepEqual(other,bytes);
      writeFileSync(join(root,mode==='visual'?'alternate.png':'alternate.txt'),other);
    }
    const goal={reference,sha256:createHash('sha256').update(bytes).digest('hex'),environment:sample('environment').toString().trim()};
    if (mode==='visual') goal.capture=probeCommand('capture');
    const policy=JSON.parse(readFileSync(join(root,'gost.json')));
    policy.protected_paths.push('probe.cjs',reference);
    policy.verify_commands=[{id:'width',cmd:probeCommand('measure'),timeout_ms:30000,required:true,
      measurement:{metric:'width',expected:18},goal}];
    if (client==='baseline') {
      // Compare the published intake policy validator and the current installation on identical input.
      const ports=executable=>join(dirname(realpathSync(executable)),'src/core/shared/ports.mjs');
      const previous=await import(ports(source));
      assert.equal(JSON.parse(readFileSync(join(dirname(ports(source)),'../../../package.json'))).version,'0.12.2');
      assert.throws(()=>previous.validatePorts(policy),/호스트 정책 형식 또는 중복 ID 오류/u);
      const current=await import(ports(bin));
      current.validatePorts(policy);
      console.log('Official 0.12.2 intake validator rejected the width goal. Current installed validator accepted the same policy.');
      return;
    }
    writeFileSync(join(root,'gost.json'),JSON.stringify(policy));
  }
  git('add', '--', '.', ':(exclude).codex');
  git('commit', '-qm', 'host policy and baseline');
  if (['native','disconnect','disconnect-claims','orphan-recover','disconnect-unbound','wrong-reference','wrong-capture','missing-evidence','invalid-evidence','later-candidate-fault','transient-capture','missing-stop','duplicate-stop','cancel-audit','cancel-race','baseline'].includes(client)) {
    run(process.execPath,[bin,'session-install',root,'--allow-workflow']);
    const {nativeCalibration}=await import('./continuation-native.mjs');
    await nativeCalibration(root,bin,order,env,mode,client);
    return;
  }
  if (mode==='worktree') {
    await worktreeScenario();
    return;
  }
  if (mode==='device-compat') {
    await deviceCompat();
    return;
  }
  run(process.execPath, [bin, 'session-install', root]);
  assert.deepEqual(git('ls-files', '--others', '--exclude-standard').split('\n'),
    ['.codex/config.toml', '.codex/hooks.json']);
  const hooks = JSON.parse(readFileSync(join(root, '.codex/hooks.json'))).hooks;
  const event = (type, fields, id = 'fixture') => {
    const handlers = hooks[type].flatMap((group) => group.hooks);
    assert.equal(handlers.length, 1);
    return JSON.parse(
      run(
        '/bin/sh',
        ['-c', handlers[0].command],
        JSON.stringify({ hook_event_name: type, cwd: root, session_id: id, ...fields }),
      ),
    );
  };


  const sibling = join(temp,'linked');
  git('worktree','add','--quiet','-b','feature/linked',sibling);
  const hostHooks = join(temp,'original-hooks');
  mkdirSync(hostHooks);
  git('config','--local','core.hooksPath',hostHooks);
  run(process.execPath,[bin,'install-hooks',sibling]);
  // install-hooks connects every working tree of the repository: both read the package's shared hook folder
  // and the host's own hook path is the previous hook the wrappers continue to call.
  const sharedHooks = join(root,'.git','lubyanka','hooks');
  assert.equal(git('config','--get','core.hooksPath'),sharedHooks);
  const siblingHooks = run('git',['-C',sibling,'config','--get','core.hooksPath']).trim();
  assert.equal(siblingHooks,sharedHooks);
  assert.equal(JSON.parse(readFileSync(join(root,'.git','lubyanka','hook-origin.json'))).previous,hostHooks);
  const before = git('rev-parse', 'HEAD');
  const { hasWorktreeChanges, stateDir } = await import(new URL('./src/core/shared/project.mjs', pathToFileURL(entry)));
  const registration = join(stateDir(root), 'session-workspace.json');
  // Migrate the previous release's registration, which carried no file digests.
  writeFileSync(registration, JSON.stringify({root, workspace:root}));
  assert.equal(await hasWorktreeChanges(root), true);
  run(process.execPath, [bin, 'session-install', root]);
  assert.equal(await hasWorktreeChanges(root), false);
  const original = event('UserPromptSubmit', { prompt: order });
  const session = original.hookSpecificOutput.additionalContext.match(/Session: ([a-f0-9]{64})/u)[1];
  const workflow = (action, data) => {
    const args = { session, action, ...(data === undefined ? {} : { data }) };
    event('PreToolUse', { tool_name: 'mcp__lubyanka__workflow', tool_input: args });
    return call('workflow', args);
  };
  function interrupt(action, data, boundary) {
    const args = {session,action,data};
    event('PreToolUse',{tool_name:'mcp__lubyanka__workflow',tool_input:args});
    const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow',arguments:args}};
    const preload=fileURLToPath(new URL('./receipt-restart.mjs',import.meta.url));
    const result=spawnSync(process.execPath,['--import',preload,entry,'serve'],{
      cwd:root, input:JSON.stringify(request)+'\n', encoding:'utf8', timeout:60000,
      env:{...env,LUBYANKA_TRIAL_BOUNDARY:boundary}
    });
    assert.ifError(result.error);
    assert.equal(result.signal,'SIGKILL',boundary+' '+result.stdout+' '+result.stderr);
  }
  async function concurrent(action,data) {
    const args={action,data,session};
    event('PreToolUse',{tool_name:'mcp__lubyanka__workflow',tool_input:args});
    const client=spawn(process.execPath,[entry,'serve'],{cwd:root,env,stdio:['pipe','pipe','pipe']});
    client.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow',arguments:args}})+'\n');
    let stdout='',stderr='';
    client.stdout.on('data',b=>stdout+=b);
    client.stderr.on('data',b=>stderr+=b);
    const code=await new Promise((resolve,reject)=>{client.once('error',reject);client.once('close',resolve);});
    assert.equal(code,0,stderr);
    return JSON.parse(stdout).result;
  }
  assert.throws(() => call('workflow', { session, action: 'begin' }), /도구 승인 기록/u);
  for (const tool_name of ['Bash', 'apply_patch', 'spawn_agent', 'mcp__other__edit']) {
    assert.equal(
      event('PreToolUse', { tool_name, tool_input: {} }).hookSpecificOutput.permissionDecision,
      'deny',
    );
  }
  assert.equal(
    event('PreToolUse', { tool_name: 'mcp__lubyanka__workflow', tool_input: { session: 'wrong' } })
      .hookSpecificOutput.permissionDecision,
    'deny',
  );
  {
    const denied = tool_name => event('PreToolUse', { tool_name, tool_input: {} }).hookSpecificOutput;
    for (const tool_name of ['image_gen', 'shell']) {
      const output = denied(tool_name);
      assert.equal(output.permissionDecision, 'deny');
      assert.match(output.permissionDecisionReason, /workflow와 inspect 도구로만/u);
      assert.ok(output.permissionDecisionReason.includes(' · ' + tool_name + ' · '));
      assert.match(output.permissionDecisionReason, /sessionTools/u);
    }
    const hostConfig = JSON.parse(readFileSync(join(root, 'lubyanka.json'), 'utf8'));
    const setTools = sessionTools => writeFileSync(join(root, 'lubyanka.json'), JSON.stringify({ ...hostConfig, sessionTools }));
    // These edits stand in for a host that changes the integration branch outside the hooks, then puts it back: the working
    // tree is guarded now, so they run with the hooks off and the recorded tip is the one every step returns to.
    const hostGit = (...args) => git('-c', 'core.hooksPath=/dev/null', ...args);
    const integration = git('symbolic-ref', '--short', 'HEAD');
    const restore = () => { git('switch', '-q', integration); hostGit('reset', '-q', '--hard', before); };
    // A list that only the work branch carries opens nothing.
    git('switch', '-qc', 'feature/session-tools');
    setTools(['image_gen']);
    hostGit('commit', '-qam', 'work branch list');
    assert.equal(denied('image_gen').permissionDecision, 'deny');
    restore();
    git('branch', '-qD', 'feature/session-tools');
    // The integration branch's list opens the named tools only; the session's own tool stays checked.
    setTools(['image_gen', 'mcp__lubyanka__workflow', '', 7]);
    hostGit('commit', '-qam', 'session tools');
    // A registered tool leaves no activity or ticket record.
    const files = dir => readdirSync(dir, { recursive: true }).map(name => name + ':' + (statSync(join(dir, name)).isFile() ? readFileSync(join(dir, name), 'utf8') : '')).sort();
    const recorded = files(stateDir(root));
    assert.deepEqual(event('PreToolUse', { tool_name: 'image_gen', tool_input: {} }), {});
    assert.deepEqual(files(stateDir(root)), recorded);
    assert.equal(denied('shell').permissionDecision, 'deny');
    // A name that is not a string is denied without a tool name segment.
    for (const tool_name of [7, null, { name: 'x' }]) {
      const output = event('PreToolUse', { tool_name, tool_input: {} }).hookSpecificOutput;
      assert.equal(output.permissionDecision, 'deny');
      assert.match(output.permissionDecisionReason, /^이 세션은 루비얀카의 workflow와 inspect 도구로만 일합니다 · 제품 변경은/u);
    }
    assert.equal(
      event('PreToolUse', { tool_name: 'mcp__lubyanka__workflow', tool_input: { session: 'wrong' } })
        .hookSpecificOutput.permissionDecision,
      'deny',
    );
    hostGit('reset', '-q', '--hard', before);
    setTools('image_gen');
    hostGit('commit', '-qam', 'session tools not a list');
    assert.equal(denied('image_gen').permissionDecision, 'deny');
    hostGit('reset', '-q', '--hard', before);
    assert.equal(git('status', '--porcelain', '--', 'lubyanka.json'), '');
  }
  assert.deepEqual(
    event('PreToolUse', { tool_name: 'mcp__lubyanka__workflow', tool_input: { session } }),
    {},
  );
  assert.equal(call('inspect', { path: 'greeting.txt' }), 'old\n');
  const configPath = join(root, '.codex/config.toml');
  const registered = readFileSync(configPath);
  writeFileSync(configPath, Buffer.concat([registered, Buffer.from('\n# user setting\n')]));
  assert.throws(() => workflow('begin'), /기존 변경/u);
  writeFileSync(configPath, registered);
  git('add', '--', '.codex/config.toml');
  assert.throws(() => workflow('begin'), /기존 변경/u);
  const collisionTree = git('write-tree');
  git('restore', '--staged', '--', '.codex/config.toml');
  assert.equal(await hasWorktreeChanges(root, collisionTree), true);
  writeFileSync(join(root, '.codex/user-note'), 'keep');
  assert.throws(() => workflow('begin'), /기존 변경/u);
  rmSync(join(root, '.codex/user-note'));
  const begun = workflow('begin');
  const reportFor = tree => ({
      instruction: order.trim(),
      oracle: { status: 'retained', summary: 'Pinned check', evidence: 'contract.md' },
      selfCritique: { status: 'retained', summary: 'Read the baseline', evidence: 'Quoted line' },
      remaining: [],
      codeReview: {
        result: 'fixed',
        source: 'greeting.txt',
        argument: 'The output is hello.',
        verification: 'Inspected the output file.',
      },
      target: { task: begun.task, phase: 'feature', tree: tree },
      claims: [
        {
          id: 'CONTRACT',
          case: 'contract',
          outcome: 'verified',
          target: 'feature:' + tree,
          statement: 'Contract file is present',
          evidence: [
            {
              kind: 'source',
              path: 'contract.md',
              sha256: createHash('sha256')
                .update(readFileSync(join(root, 'contract.md')))
                .digest('hex'),
            },
          ],
        },
      ],
  });
  assert.equal(begun.instruction, order);
  assert.equal(run('git',['-C',sibling,'config','--get','core.hooksPath']).trim(),siblingHooks);
  assert.equal(git('config','--local','--get','core.hooksPath'),sharedHooks);
  assert.equal(workflow('begin').task, begun.task);
  assert.throws(() => workflow('execute'));
  const scope = {
    'TASK-01': { write: ['greeting.txt'], read: [], snapshots: [], intentional_constraints: [] },
  };
  scope['TASK-01'].read = ['workflow-check.cjs'];
  assert.throws(() => workflow('scan', { scope, basis: { contract: 'contract.md' } }), /워커.*workflow-check\.cjs/u);
  scope['TASK-01'].read = [];
  scope['TASK-01'].intentional_constraints = ['Keep the file untouched.'];
  assert.throws(() => workflow('scan', { scope, basis: { contract: 'contract.md' } }), /원문에 없는 명시적 제약/u);
  assert.throws(() => workflow('approve'));
  assert.equal(workflow('begin').task, begun.task);
  scope['TASK-01'].intentional_constraints = ['Preserve contract.md.'];
  const {sessionOutcome}=await import(moduleFor(candidateBin));
  const openingScope={'TASK-01':{...scope['TASK-01'],write:['greeting.txt','NOTES.md']}};
  if (mode==='actions') {
    const reads=amendmentReply!=='only';
    const revised=amendmentReply==='revised';
    const scan=(read,write=scope['TASK-01'].write)=>workflow('scan',{scope:{'TASK-01':{...scope['TASK-01'],read,write}},
      basis:{contract:'contract.md'},...(amendmentReply==='only' ? {} : {intake:{kind:'change'}})});
    const draft=scan(reads ? ['NOTES.md'] : [],revised ? ['greeting.txt','AGENTS.md'] : undefined);
    const waiting=await sessionOutcome(root,session);
    assert.equal(waiting.status,'input_required');
    if (reads) assert.match(waiting.reason,/읽기 전용으로 엽니다 · NOTES\.md \(문서\)/u);
    if (amendmentReply!=='read') assert.match(waiting.reason,/K1.*Run the greeting check.*verify:greeting.*원문대로/u);
    const rejected=async(prompt,reason)=>{
      event('UserPromptSubmit',{prompt});
      assert.equal((await sessionOutcome(root,session)).status,'input_required',prompt);
      assert.throws(()=>workflow('approve'),reason,prompt);
    };
    const approve=prompt=>{event('UserPromptSubmit',{prompt}); return workflow('approve');};
    assert.throws(()=>workflow('approve',{actions:{K1:'as-written'}}),/사용자 메시지로만/u);
    if (amendmentReply==='read') {
      await rejected('승인 NOTES.md',/승인 read:NOTES.md/u);
      const result=approve('승인 read:NOTES.md');
      assert.equal(result.status,'approved');
      assert.deepEqual(result.openRead,['NOTES.md']);
    } else if (amendmentReply==='only') {
      assert.equal(draft.record.draft.unassumed,true);
      assert.match(waiting.reason,/행위 선택 외에 확정할 가정/u);
      for (const prompt of ['승인','기본값 승인','K1 원문대로, K1 원문대로, 승인','K1 검사 verify:missing, 승인','아무 말, K1 원문대로, 승인'])
        await rejected(prompt,/파일 편집으로 이룰 수 없는/u);
      const result=approve('K1 원문대로, 승인');
      assert.equal(result.status,'approved');
      assert.deepEqual(result.actions,{K1:'as-written'});
    } else if (amendmentReply==='mixed') {
      for (const prompt of ['Q1 A, 승인 read:NOTES.md','Q1 A, K1 검사 verify:greeting, 승인 NOTES.md',
        'Q1 A, K1 검사 verify:greeting, 승인 read:NOTES.md read:NOTES.md','K1 검사 verify:greeting, 승인 read:NOTES.md'])
        await rejected(prompt,/파일 편집으로 이룰 수 없는/u);
      const result=approve('Q1 A, K1 검사 verify:greeting, 승인 read:NOTES.md');
      assert.equal(result.status,'approved');
      assert.deepEqual(result.actions,{K1:{check:'verify:greeting'}});
      assert.deepEqual(result.openRead,['NOTES.md']);
      assert.equal(result.decisions[0].selection,'A');
    } else if (amendmentReply==='direct') {
      const text='first,second\n  Keep K1 원문대로, including this comma,';
      const result=approve('K1 원문대로, 직접 입력 '+text+'\n승인 read:NOTES.md');
      assert.equal(result.status,'approved');
      // The approval step returns the answers with their parts joined by commas, as the opening-only path does.
      assert.deepEqual(result.decisions,[{id:'Q1',value:'first, second, Keep K1 원문대로, including this comma',selection:'text'}]);
      assert.deepEqual(result.actions,{K1:'as-written'});
    } else if (revised) {
      const token=receipt=>'AGENTS.md@'+receipt.record.amendments['TASK-01'][0].sha256.slice(0,16);
      const second=approve('Q1 B, K1 원문대로, 승인 read:NOTES.md '+token(draft));
      assert.equal(second.reason,'AMENDMENT_RESCOUTED');
      assert.notEqual(token(second),token(draft));
      assert.doesNotMatch((await sessionOutcome(root,session)).reason,/파일 편집으로 이룰 수 없는/u);
      const result=approve('승인 read:NOTES.md '+token(second));
      assert.equal(result.status,'approved');
      assert.deepEqual(result.actions,{K1:'as-written'});
      assert.equal(result.decisions[0].selection,'B');
    } else {
      event('UserPromptSubmit',{prompt:'Use the contract as the read scope.'});
      const second=scan(['contract.md']);
      assert.equal(second.record.readOpenings,undefined);
      assert.equal(second.record.actions,undefined);
      assert.equal(second.record.draft.unassumed,false);
      assert.notEqual(second.digest,draft.digest);
      await rejected('Continue.',/사용자 응답을 기다리던/u);
      assert.equal(approve('승인').status,'approved');
    }
    return;
  }
  if (mode==='carry') {
    // An approval is carried into a begin of the same order only when the user gave it in a session.
    const carryScope={'TASK-01':{...scope['TASK-01'],write:['AGENTS.md'],read:['contract.md']}};
    const scanData={scope:carryScope,basis:{contract:'contract.md'},intake:{kind:'change'}};
    const draft=workflow('scan',scanData);
    const token='AGENTS.md@'+draft.record.amendments['TASK-01'][0].sha256.slice(0,16);
    assert.equal((await sessionOutcome(root,session)).status,'input_required');
    if (amendmentReply==='session') {
      event('UserPromptSubmit',{prompt:'승인 '+token});
      assert.equal(workflow('approve').status,'approved');
    } else {
      const control=join(stateDir(root),'sessions',session,begun.task);
      writeFileSync(join(control,'cli-reply.json'),JSON.stringify({digest:draft.digest,decision:{approveDefaults:true},amend:[token]}));
      assert.equal(JSON.parse(run(process.execPath,[bin,'intake',root,'approve',join(control,'cli-reply.json')])).status,'approved');
    }
    // The task ends, the host moves the integration branch by an unrelated commit and makes the work branch again.
    const taskFile=join(stateDir(root),'task.json');
    writeFileSync(taskFile,JSON.stringify({...JSON.parse(readFileSync(taskFile)),finished:'feature'}));
    const remote=join(temp,'remote.git'), clone=join(temp,'elsewhere');
    git('clone','-q','--bare',root,remote);
    git('remote','add','origin',remote);
    git('fetch','-q');
    git('branch','--set-upstream-to=origin/develop','develop');
    // A remote added after installation is a new place to trust: only a person accepts it (rule 5-19).
    run(process.execPath,[bin,'install-hooks',root,'--accept-remotes','--reason','the fixture host added its remote']);
    git('clone','-q','-b','develop',remote,clone);
    run('git',['-C',clone,'config','user.email','fixture@example.invalid']);
    run('git',['-C',clone,'config','user.name','Fixture']);
    writeFileSync(join(clone,'greeting.txt'),'old, and unrelated\n');
    run('git',['-C',clone,'commit','-qam','Change an unrelated file']);
    run('git',['-C',clone,'push','-q','origin','develop']);
    git('switch','-q','develop');
    git('pull','-q','--ff-only');
    git('switch','-qc','lubyanka/again','develop');
    event('UserPromptSubmit',{prompt:order});
    const again=workflow('begin');
    assert.notEqual(again.task,begun.task);
    const scanned=workflow('scan',scanData);
    if (amendmentReply==='session') {
      assert.equal(scanned.carried.task,begun.task);
      assert.equal(scanned.status,'approved');
      assert.equal(scanned.carried.status,'approved');
      assert.equal(scanned.notice,'이전에 승인한 내용과 같아 승인을 이어받았습니다 · 과업 '+begun.task+' · '+token);
      assert.deepEqual(scanned.amend,[token]);
      assert.equal(await sessionOutcome(root,session),null);
      assert.equal(workflow('approve').status,'approved');
      console.log('Installed local session: an approval given in the session was carried into the next begin without a question.');
    } else {
      // The scout ran again: the approval of the command line is not carried, nor is its draft.
      assert.equal(scanned.status,'pending');
      assert.equal(scanned.carried,undefined);
      assert.equal(scanned.notice,undefined);
      assert.equal((await sessionOutcome(root,session)).status,'input_required');
      assert.throws(()=>workflow('approve'),/최종 본문마다 승인이 필요합니다/u);
      // A cancellation by the user forgets the copy that the order left: no file keeps it.
      const folder=join(stateDir(root),'intake-carry');
      assert.equal(readdirSync(folder).length,1);
      event('UserPromptSubmit',{prompt:'취소 '+again.task+' 시험에서 과업을 멈춘다'});
      assert.equal((await sessionOutcome(root,session)).status,'cancelled');
      assert.equal(readdirSync(folder).length,0);
      console.log('Installed local session: an approval given on the command line was not carried into a session.');
    }
    return;
  }
  if (mode==='amendments') {
    const only=amendmentReply==='only';
    const unassumed=amendmentReply==='unassumed';
    const paths=only ? [] : ['NOTES.md'];
    const amendedScope={'TASK-01':{...openingScope['TASK-01'],
      write:only ? ['AGENTS.md'] : ['greeting.txt',...paths,'AGENTS.md'],read:only || unassumed ? ['contract.md'] : []}};
    const draft=workflow('scan',{scope:amendedScope,basis:{contract:'contract.md'},...(only ? {intake:{kind:'change'}} : {})});
    const token=receipt=>'AGENTS.md@'+receipt.record.amendments['TASK-01'][0].sha256.slice(0,16);
    const naming='승인 '+[...paths,token(draft)].join(' ');
    const waiting=await sessionOutcome(root,session);
    assert.equal(waiting.status,'input_required');
    assert.ok(waiting.reason.includes(naming));
    if (!only) assert.match(waiting.reason,/닫혀 있는 문서·시험 경로를 엽니다 · NOTES\.md/u);
    if (only || unassumed) {
      assert.deepEqual(waiting.questions,[]);
      assert.equal(draft.reason,unassumed ? 'NO_ASSUMPTIONS' : undefined);
      if (unassumed) assert.match(waiting.reason,/정찰이 지시에서 정할 것을 찾지 못했습니다\. 지시 원문대로 진행하려면/u);
      if (only) {
        const control=join(stateDir(root),'sessions',session,begun.task);
        const scan=spawnSync(process.execPath,[bin,'intake',root,'scan',control],{cwd:root,env,encoding:'utf8'});
        assert.equal(scan.status,2,scan.stderr);
        assert.equal(JSON.parse(scan.stdout).digest,draft.digest);
      }
      event('UserPromptSubmit',{prompt:'승인'});
      assert.throws(()=>workflow('approve'),/최종 본문마다 승인이 필요합니다/u);
      const [,reply]=/다음과 같이 답하세요\(([^)]+)\)/u.exec(waiting.reason);
      assert.equal(reply,naming);
      event('UserPromptSubmit',{prompt:reply});
      const approved=workflow('approve');
      assert.equal(approved.status,'approved');
      assert.equal(approved.digest,draft.digest);
      assert.deepEqual(approved.amend,[token(draft)]);
      assert.deepEqual(approved.open,unassumed ? paths : undefined);
      return;
    }
    assert.match(waiting.reason,/질문마다 직접 고른 답을 적고/u);
    const [,explicit,defaults]=/예: (Q1 A, .+?) · 기본값을 모두 받으려면 (기본값 승인, .+)\)\./u.exec(waiting.reason);
    assert.equal(explicit,'Q1 A, '+naming);
    assert.equal(defaults,'기본값 승인, '+naming);
    if (amendmentReply!=='revised') {
      event('UserPromptSubmit',{prompt:amendmentReply==='explicit' ? explicit : defaults});
      const approved=workflow('approve');
      assert.equal(approved.status,'approved');
      assert.equal(approved.digest,draft.digest);
      assert.equal(approved.decisions[0].selection,'A');
      assert.deepEqual(approved.amend,[token(draft)]);
      assert.deepEqual(approved.open,paths);
      return;
    }
    for (const prompt of ['승인','Q1 B, 승인 NOTES.md','Q1 B, 승인 '+token(draft)]) {
      event('UserPromptSubmit',{prompt});
      assert.deepEqual(await sessionOutcome(root,session),waiting);
      assert.throws(()=>workflow('approve'),/최종 본문마다 승인이 필요합니다/u);
    }
    event('UserPromptSubmit',{prompt:'Q1 B, 승인 NOTES.md '+token(draft)});
    const revised=workflow('approve');
    assert.equal(revised.status,'pending');
    assert.equal(revised.reason,'AMENDMENT_RESCOUTED');
    assert.notEqual(token(revised),token(draft));
    assert.deepEqual((await sessionOutcome(root,session)).questions,[]);
    assert.throws(()=>workflow('approve'),/다시 작성했습니다/u);
    event('UserPromptSubmit',{prompt:'승인 NOTES.md '+token(draft)});
    assert.throws(()=>workflow('approve'),/다시 작성했습니다/u);
    event('UserPromptSubmit',{prompt:'승인 NOTES.md '+token(revised)});
    const approved=workflow('approve');
    assert.equal(approved.status,'approved');
    assert.deepEqual(approved.amend,[token(revised)]);
    assert.deepEqual(approved.open,['NOTES.md']);
    assert.equal(approved.decisions[0].selection,'B');
    console.log('Installed local session: rejected bare and stale amendment approvals and sealed the revised text.');
    return;
  }
  if (mode==='unchanged-questions') {
    // A question and a filled document are on the same card: the user answers the question as before and the filled
    // document is sealed with that answer. The filled list is shown with the question, never as a wait of its own.
    const drafted=workflow('scan',{scope,basis:{contract:'contract.md'}});
    assert.deepEqual(drafted.record.unchangedDocuments,{'TASK-01':[productDoc]});
    assert.deepEqual(drafted.record.draft.questions.map(({id})=>id),['Q1']);
    const asked=await sessionOutcome(root,session);
    assert.equal(asked.status,'input_required');
    assert.deepEqual(asked.questions,drafted.record.draft.questions);
    assert.match(asked.reason,/이 지시로 바뀌지 않음.*TASK-01: GUIDE\.md/u);
    event('UserPromptSubmit',{prompt:amendmentReply});
    const approved=workflow('approve');
    assert.equal(approved.status,'approved');
    assert.deepEqual(approved.unchangedDocuments ?? approved.record.unchangedDocuments,{'TASK-01':[productDoc]});
    assert.equal(approved.decisions[0].selection,amendmentReply==='Q1 B' ? 'B' : 'A');
    assert.deepEqual(approved.documents['TASK-01'].map(({path,old_text,new_text})=>[path,old_text===new_text]),[[productDoc,true]]);
    console.log('Installed local session: a question and a filled document were answered and sealed together by '+JSON.stringify(amendmentReply)+'.');
    return;
  }
  if (mode==='unchanged-rescouted') {
    // The user saw the document filled as unchanged and answered Q1 B. The re-scout writes a change for it: the list the
    // user approved is gone, so the session waits with the new card and the agent cannot approve in the same submission.
    const drafted=workflow('scan',{scope,basis:{contract:'contract.md'}});
    assert.deepEqual(drafted.record.unchangedDocuments,{'TASK-01':[productDoc]});
    assert.deepEqual(drafted.record.draft.questions.map(({id})=>id),['Q1']);
    event('UserPromptSubmit',{prompt:amendmentReply});
    const rescouted=workflow('approve');
    assert.equal(rescouted.status,'pending');
    assert.equal(rescouted.reason,'AMENDMENT_RESCOUTED');
    assert.equal(rescouted.record.unchangedDocuments,undefined);
    assert.ok(rescouted.warnings.some(line=>/이제 정찰이 쓴 변경안으로 바뀝니다.*TASK-01: GUIDE\.md/u.test(line)),'the re-scout result says the document changes');
    const waiting=await sessionOutcome(root,session);
    assert.equal(waiting.status,'input_required');
    assert.match(waiting.reason,/이제 정찰이 쓴 변경안으로 바뀝니다.*TASK-01: GUIDE\.md.*승인이라고 답하세요/u);
    assert.deepEqual(event('Stop',{}),{});
    // Neither the agent nor the same answer again seals it; only the user's approval in a later message does.
    assert.throws(()=>workflow('approve'),/이제 정찰이 쓴 변경안으로 바뀝니다/u);
    event('UserPromptSubmit',{prompt:amendmentReply});
    assert.throws(()=>workflow('approve'),/이제 정찰이 쓴 변경안으로 바뀝니다/u);
    event('UserPromptSubmit',{prompt:'승인'});
    const approved=workflow('approve');
    assert.equal(approved.status,'approved');
    assert.deepEqual(approved.documents['TASK-01'].map(({path,old_text,new_text})=>[path,old_text===new_text]),[[productDoc,false]]);
    assert.equal(approved.decisions[0].selection,'B');
    console.log('Installed local session: a re-scout that rewrote a filled document waited for the user.');
    return;
  }
  if (mode==='openings') {
    // The workflow takes the opening and the answer only from a later user submission.
    const draft=workflow('scan',{scope:openingScope,basis:{contract:'contract.md'}});
    assert.deepEqual(draft.record.openings,{'TASK-01':[{path:'NOTES.md',kind:'document'}]});
    const waiting=await sessionOutcome(root,session);
    assert.equal(waiting.status,'input_required'); assert.deepEqual(waiting.questions,draft.record.draft.questions);
    assert.match(waiting.reason,/이 지시는 닫혀 있는 문서·시험 경로를 엽니다 · NOTES\.md/u);
    assert.throws(()=>workflow('approve',{open:['NOTES.md'],decision:{approveDefaults:true}}),/사용자 메시지로만/u);
    assert.throws(()=>workflow('approve'),/열고 지시대로 진행하려면/u);
    // The approval names the paths. An answer alone, the word alone, the word with another path, or the
    // word in the middle of an answer opens nothing.
    for (const prompt of ['Q1 B','승인','승인 NOTES.md','Q1 B, 승인','Q1 B, 승인 OTHER.md','Q1 B, 승인 NOTES.md OTHER.md','직접 입력 값은 대기, 승인 NOTES.md, 반려']) {
      event('UserPromptSubmit',{prompt});
      assert.deepEqual(await sessionOutcome(root,session),waiting,prompt);
      assert.throws(()=>workflow('approve'),/열고 지시대로 진행하려면/u,prompt);
    }
    // A caller that hands anything in with the approval is refused, whatever its shape.
    for (const data of [[],'',0,{open:['NOTES.md']}]) assert.throws(()=>workflow('approve',data),/사용자 메시지로만|data/u);
    event('UserPromptSubmit',{prompt:'Q1 B, Approve NOTES.md,'});
    const approved=workflow('approve');
    assert.equal(approved.status,'approved'); assert.deepEqual(approved.open,['NOTES.md']);
    assert.equal(approved.decisions[0].selection,'B');
    console.log('Installed local session: opened a path only after the user answered and approved.');
    return;
  }
  let settled;
  if (!live) {
    // The scout found nothing to settle on a large task. The session waits for the user, and neither the
    // agent nor a message that is not the approval takes the user's place.
    const unassumed = workflow('scan', { scope: {'TASK-01': {...(mode==='cancel' ? scope : openingScope)['TASK-01'], read: ['contract.md']}}, basis: { contract: 'contract.md' } });
    assert.equal(unassumed.status, 'pending'); assert.equal(unassumed.reason, 'NO_ASSUMPTIONS');
    assert.deepEqual(event('Stop', {}), {});
    const waiting = await sessionOutcome(root, session);
    // Without openings the approval is the word; with openings the word is followed by the paths.
    const asks = mode==='cancel' ? /승인이라고 답하세요/u : /승인 뒤에 그 경로를 적어 답하세요\(승인 NOTES\.md\)/u;
    assert.equal(waiting.status, 'input_required'); assert.deepEqual(waiting.questions, []); assert.match(waiting.reason, asks);
    if (mode!=='cancel') assert.match(waiting.reason,/정찰이 지시에서 정할 것을 찾지 못했습니다.*문서·시험 경로를 엽니다 · NOTES\.md/u);
    assert.throws(() => workflow('approve'), asks);
    event('UserPromptSubmit', { prompt: '승인합니다. 알아서 진행해' });
    assert.throws(() => workflow('approve'), asks);
    // The draft is still waiting, so the turn may end on the same request; a call repeated in it changes nothing.
    assert.deepEqual(event('Stop', {}), {});
    assert.equal((await sessionOutcome(root, session)).status, 'input_required');
    assert.throws(() => workflow('approve'), asks);
    if (mode!=='cancel') {
      // The word without the paths approves nothing that the agent may have left unsaid.
      event('UserPromptSubmit', { prompt: '승인' });
      assert.throws(() => workflow('approve'), asks);
      assert.equal((await sessionOutcome(root, session)).status, 'input_required');
    }
    if (mode === 'cancel') { event('UserPromptSubmit', { prompt: 'Approve.' }); settled = unassumed; }
    else {
      // Scanning the task again as a small change sheds the question, not the duty to ask: the draft waits,
      // the turn may end on it, and a message that is not the approval does not seal it.
      const again = workflow('scan', { scope: {'TASK-01': {...scope['TASK-01'], read: ['contract.md']}}, basis: { contract: 'contract.md' }, intake: { kind: 'change' } });
      assert.equal(again.status, 'pending'); assert.equal(again.reason, undefined); assert.deepEqual(again.record.draft.questions, []);
      assert.throws(() => workflow('approve'), /다시 정찰해 물을 것이 없어졌습니다/u);
      assert.deepEqual(event('Stop', {}), {});
      const held = await sessionOutcome(root, session);
      assert.equal(held.status, 'input_required'); assert.match(held.reason, /다시 정찰해 물을 것이 없어졌습니다/u);
      event('UserPromptSubmit', { prompt: '아니, 승인 안 해' });
      assert.throws(() => workflow('approve'), /다시 정찰해 물을 것이 없어졌습니다/u);
    }
  }
  const scanned = settled ?? workflow('scan', { scope, basis: { contract: 'contract.md' }, ...(live ? {intake:{kind:'change'}} : {}) });
  assert.equal(scanned.status, 'pending');
  if (settled) {
    // The user's approval, and only that, seals it.
  } else if (mode === 'live-scout') {
    const [edit] = scanned.record.documents['TASK-01'];
    assert.equal(edit.path,productDoc);
    assert.match(edit.new_text,/hello/u);
  } else if (live) {
    assert.deepEqual(scanned.record.draft.questions, []);
  } else {
    assert.deepEqual(event('Stop', {}), {});
    const question=await sessionOutcome(root,session);
    assert.equal(question.status,'input_required');
    assert.ok(question.questions.length);
    scope['TASK-01'].intentional_constraints = ['Keep the file untouched.'];
    assert.throws(() => workflow('scan', { scope, basis: { contract: 'contract.md' } }), /원문에 없는 명시적 제약/u);
    event('UserPromptSubmit', { prompt: '승인' });
    assert.throws(() => workflow('approve'), /마지막 예심/u);
    scope['TASK-01'].intentional_constraints = ['Preserve contract.md.'];
    assert.equal(workflow('scan', { scope, basis: { contract: 'contract.md' } }).digest, scanned.digest);
    assert.throws(() => workflow('approve'), /사용자 응답/u);
  }
  assert.equal(git('rev-parse', 'HEAD'), before);
  if (scanned.record.draft.questions.length) event('UserPromptSubmit', { prompt: '승인' });
  assert.equal(workflow('approve').status, 'approved');
  assert.throws(() => workflow('execute'));
  assert.equal(
    workflow('plan', {
      instruction: order,
      decisions: [
        {
          id: 'CONTRACT',
          path: begun.selfCritique[0].path,
          quote: begun.selfCritique[0].content.trim().split('\n')[0],
          decision: 'Read contract.md',
          reason: 'Keep the file format.',
          falsifier: 'The contract is empty.',
        },
      ],
    }).status,
    'pass',
  );
  if (mode==='registered') {
    const directory=stateDir(root);
    const taskPath=join(directory,'task.json'),task=JSON.parse(readFileSync(taskPath));
    const evidencePath=join(directory,task.receipts.plan.filename);
    const original=readFileSync(join(root,'scenarios.json'));
    const saved=[taskPath,evidencePath].map(path=>[path,readFileSync(path)]);
    writeFileSync(join(root,'scenarios.json'),'{}');
    git('add','scenarios.json');
    // Keep the working documents unchanged and corrupt only the tested Git candidate.
    writeFileSync(join(root,'scenarios.json'),original);
    const corrupt=workflow('status');
    assert.equal(corrupt.scenarioRequired,null);
    assert.match(corrupt.scenarioError,/시나리오 원장/u);
    assert.throws(()=>run(process.execPath,[bin,'verify',root,'plan']));
    assert.equal(JSON.parse(readFileSync(taskPath)).failed.phase,'plan');
    writeFileSync(join(root,'scenarios.json'),original);
    git('add','scenarios.json');
    saved.forEach(([path,bytes])=>writeFileSync(path,bytes));
  }
  if (mode==='live') {
    const prior=workflow('verify');
    assert.equal(prior.status,'pass');
    assert.throws(()=>workflow('finish',reportFor(prior.tree)),/원장|완료|서명/u);
    assert.equal(workflow('status').pending,undefined);
    // Recheck the plan to return this fixture to its pre-production state.
    run(process.execPath,[bin,'verify',root,'plan']);
  }
  if (mode==='cancel') {
    const cancel=(id,task)=>event('UserPromptSubmit',{prompt:'취소 '+task+' 시험에서 과업을 멈춘다'},id);
    assert.equal(cancel('different-session',begun.task).decision,'block');
    assert.equal(cancel('fixture','00000000-0000-0000-0000-000000000000').decision,'block');
    assert.equal(await sessionOutcome(root,session),null);
    interrupt('verify',{},'verify');
    const taskPath=join(stateDir(root),'task.json');
    assert.equal(JSON.parse(readFileSync(taskPath)).pendingRequest.kind,'verify');
    cancel('fixture',begun.task);
    assert.equal(JSON.parse(readFileSync(taskPath)).pendingRequest,undefined);
    const proof=await sessionOutcome(root,session);
    assert.equal(proof.status,'cancelled');
    cancel('fixture',begun.task);
    assert.deepEqual(workflow('begin'),proof);
    assert.deepEqual(await sessionOutcome(root,session),proof);
    assert.deepEqual(workflow('execute'),proof);
    assert.deepEqual(event('Stop',{}),{});
    assert.equal(git('rev-parse','HEAD'),before);
    console.log('Explicit cancellation: wrong session and stale task denied; repeat, execute, Stop return original receipt; no new worker.');
  }
  if (live) {
    const readonly = spawnSync(
      'codex',
      [
        'sandbox',
        '-P',
        ':read-only',
        '--',
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('greeting.txt','unchecked')",
      ],
      { cwd: root, env, encoding: 'utf8' },
    );
    assert.ifError(readonly.error);
    assert.notEqual(readonly.status, 0);
    assert.match(readonly.stderr, /EPERM|EACCES/u);
    assert.equal(readFileSync(join(root, 'greeting.txt'), 'utf8'), 'old\n');
    if (workflow('execute').status==='stop_probe_required') event('Stop',{});
    const done = workflow('execute');
    if (done.status!=='done') {
      const trouble=workflow('status').tasks?.map(t=>({id:t.id,state:t.state,workers:t.workers,
        audits:t.auditors?.map(a=>({stage:a.stage,verdict:a.verdict,code:a.faultCode})),halt:t.halt_proof?.reason}));
      throw Error('Workflow execution did not complete · '+JSON.stringify(trouble).slice(0,2000));
    }
    assert.equal(done.head, git('rev-parse', 'HEAD'));
    assert.deepEqual(git('diff', '--name-only', before, 'HEAD').split('\n'), [productDoc,'greeting.txt']);
    const guide=readFileSync(join(root,productDoc),'utf8');
    assert.match(guide,/hello/u);
    assert.match(guide,/UTF-8/u);
    assert.doesNotMatch(guide,/The greeting is old/u);
    assert.equal(readFileSync(join(root, 'greeting.txt'), 'utf8'), 'hello\n');
    const [task] = workflow('status').tasks;
    assert.equal(task.machine[0].verdict, 'PASS');
    assert.equal(task.auditors[0].verdict, 'PASS');
    console.log(
      JSON.stringify({ workers: task.workers, auditor: task.auditors[0].provider, head: done.head }),
    );
    const promptFile = join(stateDir(root), 'sessions', session, 'prompt.json');
    const submission = readFileSync(promptFile, 'utf8');
    function expectContinuation(next) {
      const stop = event('Stop', {});
      assert.equal(stop.decision, 'block');
      assert.ok(stop.reason.includes(next), stop.reason);
      assert.ok(stop.reason.includes(begun.task));
      assert.deepEqual(event('UserPromptSubmit', { prompt: stop.reason }), {});
      assert.equal(readFileSync(promptFile, 'utf8'), submission);
      assert.equal(git('rev-parse', 'HEAD'), done.head);
    }
    expectContinuation('workflow verify');
    const directory = stateDir(root);
    const taskPath = join(directory,'task.json');
    const state = () => JSON.parse(readFileSync(taskPath));
    let verifyData={};
    if (mode==='registered') {
      const target={task:begun.task,phase:'feature',tree:git('write-tree')};
      verifyData={scenario:{target,details:readFileSync(join(root,'contract.md'),'utf8').trim(),
        observations:[{id:'contract',mode:'file',target:'contract.md',entry:'contract.md',actions:['read'],
          result:'found',measurements:{present:true}}]}};
      const before=readFileSync(taskPath);
      assert.throws(()=>workflow('verify'),/원본/u);
      assert.deepEqual(readFileSync(taskPath),before);
    }
    if (['registered','live'].includes(mode)) {
      if (mode==='live') {
        interrupt('verify',verifyData,'verify');
        assert.throws(()=>workflow('execute'),/진행 중/u);
        const original=readFileSync(join(root,'greeting.txt'));
        writeFileSync(join(root,'greeting.txt'),'changed candidate\n');
        git('add','greeting.txt');
        assert.throws(()=>workflow('verify',{manual:{different:true}}),/후보가 변경/u);
        assert.equal(state().pendingRequest,undefined);
        assert.equal(state().receipts.feature,undefined);
        writeFileSync(join(root,'greeting.txt'),original);
        git('add','greeting.txt');
      }
      const plan=state().receipts.plan;
      interrupt('verify',verifyData,'verify');
      const pending=state().pendingRequest;
      assert.equal(workflow('status').pending,'verify');
      assert.throws(()=>workflow('verify',{manual:{}}),/원래 요청/u);
      for (const point of ['prepared','evidence-'+begun.task+'-feature.json']) {
        interrupt('verify',verifyData,point);
        assert.equal(state().pendingRequest.digest,pending.digest);
        assert.deepEqual(state().receipts.plan,plan);
      }
    }
    if (mode === 'registered') expectContinuation('workflow finish');
    const receipt = workflow('verify',verifyData);
    assert.equal(receipt.status, 'pass');
    expectContinuation('workflow finish');
    const report = reportFor(receipt.tree);
    if (mode==='live') {
      const [accepted,refused]=await Promise.all([concurrent('verify',{}),concurrent('verify',{scenario:'merge'})]);
      assert.equal(JSON.parse(accepted.content[0].text).status,'pass');
      assert.ok(refused.isError);
      const reviewBefore=readFileSync(state().reviewPath);
      assert.throws(()=>workflow('finish',{...report,claims:[]}),/주장/u);
      assert.equal(state().pendingRequest,undefined);
      assert.deepEqual(readFileSync(state().reviewPath),reviewBefore);
      const badClaim={...report.claims[0],statement:'reject by exit code'};
      assert.throws(()=>workflow('finish',{...report,claims:[badClaim]}),/독립 종료 검토 실패 · 1/u);
      assert.equal(state().pendingRequest,undefined);
      const badReview={...report.codeReview,argument:'reject by extension'};
      assert.throws(()=>workflow('finish',{...report,codeReview:badReview}),/호스트 종료 검증 실패 · 1/u);
      assert.equal(state().pendingRequest,undefined);
      const malformed={...report.claims[0],statement:'invalid JSON'};
      assert.throws(()=>workflow('finish',{...report,claims:[malformed]}));
      assert.equal(state().pendingRequest,undefined);
      const baseline=[[taskPath,readFileSync(taskPath)],[state().reviewPath,readFileSync(state().reviewPath)]];
      const faulty={...report.claims[0],statement:'runtime fault'};
      assert.throws(()=>workflow('finish',{...report,claims:[faulty]}),/137/u);
      assert.equal(state().pendingRequest.retryable,true);
      assert.equal(workflow('finish',report).verification.tree,receipt.tree);
      baseline.forEach(([p,bytes])=>writeFileSync(p,bytes));
      const ownerPath=join(directory,'sessions',session,'owner.json');
      const ownerBeforeCorrection=readFileSync(ownerPath);
      const hookSnapshots=['stop.json','illegal-halt.json'].map(name=>{
        const path=join(directory,'sessions',session,name);
        return [path,readFileSync(path)];
      });
      assert.throws(()=>workflow('finish',{...report,claims:[faulty]}),/137/u);
      const failedRequest=state().pendingRequest;
      const followup='Correct the submitted report.';
      assert.ok(event('UserPromptSubmit',{prompt:followup}).hookSpecificOutput);
      const correction=JSON.parse(readFileSync(promptFile));
      assert.equal(correction.prompt,followup);
      assert.notEqual(correction.submission,failedRequest.request.submission);
      assert.equal(correction.correctionOf,failedRequest.digest);
      assert.deepEqual(state().pendingRequest,failedRequest);
      assert.equal(event('Stop',{}).decision,'block');
      assert.equal(await sessionOutcome(root,session),null);
      assert.equal(workflow('finish',report).verification.tree,receipt.tree);
      assert.equal(state().finishBinding.submission,correction.submission);
      assert.equal(state().task,begun.task);
      writeFileSync(promptFile,submission);
      hookSnapshots.forEach(([path,bytes])=>writeFileSync(path,bytes));
      writeFileSync(ownerPath,ownerBeforeCorrection);
      baseline.forEach(([p,bytes])=>writeFileSync(p,bytes));
      const draft=JSON.parse(reviewBefore);
      writeFileSync(state().reviewPath,JSON.stringify({...draft,review:report}));
      run(process.execPath,[bin,'finish',root,'feature']);
      assert.equal(workflow('finish',report).verification.tree,receipt.tree);
      const oldOwner=join(directory,'sessions',session,'owner.json');
      const ownerBytes=readFileSync(oldOwner);
      event('UserPromptSubmit',{prompt:'A new, different order.'});
      assert.throws(()=>workflow('finish',report));
      assert.equal(await sessionOutcome(root,session),null);
      assert.deepEqual(readFileSync(oldOwner),ownerBytes);
      writeFileSync(promptFile,submission);
      baseline.forEach(([p,bytes])=>writeFileSync(p,bytes));
      // Preserve a genuine nonzero infrastructure exit until independent review can run.
      const unavailable={...report,claims:[{...report.claims[0],statement:'reviewer unavailable'}]};
      assert.throws(()=>workflow('finish',unavailable),/125/u);
      assert.deepEqual(state().pendingRequest.request.data,unavailable);
      // A direct CLI edit wins the compare-and-swap and can be corrected.
      writeFileSync(state().reviewPath,Buffer.concat([reviewBefore,Buffer.from('\n')]));
      assert.throws(()=>workflow('finish',unavailable),/원본이 변경/u);
      assert.equal(state().pendingRequest,undefined);
      assert.deepEqual(JSON.parse(readFileSync(state().reviewPath)),JSON.parse(reviewBefore));
      const clean=[taskPath,state().reviewPath].map(path=>[path,readFileSync(path)]);
      interrupt('finish',report,'finish');
      const {afterClientExit:recover}=await import(entry);
      assert.equal((await recover(root,session,JSON.parse(submission).submission)).status,'done');
      clean.forEach(([path,bytes])=>writeFileSync(path,bytes));
      const files=['finish',state().reviewPath.split('/').at(-1),'report-'+begun.task+'-feature.json','finished'];
      for (const point of files) {
        interrupt('finish',report,point);
        assert.deepEqual(state().receipts.feature.tree,receipt.tree);
      }
      const {afterClientExit}=await import(entry);
      const resumed=await afterClientExit(root,session,JSON.parse(submission).submission);
      assert.equal(resumed.status,'done');
    }
    if (mode==='upgrade') {
      const reviewPath=state().reviewPath, evidencePath=join(directory,state().receipts.feature.filename);
      const checkpoint=()=>[taskPath,reviewPath,evidencePath].map(p=>[p,readFileSync(p)]);
      const restore=files=>files.forEach(([p,bytes])=>writeFileSync(p,bytes));
      const inProgress=checkpoint();
      const previous=join(temp,'prior-session');
      run('npm',['install','--prefix',previous,'--ignore-scripts','--no-audit','--no-fund','https://github.com/gelb2/ProjectLubyanka/releases/download/npm-archive/lubyanka-oracle-scaffold-0.13.0.tgz']);
      const previousRoot=realpathSync(join(previous,'node_modules','lubyanka-oracle-scaffold'));
      assert.equal(JSON.parse(readFileSync(join(previousRoot,'package.json'))).version,'0.13.0');
      const previousLab=pathToFileURL(join(previousRoot,'src/core/shared/lab.mjs')).href;
      const currentLab=pathToFileURL(join(dirname(realpathSync(bin)),'src/core/shared/lab.mjs')).href;
      const previousClients=['report.mjs','gate.mjs'].map(name=>pathToFileURL(join(previousRoot,name)).href);
      // Keep 0.13.0's finish, report validation and record writers. Run only its report command in the candidate's native lab.
      const bridge=join(temp,'legacy-report-lab.mjs');
      writeFileSync(bridge,`export * from ${JSON.stringify(previousLab)};\nexport {runLab,imageId} from ${JSON.stringify(currentLab)};\n`);
      const loader=join(temp,'legacy-report-runner.mjs');
      writeFileSync(loader,`export async function resolve(id,ctx,next) {
          const resolved=await next(id,ctx);
          if (${JSON.stringify(previousClients)}.includes(ctx.parentURL) && resolved.url===${JSON.stringify(previousLab)})
            return {url:${JSON.stringify(pathToFileURL(bridge).href)},shortCircuit:true};
          return resolved;
        }`);
      const reviewFile=JSON.parse(readFileSync(state().reviewPath));
      writeFileSync(state().reviewPath,JSON.stringify({...reviewFile,review:report}));
      const guard=join(temp,'legacy-subprocesses.cjs');
      writeFileSync(guard,`const cp=require('node:child_process');
        const original=cp.spawnSync;
        cp.spawnSync=(program,...args)=>{
          if (program!=='git' && program!==process.execPath) throw Error('Unexpected historical verifier executable: '+program);
          return original(program,...args);
        };
        require('node:module').syncBuiltinESMExports();`);
      function previousCommand(...args) {
        const result=spawnSync(process.execPath,['--require',guard,'--experimental-loader',pathToFileURL(loader).href,
          join(previousRoot,'managed.mjs'),...args],{cwd:root,encoding:'utf8',timeout:120000,env:{...env,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
        assert.ifError(result.error);
        assert.ok(result.stdout,result.stderr);
        return {code:result.status,body:JSON.parse(result.stdout)};
      }
      const {code,body:oldResult}=previousCommand('finish',root,'feature');
      assert.equal(code,0);
      assert.equal(state().finished,'feature');
      assert.equal(Object.hasOwn(state(),'finishBinding'),false);
      const oldSession=await import(join(previousRoot,'session.mjs'));
      assert.deepEqual((await oldSession.sessionOutcome(root,session)).verification,oldResult.verification);
      const completed=checkpoint();
      const wrongScenario=join(temp,'legacy-invalid-scenario.json');
      writeFileSync(wrongScenario,JSON.stringify('merge'));
      const failed=previousCommand('verify',root,'feature','--scenario-file',wrongScenario);
      assert.equal(failed.code,1);
      assert.match(failed.body.reason,/시나리오/u);
      assert.equal(state().failed.phase,'feature');
      const failure=checkpoint();
      rmSync(join(temp,'consumer','node_modules'),{recursive:true});
      reinstall(source);
      run(process.execPath,[bin,'session-install',root]);
      assert.equal(await sessionOutcome(root,session),null);
      assert.throws(()=>workflow('finish',report));
      assert.deepEqual(checkpoint(),failure);
      restore(completed);
      assert.deepEqual((await sessionOutcome(root,session)).verification,oldResult.verification);
      assert.deepEqual(workflow('finish',report),oldResult);
      assert.deepEqual(checkpoint(),completed);
      restore(inProgress);
      assert.equal(workflow('status').task,begun.task);
      assert.throws(()=>workflow('verify',{scenario:'merge'}),/미등록/u);
      assert.deepEqual(checkpoint(),inProgress);
    }
    const result = workflow('finish',report);
    if (mode==='live') {
      const finished=readFileSync(taskPath);
      const [accepted,refused]=await Promise.all([concurrent('finish',report),concurrent('finish',{...report,claims:[]})]);
      assert.deepEqual(JSON.parse(accepted.content[0].text),result);
      assert.ok(refused.isError);
      assert.deepEqual(workflow('finish',report),result);
      assert.throws(()=>workflow('finish',{...report,claims:[]}),/근거가 다릅니다/u);
      assert.deepEqual(readFileSync(taskPath),finished);
      const unexpected=join(temp,'unexpected.json');
      writeFileSync(unexpected,JSON.stringify('merge'));
      const invalid=spawnSync(process.execPath,[bin,'verify',root,'merge','HEAD','--scenario-file',unexpected],{cwd:root,env,encoding:'utf8'});
      assert.equal(invalid.status,1);
      assert.match(JSON.parse(invalid.stdout).reason,/미등록/u);
      assert.deepEqual(readFileSync(taskPath),finished);
      const merge=JSON.parse(run(process.execPath,[bin,'verify',root,'merge','HEAD']));
      assert.equal(merge.status,'pass');
      assert.equal(state().finished,'feature');
      const evidencePath=join(directory,state().receipts.feature.filename);
      const intact=readFileSync(evidencePath);
      writeFileSync(evidencePath,'{}');
      assert.equal(event('Stop',{}).decision,'block');
      writeFileSync(evidencePath,intact);
      assert.deepEqual(state().finishBinding,JSON.parse(finished).finishBinding);
      git('update-ref','refs/heads/develop',done.head,before);
      assert.deepEqual(workflow('finish',report),result);
      assert.equal((await sessionOutcome(root,session)).status,'done');
    }
    if (mode==='registered') {
      const accepted=state(),taskBytes=readFileSync(taskPath);
      const evidencePath=join(directory,accepted.receipts.feature.filename);
      const evidenceBytes=readFileSync(evidencePath);
      interrupt('verify',{scenario:'merge'},'prepared');
      assert.equal(state().pendingRequest.prepared.evidence.verdict.status,'fail');
      assert.throws(()=>workflow('finish',report));
      const blocked=event('Stop',{});
      assert.equal(blocked.decision,'block');
      assert.equal(state().failed.phase,'feature');
      writeFileSync(taskPath,taskBytes);
      writeFileSync(evidencePath,evidenceBytes);
      interrupt('verify',{scenario:'merge'},'prepared');
      const next='Follow up on the recorded failure.';
      event('UserPromptSubmit',{prompt:next});
      assert.equal(JSON.parse(readFileSync(promptFile)).prompt,next);
      assert.equal(state().failed.phase,'feature');
      writeFileSync(promptFile,submission);
      writeFileSync(taskPath,taskBytes);
      writeFileSync(evidencePath,evidenceBytes);
      const incomplete=workflow('verify',{scenario:{...verifyData.scenario,observations:[]}});
      assert.equal(incomplete.status,'pending');
      assert.equal(state().failed.phase,'feature');
      assert.deepEqual(state().receipts,{});
      writeFileSync(taskPath,taskBytes);
      writeFileSync(evidencePath,evidenceBytes);
      for (const scenario of ['merge',{...verifyData.scenario,target:{...verifyData.scenario.target,tree:'stale'}},
          {...verifyData.scenario,details:'wrong original'}]) {
        assert.throws(()=>workflow('verify',{scenario}));
        assert.equal(state().failed.phase,'feature');
        assert.deepEqual(state().receipts,{});
        assert.throws(()=>workflow('finish',report));
        writeFileSync(taskPath,taskBytes);
        writeFileSync(evidencePath,evidenceBytes);
      }
    }
    assert.equal(result.verification.workflow.head, done.head);
    assert.equal((await sessionOutcome(root,session)).status,'done');
    assert.deepEqual(event('Stop',{}),{});
    console.log('Installed local session completed with reviewed commit ' + done.head);
  }
  console.log(
    'Installed local session: captured original, rejected direct tools and stale/missing approval, verified the plan without a remote.',
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
}
if (mode==='amendments') {
  for (const reply of ['revised','explicit','defaults','only','unassumed']) await trial(reply);
  console.log('Installed local session: amendment prompts sealed explicit answers, defaults and token-only approvals.');
} else if (mode==='carry') {
  for (const reply of ['session','cli']) await trial(reply);
} else if (mode==='unchanged-questions') {
  for (const reply of ['승인','Q1 A','기본값 승인','Q1 B']) await trial(reply);
} else if (mode==='unchanged-rescouted') {
  await trial('Q1 B');
} else if (mode==='actions') {
  for (const reply of ['read','only','mixed','direct','revised','rescanned']) await trial(reply);
  console.log('Installed local session: read tokens, explicit action choices and approval after rescanning.');
} else for (let sample=1;;sample++) {
  try {await trial();break;}
  catch(error) {
    if (error.code!=='NO_CORRECTION_OBSERVED' || sample===3) throw error;
    console.log('Repeat the independent calibration trial:',error.message);
  }
}
