import assert from 'node:assert/strict';
import test from 'node:test';
import {validateGost,validateScope} from './pipeline-contract.mjs';
import {selectTask} from './dispatch.mjs';
import {verifyCommands} from './src/core/ports.mjs';

const command={id:'owner',cmd:['check','item'],timeout_ms:3000,required:true};
const policy={method_locks:[],protected_paths:['private/**/checks.*'],ssot_docs:[],forbidden_patterns:[],verify_commands:[command]};
test('portable host contracts reject malformed patterns, duplicate checks and protected future files',()=>{
  assert.equal(validateGost(policy),policy);
  for (const change of [{verify_commands:[]},{verify_commands:[command,command]},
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
    return {exitCode:0,stdout:'ready'};
  },observations),e=>e.ruleId==='two');
  assert.deepEqual(called,['owner','two']);assert.equal(observations[1].exit_code,null);
  assert.throws(()=>selectTask({plan:{},tasks:[{state:'PENDING'}]}),/이전 배차/u);
});
