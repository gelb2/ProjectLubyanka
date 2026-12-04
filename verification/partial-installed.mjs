import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {configureWorkflow,approveWorkflow} from './workflow-project.mjs';

const bin=realpathSync(process.argv[2]), image=process.argv[3];
const approval=process.argv[4]==='approval';
const portable=process.argv[4]==='portable';
const space=realpathSync(mkdtempSync(join(tmpdir(),'partial-installed-')));
const root=join(space,'repo'), control=join(space,'control'), providers=join(space,'providers');
const env={...process.env,PATH:providers+':'+process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
function cli(action,args=[],exit=0) {
  const r=spawnSync(process.execPath,[bin,action,root,...args],{env,encoding:'utf8'});
  if(action==='execute' && r.status!==exit) {
    try {
      const report=JSON.parse(r.stdout);
      for(const task of report.tasks ?? []) {
        const revision=task.halt_proof?.evidence?.revision;
        if(!Number.isSafeInteger(revision) || revision<1)continue;
        const journal=join(root,'.git','lubyanka','gosplan');
        const at=(n,file)=>JSON.parse(readFileSync(join(journal,String(n).padStart(12,'0'),file),'utf8'));
        const decision=at(revision,'control-event.json');
        const prior=at(revision-1,'ledger.json').tasks.find(row=>row.id===task.id);
        console.error(JSON.stringify({id:task.id,revision,action:decision.action,code:decision.code,
          rule:decision.ruleId,tree:decision.tree,session:decision.session,workerStatus:prior?.worker?.status,
          workerFault:prior?.worker?.faultCode,workerFailures:prior?.worker?.failures}));
      }
    } catch(error){console.error('Cannot read synthetic decision evidence: '+error.message);}
  }
  assert.equal(r.status,exit,action+' '+r.stderr+' '+r.stdout);
  return r.stdout?JSON.parse(r.stdout):{};
}
const rows=['a','b','c','d'].map((key,i)=>({key,id:'TASK-0'+(i+1),file:key+'.cjs'}));
const orders='1. Return the first value.\n2. Return the second value.\n3. Read the first value.\n4. Read the second value.\n';
const revised=orders.replace('first value.','first value using the revised contract.');
const write=(name,obj)=>writeFileSync(join(control,name),JSON.stringify(obj));
async function trial() {
try {
  for (const dir of [root,control,providers]) mkdirSync(dir);
  git('init','--template=','-q','-b','develop');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  for (const {key,file} of rows) writeFileSync(join(root,file),key==='c' || key==='d' ?
    "const dep=require('./"+(key==='c'?'a':'b')+".cjs'); exports.value=()=>dep.value()-1;\n" : 'exports.value=()=>0;\n');
  writeFileSync(join(root,'contract.md'),'Export a synchronous numeric value().');
  configureWorkflow(root,bin,env,image,'develop',[orders,revised]);
  if (portable) {
    writeFileSync(join(root,'verify.cjs'), `const fs=require('node:fs');
const value=require('./b.cjs').value();
fs.writeFileSync(process.env.LUBYANKA_MEASUREMENT_FILE,JSON.stringify(Number(process.env.FIXTURE_SENSOR_OFFSET ?? 0)+Math.abs(value-Math.trunc(value))));
`);
    writeFileSync(join(root,'gost.json'),JSON.stringify({version:3,method_locks:[],protected_paths:['contract.md','verify.cjs'],
      ssot_docs:[],forbidden_patterns:[],verify_commands:[{id:'precision',cmd:['node','verify.cjs'],timeout_ms:15000,
        required:true,measurement:{metric:'offset',expected:0}}]}));
  }
  git('add','.');git('commit','-qm','baseline');git('switch','-qc','feature/partial');
  const orderPath=join(control,'orders.md'), plan=join(control,'plan.json');
  writeFileSync(orderPath,orders);
  if (!portable) write('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  write('basis.json',{contract:'contract.md'});
  const scopes=Object.fromEntries(rows.map(({id,file})=>[id,{read:[],write:[file],snapshots:[],intentional_constraints:[]}]));
  write('scope.json',scopes);
  if (!portable) write('checks.json',Object.fromEntries(rows.map(({id,file})=>[id,{image,...(approval && id==='TASK-01'?{risk:'high'}:{}),build:['node','--check',file],
    oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+file+"').value()}))"],expected:{value:1}}}])));
  const sessions=join(space,'sessions.jsonl');
  const shim=`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), marker='without Markdown. Do not invoke tools.\\n';
const p=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length));
const role=p.claim?'abort':p.diff?'auditor':'worker';
const file=p.scope.write[0], key=file[0];
fs.appendFileSync(${JSON.stringify(sessions)},JSON.stringify({id:p.id,role,pid:process.pid,delta:p.delta,handoff:p.interface_handoff?.task})+'\\n');
let result;
if(role==='abort')result={verdict:'VALID_ABORT',coord:p.claim.blocking_coord,evidence:'Fixture verifies the reported axiom conflict.'};
else if(role==='auditor')result={verdict:'PASS',category:'NONE',evidence:file+':1 - Public value meets the pinned contract.'};
else if(key==='a' && !${JSON.stringify(approval)} && !p.raw_order.includes('revised')) result={status:'ABORT',abort_reason:'AXIOM_CONFLICT',blocking_coord:'a.cjs:1',minimal_proof:'The original contract conflicts with the requested return value.'};
else {
  if(key==='d' && p.interface_handoff?.task!=='TASK-02')process.exit(7);
  const pending=key==='b' && !p.delta;
  const text=pending?'exports.value=()=>0.4;':key==='c'||key==='d'?"const dep=require('./"+(key==='c'?'a':'b')+".cjs'); exports.value=()=>dep.value();\\n":"exports.value=()=>1;\\n";
  const corrected=key==='b' && p.delta ? 'exports.value=()=>'+(p.files[file].text.includes('()=>1;')?'Math.round(1.0)':p.files[file].text.includes('Math.round')?'Math.trunc(1.0)':'1')+';' : text;
  result={status:'PROPOSED',changes:[{path:file,text:corrected}],dissent:''};
}
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(result)}));
else {fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(result)); console.log('{"type":"turn.completed"}');}
`;
  if (portable) {
    const observer=fileURLToPath(new URL('./runtime-probe.cjs',import.meta.url));
    env.NODE_OPTIONS='--require='+JSON.stringify(observer);
    env.LUBYANKA_TEST_SENSOR=space;
  }
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  cli('install-hooks'); approveWorkflow(root,bin,env,orderPath,plan);
  const issued=cli('gosplan',['prepare',control]);
  assert.deepEqual(issued.dependencies,{'TASK-01':[],'TASK-02':[],'TASK-03':['TASK-01'],'TASK-04':['TASK-02']});
  const partial=cli('execute',[],2);
  if (approval) {
    assert.equal(partial.status,'pending');
    assert.equal(partial.task,'TASK-01');
    const state=cli('gosplan',['status']);
    assert.deepEqual(state.settlements,['TASK-02','TASK-04']);
    assert.equal(state.tasks[2].attempt,0);
    const receipt={task:partial.task,tree:partial.tree,token:partial.token,decision:'APPROVE'};
    const permit=join(control,'approval.json');
    for (const stale of [{tree:state.tasks[1].worker.candidates[0].tree},{token:'earlier-token'}]) {
      writeFileSync(permit,JSON.stringify({...receipt,...stale}));
      cli('settle',['approve',permit],1);
      assert.deepEqual(cli('execute',[],2),partial);
    }
    writeFileSync(permit,JSON.stringify(receipt));
    cli('settle',['approve',permit]);
    assert.equal(cli('execute').status,'done');
    console.log('Independent B/D integrated before high-risk A; C stayed blocked. Stale approvals denied; exact approval released A/C.');
    return;
  }
  assert.deepEqual(partial.tasks.map(t=>t.state),['QUARANTINED','DONE','BLOCKED','DONE']);
  assert.deepEqual(partial.tasks[2].depends_on,['TASK-01']);assert.ok(partial.tasks[0].audit.event);
  const before=readFileSync(sessions,'utf8');
  assert.deepEqual(cli('execute',[],2),partial);cli('gosplan',['dispatch'],1);
  cli('verify',['feature'],1);cli('verify',['merge','HEAD'],1);cli('finish',['feature'],1);
  assert.equal(readFileSync(sessions,'utf8'),before);
  const old=cli('gosplan',['status']);assert.deepEqual(old.settlements,['TASK-02','TASK-04']);
  writeFileSync(orderPath,revised);approveWorkflow(root,bin,env,orderPath,plan);
  const next=cli('gosplan',['replace',control]);assert.deepEqual(next.carry.ids,old.settlements);
  const result=cli('execute');assert.equal(result.status,'done');assert.equal(result.head,git('rev-parse','HEAD'));
  const calls=readFileSync(sessions,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(calls.filter(r=>r.role==='worker').map(r=>r.id),['TASK-01',...Array(portable?4:2).fill('TASK-02'),'TASK-04','TASK-01','TASK-03']);
  assert.match(calls.filter(r=>r.role==='worker' && r.id==='TASK-02')[1].delta,/0\.4/u);
  if (portable) {
    assert.equal(readFileSync(join(space,'sample-count'),'utf8'),'2');
    assert.equal(calls.filter(r=>r.role==='auditor' && r.id==='TASK-02').length,3);
  }
  assert.equal(new Set(calls.map(r=>r.pid)).size,calls.length);
  for (const i of [1,3]) assert.equal(cli('gosplan',['status']).tasks[i].merged,old.tasks[i].merged);
  assert.equal(cli('verify',['feature']).status,'pass');
  console.log('Installed partial campaign: A quarantined, B and D signed, C blocked. Reissued A and C, verified original B/D signatures and final feature tree.');
} finally {rmSync(space,{recursive:true,force:true});}
}
await trial();
