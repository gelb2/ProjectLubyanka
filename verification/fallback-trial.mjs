import {checkHistory} from './halt-history.mjs';
import { configureWorkflow, approveWorkflow } from './workflow-project.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { existsSync,mkdirSync, mkdtempSync, readFileSync,readdirSync,renameSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const [binary,image,source,priorBinary] = process.argv.slice(2);
const faultTrial=source==='orphan' || source==='timeout';
const historical=source==='v1';
if (source && !historical && !faultTrial) throw Error('Unknown fallback trial mode: '+source);
const space = realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-fallback-')));
const root = join(space,'repo'), control = join(space,'control');
const env = {...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
function cli(action,args = [],expected = 0) {
  const result = spawnSync(process.execPath,[binary,action,root,...args],{encoding:'utf8',env});
  assert.equal(result.status,expected,result.stderr + result.stdout);
  return result.stdout ? JSON.parse(result.stdout) : {};
}
function file(name,value) { writeFileSync(join(control,name),JSON.stringify(value)); }
function fixture(code) {
  file('worker.json',{image, command:['node','-e',code]});
  return cli('worker',['run',join(control,'worker.json')]);
}
function reply(text, guard) {
  return "const assert=require('assert/strict'); const p=JSON.parse(require('fs').readFileSync(0));" + guard + '\nconsole.log(' +
    JSON.stringify(JSON.stringify({status:'PROPOSED',dissent:'',changes:[{path:'calc.js',text}]})) + ');';
}
async function trial() {
try {
  mkdirSync(root); mkdirSync(control);
  const git = (...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
  git('init','-q','-b','develop');
  writeFileSync(join(root,'calc.js'),'exports.value=0;\n');
  writeFileSync(join(root,'contract.md'),'export a numeric value');
  const first = '1. Return 2.\n2. Preserve the API.\n';
  const next = '1. Return 2 using numeric input.\n2. Preserve the API.\n';
  configureWorkflow(root,binary,env,image,'develop',[first,next]);
  if (source==='timeout') {
    const path=join(root,'lubyanka.json');
    const config=JSON.parse(readFileSync(path));
    config.workerLimits={standard:{max_turns:4,wall_clock_timeout:3000}};
    writeFileSync(path,JSON.stringify(config));
  }
  git('add','.'); git('-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','-qm','base');
  writeFileSync(join(control,'orders.md'),'1. Return 2.\n2. Preserve the API.\n');
  file('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  const scope={read:[],write:['calc.js'],snapshots:[],intentional_constraints:[]};
  file('scope.json',{'TASK-01':scope,'TASK-02':scope});
  file('basis.json',{contract:'contract.md'});
  const checks={image,local_build_pattern:'SyntaxError',build:['node','--check','calc.js'],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./calc.js').value}))"],expected:{value:2}}};
  file('checks.json',{'TASK-01':checks,'TASK-02':checks});
  cli('install-hooks');
  approveWorkflow(root,binary,env,join(control,'orders.md'),join(control,'plan.json'));
  if (historical) {
    // The published 0.12.2 prepares the original journal. Its first runtime-dependent step is dispatch.
    const prepared=spawnSync(process.execPath,[priorBinary,'gosplan',root,'prepare',control],{env:{...env,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},encoding:'utf8'});
    assert.equal(prepared.status,0,prepared.stderr+prepared.stdout);
    const first=cli('gosplan',['status']);
    assert.equal(first.inputRevision,first.revision);
    assert.equal(first.retryVersion,undefined);
  } else cli('gosplan',['prepare',control]);
  cli('gosplan',['dispatch']);
  if (faultTrial) {
    const descendant="require('fs').writeFileSync(process.env.TMPDIR+'/descendant-ready',String(process.pid));setTimeout(()=>{},30000)";
    const target="require('child_process').spawn(process.execPath,['-e',"+JSON.stringify(descendant)+"],{stdio:'ignore'});setTimeout(()=>{},30000)";
    file('worker.json',{image,command:['node','-e',target]});
    const sessions=new Set();
    for (const attempt of [1,2]) {
      const child=spawn(process.execPath,[binary,'worker',root,'run',join(control,'worker.json')],{env,stdio:'ignore'});
      const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
      let lease,started,descendantPid,slot,ticket;
      for (let poll=0;poll<120;poll++) {
        lease=cli('gosplan',['status']).tasks[0].worker;
        if (lease?.pid===child.pid) {
          slot=join(root,'.git','lubyanka','worker-sessions',lease.session,'0');
          for(const name of readdirSync(slot).filter(name=>name.startsWith('verify-'))) {
            const path=join(slot,name,'started');
            if(!existsSync(path))continue;
            ticket=dirname(path);
            started=JSON.parse(readFileSync(path,'utf8'));
            const marker=join(started.scratch,'descendant-ready');
            if(existsSync(marker))descendantPid=Number(readFileSync(marker,'utf8'));
          }
          if(descendantPid)break;
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      assert.equal(lease?.pid,child.pid);
      assert.ok(Number.isSafeInteger(descendantPid) && descendantPid>1,'sandbox descendant did not start');
      assert.doesNotThrow(()=>process.kill(started.target,0));
      assert.doesNotThrow(()=>process.kill(descendantPid,0));
      sessions.add(lease.session);
      if (source==='orphan') child.kill('SIGKILL');
      await closed;
      if (source==='orphan' && attempt===1) {
        const acknowledgement=join(ticket,'closed');
        for(let wait=0;wait<120 && !existsSync(acknowledgement);wait++)await new Promise(r=>setTimeout(r,50));
        assert.ok(existsSync(acknowledgement),'verifier did not acknowledge group shutdown');
        const held=join(ticket,'closed-held-by-test');
        renameSync(acknowledgement,held);
        try {
          const refused=spawnSync(process.execPath,[binary,'recover',root],{env,encoding:'utf8'});
          assert.equal(refused.status,1,refused.stdout+refused.stderr);
          assert.match(refused.stderr,/종료를 확인할 수 없습니다/u);
          assert.equal(cli('gosplan',['status']).tasks[0].worker.session,lease.session);
          cli('worker',['run',join(control,'worker.json')],1);
        }finally{renameSync(held,acknowledgement);}
      }
      const result=cli(source==='orphan'?'recover':'retry',[],attempt===1?0:2);
      const drained=JSON.parse(readFileSync(join(slot,'drained.json'),'utf8'));
      assert.ok(drained.verifiers.some(item=>item.target===started.target && item.group===started.group));
      for (const pid of [drained.workerGroup,started.group,started.target,descendantPid]) {
        assert.throws(()=>process.kill(pid,0),{code:'ESRCH'},'previous worker still runs at retry · '+pid);
      }
      if (attempt===1) {
        assert.equal(result.status,'retrying');
        assert.equal(cli('gosplan',['status']).tasks[0].worker,undefined);
        cli(source==='orphan'?'recover':'retry',[],1);
      } else assert.equal(result.halt_proof.reason,'RUNTIME_FAULT');
    }
    assert.equal(sessions.size,2);
    await checkHistory(binary,root,cli('gosplan',['status']));
    assert.deepEqual(cli('gosplan',['status']).tasks[0].decisions.map(row=>row.action),['RECOVER','FAULT']);
    console.log(source,'two distinct real worker reservations, one recovery, verified runtime halt');
    return;
  }
  fixture(reply('exports.value=(\n','assert.equal(p.files["calc.js"].text,"exports.value=0;\\n");'));
  assert.equal(cli('voenpred',[],1).reports[0].localBuild,true);
  assert.equal(cli('retry').status,'patch');
  for (const correction of [2,3]) {
    fixture(reply('exports.value='+ '('.repeat(correction)+'\n','assert.ok(p.files["calc.js"].text.startsWith("exports.value=(")); assert.ok(p.delta);'));
    assert.equal(cli('voenpred',[],1).reports[0].stage,'BUILD');
    assert.equal(cli('retry').correction,correction);
  }
  fixture(reply('exports.value=0.4;\n','assert.ok(p.delta);'));
  const delta=cli('voenpred',[],1).reports[0];
  assert.equal(delta.delta.observed,0.4);
  if (!historical) {
    for (const attempt of [2,3]) {
      assert.equal(cli('retry').state,'PURGED');
      assert.equal(cli('gosplan',['dispatch']).attempt,attempt);
      fixture(reply('exports.value=0.4;\n','assert.equal(p.files["calc.js"].text,"exports.value=0;\\n"); assert.ok(!p.delta);'));
      assert.equal(cli('voenpred',[],1).reports[0].delta.observed,0.4);
    }
  }
  const current=cli('gosplan',['status']);
  const forged=structuredClone(current);
  forged.revision++;
  forged.tasks[0].state='QUARANTINED';
  forged.tasks[0].halt_proof={reason:'CORRECTIONS_EXHAUSTED'};
  const fakeDir=join(root,'.git','lubyanka','gosplan',String(forged.revision).padStart(12,'0'));
  mkdirSync(fakeDir);writeFileSync(join(fakeDir,'ledger.json'),JSON.stringify(forged));
  cli('gosplan',['status'],1);
  const observed=cli('execute',[],2);
  if (historical) {
    // Read-only replay by both validators. The candidate executed the attempts using the v1 journal contract.
    const previousRoot=dirname(realpathSync(priorBinary));
    assert.equal(JSON.parse(readFileSync(join(previousRoot,'package.json'))).version,'0.12.2');
    const old=await import(join(previousRoot,'src/core/control/halt.mjs'));
    const current=await import(join(dirname(realpathSync(binary)),'src/core/control/halt.mjs'));
    const ledger=cli('gosplan',['status']);
    const original=JSON.stringify(ledger.tasks[0].halt_proof);
    await old.validateHalts(root,ledger);
    await current.validateHalts(root,ledger);
    assert.equal(JSON.stringify(cli('gosplan',['status']).tasks[0].halt_proof),original);
    console.log('0.12.2 and current validators accepted the same preserved v1 halt proof from real native attempts.');
  }
  const halted=cli('gosplan',['status']).tasks[0];
  assert.equal(observed.status,'partial');
  const repairDir=join(fakeDir,'..',String(forged.revision+1).padStart(12,'0'));
  assert.equal(JSON.parse(readFileSync(join(repairDir,'illegal-halt.json'))).restored,current.revision);
  assert.equal(halted.halt_proof.reason,historical?'CORRECTIONS_EXHAUSTED':'PURGES_EXHAUSTED');
  const history=cli('gosplan',['status']).tasks[0];
  assert.equal(history.decisions.filter(d=>d.action==='CORRECT').length,3);
  assert.equal(new Set(history.razborHistory.map(r=>r.session).filter(Boolean)).size,historical?4:6);
  assert.equal(history.decisions.filter(d=>d.action==='PURGE').length,historical?0:3);
  const tasks=cli('gosplan',['status']).tasks;
  assert.equal(tasks[1].attempt,0);
  assert.equal(git('rev-parse','HEAD'),history.head);
  assert.equal(readFileSync(join(root,'calc.js'),'utf8'),'exports.value=0;\n');
  cli('gosplan',['dispatch'],1);
  cli('execute',[],2);
  cli('gosplan',['replace',control],1);
  writeFileSync(join(control,'orders.md'),'1. Return 2 using numeric input.\n2. Preserve the API.\n');
  approveWorkflow(root,binary,env,join(control,'orders.md'),join(control,'plan.json'));
  const replacement=cli('gosplan',['replace',control]);
  assert.ok(replacement.supersedes);
  assert.equal(cli('gosplan',['dispatch']).attempt,1);
  console.log('Installed fallback:',halted.halt_proof.reason,'verified from sealed attempts.');
} finally {
  rmSync(space,{recursive:true,force:true});
}
}
await trial();
