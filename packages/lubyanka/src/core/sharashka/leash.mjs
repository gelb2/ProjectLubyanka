import {checkCancellation,executionContext} from '../shared/lab.mjs';
import {drainSlot,recordOnce,stopOwnedGroup,stopSlot} from './worker-processes.mjs';
import { fork } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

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
      limits.wall_clock_timeout>2147483647) throw Error('워커의 양의 정수 턴·시간 한도가 필요합니다.');
  // A host with large files may allow one model call more than the default three minutes.
  if (limits.model_timeout!==undefined && (!Number.isSafeInteger(limits.model_timeout) || limits.model_timeout<1000 ||
      limits.model_timeout>limits.wall_clock_timeout)) throw Error('모델 호출 시간 한도는 1초 이상이고 워커 시간 한도 이하여야 합니다.');
  return {difficulty,max_turns:limits.max_turns,wall_clock_timeout:limits.wall_clock_timeout,
    ...(limits.model_timeout!==undefined ? {model_timeout:limits.model_timeout} : {})};
}

// The parent controls admission to every model turn, including provider reassignment.
export function supervised(module,input,limits,deadline,slot) {
  return new Promise((resolve,reject)=>{
    if (process.platform==='win32') return reject(Error('작업자 프로세스 그룹 종료를 지원하는 호스트가 필요합니다.'));
    let until=deadline;
    const remaining=until-performance.now();
    if (remaining<=0) return reject(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'}));
    const scratch=join(slot,'scratch');
    mkdirSync(scratch,{mode:0o700});
    const context=executionContext.getStore();
    const child=fork(module,['--worker-session'],{detached:true,stdio:['ignore','ignore','ignore','ipc'],
      env:{...process.env,...(context?{LUBYANKA_ACTIVE_CANCEL_FILE:context.marker}:{}),TMPDIR:scratch,LUBYANKA_WORKER_SLOT:slot},execArgv:[]});
    let done=false,turns=0,checkpoint;
    let timer=setTimeout(()=>finish(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'})),remaining);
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
      if (performance.now()>=until) return finish(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'}));
      try { checkCancellation(); } catch (error) { return finish(error); }
      if (event.kind==='turn') {
        if (turns>=limits.max_turns) {
          if (!checkpoint?.changes.length) return finish(Error('MAX_TURNS · 확정된 후보 없음'));
          return finish(null,{provider:checkpoint.provider,cutoff:'MAX_TURNS',
            response:{status:'PROPOSED',changes:checkpoint.changes,dissent:''}});
        }
        turns++;
        child.send({kind:'go'});
      } else if (event.kind==='second') {
        // The second opinion starts afresh: its own turns and its own wall-clock time.
        turns=0;checkpoint=undefined;
        until=performance.now()+limits.wall_clock_timeout;
        clearTimeout(timer);
        timer=setTimeout(()=>finish(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'})),limits.wall_clock_timeout);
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

export function requestTurn() {
  return new Promise((resolve,reject)=>{
    process.once('message',message=>message.kind==='go' ? resolve() : reject(Error('워커 실행 예약 불일치')));
    process.send({kind:'turn'});
  });
}
