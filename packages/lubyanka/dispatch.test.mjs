import assert from 'node:assert/strict';
import test from 'node:test';
import {orderDependencies,selectTask} from './dispatch.mjs';
import {overlappingOwedPath} from './src/core/gosplan/owed.mjs';
import {descriptorPlatform,measurementChannelFor} from './src/core/gosplan/gosplan.mjs';

test('owed writes and expansions reserve normalized paths and both directions of ancestry', () => {
  const owed = {tasks:[{id:'TASK-01',write:['Lib/café.cjs'],expanded:[]},
    {id:'TASK-02',write:['code.cjs','Docs/re\u0301sume\u0301.md'],expanded:['More/rule.cjs']}]};
  for (const path of ['Lib/cafe\u0301.cjs', 'LIB/CAFÉ.cjs', 'lib/CAFE\u0301.cjs', 'LIB', 'code.cjs/child', 'docs/résumé.md', 'more/RULE.cjs', 'MORE']) {
    assert.equal(overlappingOwedPath(owed, ['unrelated.cjs',path]), path);
  }
  const distinct = ['libs/café.cjs', 'lib/café.cjsx', 'more/rules.cjs'];
  assert.equal(overlappingOwedPath(owed, distinct), undefined);
  assert.equal(overlappingOwedPath(undefined, ['Lib']), undefined);
});

test('issue only valid, acyclic dependencies and honor the single active reservation after restart',()=>{
  const tasks=['TASK-01','TASK-02'].map(id=>({id,state:'PENDING'}));
  const scopes={'TASK-01':{write:['a.js'],read:['common.js']},'TASK-02':{write:['b.js'],read:['common.js']}};
  const reads=new Map(tasks.map(({id})=>[id,{writes:new Set(scopes[id].write),
    reach:new Set([...scopes[id].write,...scopes[id].read]),complete:true}]));
  const graph=orders=>orderDependencies(tasks,scopes,orders,reads);
  assert.deepEqual(graph(['One.','Two.']),{'TASK-01':[],'TASK-02':[]});
  assert.throws(()=>graph(['One @depends(TASK-99)','Two.']),/ID/u);
  assert.throws(()=>graph(['One @depends(TASK-02)','Two @depends(TASK-01)']),/순환/u);
  const ledger={dependencies:graph(['One @depends(TASK-02)','Two.']),tasks};
  assert.equal(selectTask(ledger).id,'TASK-02');
  tasks[1].state='IN_PROGRESS';ledger.active=tasks[1].id;
  assert.equal(selectTask(JSON.parse(JSON.stringify(ledger))).id,'TASK-02');
  ledger.active=tasks[0].id;assert.throws(()=>selectTask(ledger),/예약/u);
  tasks[1].state='QUARANTINED';assert.equal(selectTask(ledger),undefined);
});

test('the descriptor measurement channel is sealed by default only on the platform where it has been run; elsewhere the file channel and a warning name the reason until the host opts in',()=>{
  assert.equal(descriptorPlatform,'darwin');
  assert.deepEqual(measurementChannelFor({},'darwin'),{channel:'descriptor'});
  assert.deepEqual(measurementChannelFor(undefined,'darwin'),{channel:'descriptor'});
  for (const platform of ['linux','win32','freebsd']) {
    const decided=measurementChannelFor({},platform);
    assert.equal(decided.channel,'file',platform);
    assert.match(decided.warning,/forgeable/u);
    assert.ok(decided.warning.includes(platform) && decided.warning.includes('darwin'),'the warning names the reason');
    assert.match(decided.warning,/"measurementChannel": "descriptor"/u,'and the setting that opts in');
    // The host's opt-in gives the descriptor channel on that platform, without a warning.
    assert.deepEqual(measurementChannelFor({measurementChannel:'descriptor'},platform),{channel:'descriptor'},platform);
  }
  // Only the one value is valid: anything else is refused with the setting and the next step.
  for (const value of ['file','Descriptor',true,1,null,['descriptor']]) {
    assert.throws(()=>measurementChannelFor({measurementChannel:value},'linux'),/measurementChannel 설정 오류 · 원인:.*다음:/u,String(value));
    assert.throws(()=>measurementChannelFor({measurementChannel:value},'darwin'),/measurementChannel 설정 오류/u,String(value));
  }
});
