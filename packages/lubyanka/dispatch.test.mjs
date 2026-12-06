import assert from 'node:assert/strict';
import test from 'node:test';
import {orderDependencies,selectTask} from './dispatch.mjs';
import {overlappingOwedPath} from './src/core/gosplan/owed.mjs';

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
