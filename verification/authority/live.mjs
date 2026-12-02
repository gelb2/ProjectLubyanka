import {sshExecution} from './transport.mjs';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {configureWorkflow,approveWorkflow} from '../workflow-project.mjs';

const [entry,image,modelImage,sshImage='lubyanka-authority-test:local']=process.argv.slice(2);
const cli=realpathSync(entry);
const gateway=join(dirname(cli),'authority.mjs');
const temp=mkdtempSync(join(homedir(),'.lubyanka-test-'));
const root=join(temp,'canonical'),control=join(temp,'control');
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const order='1. Change greeting.txt to the single line hello followed by a newline.\n';
function run(action,...args) {
  return JSON.parse(execFileSync(process.execPath,[cli,action,root,...args],{env,encoding:'utf8'}));
}
function request(action) {
  return spawnSync(process.execPath,[gateway,root,modelImage],{env:{...env,SSH_ORIGINAL_COMMAND:action},encoding:'utf8',timeout:600000});
}
const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
const put=(name,obj)=>writeFileSync(join(control,name),typeof obj==='string'?obj:JSON.stringify(obj));
try {
  mkdirSync(root,{mode:0o700});mkdirSync(control,{mode:0o700});
  git('init','-q','-b','develop');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  configureWorkflow(root,cli,env,image,'develop',[order]);
  const configPath=join(root,'lubyanka.json');
  const config=JSON.parse(readFileSync(configPath));
  config.containment={source_paths:['greeting.txt']};
  writeFileSync(configPath,JSON.stringify(config));
  writeFileSync(join(root,'contract.md'),'greeting.txt contains a one-line greeting.\n');
  writeFileSync(join(root,'greeting.txt'),'old\n');
  writeFileSync(join(root,'gost.json'),JSON.stringify({version:3,method_locks:[],protected_paths:['contract.md'],ssot_docs:[],forbidden_patterns:[],
    verify_commands:[{id:'actual-greeting',cmd:['/bin/sh','-c','test "$(cat greeting.txt)" = hello'],required:true,timeout_ms:10000}]}));
  git('add','.');git('commit','-qm','host baseline');git('switch','-qc','feature/greeting');
  const before=git('rev-parse','HEAD');
  const receiver=join(temp,'receiver.git'), client=join(temp,'independent'), peer=join(control,'peer.json');
  const server=(...args)=>execFileSync('git',['-C',receiver,...args],{env,encoding:'utf8'}).trim();
  const integration=(...args)=>execFileSync(process.execPath,[join(dirname(cli),'integration.mjs'),...args],{env,encoding:'utf8'});
  git('clone','-q','--bare','--no-local',root,receiver);
  writeFileSync(peer,integration('pair',root,receiver));
  integration('protect',receiver,peer);
  git('clone','-q','--no-local',receiver,client);
  const clientGit=(...args)=>spawnSync('git',['-C',client,...args],{env,encoding:'utf8'});
  assert.equal(clientGit('-c','user.name=Local','-c','user.email=local@example.invalid','commit','--allow-empty','-qm','local edit').status,0);
  function rejected(...options) {
    const push=clientGit('push',...options);
    assert.notEqual(push.status,0);
    assert.match(push.stderr,/pre-receive hook declined/);
  }
  rejected('origin','HEAD:refs/heads/develop');
  rejected('--push-option=lubyanka=e30.AA','origin','HEAD:refs/heads/develop');
  assert.equal(server('rev-parse','refs/heads/develop'),before);
  run('install-hooks');put('orders.md',order);put('scope.json',{'TASK-01':{write:['greeting.txt'],read:[],snapshots:[],intentional_constraints:[]}});put('basis.json',{contract:'contract.md'});
  assert.equal(request('run').status,1);
  assert.equal(git('rev-parse','HEAD'),before);
  approveWorkflow(root,cli,env,join(control,'orders.md'),join(control,'plan.json'));
  run('gosplan','prepare',control);
  const clientRun=(...args)=>spawnSync(process.execPath,[cli,...args],{env,encoding:'utf8'});
  assert.equal(clientRun('execute',client).status,1);
  integration('connect',client,'integration-fixture',receiver,peer);
  assert.equal(clientRun('worker',client,'run').status,1);
  assert.equal(clientRun('execute',client,control).status,1);
  const completed=await sshExecution({temp,client,cli,env,image:sshImage,request});
  const task=run('gosplan','status').tasks[0];
  assert.equal(completed.status,'done',JSON.stringify({worker:task.worker?.error,hold:task.hold}));
  assert.equal(readFileSync(join(root,'greeting.txt'),'utf8'),'hello\n');
  assert.match(git('diff','--name-only',before,'HEAD'),/^docs\/behavior\/[0-9a-f]{20}\.md\ngreeting\.txt$/u);
  assert.equal(task.state,'DONE');
  const published=completed.integration;
  assert.equal(published.ref,'refs/heads/develop');
  assert.equal(server('rev-parse',published.ref),git('rev-parse','HEAD'));
  assert.equal(server('show',published.ref+':greeting.txt'),'hello');
  const repeated=request('run');
  assert.equal(repeated.status,0,repeated.stderr);
  assert.deepEqual(JSON.parse(repeated.stdout).integration,published);
  rejected('--force','origin','HEAD:refs/heads/develop');
  rejected('origin',':refs/heads/develop');
  rejected('origin','HEAD:refs/heads/other');
  assert.equal(server('rev-parse',published.ref),published.head);
  const verdictFile=join(root,'.git','lubyanka','gosplan',String(task.politruk.revision).padStart(12,'0'),'politruk_verdict.json');
  const [review]=JSON.parse(readFileSync(verdictFile,'utf8'));
  assert.equal(review.verdict,'PASS');
  assert.equal(review.preferred,task.worker.candidates[0].provider==='codex'?'claude':'codex');
  if (review.provider!==review.preferred) assert.ok(review.fallback);
  console.log(JSON.stringify({task:task.id,state:task.state,head:git('rev-parse','HEAD'),receiver:{ref:published.ref,head:published.head},provider:task.worker.candidates[0].provider,review:review.provider,fallback:review.fallback}));
} finally {rmSync(temp,{recursive:true,force:true});}
