import {checkCancellation,command,executionContext} from '../shared/lab.mjs';
import { execFile, fork, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
  return {difficulty,max_turns:limits.max_turns,wall_clock_timeout:limits.wall_clock_timeout};
}

// The parent controls admission to every model turn, including provider reassignment.
export function supervised(module,input,limits,deadline) {
  return new Promise((resolve,reject)=>{
    if (process.platform==='win32') return reject(Error('작업자 프로세스 그룹 종료를 지원하는 호스트가 필요합니다.'));
    const remaining=deadline-performance.now();
    if (remaining<=0) return reject(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'}));
    const scratch=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-worker-session-')));
    const container=input.container;
    const context=executionContext.getStore();
    const child=fork(module,['--worker-session',container],{detached:true,stdio:['ignore','ignore','ignore','ipc'],
      env:{...process.env,...(context?{LUBYANKA_ACTIVE_CANCEL_FILE:context.marker,LUBYANKA_CONTAINER_OWNER:context.owner}:{}),TMPDIR:scratch,LUBYANKA_RESERVED_CONTAINER:container},execArgv:[]});
    let done=false,turns=0,checkpoint,creating;
    const timer=setTimeout(()=>finish(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'})),remaining);
    const cancelTimer=setInterval(()=>{
      try { checkCancellation(); } catch (error) { finish(error); }
    },100);
    async function finish(error,value) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      clearInterval(cancelTimer);
      if (child.pid) {
        try { process.kill(-child.pid,'SIGKILL'); }
        catch (signalError) { if (signalError.code!=='ESRCH') error=signalError; }
      }
      // Docker may commit a creation after its requesting worker has died.
      // The supervisor owns that request and waits for its acknowledgement before cleanup.
      if (creating) await creating;
      const cleanup=spawnSync('docker',['rm','-f',container],{encoding:'utf8',timeout:5000});
      if (cleanup.error || cleanup.status!==0 && !/No such container/i.test(cleanup.stderr ?? '')) error=Error('워커 컨테이너 정리 실패');
      try { rmSync(scratch,{recursive:true,force:true}); } catch (cleanupError) { error=cleanupError; }
      const complete=()=>{ if (error) reject(error); else resolve({...value,turns}); };
      if (child.pid && child.exitCode===null && child.signalCode===null) child.once('close',complete);
      else complete();
    }
    child.on('message',event=>{
      if (done) return;
      if (performance.now()>=deadline) return finish(Object.assign(Error('WALL_CLOCK_TIMEOUT'),{code:'ETIMEDOUT'}));
      try { checkCancellation(); } catch (error) { return finish(error); }
      if (event.kind==='create-container') {
        if (creating || !Array.isArray(event.args) || event.args[event.args.indexOf('--name')+1]!==container)
          return finish(Error('컨테이너 생성 예약 불일치'));
        creating=new Promise(resolveCreate=>{
          execFile('docker',['create',...event.args],{cwd:input.root,timeout:120000},(error)=>{
            resolveCreate();
            creating=undefined;
            if (done) return;
            if (error) return finish(error);
            child.send({kind:'container-created'});
          });
        });
      } else if (event.kind==='turn') {
        if (turns>=limits.max_turns) {
          if (!checkpoint?.changes.length) return finish(Error('MAX_TURNS · 확정된 후보 없음'));
          return finish(null,{provider:checkpoint.provider,cutoff:'MAX_TURNS',
            response:{status:'PROPOSED',changes:checkpoint.changes,dissent:''}});
        }
        turns++;
        child.send({kind:'go'});
      } else if (event.kind==='checkpoint') checkpoint=event;
      else if (event.kind==='result') finish(null,event.value);
      else if (event.kind==='error') finish(Object.assign(Error(event.reason),{code:event.code}));
    });
    child.once('error',finish);
    child.once('exit',()=>{if (!done) finish(Error('워커가 판정 없이 종료됐습니다.'));});
    child.send({input:{...input,container}});
  });
}

export function requestTurn() {
  return new Promise((resolve,reject)=>{
    process.once('message',message=>message.kind==='go' ? resolve() : reject(Error('워커 실행 예약 불일치')));
    process.send({kind:'turn'});
  });
}

export async function runWorkerContainer(root,args,options={}) {
  if (!process.send || process.argv[2]!=='--worker-session')
    return command('docker',['run',...args],root,options);
  await new Promise((resolve,reject)=>{
    process.once('message',message=>message.kind==='container-created' ? resolve() : reject(Error('컨테이너 생성 확인 실패')));
    process.send({kind:'create-container',args});
  });
  const name=process.env.LUBYANKA_RESERVED_CONTAINER;
  return command('docker',['start','--attach',...(options.input!==undefined?['--interactive']:[]),name],root,options);
}
