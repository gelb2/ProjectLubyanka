import {Worker,parentPort,workerData} from 'node:worker_threads';
import {readFile,link,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {recordDir,taskLock} from '../shared/ledger-paths.mjs';
import {randomUUID} from 'node:crypto';
import {command,gitText} from '../shared/lab.mjs';
import {hash,stateDir} from '../shared/project.mjs';

const originalBudget = Object.freeze({version:1, corrections:3, purges:3});
export const limits = Object.freeze({version:2, corrections:3, purges:3, recoveries:1, remeasurements:1});
export function retryBudget(version = 1) {
  if (version === 1) return originalBudget;
  if (version === limits.version) return limits;
  throw Error('지원하지 않는 재시도 예산 판본입니다.');
}

// Only a discarded, contained production attempt can be replayed safely.
export function recoverableWorker(task,code) {
  const run=task.worker;
  return task?.state==='IN_PROGRESS' && !!run?.limits && Array.isArray(run.candidates) && !run.candidates.length &&
    (run.status==='RUNNING' && code==='ESRCH' || run.status==='FAILED' && code==='ETIMEDOUT');
}
const invalid = () => Error('ILLEGAL_HALT · 현재 과업과 일치하는 독립 정지 증명이 필요합니다.');

// The task UUID survives ledger revisions. A later order gets a new UUID.
function cancellationPath(root,task) {
  return join(stateDir(root),'cancel-'+hash(task)+'.json');
}

export async function cancelled(root,task) {
  if (!task) return null;
  let raw;
  try { raw=await readFile(cancellationPath(root,task),'utf8'); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
  const receipt=JSON.parse(raw);
  if (receipt.status!=='cancelled' || receipt.task!==task || !/^[0-9a-f]{64}$/u.test(receipt.session))
    throw Error('사용자 취소 영수증이 손상됐습니다.');
  return receipt;
}

// Git compare-and-swap prevents competing recoverers from deleting a replacement lease.
export async function controlLease(root,purpose,action) {
  const ref='refs/lubyanka/leases/'+hash(stateDir(root))+'/'+purpose;
  const value=command('git',['hash-object','-w','--stdin'],root,{input:JSON.stringify({pid:process.pid,nonce:randomUUID()})});
  if (value.status!==0) throw Error('실행 예약 생성 실패');
  const oid=value.stdout.toString().trim();
  let conflicts=0;
  for (;;) {
    const prior=gitText(root,['for-each-ref','--format=%(objectname)',ref]);
    if (prior) {
      const {pid}=JSON.parse(gitText(root,['cat-file','blob',prior]));
      if (!Number.isSafeInteger(pid) || pid<1) throw Error('실행 예약 소유 기록 오류');
      try {
        process.kill(pid,0);
        await new Promise(resolve=>setTimeout(resolve,50));
        continue;
      } catch (error) { if (error.code!=='ESRCH') throw error; }
    }
    const result=command('git',['update-ref',ref,oid,prior],root);
    if (result.status===0) break;
    if (++conflicts>=24)
      throw Error('실행 예약 갱신 실패 · '+result.stderr.toString().trim());
    await new Promise(resolve=>setTimeout(resolve,Math.min(100,conflicts*10)));
  }
  try { return await action(); }
  finally { gitText(root,['update-ref','-d',ref,oid]); }
}

export async function admission(root,task,action) {
  return controlLease(root,'admission',async ()=>{
    const receipt=task && await cancelled(root,task);
    if (receipt) throw Object.assign(Error('사용자가 취소한 과업입니다.'),{code:'CANCELLED',receipt});
    return action();
  });
}

// Start the check under the short admission lock, then release it while the
// renderer or auditor is running. Publishing its verdict requires a new admission.
export async function admittedCheck(root,task,operation,args) {
  const {result}=await admission(root,task,()=>{
    const thread=new Worker(new URL(import.meta.url),{workerData:{kind:'candidate-check',operation,args}});
    const result=new Promise((resolve,reject)=>{
      thread.once('message',answer=>{
        if ('error' in answer) reject(Object.assign(Error(answer.error),{code:answer.code,assignment:answer.assignment}));
        else resolve(answer.value);
      });
      thread.once('error',reject);
      thread.once('exit',()=>reject(Error('검사 프로세스가 결과 없이 종료했습니다.')));
    });
    result.catch(()=>{});
    return {result};
  });
  return result;
}

if (parentPort && workerData?.kind==='candidate-check') setImmediate(async ()=>{
  try {
    const {operation,args}=workerData;
    let value;
    if (operation==='measure') value=(await import('../voenpred/voenpred.mjs')).inspect(...args);
    else if (operation==='audit') value=(await import('../politruk/politruk.mjs')).reviewCandidate(...args);
    else throw Error('알 수 없는 검사 단계입니다.');
    parentPort.postMessage({value});
  } catch (error) { parentPort.postMessage({error:error.message,code:error.code,assignment:error.assignment}); }
});

export async function recordCancellation(root,receipt) {
  const path=cancellationPath(root,receipt.task);
  const temp=path+'.'+randomUUID();
  await writeFile(temp,JSON.stringify(receipt),{flag:'wx',mode:0o400});
  try { await link(temp,path); }
  catch (error) { if (error.code!=='EEXIST') throw error; }
  finally { await rm(temp,{force:true}); }
  return cancelled(root,receipt.task);
}

export async function canRemeasure(root,task,code) {
  if (task.mergeCheck || !task.lockHashes?.['checks.json']) return false;
  if (code==='CAPTURE_EVIDENCE') {
    if (task.state!=='VOENPRED_PASS' || task.politruk?.status!=='FINISHED') return false;
  } else if (!['MISSING_MEASUREMENT','INVALID_MEASUREMENT','EVIDENCE_BINDING'].includes(code) ||
      task.state!=='IN_PROGRESS' || task.politruk) return false;
  const bytes=await readFile(join(taskLock(root,task),'checks.json'));
  if (hash(bytes)!==task.lockHashes['checks.json']) throw invalid();
  return !JSON.parse(bytes).verifyAdapter;
}

export function recordDecision(ledger,task,action,details,files) {
  const revision=ledger.revision+1;
  const event={campaign:ledger.campaign,inputRevision:ledger.inputRevision,id:task.id,head:task.head,
    attempt:task.attempt,lockHash:task.lockHash,session:task.worker?.session,revision,action,...details};
  const body=JSON.stringify(event);
  files['control-event.json']=body;
  const ref={revision,digest:hash(body),action};
  (task.decisions ??= []).push(ref);
  return ref;
}

async function verifyOrigin(root,ledger,event,previousRefs) {
  const before=JSON.parse(await readFile(join(recordDir(root,event.revision-1),'ledger.json')));
  const task=before.tasks.find(row=>row.id===event.id);
  if (before.campaign!==ledger.campaign || before.inputRevision!==ledger.inputRevision ||
      !task || task.attempt!==event.attempt || task.lockHash!==event.lockHash || task.head!==event.head ||
      task.worker?.session!==event.session || !isDeepStrictEqual(task.decisions ?? [],previousRefs)) throw invalid();
  if (event.reportHash) {
    const [source,file]=task.mergeCheck ? [task.mergeCheck,'merge_check.json'] :
      task.politruk?.digest ? [task.politruk,'politruk_verdict.json'] : [task.voenpred,'voenpred_report.json'];
    if (!source) throw invalid();
    const body=await readFile(join(recordDir(root,source.revision),file));
    if (hash(body)!==source.digest) throw invalid();
    const report=[JSON.parse(body)].flat().find(row=>hash(JSON.stringify(row))===event.reportHash);
    if (report?.verdict!=='REJECT' || report.target.tree!==event.tree || report.target.id!==task.id ||
        report.target.lockHash!==task.lockHash || report.target.token!==task.token || report.target.head!==task.head ||
        report.target.attempt!==task.attempt || !task.worker.candidates.some(candidate=>candidate.tree===event.tree)) throw invalid();
    if (event.action==='RECOVER') throw invalid();
    if (event.action==='REMEASURE' && !await canRemeasure(root,task,event.code)) throw invalid();
    if (['FAULT','REMEASURE'].includes(event.action) && (report.type!=='FAULT' || report.faultCode!==event.code)) throw invalid();
    if (['CORRECT','EXHAUSTED'].includes(event.action) && !(report.delta || report.localBuild)) throw invalid();
  } else if (['EXHAUSTED','CORRECT','REMEASURE'].includes(event.action)) throw invalid();
  else if (event.action==='FAULT' || event.action==='RECOVER') {
    const lease=task.politruk?.status==='RUNNING' ? task.politruk : task.worker;
    const orphaned=event.code==='ESRCH' && Number.isSafeInteger(event.pid) && event.pid===lease.pid;
    if (event.action==='RECOVER' && (!recoverableWorker(task,event.code) || event.reportHash)) throw invalid();
    if (!orphaned && (task.worker.status!=='FAILED' || task.worker.faultCode!==event.code)) throw invalid();
  }
  if (event.action==='PURGE' && !event.prior?.refutation_evidence) throw invalid();
}

async function eventsFor(root,ledger,task,files) {
  const events=[];
  let last=ledger.inputRevision;
  for (const ref of task.decisions ?? []) {
    if (!Number.isSafeInteger(ref.revision) || ref.revision<=last || ref.revision>ledger.revision+(files?1:0)) throw invalid();
    const body=files && ref.revision===ledger.revision+1 ? files['control-event.json'] :
      await readFile(join(recordDir(root,ref.revision),'control-event.json'));
    if (!body || hash(body)!==ref.digest) throw invalid();
    const event=JSON.parse(body);
    if (event.action!==ref.action || event.id!==task.id || event.campaign!==ledger.campaign || event.inputRevision!==ledger.inputRevision ||
        event.revision!==ref.revision || !event.session) throw invalid();
    await verifyOrigin(root,ledger,event,task.decisions.slice(0,events.length));
    events.push(event);
    last=ref.revision;
  }
  return events;
}

export async function makeHaltProof(root,ledger,task,reason,files) {
  const budget=await readFile(join(taskLock(root,task),'retry-budget.json'));
  const policy=retryBudget(ledger.retryVersion);
  if (hash(budget)!==task.lockHashes['retry-budget.json'] || hash(JSON.stringify(task.lockHashes))!==task.lockHash ||
      !isDeepStrictEqual(JSON.parse(budget),policy)) throw invalid();
  const events=await eventsFor(root,ledger,task,files);
  const event=events.at(-1);
  if (!event || event.attempt!==task.attempt || event.head!==task.head || event.lockHash!==task.lockHash) throw invalid();
  if (reason==='CORRECTIONS_EXHAUSTED' || reason==='PURGES_EXHAUSTED') {
    const local=reason==='CORRECTIONS_EXHAUSTED';
    if (local && policy.version!==1) throw invalid();
    const uses=events.filter(row=>row.action===(local?'CORRECT':'PURGE'));
    if (uses.length!==(local?policy.corrections:policy.purges) ||
        new Set(uses.map(row=>row.session)).size!==uses.length ||
        (local ? event.action!=='EXHAUSTED' || uses.some(row=>row.session===event.session) : event.action!=='PURGE')) throw invalid();
  } else if (reason==='VALID_ABORT') {
    if (event.action!=='ABORT') throw invalid();
    const ref=task.abortReviews?.at(-1);
    if (ref?.revision!==event.revision) throw invalid();
    const body=files?.['abort-review.json'] ?? await readFile(join(recordDir(root,ref.revision),'abort-review.json'));
    if (hash(body)!==ref.digest) throw invalid();
    const audit=JSON.parse(body);
    if (audit.task!==task.id || audit.head!==task.head || audit.attempt!==task.attempt ||
        audit.lockHash!==task.lockHash || !audit.results.some(r=>r.verdict==='VALID_ABORT' && r.coord===event.coord && r.evidence &&
          task.worker.abortClaims.some(c=>c.id===r.id && c.claim.blocking_coord===r.coord))) throw invalid();
  } else if (reason==='RUNTIME_FAULT') {
    if (policy.remeasurements && event.reportHash) {
      const before=JSON.parse(await readFile(join(recordDir(root,event.revision-1),'ledger.json')));
      if (await canRemeasure(root,before.tasks.find(t=>t.id===task.id),event.code) &&
          events.filter(row=>row.action==='REMEASURE').length!==policy.remeasurements) throw invalid();
    }
    if (policy.recoveries && !event.reportHash) {
      const before=JSON.parse(await readFile(join(recordDir(root,event.revision-1),'ledger.json')));
      if (recoverableWorker(before.tasks.find(t=>t.id===task.id),event.code)) {
        const recoveries=events.filter(row=>row.action==='RECOVER');
        if (recoveries.length!==policy.recoveries ||
            new Set([...recoveries,event].map(row=>row.session)).size!==recoveries.length+1) throw invalid();
      }
    }
    if (event.action!=='FAULT' || typeof event.code!=='string' || !event.code.length) throw invalid();
  } else throw invalid();
  return {type:'FAULT',reason,task:task.id,campaign:ledger.campaign,attempt:task.attempt,head:task.head,
    lockHash:task.lockHash,tree:event.tree ?? null,evidence:task.decisions.at(-1)};
}

export async function validateHalts(root,ledger) {
  for (const task of ledger.tasks.filter(row=>row.state==='QUARANTINED')) {
    const proof=task.halt_proof;
    if (!proof || !isDeepStrictEqual(proof,await makeHaltProof(root,ledger,task,proof.reason))) throw invalid();
  }
}
