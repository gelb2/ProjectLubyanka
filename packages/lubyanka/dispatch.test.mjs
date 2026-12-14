import assert from 'node:assert/strict';
import test from 'node:test';
import {closedOutput,finishedTask,orderDependencies,partialSummary,selectTask} from './dispatch.mjs';
import {overlappingOwedPath} from './src/core/gosplan/owed.mjs';
import {descriptorPlatform,measurementChannelFor,restingLedger,resumeRun,runningTask,sectionFollows,unmergeableRefusal,workerRan} from './src/core/gosplan/gosplan.mjs';
import {leaseProcess,ownLease,processStart} from './src/core/control/halt.mjs';
import {spawn,spawnSync} from 'node:child_process';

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

// Decision 65: a run that is alive is no rest, and the step that restarts a waiting ledger ends the wait.
test('a ledger whose worker, abort review or audit is alive does not rest, whatever it still carries of an earlier hold; a dead reservation does not count',async()=>{
  const ledger=task=>({version:1,portProtocol:5,tasks:[{id:'TASK-01',state:'IN_PROGRESS',attempt:1,...task}]});
  const held={waiting:{reason:'첫 배정을 마칠 수 없습니다 · 원인: 응답하지 않았습니다',since:'x'}};
  assert.equal((await restingLedger(undefined,ledger(held))).kind,'waiting','the hold alone rests');
  const alive={pid:process.pid};
  for (const task of [{...held,worker:{status:'RUNNING',...alive}},{...held,worker:{status:'CHECKING_ABORT',...alive}},
    {state:'VOENPRED_PASS',providerRefusal:{reason:'x',since:'y',stage:'audit'},worker:{status:'PROPOSED'},politruk:{status:'RUNNING',...alive}}]) {
    assert.equal(await restingLedger(undefined,ledger(task)),null,JSON.stringify(task));
    assert.equal(runningTask(ledger(task).tasks[0]),true);
  }
  // A process that has ended leaves a reservation nobody is running: the hold it carries is what the ledger stands on.
  const gone=spawnSync(process.execPath,['-e','0']).pid;
  assert.equal(runningTask({worker:{status:'RUNNING',pid:gone}}),false);
  assert.equal((await restingLedger(undefined,ledger({...held,worker:{status:'RUNNING',pid:gone}}))).kind,'waiting');
  assert.equal(runningTask({worker:{status:'RUNNING'}}),false,'a reservation without a process is not alive');
  assert.equal(runningTask({worker:{status:'FAILED',pid:process.pid}}),false);
});

// Decision 74 and L-6: where the start time of a process cannot be read (a caller that may not run ps), the run is not told apart from a
// process that holds the number now: it does not count as running, and the caller is told why. The reader is the one thing replaced.
test('a start time that cannot be read is no running ledger and says why, whatever ps allows on this machine',()=>{
  const unreadable=()=>'';
  const told=[];
  const task={id:'TASK-01',worker:{status:'RUNNING',pid:process.pid,started:'Mon Jan  1 00:00:00 2001'}};
  assert.equal(leaseProcess(process.pid,'Mon Jan  1 00:00:00 2001',unreadable),'unknown');
  assert.equal(runningTask(task,text=>told.push(text),unreadable),false);
  assert.equal(told.length,1);
  assert.match(told[0],new RegExp('^과업 TASK-01의 실행 예약\\(pid '+process.pid+'\\)이 지금도 도는지 확인할 수 없어'));
  // A reservation without a recorded start time is judged by the number, and nothing is told.
  const quiet=[];
  assert.equal(runningTask({id:'TASK-01',worker:{status:'RUNNING',pid:process.pid}},text=>quiet.push(text),unreadable),true);
  assert.deepEqual(quiet,[]);
  // The time that is read and the one recorded are compared when it can be read.
  assert.equal(leaseProcess(process.pid,'Mon Jan  1 00:00:00 2001',()=>'Mon Jan  1 00:00:00 2001'),'alive');
  assert.equal(leaseProcess(process.pid,'Mon Jan  1 00:00:00 2001',()=>'Tue Jan  2 00:00:00 2001'),'gone');
});

// Decision 74: a reservation names its process by number and by the time it started.
test('a process number that another process holds is not the run: the start time is compared with the recorded one, and what cannot be compared does not count and warns',async t=>{
  const holder=spawn('/bin/sleep',['600'],{stdio:'ignore'});
  t.after(()=>holder.kill('SIGKILL'));
  await new Promise(resolve=>holder.once('spawn',resolve));
  const real=processStart(holder.pid);
  if (real) {
    assert.match(real,/\d{4}/u,'ps tells when a process started');
    assert.equal(runningTask({worker:{status:'RUNNING',pid:holder.pid,started:real}}),true,'the same process');
    assert.equal(runningTask({worker:{status:'RUNNING',pid:holder.pid,started:'Mon Jan  1 00:00:00 2001'}}),false,'another process under the number');
    assert.equal(leaseProcess(holder.pid,'Mon Jan  1 00:00:00 2001'),'gone');
  } else {
    // A caller that may not run ps (a sandboxed check) cannot compare: the recorded time is not confirmed, so it is no run, and it is told.
    const told=[];
    assert.equal(runningTask({id:'TASK-01',worker:{status:'RUNNING',pid:holder.pid,started:'Mon Jan  1 00:00:00 2001'}},text=>told.push(text)),false);
    assert.equal(told.length,1);
    assert.equal(leaseProcess(holder.pid,'Mon Jan  1 00:00:00 2001'),'unknown');
  }
  assert.equal(runningTask({worker:{status:'RUNNING',pid:holder.pid}}),true,'a reservation written before the start time was recorded is judged by the number');
  assert.equal(runningTask({worker:{status:'RUNNING',...ownLease()}}),true,'a reservation this process writes names this process');
  assert.deepEqual(Object.keys(ownLease()).slice(0,1),['pid']);
  // A process of another user cannot be signalled: it is not looked at, it does not count as running, and the caller is told.
  let visible=true;
  try { process.kill(1,0); } catch { visible=false; }
  const told=[];
  assert.equal(runningTask({id:'TASK-01',worker:{status:'RUNNING',pid:1}},text=>told.push(text)),visible);
  assert.equal(told.length,visible ? 0 : 1);
  if (!visible) assert.match(told[0],/^과업 TASK-01의 실행 예약\(pid 1\)이 지금도 도는지 확인할 수 없어/u);
});

test('a piece of an order is followed by itself or by itself with lines added from the next line on',()=>{
  assert.equal(sectionFollows('1. Return one.\n','1. Return one.\n'),true);
  assert.equal(sectionFollows('1. Return one.\n','1. Return one.'),true,'white space at the end does not count');
  assert.equal(sectionFollows('1. Return one.\n','1. Return one.\nKeep it short.\n'),true);
  assert.equal(sectionFollows('1. Return one.\n','1. Return one.  \nKeep it short.\n'),true);
  assert.equal(sectionFollows('1. Return one.\n','1. Return one, then two.\n'),false,'a word added to the line is another order');
  assert.equal(sectionFollows('1. Return one.\n','1. Return zero.\n'),false);
  assert.equal(sectionFollows('','x\n'),false);
});

test('restarting a waiting ledger ends the wait and keeps what the wait counted',()=>{
  const task={id:'TASK-01',waiting:{reason:'r',since:'2026-01-01T00:00:00.000Z',timeouts:2,stage:'audit'}};
  resumeRun(task);
  assert.equal(task.waiting,undefined);
  assert.deepEqual(task.waitedBefore,{reason:'r',since:'2026-01-01T00:00:00.000Z',timeouts:2,stage:'audit'});
  const none={id:'TASK-02',providerRefusal:{reason:'x',since:'y'}};
  resumeRun(none);
  assert.ok(none.providerRefusal,'a refusal is not a wait');assert.equal(none.waitedBefore,undefined);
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

// Decision 128: a task the user closed from the command line is finished for admission and is never taken for a run.
test('a closed task is finished: nothing is selected from the ledger, it is not a resting ledger, and a reservation it still shows is no run',async()=>{
  const closed={state:'USER_CLOSED',attempt:1,worker:{status:'RUNNING',...ownLease()},closed:{from:'IN_PROGRESS',reason:'by hand'}};
  assert.equal(finishedTask(closed),true);assert.equal(finishedTask({state:'DONE'}),true);
  for (const state of ['PENDING','IN_PROGRESS','QUARANTINED','PURGED']) assert.equal(finishedTask({state}),false,state);
  assert.equal(runningTask(closed),false,'the reservation of this very process, on a closed task, is not a run');
  assert.equal(runningTask({...closed,state:'IN_PROGRESS'}),true,'the same reservation on an open task is');
  const plain={tasks:[{id:'TASK-01',state:'DONE'},{id:'TASK-02',...closed}]};
  assert.equal(selectTask(plain),undefined);
  assert.equal(await restingLedger(undefined,plain),null);
  const ordered={...plain,dependencies:{'TASK-01':[],'TASK-02':['TASK-01']},active:undefined};
  assert.equal(selectTask(ordered),undefined);
  assert.deepEqual(partialSummary(ordered,{events:[]}).tasks.map(row=>row.state),['DONE','USER_CLOSED']);
  assert.deepEqual(closedOutput({}),{});
  assert.equal(closedOutput({closed:{via:'cli',reason:'r',evidence:[],at:'t',version:'0.0.0',tasks:[]}}).closed.note,'명령줄로 정리됨(사용자 확인이 기록되지 않음)');
});
