import { createHash } from 'node:crypto';
import { configureWorkflow, approveWorkflow } from './workflow-project.mjs';
import assert from 'node:assert/strict';
import { spawnSync,execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const [entry,image] = process.argv.slice(2);
if (!entry || !image) throw new Error('Provide the installed CLI and sealed verification runtime.');
const cliPath=resolve(entry);
const space=mkdtempSync(join(tmpdir(),'lubyanka-live-caption-'));
const root=join(space,'project'), control=join(space,'control');
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
function run(action,args=[],code=0) {
  const r=spawnSync(process.execPath,[cliPath,action,root,...args],{env,encoding:'utf8',timeout:400000});
  assert.ifError(r.error); assert.equal(r.status,code,r.stderr+r.stdout); return r.stdout?JSON.parse(r.stdout):{};
}
const write=(name,obj)=>writeFileSync(join(control,name),JSON.stringify(obj));
const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
try {
  mkdirSync(root);mkdirSync(control);
  const outage=process.argv[4]==='codex-outage';
  if (outage) {
    const offline=join(space,'offline');
    mkdirSync(offline);
    writeFileSync(join(offline,'codex'),'#!/bin/sh\ncat >/dev/null\necho "service unavailable" >&2\nexit 1\n',{mode:0o755});
    env.PATH=offline+':'+env.PATH;
  }
  git('init','-q','-b','develop');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  writeFileSync(join(root,'store.cjs'),"let caption=null; exports.save=(path,v)=>{caption=v}; exports.load=path=>caption;\n");
  writeFileSync(join(root,'ui.cjs'),"exports.display=path=>'';\n");
  writeFileSync(join(root,'contract.md'),"CommonJS. save(path,caption), load(path) and display(path) are synchronous. A caption is a UTF-8 string. A missing caption reads as null.\n");
  writeFileSync(join(control,'orders.md'),"1. In store.cjs, preserve save(path,caption) and load(path). Save captions in the supplied file so reopening in a new Node process reads the same UTF-8 value. load must return null for a missing file.\n2. In ui.cjs implement display(path) to return the current caption from store.load(path). Display an empty string when it returns null. Keep the CommonJS display export.\n");
  const integration = process.env.LUBYANKA_TRIAL_INTEGRATION || 'main';
  git('branch','-M',integration);
  configureWorkflow(root,cliPath,env,image,integration,[readFileSync(join(control,'orders.md'),'utf8')]);
  if (integration === 'main') {
    const configPath = join(root,'lubyanka.json');
    const config = JSON.parse(readFileSync(configPath));
    config.scenarioInventory = 'scenarios.json';
    config.scenarioReview = ['node','review-caption.cjs'];
    config.checkSources.push('review-caption.cjs');
    writeFileSync(configPath,JSON.stringify(config));
    writeFileSync(join(root,'scenarios.json'),JSON.stringify({version:1,scenarios:[{
      id:'caption',mode:'normal',target:'node',input:'Read the caption in a new process',
      assertions:[{metric:'caption',operator:'eq',expected:'한글 caption'}],
    }]}));
    writeFileSync(join(root,'review-caption.cjs'),`const {run} = JSON.parse(require('node:fs').readFileSync(0));
const accepted = run.details.caption === '한글 caption' && run.observations[0].measurements.caption === run.details.caption;
console.log(JSON.stringify({accepted,reasons:['Compared the measured caption with the expected text.']}));`);
  }
  git('add','.');git('commit','-qm','generated example');
  if (integration === 'main') git('switch','-qc','feature/caption');
  git('config','core.hooksPath',control);
  writeFileSync(join(control,'reference-transaction'),'#!/bin/sh\nif test "$1" = prepared && test -f "$(dirname "$0")/deny-ref"; then exit 1; fi\n',{mode:0o755});
  run('install-hooks');
  write('gost.json',{version:1,method_locks:['Preserve synchronous CommonJS exports.'],forbidden_shortcuts:['test.skip'],protected_paths:['contract.md'],visual_tokens:{}});
  const scope={write:['store.cjs'],read:[],snapshots:[],intentional_constraints:['reads the same UTF-8 value']};
  write('scope.json',{'TASK-01':scope,'TASK-02':{...scope,write:['ui.cjs'],read:['store.cjs'],intentional_constraints:[]}});
  write('basis.json',{contract:'contract.md'});
  const paths="const join=require('node:path').join,tmp=require('node:os').tmpdir();const cap=join(tmp,'cap'),absent=join(tmp,'absent');";
  const save=paths+"require('./store.cjs').save(cap,'한글 caption')";
  const prepare=paths+"const cp=require('node:child_process'); cp.execFileSync(process.execPath,['-e',"+JSON.stringify(save)+"]);";
  const first=prepare+"const s=require('./store.cjs');console.log(JSON.stringify({caption:s.load(cap),missing:s.load(absent)}));";
  const second=prepare+"const u=require('./ui.cjs');console.log(JSON.stringify({caption:u.display(cap),empty:u.display(absent)}));";
  const checks=(file,probe,expected)=>({image,build:['node','--check',file],oracle:{command:['node','-e',probe],expected}});
  write('checks.json',{'TASK-01':{...checks('store.cjs',first,{caption:'한글 caption',missing:null}),promote:[{quote:scope.intentional_constraints[0],metric:'caption'}]},'TASK-02':{...checks('ui.cjs',second,{caption:'한글 caption',empty:''}),risk:'high'}});
  run('gosplan',['prepare',control],1);run('gosplan',['dispatch'],1);
  assert.equal(run('execute',[],1).status,undefined);
  const managed = approveWorkflow(root,cliPath,env,join(control,'orders.md'),join(control,'plan.json'));
  run('gosplan',['prepare',control]); run('gosplan',['dispatch']);
  const bad="let v=null; exports.save=(path,input)=>{v=input}; exports.load=path=>v;";
  const answer={status:'PROPOSED',changes:[{path:'store.cjs',text:bad}],dissent:''};
  write('fixture.json',{image,command:['node','-e',"console.log("+JSON.stringify(JSON.stringify(answer))+")"]});
  run('worker',['run',join(control,'fixture.json')]);
  assert.equal(run('voenpred',[],1).reports[0].stage,'ORACLE');
  run('politruk',[],1);
  const before=run('gosplan',['status']).tasks;assert.equal(before[1].attempt,0);assert.equal(before[0].politruk,undefined);
  assert.equal(run('retry').state,'PURGED');
  const results=[];
  for (const id of ['TASK-01','TASK-02']) {
    const dispatch=run('gosplan',['dispatch']);assert.equal(dispatch.id,id);
    const automated=id==='TASK-02';
    if (automated) {
      const gost=JSON.parse(readFileSync(join(dispatch.lock,'gost.json'),'utf8'));
      assert.ok(gost.method_locks.includes(scope.intentional_constraints[0]));
      const waiting=run('execute',[],2);assert.equal(waiting.task,id);
    }
    const state=run('gosplan',['status']).tasks.find(t=>t.id===id);
    const worker=automated?state.worker.candidates[0]:run('worker',['run']).candidates[0];
    const revisionFile=(rev,name)=>join(root,'.git','lubyanka','gosplan',String(rev).padStart(12,'0'),name);
    const reports=automated?JSON.parse(readFileSync(revisionFile(state.voenpred.revision,'voenpred_report.json'))):run('voenpred').reports;
    const reviews=automated?JSON.parse(readFileSync(revisionFile(state.politruk.revision,'politruk_verdict.json'))):run('politruk').reports;
    const metrics=reports[0].observations.oracle,judge=reviews[0];
    if (outage) {
      assert.equal(worker.provider,'claude');assert.equal(judge.provider,'claude');
      assert.equal(worker.fallback,'codex/service');assert.equal(judge.fallback,'codex/service');
    }
    assert.equal(reviews.length,1);assert.equal(judge.verdict,'PASS');
    if (id==='TASK-02') {
      const {task,token,tree}=run('settle',['integrate'],2);const file=join(control,'approval.json');
      write('approval.json',{task,token,tree:'wrong',decision:'APPROVE'});run('settle',['approve',file],1);
      write('approval.json',{task,token,tree,decision:'APPROVE'});run('settle',['approve',file]);
    }
    const offer=run('settle',['offer']);assert.deepEqual(run('settle',['offer']),offer);
    if (id==='TASK-01') {
      writeFileSync(join(root,'existing-work.txt'),'private fixture');
      run('settle',['integrate'],1);assert.equal(readFileSync(join(root,'existing-work.txt'),'utf8'),'private fixture');
      rmSync(join(root,'existing-work.txt'));
      // Exercise the package's own application path with an additional repository hook.
      // Existing hook chaining is configured before install-hooks.
      writeFileSync(join(control,'deny-ref'),'1');
      const before = git('rev-parse','HEAD');
      run('settle',['integrate'],1);
      assert.equal(git('rev-parse','HEAD'),before);
      assert.equal(git('status','--porcelain'),'');
      rmSync(join(control,'deny-ref'));

    }
    assert.equal(run('settle',['integrate']).head,offer.merge);
    assert.equal(run('settle',['integrate']).id,id);
    assert.equal(git('rev-parse','HEAD^{tree}'),worker.tree);
    results.push({id,attempt:dispatch.attempt,worker:worker.provider,reviewer:judge.provider,measurements:metrics,tree:worker.tree});
  }
  assert.ok(run('gosplan',['status']).tasks.every(t=>t.state==='DONE'));
  assert.equal(run('execute').status,'done');
  if (integration === 'main') {
    function verifyWithScenarios(phase, ...args) {
      const taskFile = join(root,'.git/lubyanka/task.json');
      const before = readFileSync(taskFile);
      const missing = run('verify',[phase,...args],1);
      assert.match(missing.reason,/--scenario-file/);
      assert.equal(missing.evidence,undefined);
      assert.deepEqual(readFileSync(taskFile),before);
      const tree = git('rev-parse','HEAD^{tree}');
      const details = results.at(-1).measurements;
      write('scenario-run.json',{target:{task:managed.task,phase,tree},details,observations:[{
        id:'caption',mode:'normal',target:'node',entry:'display',actions:['Read a saved caption'],
        result:details.caption,measurements:{caption:details.caption},
      }]});
      const receipt = run('verify',[phase,...args,'--scenario-file',join(control,'scenario-run.json')]);
      assert.equal(receipt.status,'pass');
      assert.equal(receipt.tree,tree);
      return receipt;
    }
    const feature = verifyWithScenarios('feature');
    const source = git('rev-parse','HEAD');
    function finish(phase, receipt) {
      const note = {status:'retained',summary:'Verified the fixture contract',evidence:'Tracked contract and independent execution'};
      const record = JSON.parse(readFileSync(managed.reviewPath));
      record.review = {instruction:managed.instruction,oracle:note,selfCritique:note,remaining:[],
        codeReview:{result:'fixed',source:'Contract',argument:'Captions survive a fresh process.',verification:'Verified on the signed tree.'},
        target:{task:managed.task,phase,tree:receipt.tree},
        claims:[{id:'CONTRACT',case:'contract',outcome:'verified',target:phase+':'+receipt.tree,statement:'Contract file is present',
          evidence:[{kind:'source',path:'contract.md',sha256:createHash('sha256').update(readFileSync(join(root,'contract.md'))).digest('hex')}]}]};
      writeFileSync(managed.reviewPath,JSON.stringify(record));
      assert.equal(run('finish',[phase]).verification.workflow.head,source);
    }
    finish('feature',feature);
    const initialMain = git('rev-parse','main');
    run('verify',['merge','main'],1);
    const merge = verifyWithScenarios('merge','feature/caption');
    assert.equal(merge.tree,feature.tree);
    git('switch','-q','main');
    git('merge','--no-ff','-qm','Verified caption workflow','feature/caption');
    assert.equal(git('show','-s','--format=%P','main'),initialMain+' '+source);
    finish('merge',merge);
    const staged=readFileSync(join(root,'contract.md'));
    writeFileSync(join(root,'contract.md'),Buffer.concat([staged,Buffer.from('\n')]));
    git('add','contract.md');
    assert.notEqual(git('write-tree'),merge.tree);
    assert.equal(run('finish',['merge']).verification.tree,merge.tree);
    writeFileSync(join(root,'contract.md'),staged);
    git('add','contract.md');
    run('finish',['feature'],1);
    assert.ok(run('begin',[join(control,'orders.md')]).task !== managed.task);
    run('execute',[],1);
  }
  console.log(JSON.stringify(results));
} finally {rmSync(space,{recursive:true,force:true});}
