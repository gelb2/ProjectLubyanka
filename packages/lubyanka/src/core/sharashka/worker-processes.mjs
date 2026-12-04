import {existsSync,linkSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {isMainThread,Worker,workerData} from 'node:worker_threads';

// A reader sees the complete receipt or no receipt, even if its writer exits mid-write.
export function recordOnce(path,body) {
  const temporary=path+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temporary,body,{flag:'wx',mode:0o600});
    linkSync(temporary,path);
  }finally {rmSync(temporary,{force:true});}
}

export function workerSlots(directory,run,{create=false}={}) {
  if (run.processes?.version!==1 || ![1,2].includes(run.processes.slots) ||
      !/^[a-f0-9-]{36}$/u.test(run.session)) throw Error('워커 하위 프로세스의 종료 증거가 필요합니다.');
  const parent=join(directory,'worker-sessions');
  const session=join(parent,run.session);
  if(create){mkdirSync(parent,{recursive:true,mode:0o700});mkdirSync(session,{mode:0o700});}
  return Array.from({length:run.processes.slots},(_,i)=>{
    const slot=join(session,String(i));
    if(create)mkdirSync(slot,{mode:0o700});
    return slot;
  });
}

// Darwin can report EPERM for an exiting group until its parent reaps the leader.
// Only ESRCH proves absence. A persistent denial keeps the drain gate closed.
function mayExist(id) {
  try {process.kill(id,0);return true;}
  catch(error){
    if(error.code==='ESRCH')return false;
    if(error.code==='EPERM')return true;
    throw error;
  }
}
export function groupMayExist(pid) {
  if(!Number.isSafeInteger(pid) || pid<=1)throw Error('작업 프로세스 그룹 지문 오류');
  return mayExist(-pid);
}

export function stopOwnedGroup(child) {
  if(!Number.isSafeInteger(child.pid) || child.pid<=1 || child.exitCode!==null || child.signalCode!==null)return;
  try {process.kill(-child.pid,'SIGKILL');}
  catch(error){
    if(error.code==='EPERM')return 'await-reap';
    if(error.code!=='ESRCH')throw error;
  }
}

export function stopSlot(slot) {
  try {writeFileSync(join(slot,'stop'),'stop\n',{flag:'wx',mode:0o600});}
  catch(error){if(error.code!=='EEXIST')throw error;}
}

export async function drainSlot(slot) {
  // Close admission first. A verifier registering later must see this fence before launching.
  stopSlot(slot);
  const receipt=join(slot,'drained.json');
  if(existsSync(receipt))return JSON.parse(readFileSync(receipt,'utf8'));
  const limit=performance.now()+5000;
  for (;;) {
    const workerFile=join(slot,'worker-group');
    const pid=existsSync(workerFile)?Number(readFileSync(workerFile,'utf8')):undefined;
    if (pid===undefined || !groupMayExist(pid)) {
      const verifiers=readdirSync(slot).filter(name=>name.startsWith('verify-')).sort();
      if (verifiers.every(name=>existsSync(join(slot,name,'closed')))) {
        const records=verifiers.map(name=>JSON.parse(readFileSync(join(slot,name,'closed'),'utf8')));
        if(records.every(record=>Number.isSafeInteger(record.controller) && record.controller>1 && !mayExist(record.controller))) {
          rmSync(join(slot,'scratch'),{recursive:true,force:true});
          const result={workerGroup:pid ?? null,verifiers:records};
          try {recordOnce(receipt,JSON.stringify(result));}
          catch(error){if(error.code!=='EEXIST')throw error;return JSON.parse(readFileSync(receipt,'utf8'));}
          return result;
        }
      }
    }
    if(performance.now()>=limit)throw Error('워커 또는 검측 프로세스의 종료를 확인할 수 없습니다.');
    await delay(25);
  }
}

export function watchSupervisor(slot,owner) {
  if(!isMainThread || process.argv[2]!=='--worker-session' || !process.send || !Number.isSafeInteger(owner) || owner<=1 ||
      Number(readFileSync(join(slot,'worker-group'),'utf8'))!==process.pid) throw Error('워커 그룹의 소유 등록이 필요합니다.');
  const monitor=new Worker(new URL(import.meta.url),{workerData:{kind:'lubyanka-worker-owner-watch',group:process.pid,slot,owner}});
  monitor.unref();
}

// The detached worker is its own process-group leader. This observer remains
// responsive while the main thread waits synchronously on a model or verifier.
if (!isMainThread && process.argv[1]===fileURLToPath(import.meta.url) &&
    workerData?.kind==='lubyanka-worker-owner-watch' && workerData.group===process.pid &&
    Number.isSafeInteger(workerData.owner) && workerData.owner>1 &&
    Number(readFileSync(join(workerData.slot,'worker-group'),'utf8'))===process.pid) {
  const stop=()=>{
    if (process.ppid!==workerData.owner || existsSync(join(workerData.slot,'stop'))) process.kill(-process.pid,'SIGKILL');
  };
  stop();
  setInterval(stop,50);
}
