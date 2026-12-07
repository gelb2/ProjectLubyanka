import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {validateGost,validateScope} from './pipeline-contract.mjs';
import {selectTask} from './dispatch.mjs';
import {registeredChecks,validateCheckOwnership,verifyCommands,verifyGoalReferences} from './src/core/shared/ports.mjs';

const command={id:'owner',cmd:['check','item'],timeout_ms:3000,required:true};
const policy={method_locks:[],protected_paths:['private/**/checks.*'],ssot_docs:[],forbidden_patterns:[],verify_commands:[command]};
test('only candidate checks can be named as action evidence',()=>{
  const checks={build:['builder'],oracle:{command:['observe']},metrics:{command:['measure']},plan:[['plan']],
    feature:[['feature']],merge:[['merge']],bindings:{registered:['binding']},scenarioInventory:'inventory.json',workerTools:{build:['worker']}};
  const verify={'verify:owner':command.cmd};
  assert.deepEqual(registeredChecks({...policy,version:3},checks),verify);
  for (const version of [1,2]) {
    assert.deepEqual(registeredChecks({...policy,version},checks),
      {...verify,'checks:build':['builder'],'checks:oracle':['observe'],'checks:metrics':['measure']});
    assert.deepEqual(registeredChecks({version}, {metrics:{command:['measure','',' ']},oracle:{command:[]}}),{'checks:metrics':['measure','',' ']});
    assert.deepEqual(registeredChecks({version}, {build:['check','\0'],oracle:{command:['-bad']}}),{});
    assert.deepEqual(registeredChecks({version}),{});
    assert.deepEqual(registeredChecks({version},null),{});
    assert.deepEqual(registeredChecks({...policy,version},undefined),{'verify:owner':command.cmd});
  }
});
test('portable host contracts reject malformed patterns, duplicate checks and protected future files',()=>{
  assert.equal(validateGost(policy),policy);
  for (const key of ['build','oracle','metrics']) assert.throws(()=>validateCheckOwnership(policy,{[key]:{}}));
  assert.doesNotThrow(()=>validateCheckOwnership({version:2},{build:['checker']}));
  for (const change of [{forbidden_patterns:null},{ssot_docs:null},{verify_commands:null},{verify_commands:[]},{verify_commands:[command,command]},
    {verify_commands:[{...command,timeout_ms:0}]},{forbidden_patterns:[{id:'x',reason:'rule',regex:'[',scope_glob:'**'}]},
    {protected_paths:['../outside']},{ssot_docs:[{doc_id:'x',path:'rule.md'}]}]) assert.throws(()=>validateGost({...policy,...change}));
  const scope={read:[],snapshots:[],intentional_constraints:[],write:['PRIVATE/new/CHECKS.TXT']};
  assert.throws(()=>validateScope(scope,policy));assert.doesNotThrow(()=>validateScope({...scope,write:['public/checks.txt']},policy));
});
test('execute in declared order, stop at the first uncertain result and retain its owner rule ID',()=>{
  const observations=[],called=[];
  const commands=[command,{...command,id:'two',required:false},{...command,id:'three'}];
  assert.throws(()=>verifyCommands(commands,row=>{
    called.push(row.id);
    if (row.id==='two') throw Error('TIMEOUT');
    return {exitCode:0,stdout:'ready',stderr:'diagnostic'};
  },observations),e=>e.ruleId==='two');
  assert.equal(observations[0].summary,'diagnostic\nready');
  assert.deepEqual(called,['owner','two']);assert.equal(observations[1].exit_code,null);
  // A ledger from before 0.14.0 is history: the refusal names the floor and the way out (rule 6).
  for (const version of [undefined,1,2,3]) {
    assert.throws(()=>selectTask({plan:{},portProtocol:version,tasks:[{state:'PENDING'}]}),/0\.14\.0보다 앞선 판이 남긴 끝나지 않은 원장/u);
  }
  // Generation 4 (0.12.0 through 0.14.7) and 5 are continued; a number this version does not know is not.
  for (const version of [4,5]) assert.equal(selectTask({plan:{},portProtocol:version,tasks:[{state:'PENDING',id:'T'}]}).id,'T');
  assert.throws(()=>selectTask({plan:{},portProtocol:6,tasks:[{state:'PENDING'}]}),/이전 배차의 판정 정책이 다릅니다/u);
});
test('measure only the file produced by the registered host command in this run',()=>{
  const measure=(cmd,observations=[])=>{
    const row={...command,cmd,measurement:{metric:'offset',expected:{min:0,max:0}}};
    validateGost({...policy,verify_commands:[row]});
    verifyCommands([row],(_rule,[program,...args])=>{
      const run=spawnSync(program,args,{encoding:'utf8'});
      return {exitCode:run.status,stdout:run.stdout,stderr:run.stderr};
    },observations);
  };
  const observations=[];
  measure('echo 0 > "$LUBYANKA_MEASUREMENT_FILE"',observations);
  assert.equal(observations[0].measurement.observed,0);
  assert.throws(()=>measure('echo 0.4 > "$LUBYANKA_MEASUREMENT_FILE"'),e=>e.delta?.observed===0.4 && e.delta.measurementHash.length===64);
  assert.throws(()=>measure('echo 0'),e=>e.runtimeCode==='MISSING_MEASUREMENT');
  assert.throws(()=>measure('exit 120'),e=>e.runtimeCode===undefined);
  assert.throws(()=>measure('echo null > "$LUBYANKA_MEASUREMENT_FILE"'),e=>e.runtimeCode==='INVALID_MEASUREMENT');
});

test('bound measurements reject a different environment or reference even at the exact target',()=>{
  const sha256='a'.repeat(64);
  const goal={reference:'baseline.png',sha256,environment:'fixed'};
  const row={...command,goal,measurement:{metric:'width',expected:18}};
  const policyWithGoal={...policy,protected_paths:['baseline.png'],verify_commands:[row]};
  assert.doesNotThrow(()=>validateGost(policyWithGoal));
  assert.throws(()=>verifyGoalReferences(policyWithGoal,()=>Buffer.from('different edition')),/지문/u);
  assert.throws(()=>validateGost({...policyWithGoal,protected_paths:[]}));
  const sample={reference_sha256:sha256,environment:'fixed',value:18};
  const verify=data=>verifyCommands([row],()=>({exitCode:0,stdout:JSON.stringify(data)}),[]);
  verify(sample);
  for (const other of [{...sample,reference_sha256:'b'.repeat(64)},{...sample,environment:'different'},18])
    assert.throws(()=>verify(other),e=>e.runtimeCode==='EVIDENCE_BINDING');
  assert.throws(()=>verify({...sample,value:12}),e=>e.delta?.observed===12);
});

test('approved independent work can finish before a candidate needs new authority',()=>{
  const tasks=['A','B','C'].map(id=>({id,state:'PENDING',requiresApproval:id==='A'}));
  const ledger={tasks,dependencies:{A:[],B:['A'],C:[]}};
  assert.equal(selectTask(ledger).id,'C');
  tasks[2].state='DONE';
  assert.equal(selectTask(ledger).id,'A');
  tasks[0].state='QUARANTINED';
  assert.equal(selectTask(ledger),undefined);
});

test('a large file is changed by exact single-occurrence replacements', async () => {
  const {applyPatch} = await import('./src/core/sharashka/worker-space.mjs');
  const {workerLimits} = await import('./src/core/sharashka/leash.mjs');
  const lock = '{"a":{"version":"1.0.0"},"b":{"version":"2.0.0"}}';
  assert.equal(applyPatch(lock,[{old_text:'"a":{"version":"1.0.0"}',new_text:'"a":{"version":"1.1.0"}'}]),'{"a":{"version":"1.1.0"},"b":{"version":"2.0.0"}}');
  assert.throws(()=>applyPatch(lock,[{old_text:'"version"',new_text:'"v"'}]),/한 번만/u);
  assert.throws(()=>applyPatch(lock,[{old_text:'missing',new_text:'x'}]),/한 번만/u);
  assert.throws(()=>applyPatch(lock,[{old_text:'a',new_text:'a'}]),/형식/u);
  assert.throws(()=>applyPatch(lock,[]),/형식/u);
  const host = {workerLimits:{standard:{max_turns:8,wall_clock_timeout:900000,model_timeout:600000}}};
  assert.equal(workerLimits(host,{}).model_timeout,600000);
  assert.equal(Object.hasOwn(workerLimits({},{}),'model_timeout'),false);
  host.workerLimits.standard.model_timeout=900001;
  assert.throws(()=>workerLimits(host,{}),/모델 호출/u);
  // The audit and the abort review have their own call time (decision 61): sealed with the limits when it is set, absent when not.
  const audited = {workerLimits:{standard:{max_turns:8,wall_clock_timeout:900000,audit_timeout:1500}}};
  assert.equal(workerLimits(audited,{}).audit_timeout,1500);
  assert.equal(Object.hasOwn(workerLimits({},{}),'audit_timeout'),false,'the default of 180 seconds is not sealed');
  for (const bad of [999,0,-1,1.5,'180000',null,2147483648]) {
    audited.workerLimits.standard.audit_timeout=bad;
    assert.throws(()=>workerLimits(audited,{}),/audit_timeout.*다음: .*workerLimits\.standard\.audit_timeout/u,String(bad));
  }
});

test('a worker note is recorded as one bounded line instead of discarding the candidate', async () => {
  const {recordedDissent} = await import('./src/core/sharashka/worker.mjs');
  assert.equal(recordedDissent('first line\nsecond\r\n third'),'first line second third');
  assert.equal(recordedDissent('x'.repeat(900)).length,500);
  assert.equal(recordedDissent(''),'');
});

test('descriptor channel reads result.measurement, never stdout or a file named in the environment',()=>{
  const row={...command,cmd:['measure'],measurement:{metric:'offset',expected:3}};
  const run=(result,observations=[])=>{
    verifyCommands([row],(_rule,args,options)=>{
      assert.deepEqual(args.slice(0,4),['/bin/sh','-c','exec "$@" >&2','lubyanka-measure']);
      assert.deepEqual(options,{measure:true});
      return {exitCode:0,stderr:'',...result};
    },observations,{channel:'descriptor'});
    return observations;
  };
  const seen=run({stdout:'9',measurement:'3\n'});
  assert.deepEqual([seen[0].measurement.observed,seen[0].measurement.channel],[3,'descriptor']);
  assert.throws(()=>run({stdout:'3'}),e=>e.runtimeCode==='MISSING_MEASUREMENT');
  assert.throws(()=>run({measurement:'4'}),e=>e.delta?.observed===4 && e.delta.channel==='descriptor');
  assert.throws(()=>run({exitCode:1,runtimeCode:'MEASUREMENT_LIMIT',measurement:''}),e=>e.runtimeCode==='MEASUREMENT_LIMIT');
});
