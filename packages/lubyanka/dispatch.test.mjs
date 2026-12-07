import assert from 'node:assert/strict';
import test from 'node:test';
import {orderDependencies,selectTask} from './dispatch.mjs';
import {overlappingOwedPath} from './src/core/gosplan/owed.mjs';
import {descriptorPlatform,measurementChannelFor,restingLedger,unmergeableRefusal,workerRan} from './src/core/gosplan/gosplan.mjs';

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

// Decision 58: one judgement of a ledger that stands still. Without a repository only what the ledger itself says is read.
test('restingLedger names why a ledger stands still: a wait, a refusal, a refusal for time, a quarantine; a running or finished ledger does not rest',async()=>{
  const ledger=tasks=>({version:1,portProtocol:5,tasks});
  const running=ledger([{id:'TASK-01',state:'IN_PROGRESS',attempt:1}]);
  assert.equal(await restingLedger(undefined,running),null);
  assert.equal(await restingLedger(undefined,ledger([{id:'TASK-01',state:'DONE'}])),null,'nothing is left');
  const waiting=await restingLedger(undefined,ledger([{id:'TASK-01',state:'IN_PROGRESS',attempt:1,waiting:{reason:'첫 배정을 마칠 수 없습니다 · 원인: 응답하지 않았습니다',since:'x'}}]));
  assert.equal(waiting.kind,'waiting');
  assert.match(waiting.detail,/TASK-01 · 첫 배정을 마칠 수 없습니다/u);
  assert.deepEqual(waiting.open.map(task=>task.id),['TASK-01']);
  const refused=await restingLedger(undefined,ledger([{id:'TASK-01',state:'VOENPRED_PASS',attempt:1,providerRefusal:{reason:'claude 로그인이 풀렸습니다',since:'x',stage:'audit'}}]));
  assert.equal(refused.kind,'provider-refusal');
  // Three timeouts in a row are a refusal that a setting ends; fewer are not that.
  for (const [timeouts,kind] of [[2,'provider-refusal'],[3,'timeout-refusal'],[4,'timeout-refusal']])
    assert.equal((await restingLedger(undefined,ledger([{id:'TASK-01',state:'IN_PROGRESS',attempt:1,providerRefusal:{reason:'x',since:'y',timeouts}}]))).kind,kind,String(timeouts));
  const quarantined=await restingLedger(undefined,ledger([{id:'TASK-01',state:'QUARANTINED',attempt:3,hold:'PURGES_EXHAUSTED'}]));
  assert.equal(quarantined.kind,'quarantined');
  assert.match(quarantined.detail,/PURGES_EXHAUSTED/u);
  // Something that can still run behind a quarantine is not at rest.
  assert.equal(await restingLedger(undefined,{...ledger([{id:'TASK-01',state:'QUARANTINED'},{id:'TASK-02',state:'PENDING'}]),dependencies:{'TASK-01':[],'TASK-02':[]}}),null);
});

test('workerRan reads the history of a ledger, not the worker record that a correction, a purge or a wait clears (decision 63)',()=>{
  const ledger=task=>({tasks:[{id:'TASK-01',...task}]});
  assert.equal(workerRan(ledger({state:'PENDING',attempt:0})),false);
  assert.equal(workerRan(ledger({state:'IN_PROGRESS',attempt:1})),false,'dispatched, no worker yet');
  for (const task of [{state:'IN_PROGRESS',attempt:1,worker:{status:'RUNNING'}},{state:'PURGED',attempt:1},{state:'IN_PROGRESS',attempt:2},
    {state:'IN_PROGRESS',attempt:1,decisions:[{action:'CORRECT'}]},{state:'IN_PROGRESS',attempt:1,patchTree:'abc'},{state:'IN_PROGRESS',attempt:1,priorRecord:{revision:2}},
    {state:'IN_PROGRESS',attempt:1,obsolete:['x']}])
    assert.equal(workerRan(ledger(task)),true,JSON.stringify(task));
});

test('the refusal of an unmergeable branch says "before the worker" only where no worker has run, and "before the next worker" where one has (decision 63)',()=>{
  const owner={baseline:'0'.repeat(40)};
  const fresh=unmergeableRefusal('/nowhere',owner,['lubyanka.json'],false);
  const ran=unmergeableRefusal('/nowhere',owner,['lubyanka.json'],true);
  assert.match(fresh,/^이 지시는 이 브랜치로 병합 검증을 통과할 수 없어 워커를 돌리기 전에 멈춥니다 · 원인: 0\.14\.7이 시작한 과업이고/u);
  assert.match(ran,/^이 지시는 이 브랜치로 병합 검증을 통과할 수 없어 다음 워커를 돌리기 전에 멈춥니다 · 원인: 0\.14\.7이 시작한 과업이고/u);
  assert.doesNotMatch(ran,/없어 워커를 돌리기 전에 멈춥니다/u);
  assert.equal(ran.replace('다음 워커를','워커를'),fresh);
});
