import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
import {configureWorkflow,approveWorkflow} from '../workflow-project.mjs';

const [entry,image,modelImage]=process.argv.slice(2);
const cli=realpathSync(entry);
const gateway=join(dirname(cli),'authority.mjs');
const temp=mkdtempSync(join(homedir(),'.lubyanka-test-'));
const root=join(temp,'canonical'),control=join(temp,'control');
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const order='1. Change only greeting.txt to the single line hello followed by a newline.\n';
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
  run('install-hooks');put('orders.md',order);put('scope.json',{'TASK-01':{write:['greeting.txt'],read:[],snapshots:[],intentional_constraints:[]}});put('basis.json',{contract:'contract.md'});
  assert.equal(request('run').status,1);
  assert.equal(git('rev-parse','HEAD'),before);
  approveWorkflow(root,cli,env,join(control,'orders.md'),join(control,'plan.json'));
  run('gosplan','prepare',control);
  const result=request('run');
  const task=run('gosplan','status').tasks[0];
  assert.equal(result.status,0,result.stderr+result.stdout+JSON.stringify({worker:task.worker?.error,failures:task.worker?.failures,review:task.politruk?.reason,hold:task.hold}));
  assert.equal(JSON.parse(result.stdout).status,'done');
  assert.equal(readFileSync(join(root,'greeting.txt'),'utf8'),'hello\n');
  assert.equal(git('diff','--name-only',before,'HEAD'),'greeting.txt');
  assert.equal(task.state,'DONE');
  const verdictFile=join(root,'.git','lubyanka','gosplan',String(task.politruk.revision).padStart(12,'0'),'politruk_verdict.json');
  const [review]=JSON.parse(readFileSync(verdictFile,'utf8'));
  assert.equal(review.verdict,'PASS');
  assert.equal(review.preferred,task.worker.candidates[0].provider==='codex'?'claude':'codex');
  if (review.provider!==review.preferred) assert.ok(review.fallback);
  console.log(JSON.stringify({task:task.id,state:task.state,head:git('rev-parse','HEAD'),provider:task.worker.candidates[0].provider,review:review.provider,fallback:review.fallback}));
} finally {rmSync(temp,{recursive:true,force:true});}
