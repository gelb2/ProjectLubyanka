import {checkCancellation,executionContext} from '../shared/lab.mjs';
import {drainSlot,recordOnce,stopOwnedGroup,stopSlot} from './worker-processes.mjs';
import { fork } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { providerWaiting } from '../shared/provider.mjs';
import { refusal } from '../shared/refusal.mjs';

const defaults = {
  simple:{max_turns:4,wall_clock_timeout:180000},
  standard:{max_turns:8,wall_clock_timeout:300000},
  complex:{max_turns:16,wall_clock_timeout:600000}
};
export function workerLimits(config,scope) {
  const difficulty=scope.difficulty ?? 'standard';
  const limits=config.workerLimits?.[difficulty] ?? defaults[difficulty];
  if (!limits || !Number.isSafeInteger(limits.max_turns) || limits.max_turns<1 ||
      !Number.isSafeInteger(limits.wall_clock_timeout) || limits.wall_clock_timeout<1 ||
      limits.wall_clock_timeout>2147483647) throw refusal('LEASH-LIMITS', 'POLICY', '워커의 양의 정수 턴·시간 한도가 필요합니다.', {cause: 'workerLimits의 max_turns나 wall_clock_timeout이 양의 정수(시간은 2147483647 이하)가 아닙니다.', next: '통합 브랜치의 lubyanka.json workerLimits에서 max_turns와 wall_clock_timeout을 양의 정수로 고쳐 반영한 뒤 lubyanka preflight <루트>로 확인하세요.'});
  // A host with large files may allow one model call more than the default three minutes.
  if (limits.model_timeout!==undefined && (!Number.isSafeInteger(limits.model_timeout) || limits.model_timeout<1000 ||
      limits.model_timeout>limits.wall_clock_timeout)) throw refusal('LEASH-MODEL-TIMEOUT', 'POLICY', '모델 호출 시간 한도는 1초 이상이고 워커 시간 한도 이하여야 합니다.', {cause: 'workerLimits의 model_timeout이 1000 미만이거나 wall_clock_timeout보다 큽니다.', next: '통합 브랜치의 lubyanka.json workerLimits에서 model_timeout을 1000 이상 wall_clock_timeout 이하의 정수(ms)로 고쳐 반영한 뒤 lubyanka preflight <루트>로 확인하세요.'});
  // The audit and the abort review are one call each, with their own time (default 180 seconds; decision 61).
  if (limits.audit_timeout!==undefined && (!Number.isSafeInteger(limits.audit_timeout) || limits.audit_timeout<1000 ||
      limits.audit_timeout>2147483647)) throw refusal('LEASH-AUDIT-TIMEOUT', 'POLICY', '감찰 호출 시간 한도 audit_timeout은 1000 이상 2147483647 이하의 정수(ms)여야 합니다.', {cause: 'workerLimits의 audit_timeout이 1000 이상 2147483647 이하의 정수(ms)가 아닙니다.', next: `통합 브랜치의 lubyanka.json에서 workerLimits.${difficulty}.audit_timeout을 고치거나 지우세요.`});
  return {difficulty,max_turns:limits.max_turns,wall_clock_timeout:limits.wall_clock_timeout,
    ...(limits.model_timeout!==undefined ? {model_timeout:limits.model_timeout} : {}),
    ...(limits.audit_timeout!==undefined ? {audit_timeout:limits.audit_timeout} : {})};
}

// What a worker run ends in when its own time budget is gone across turns that completed (decision 53). The run is one
// rejection of the worker: nothing in it is a fault of the host.
export const workerBudget = 'WORKER_BUDGET';
export const budgetError = () => Object.assign(Error('WALL_CLOCK_TIMEOUT · 워커가 한도 시간 안에 후보를 제출하지 못했습니다(모델 호출은 모두 돌아왔습니다)'),{code:workerBudget});
// A model call that did not come back before the budget ended is the provider's timeout: the run waits, spending no attempt.
const hungError = () => providerWaiting(undefined,[['제공자',Object.assign(Error('모델 호출이 워커 시간 한도 안에 돌아오지 않았습니다'),{code:'ETIMEDOUT'})]]);

// The parent controls admission to every model turn, including provider reassignment.
export function supervised(module,input,limits,deadline,slot) {
  return new Promise((resolve,reject)=>{
    if (process.platform==='win32') return reject(Error('작업자 프로세스 그룹 종료를 지원하는 호스트가 필요합니다.'));
    let until=deadline;
    const remaining=until-performance.now();
    if (remaining<=0) return reject(budgetError());
    const scratch=join(slot,'scratch');
    mkdirSync(scratch,{mode:0o700});
    const context=executionContext.getStore();
    const child=fork(module,['--worker-session'],{detached:true,stdio:['ignore','ignore','ignore','ipc'],
      env:{...process.env,...(context?{LUBYANKA_ACTIVE_CANCEL_FILE:context.marker}:{}),TMPDIR:scratch,LUBYANKA_WORKER_SLOT:slot},execArgv:[]});
    let done=false,turns=0,checkpoint;
    // The child is blocked in a model call from the moment a turn is granted until its next message. A child that never
    // asked for a turn makes its model calls without the parent's admission: those count the same.
    let granted=false,turned=false;
    const expired=()=>granted || !turned ? hungError() : budgetError();
    let timer=setTimeout(()=>finish(expired()),remaining);
    const cancelTimer=setInterval(()=>{
      try { checkCancellation(); } catch (error) { finish(error); }
    },100);
    function finish(error,value) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      clearInterval(cancelTimer);
      stopSlot(slot);
      let waitForReap;
      try {waitForReap=stopOwnedGroup(child);}
      catch(signalError){error=signalError;}
      const complete=async()=>{
        try {
          await drainSlot(slot);
          if(error)reject(error);else resolve({...value,turns});
        } catch(cleanupError){
          if(child.connected)child.disconnect();
          child.unref();
          reject(cleanupError);
        }
      };
      if (!waitForReap && child.pid && child.exitCode===null && child.signalCode===null) child.once('close',complete);
      else complete();
    }
    child.on('message',event=>{
      if (done) return;
      // A refund, a fresh budget and an error carry the cause of what happened: they are not cut off by the clock.
      if (performance.now()>=until && !['refund','second','error'].includes(event.kind)) return finish(budgetError());
      try { checkCancellation(); } catch (error) { return finish(error); }
      granted=false;
      if (event.kind==='turn') {
        turned=true;
        if (turns>=limits.max_turns) {
          if (!checkpoint?.changes.length) return finish(Error('MAX_TURNS · 확정된 후보 없음'));
          return finish(null,{provider:checkpoint.provider,cutoff:'MAX_TURNS',
            response:{status:'PROPOSED',changes:checkpoint.changes,dissent:''}});
        }
        turns++;
        // A turn with no model behind it (a fixture of the host's own) cannot be a model call that did not come back.
        granted=event.model!==false;
        child.send({kind:'go',remaining:Math.max(1,Math.floor(until-performance.now()))});
      } else if (event.kind==='second') {
        // The second opinion starts afresh: its own turns and its own wall-clock time.
        turns=0;checkpoint=undefined;
        until=performance.now()+limits.wall_clock_timeout;
        clearTimeout(timer);
        timer=setTimeout(()=>finish(expired()),limits.wall_clock_timeout);
      } else if (event.kind==='refund') {
        // The provider did not answer (quota, overload, timeout, a model it refused): that call is not a turn.
        turns=Math.max(0,turns-1);
      } else if (event.kind==='checkpoint') checkpoint=event;
      else if (event.kind==='result') finish(null,event.value);
      else if (event.kind==='error') finish(Object.assign(Error(event.reason),{code:event.code}));
    });
    child.once('error',finish);
    child.once('exit',()=>{if (!done) finish(Error('워커가 판정 없이 종료됐습니다.'));});
    if(!Number.isSafeInteger(child.pid) || child.pid<=1)return;
    try {
      recordOnce(join(slot,'worker-group'),String(child.pid));
      child.send({input,owner:process.pid});
    } catch(error){finish(error);}
  });
}

// Resolves with the time (ms) left to the run: a model call is not given more than that, so a call that does not
// return ends as the provider's timeout before the clock of the run does.
export function requestTurn(model=true) {
  return new Promise((resolve,reject)=>{
    process.once('message',message=>message.kind==='go' ? resolve(message.remaining) : reject(Error('워커 실행 예약 불일치')));
    process.send({kind:'turn',model});
  });
}
