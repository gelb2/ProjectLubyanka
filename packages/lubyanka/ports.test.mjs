import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {validateGost,validateScope} from './pipeline-contract.mjs';
import {selectTask} from './dispatch.mjs';
import {validateCheckOwnership,verifyCommands} from './src/core/shared/ports.mjs';

const command={id:'owner',cmd:['check','item'],timeout_ms:3000,required:true};
const policy={method_locks:[],protected_paths:['private/**/checks.*'],ssot_docs:[],forbidden_patterns:[],verify_commands:[command]};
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
  for (const version of [undefined,1,2,3]) {
    assert.throws(()=>selectTask({plan:{},portProtocol:version,tasks:[{state:'PENDING'}]}),/이전 배차/u);
  }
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
