import {randomUUID} from 'node:crypto';
import {fixtureAbortAuditor} from './abort-auditor-fixture.mjs';
import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {approveWorkflow,configureWorkflow} from './workflow-project.mjs';

const [binary,image,mode='normal'] = process.argv.slice(2);
const space=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-v11-installed-')));
const host=join(space,'jobs'), control=join(space,'control');
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const put=(name,value)=>writeFileSync(join(control,name),typeof value==='string'?value:JSON.stringify(value));
function cli(action,args=[],expected=0) {
  const result=spawnSync(process.execPath,[binary,action,host,...args],{env,encoding:'utf8',timeout:60_000});
  assert.ifError(result.error);
  assert.equal(result.status,expected,result.stderr+result.stdout);
  return result.stdout ? JSON.parse(result.stdout) : undefined;
}
try {
  mkdirSync(host); mkdirSync(control);
  const git=(...args)=>execFileSync('git',args,{cwd:host,env,encoding:'utf8'}).trim();
  git('init','--template=','-q','-b','develop');
  const raw='승인된 작업을 한 번만 전달한다.\r\n기존 응답 형식을 보존한다.\n';
  configureWorkflow(host,binary,env,image,'develop',[raw]);
  writeFileSync(join(host,'contract.md'),'Duplicates are discarded');
  writeFileSync(join(host,'jobs.cjs'),"const helper=require('./helper.cjs'); exports.send=()=>1;\n");
  // The first input asks an observable question; a different input deliberately produces two empty audits.
  writeFileSync(join(host,'helper.cjs'),'exports.value=2;\n');
  writeFileSync(join(host,'README.md'),'private draft');
  const config=JSON.parse(readFileSync(join(host,'lubyanka.json')));
  if (mode==='turn') config.workerLimits={standard:{max_turns:1,wall_clock_timeout:60000}};
  if (mode==='timeout') config.workerLimits={standard:{max_turns:2,wall_clock_timeout:5000}};
  if (mode==='abort') {
    config.analysisTools={scopeProof:['node','-e',`
      const fs=require('node:fs'), p=JSON.parse(fs.readFileSync(0,'utf8'));
      const required=require('./helper.cjs').value===2 && p.coordinate.path==='helper.cjs' && p.dependencies.some(e=>e.from==='jobs.cjs');
      console.log(JSON.stringify({required,path:'helper.cjs',from:'jobs.cjs',line:1,evidence:'Pinned owner check requires changing this directly imported definition.'}));
    `]};
  }
  config.workerTools={build:['node','-e',`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    assert.equal(require('./jobs.cjs').send(),2);
    assert.equal(require('./helper.cjs').value,2);
    for (const path of ['README.md','workflow-check.cjs','.git','lubyanka.json']) assert.equal(fs.existsSync(path),false);
    assert.throws(()=>fs.writeFileSync('helper.cjs','bad'));
    console.log('compiled filtered workspace');
  `]};
  config.intakeScout=['node','-e',`
    const p=JSON.parse(require('node:fs').readFileSync(0));
    const axes={boundary:[],compatibility:[],ownership:[],method:[],acceptance:[]};
    const questions=[];
    if (p.phase!=='documents' && p.instruction.startsWith('승인')) {
      if (!p.sources['jobs.cjs'] || p.sources['contract.md']!=='Duplicates are discarded') process.exit(4);
      axes.boundary.push({id:'DUP',quote:'한 번만 전달',uncertainty:'이미 전달한 작업',question:'Q1'});
      questions.push({id:'Q1',prompt:'중복이라면?',A:'거부',B:'기록'});
    }
    const documents=Object.fromEntries(Object.entries(p.documentTargets).map(([id,targets],i)=>[id,targets.map(t=>({path:t.path,old_text:t.current,new_text:p.orders[i].trim()+'\\n'}))]));
    console.log(JSON.stringify({axes,questions,documents}));
  `];
  writeFileSync(join(host,'lubyanka.json'),JSON.stringify(config));
  git('add','.'); git('-c','user.name=Test','-c','user.email=t@example.invalid','commit','-qm','base');
  const successor=join(space,'successor');
  const amendment=raw+'사용자가 추가한 범위를 적용한다.';
  const unrelated='승인된 대기열을 한 번만 전달하는 독립 요청이다.';
  if (mode==='abort') {
    git('worktree','add','-qb','audit/revised',successor,'HEAD');
    writeFileSync(join(successor,'lubyanka.json'),JSON.stringify({...config,integrationBranch:'audit/revised'}));
    writeFileSync(join(successor,'accepted-orders.json'),JSON.stringify([amendment,unrelated]));
    git('-C',successor,'add','.');
    git('-C',successor,'-c','user.name=Test','-c','user.email=t@example.invalid','commit','-qm','approve amended contract');
    git('-C',successor,'switch','-qc','feature/amendment');
  }
  const scope={read:[],write:['jobs.cjs'],snapshots:[],intentional_constraints:[]};
  put('scope.json',{'TASK-01':scope});
  put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  put('basis.json',{contract:'contract.md'});
  cli('install-hooks');
  if (mode==='abort') Object.assign(env,fixtureAbortAuditor(space,env,'FAKE_ABORT'));
  const request=join(control,'orders.md');
  put('orders.md','기능 추가');
  put('intake.json',{kind:'feature'});
  cli('begin',[request]);
  // Two looks found nothing to settle on a large task. That is not a failure: the draft waits for the user's
  // approval, and the ordinary approval of defaults does not stand in for it.
  const unassumed=cli('intake',['scan',control],2);
  assert.equal(unassumed.status,'pending');
  assert.equal(unassumed.reason,'NO_ASSUMPTIONS');
  assert.equal(unassumed.record.extraction,2);
  assert.equal(unassumed.record.draft.unassumed,true);
  assert.ok(unassumed.record.documents['TASK-01'].length,'the documents are drafted for the approval');
  assert.deepEqual(cli('intake',['scan',control],2),unassumed);
  cli('gosplan',['prepare',control],1); cli('gosplan',['status'],1);
  put('unassumed-reply.json',{digest:unassumed.digest,decision:{approveDefaults:true}});
  const refusal=spawnSync(process.execPath,[binary,'intake',host,'approve',join(control,'unassumed-reply.json')],{env,encoding:'utf8',timeout:60_000});
  assert.equal(refusal.status,1); assert.match(refusal.stderr+refusal.stdout,/사용자가 지시 원문대로 진행을 승인/u);
  put('unassumed-reply.json',{digest:unassumed.digest,decision:{approveUnassumed:true}});
  const settled=cli('intake',['approve',join(control,'unassumed-reply.json')]);
  assert.equal(settled.status,'approved'); assert.deepEqual(settled.decisions,[]);
  put('orders.md',raw);
  const begin=cli('begin',[request]);
  const quote=begin.selfCritique[0].content.trim().split('\n').find(Boolean);
  put('plan.json',{instruction:raw,decisions:[{id:'CONTRACT',path:begin.selfCritique[0].path,quote,
    decision:'Read contract.md',reason:'existing interface',falsifier:'empty file'}]});
  const plan=join(control,'plan.json');
  cli('plan',[plan],1);
  const pending=cli('intake',['scan',control],2);
  cli('execute',[control],1); cli('gosplan',['status'],1); cli('permit',[begin.task],1);
  put('reply.json',{digest:pending.digest,decision:{answers:{Q1:'B'}}});
  const reply=join(control,'reply.json');
  const approved=cli('intake',['approve',reply]);
  assert.deepEqual(cli('intake',['approve',reply]),approved);
  assert.equal(approved.decisions[0].value,'기록');
  cli('plan',[plan]); cli('verify',['plan']); cli('permit',[begin.task]);
  put('scope.json',{'TASK-01':{...scope,write:['foreign.cjs']}});
  cli('gosplan',['prepare',control],1); cli('gosplan',['status'],1);
  put('scope.json',{'TASK-01':scope});
  cli('gosplan',['prepare',control]);
  const issued=cli('gosplan',['dispatch']);
  assert.deepEqual(readFileSync(join(issued.lock,'raw_order.txt')),Buffer.from(raw));
  assert.equal(readFileSync(join(issued.lock,'orders.md'),'utf8'),'1. '+raw);
  assert.equal(JSON.parse(readFileSync(join(issued.lock,'clarified_axioms.json'))).decisions[0].value,'기록');
  const fixture=join(control,'workspace.json');
  put('workspace.json',{image,command:['node','-e',`
    const p=JSON.parse(require('node:fs').readFileSync(0)), assert=require('node:assert/strict');
    if (!p.exchanges.length) {
      console.log(JSON.stringify({status:'TOOLS',calls:[
        {tool:'read',path:'helper.cjs'},{tool:'read',path:'README.md'},
        {tool:'read',path:'workflow-check.cjs'},{tool:'write',change:{path:'helper.cjs',text:'bad'}},
        {tool:'write',change:{path:'jobs.cjs',text:"exports.send=()=>require('./helper.cjs').value;"}},
        {tool:'build'},{tool:'git'},{tool:'shell'},{tool:'read',path:'../host'}]}));
    } else {
      const [shared,doc,suite,denied,wrote,built,git,shell,alias]=p.exchanges[0].results;
      assert.match(shared.value.text,/exports.value=2/);
      assert.deepEqual([doc.error,suite.error,denied.error,git.error,shell.error,alias.error],
        ['ENOENT','ENOENT','EACCES','EACCES','EACCES','ENOENT']);
      assert.equal(wrote.written,'jobs.cjs');
      assert.equal(built.exitCode,0,built.output);
      console.log(JSON.stringify({status:'PROPOSED',changes:[],dissent:''}));
    }
  `]});
  if (mode==='abort') {
    const claim={status:'ABORT',abort_reason:'UNDER_SCOPED',blocking_coord:'helper.cjs:1',minimal_proof:'Direct dependency needs the new declaration.'};
    const send=value=>{put('workspace.json',{image,command:['node','-e','console.log('+JSON.stringify(JSON.stringify(value))+')']});return cli('worker',['run',fixture]);};
    assert.equal(send(claim).status,'ABORT_REVIEW');
    assert.equal(cli('retry').status,'expanded');
    const expanded=cli('gosplan',['dispatch']);
    assert.deepEqual(JSON.parse(readFileSync(join(expanded.lock,'scope.json'))).write,['jobs.cjs','helper.cjs']);
    assert.deepEqual(JSON.parse(readFileSync(join(issued.lock,'scope.json'))).write,['jobs.cjs']);
    for (let n=1;n<=3;n++) {
      assert.equal(send(claim).status,'ABORT_REVIEW');
      const result=cli('retry',[],n===3?2:0);
      assert.equal(result.state,n===3?'QUARANTINED':'PURGED');
      assert.equal(result.priors.at(-1).hard_ban,'이전 ABORT 주장은 반박됨. 우회 포기 금지');
      if (n<3) cli('gosplan',['dispatch']);
    }
    assert.equal(new Set(readFileSync(join(space,'abort-auditor/sessions'),'utf8').trim().split('\n')).size,3);
    const closed=cli('gosplan',['status']);
    const oldDir=git('rev-parse','--path-format=absolute','--git-common-dir');
    const archive=join(oldDir,'lubyanka','gosplan',String(closed.revision).padStart(12,'0'),'ledger.json');
    const originalLedger=readFileSync(archive);
    const runNext=(...args)=>execFileSync(process.execPath,[binary,args[0],successor,...args.slice(1)],{env,encoding:'utf8',stdio:'pipe'});
    // The configuration commit moved the integration branch to a tip the hooks never saw: a person names it.
    runNext('install-hooks','--accept-tip',git('rev-parse','audit/revised'),'--reason','the fixture integrates the approved amendment');
    put('orders.md',unrelated);
    approveWorkflow(successor,binary,env,request,plan);
    assert.throws(()=>runNext('gosplan','prepare',control),/미완료 원장/u);
    put('orders.md',amendment);
    approveWorkflow(successor,binary,env,request,plan);
    const successorLedger=JSON.parse(runNext('gosplan','prepare',control));
    assert.equal(successorLedger.supersedes,closed.campaign);
    assert.equal(successorLedger.originHead,git('-C',successor,'rev-parse','HEAD'));
    assert.equal(successorLedger.tasks[0].state,'PENDING');
    assert.deepEqual(successorLedger.settlements,[]);
    const successorLock=JSON.parse(runNext('gosplan','dispatch'));
    assert.equal(readFileSync(join(successorLock.lock,'raw_order.txt'),'utf8'),amendment);
    assert.deepEqual(readFileSync(archive),originalLedger);
    console.log('Installed ABORT: one direct dependency expansion, three fresh audit processes, fake claims purged and breaker reached.');
  } else if (mode==='timeout') {
    const marker='lubyanka-deadline-'+randomUUID();
    put('workspace.json',{image,command:['node','-e','setInterval(()=>{},60000)',marker]});
    const child=spawn(process.execPath,[binary,'worker',host,'run',fixture],{env,stdio:['ignore','pipe','pipe']});
    const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    let observed=[];
    const limit=Date.now()+15000;
    while (!observed.length && child.exitCode===null && Date.now()<limit) {
      const found=spawnSync('pgrep',['-f','[n]ode -e setInterval.* '+marker+'$'],{encoding:'utf8'});
      if (found.status===0) observed=found.stdout.trim().split(/\s+/u).map(Number);
      else assert.equal(found.status,1,found.stderr);
      if (!observed.length) await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(await done,1);
    assert.ok(observed.length,'The timed command must actually have started');
    const task=cli('gosplan',['status']).tasks[0];
    assert.match(task.worker.error,/WALL_CLOCK_TIMEOUT/);
    assert.equal(task.worker.candidates.length,0);
    for (const pid of observed) assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    console.log('Installed deadline: observed worker command terminated, zero accepted candidates.');
  } else {
  const run=cli('worker',['run',fixture]);
  if (mode==='turn') {
    assert.equal(run.candidates[0].cutoff,'MAX_TURNS');
    assert.equal(run.candidates[0].turns,1);
  } else assert.equal(run.candidates[0].turns,2);
  assert.equal(run.status,'PROPOSED');
  assert.equal(git('show',run.candidates[0].tree+':jobs.cjs'),"exports.send=()=>require('./helper.cjs').value;");
  assert.equal(git('status','--porcelain'),'');
  console.log('Installed workspace: hidden test suite, read-only shared dependency, scoped write, isolated build, unchanged host.');
  }
  console.log('Installed intake: five axes, bounded re-extraction, explicit answer, signed plan, raw UTF-8 and scope tamper rejection.');
} finally {rmSync(space,{recursive:true,force:true});}
