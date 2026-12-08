import {AsyncLocalStorage} from 'node:async_hooks';
import {Worker,parentPort,workerData} from 'node:worker_threads';
import {readFile,link,writeFile,rm,mkdir,access,rename,symlink,readlink,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {readLedgerFile as ledgerAt,recordDir,taskLock} from '../shared/ledger-paths.mjs';
import {randomUUID} from 'node:crypto';
import {executionContext,command,gitText} from '../shared/lab.mjs';
import {hash,save,stateDir} from '../shared/project.mjs';
import {algorithms,originOf,read as readFormat,stamp} from '../shared/formats.mjs';
import {refusal,SAME} from '../shared/refusal.mjs';

const originalBudget = Object.freeze({version:1, corrections:3, purges:3});
export const limits = Object.freeze({version:2, corrections:3, purges:3, recoveries:1, remeasurements:1});
export function retryBudget(version = 1) {
  if (version === 1) return originalBudget;
  if (version === limits.version) return limits;
  throw refusal('HALT-BUDGET-VERSION', 'INTEGRITY', '지원하지 않는 재시도 예산 판본입니다.', { plain: true, cause: '원장이 기록한 재시도 예산 판본을 이 패키지가 모릅니다(더 새 패키지의 기록일 수 있습니다).', next: `더 새 패키지로 만든 원장이면 그 패키지를 설치해 이어 가세요. 아니면 ${'lubyanka gosplan <Git 루트> status'}로 원장을 확인하세요.` });
}

// Only a discarded, contained production attempt can be replayed safely.
export function recoverableWorker(task,code) {
  const run=task.worker;
  return task?.state==='IN_PROGRESS' && !!run?.limits && Array.isArray(run.candidates) && !run.candidates.length &&
    (run.status==='RUNNING' && code==='ESRCH' || run.status==='FAILED' && code==='ETIMEDOUT');
}
const invalid = () => refusal('HALT-ILLEGAL', 'INTEGRITY', 'ILLEGAL_HALT · 현재 과업과 일치하는 독립 정지 증명이 필요합니다.', { plain: true, cause: '정지 증명이 이 과업·원장·제출과 맞지 않습니다.', next: 'lubyanka gosplan <Git 루트> status로 원장을 확인하세요. 정지 증명은 이 과업을 멈춘 실행이 낸 것이어야 합니다.' });

// The task UUID survives ledger revisions. A later order gets a new UUID.
export function cancellationPath(root,task) {
  return join(stateDir(root),'cancel-'+hash(task)+'.json');
}

export async function cancelled(root,task) {
  if (!task) return null;
  let raw;
  try { raw=await readFile(cancellationPath(root,task),'utf8'); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
  const path=cancellationPath(root,task);
  let receipt;
  try { receipt=readFormat('cancel',JSON.parse(raw),path).value; }
  catch (error) {
    if (error.code!=='FORMAT_UNKNOWN') throw error;
    throw refusal('HALT-CANCEL-RECEIPT', 'INTEGRITY', '사용자 취소 영수증이 손상됐습니다.', { plain: true, cause: '취소 영수증의 형식을 읽을 수 없습니다.', next: '취소 영수증 파일(cancel-*.json)을 백업에서 되돌리세요. 백업이 없으면 lubyanka gosplan <Git 루트> status로 상태를 확인하세요.' });
  }
  if (receipt.status!=='cancelled' || receipt.task!==task || !/^[0-9a-f]{64}$/u.test(receipt.session))
    throw refusal('HALT-CANCEL-RECEIPT-FIELDS', 'INTEGRITY', '사용자 취소 영수증이 손상됐습니다.', { plain: true, cause: '취소 영수증의 상태·과업·세션 값이 이 과업의 것과 다릅니다.', next: '취소 영수증 파일(cancel-*.json)을 백업에서 되돌리세요. 백업이 없으면 lubyanka gosplan <Git 루트> status로 상태를 확인하세요.' });
  return receipt;
}

// The operating system reuses process IDs. A lease names its owner by ID and start time.
export function processStart(pid) {
  // A sandboxed caller may not be allowed to run ps. Its lease then follows the ID-only rule.
  try {
    const row=command('/bin/ps',['-o','lstart=','-p',String(pid)],'/',{env:{...process.env,LC_ALL:'C',TZ:'UTC'}});
    return row.status===0 ? row.stdout.toString().trim() : '';
  } catch { return ''; }
}

// The reservation a run writes for itself: its process ID, and the start time that tells it from a later process that reuses the ID.
export function ownLease() {
  const started=processStart(process.pid);
  return started ? {pid:process.pid,started} : {pid:process.pid};
}

// Whether the process a reservation names is still the one that made it: 'alive', 'gone' (no such process, or another one holds the ID now),
// or 'unknown' (this caller may not look: another user's process, or ps is not allowed). A reservation written before the start time was
// recorded is judged by the ID alone.
// `start` reads a process's start time (it is replaced only by tests, to stand for a caller that may not run ps).
export function leaseProcess(pid,started,start=processStart) {
  const now=typeof started==='string' && started ? start(pid) : '';
  if (now) return now===started ? 'alive' : 'gone';
  try { process.kill(pid,0); }
  catch (error) { return error.code==='ESRCH' ? 'gone' : 'unknown'; }
  return started ? 'unknown' : 'alive';
}

// Git compare-and-swap prevents competing recoverers from deleting a replacement lease.
export async function controlLease(root,purpose,action) {
  const directory=stateDir(root);
  const released=oid=>join(directory,'released-'+oid);
  const ref='refs/lubyanka/leases/'+hash(directory)+'/'+purpose;
  const value=command('git',['hash-object','-w','--stdin'],root,{input:JSON.stringify({pid:process.pid,started:processStart(process.pid),nonce:randomUUID()})});
  if (value.status!==0) throw refusal('HALT-LEASE-CREATE', 'ENVIRONMENT', '실행 예약 생성 실패', { plain: true, cause: 'git hash-object가 실패했습니다.' });
  const oid=value.stdout.toString().trim();
  let conflicts=0;
  for (;;) {
    const prior=gitText(root,['for-each-ref','--format=%(objectname)',ref]);
    if (prior) {
      const {pid,started}=JSON.parse(gitText(root,['cat-file','blob',prior]));
      if (!Number.isSafeInteger(pid) || pid<1) throw refusal('HALT-LEASE-OWNER', 'INTEGRITY', '실행 예약 소유 기록 오류', { plain: true, cause: '예약이 가리키는 프로세스 번호가 올바른 정수가 아닙니다.', next: 'lubyanka gosplan <Git 루트> status로 상태를 확인하고 이 문구를 함께 보고하세요.' });
      const finished=await access(released(prior)).then(()=>true,error=>{
        if (error.code==='ENOENT') return false;
        throw error;
      });
      // A lease written before the start time was recorded keeps the earlier ID-only rule.
      const replaced=!finished && typeof started==='string' && started && processStart(pid)!==started;
      if (!finished && !replaced) try {
        process.kill(pid,0);
        await new Promise(resolve=>setTimeout(resolve,50));
        continue;
      } catch (error) {
        if (error.code==='EPERM') throw refusal('HALT-LEASE-EPERM', 'ENVIRONMENT', `실행 예약을 가진 프로세스(pid ${pid})를 확인할 권한이 없습니다`, { plain: true, cause: '다른 사용자의 프로세스가 이 번호를 쓰고 있어 예약의 주인인지 알 수 없습니다.', next: '그 프로세스가 이 저장소의 실행인지 확인하고, 아니면 같은 사용자 권한으로 다시 실행하세요.' });
        if (error.code!=='ESRCH') throw error;
      }
    }
    const result=command('git',['update-ref',ref,oid,prior],root);
    if (result.status===0) {
      if (prior) await rm(released(prior),{force:true});
      break;
    }
    if (++conflicts>=24)
      throw refusal('HALT-LEASE-UPDATE', 'ENVIRONMENT', `실행 예약 갱신 실패 · ${result.stderr.toString().trim()}`, { plain: true, cause: 'git update-ref가 24번 거듭 충돌했습니다.' });
    await new Promise(resolve=>setTimeout(resolve,Math.min(100,conflicts*10)));
  }
  try { return await action(); }
  finally {
    let diagnostic;
    for (let attempt=0;attempt<4;attempt++) {
      try {
        const release=command('git',['update-ref','-d',ref,oid],root);
        if (release.status===0) {diagnostic=null;break;}
        diagnostic=release.stderr.toString().trim() || 'git update-ref';
        const owner=command('git',['for-each-ref','--format=%(objectname)',ref],root);
        if (owner.status===0 && owner.stdout.toString().trim()!==oid) {diagnostic=null;break;}
      } catch(error) {diagnostic=error.message;}
      if (attempt<3) await new Promise(resolve=>setTimeout(resolve,25*(attempt+1)));
    }
    if (diagnostic) {
      await mkdir(directory,{recursive:true});
      await writeFile(released(oid),'',{flag:'wx',mode:0o600});
      throw refusal('HALT-LEASE-RELEASE', 'ENVIRONMENT', `실행 예약 해제 실패 · ${diagnostic}`, { plain: true, cause: 'git update-ref -d가 예약을 지우지 못했습니다(해제 표지는 남겼습니다).' });
    }
  }
}

// Share the legacy lock name with other commands. Only the process holding the
// recoverable Git lease can create or reclaim this kind of lock.
export async function withProjectLock(root, directory, action) {
  return controlLease(root, 'verification', async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'lock');
    const marker = 'verification-lease';
    try {
      await symlink(marker, path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await readlink(path).catch(() => null) !== marker) throw refusal('HALT-VERIFICATION-BUSY', 'STATE', '다른 검증이 진행 중입니다.', { plain: true, cause: '이 저장소의 검증 잠금을 다른 실행이 쥐고 있습니다.', next: '진행 중인 검증이 끝난 뒤 같은 명령을 다시 실행하세요. 끝났는데도 계속 거부하면 lubyanka gosplan <Git 루트> status로 상태를 확인하세요.' });
      await unlink(path);
      await symlink(marker, path);
    }
    try { return await action(); }
    finally { await unlink(path); }
  });
}

// Wait for the admitted command, including its child sessions and verification calls, to unwind.
export async function drainedCancellation(root,receipt) {
  const existing=await cancelled(root,receipt.task);
  if (existing?.submission!==receipt.submission) throw invalid();
  if (existing.drained) return existing;
  return controlLease(root,'active-work',()=>completeCancellation(root,existing));
}

export async function completeCancellation(root,receipt) {
  const persisted=await cancelled(root,receipt.task);
  if (!persisted || persisted.submission!==receipt.submission) throw invalid();
  if (persisted.drained) return persisted;
  const marker=cancellationPath(root,receipt.task);
  const usedContainers=await access(marker+'.containers').then(()=>true,error=>{
    if (error.code==='ENOENT') return false;
    throw error;
  });
  if (usedContainers) throw refusal('HALT-CONTAINERS', 'INTEGRITY', '이전 실행기의 과업 정리를 확인할 수 없습니다.', { plain: true, cause: '이전 실행기가 남긴 컨테이너 표지(.containers)가 있어 정리가 끝났는지 알 수 없습니다.', next: '이전 실행기가 만든 컨테이너를 정리한 뒤 lubyanka gosplan <Git 루트> status로 상태를 확인하세요.' });
  const directory=stateDir(root);
  await withProjectLock(root,directory,async ()=>{
    const state=readFormat('task',JSON.parse(await readFile(join(directory,'task.json'))),join(directory,'task.json')).value;
    if (state.task === receipt.task && state.pendingRequest) {
      delete state.pendingRequest;
      await save(directory,'task.json',state);
    }
  });
  const result={...persisted,drained:true};
  const path=cancellationPath(root,receipt.task);
  const temp=path+'.'+randomUUID();
  await writeFile(temp,JSON.stringify(stamp('cancel',result)),{mode:0o400,flag:'wx'});
  await rename(temp,path);
  return result;
}

export async function taskExecution(root,task,action) {
  return controlLease(root,'active-work',async ()=>{
    const receipt=await cancelled(root,task);
    if (receipt) throw Object.assign(refusal('HALT-CANCELLED-TASK', 'STATE', '취소된 과업입니다.', { cause: SAME, next: 'lubyanka gosplan <Git 루트> status로 취소 뒤 이어 갈 수 있는 출구를 확인하세요.' }),{code:'CANCELLED',receipt:await completeCancellation(root,receipt)});
    const marker=cancellationPath(root,task);
    try {return await executionContext.run({marker},action);}
    catch(error) {
      if (error.code==='CANCELLED' && error.receipt) error.receipt=await completeCancellation(root,error.receipt);
      throw error;
    }
  });
}

const admissions=new AsyncLocalStorage();
export async function admission(root,task,action) {
  const held=admissions.getStore();
  if (held?.open && held.root===root && held.task===task) return action();
  return controlLease(root,'admission',async ()=>{
    const receipt=task && await cancelled(root,task);
    if (receipt) throw Object.assign(refusal('HALT-CANCELLED-BY-USER', 'STATE', '사용자가 취소한 과업입니다.', { cause: SAME, next: 'lubyanka gosplan <Git 루트> status로 취소 뒤 이어 갈 수 있는 출구를 확인하세요.' }),{code:'CANCELLED',receipt});
    const context={root,task,open:true};
    try {return await admissions.run(context,action);}
    finally {context.open=false;}
  });
}

// Start the check under the short admission lock, then release it while the
// renderer or auditor is running. Publishing its verdict requires a new admission.
export async function admittedCheck(root,task,operation,args) {
  const {result}=await admission(root,task,()=>{
    const thread=new Worker(new URL(import.meta.url),{workerData:{kind:'candidate-check',operation,args,task,root}});
    const result=new Promise((resolve,reject)=>{
      let reply,failure;
      thread.once('message',answer=>{ reply=answer; });
      thread.once('error',error=>{failure=error;});
      thread.once('exit',code=>{
        if (failure) return reject(failure);
        if (code!==0 || !reply) return reject(refusal('HALT-CHECK-NO-RESULT', 'ENVIRONMENT', '검사 프로세스가 결과 없이 종료했습니다.', { plain: true, cause: '검사 스레드가 답을 보내기 전에 끝났습니다.', next: '같은 명령을 다시 실행하세요. 되풀이되면 lubyanka gosplan <Git 루트> status의 출력과 이 문구를 함께 보고하세요.' }));
        const answer=reply;
        if ('error' in answer) reject(Object.assign(Error(answer.error),{code:answer.code,receipt:answer.receipt,assignment:answer.assignment}));
        else resolve(answer.value);
      });
    });
    result.catch(()=>{});
    return {result};
  });
  return result;
}

if (parentPort && workerData?.kind==='candidate-check') setImmediate(async ()=>{
  try {
    const {operation,args,root,task}=workerData;
    const receipt=await cancelled(root,task);
    if (receipt) throw Object.assign(refusal('HALT-CANCELLED-CHECK', 'STATE', '취소된 검사입니다.', { cause: SAME, next: 'lubyanka gosplan <Git 루트> status로 취소 뒤 이어 갈 수 있는 출구를 확인하세요.' }),{code:'CANCELLED',receipt});
    const marker=cancellationPath(root,task);
    const value=await executionContext.run({marker},async ()=>{
      if (operation==='measure') return (await import('../voenpred/voenpred.mjs')).inspect(...args);
      if (operation==='audit') return (await import('../politruk/politruk.mjs')).reviewCandidate(...args);
      throw refusal('HALT-CHECK-OPERATION', 'INTERNAL', '알 수 없는 검사 단계입니다.', { plain: true, cause: SAME, next: '패키지 결함입니다. 이 문구를 보고하세요.' });
    });
    parentPort.postMessage({value});
  } catch (error) { parentPort.postMessage({error:error.message,code:error.code,receipt:error.receipt,assignment:error.assignment}); }
});

export async function recordCancellation(root,receipt) {
  const path=cancellationPath(root,receipt.task);
  const temp=path+'.'+randomUUID();
  await writeFile(temp,JSON.stringify(stamp('cancel',receipt)),{flag:'wx',mode:0o400});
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

// Recover the report from the actual journal, including candidates that passed on remeasurement.
function measurementField(code) {
  return code==='CAPTURE_EVIDENCE'?'politruk':'voenpred';
}

async function verifiedRemeasurement(root,ledger,event,until) {
  const visual=event.code==='CAPTURE_EVIDENCE';
  const field=measurementField(event.code);
  const filename=visual?'politruk_verdict.json':'voenpred_report.json';
  for (let revision=event.revision;revision<until;revision++) {
    const dir=recordDir(root,revision);
    const snapshot=await ledgerAt(dir);
    const task=snapshot.tasks.find(row=>row.id===event.id);
    if (snapshot.revision!==revision || snapshot.campaign!==ledger.campaign ||
        snapshot.inputRevision!==ledger.inputRevision || task?.worker?.session!==event.session ||
        task.attempt!==event.attempt || task.head!==event.head || task.lockHash!==event.lockHash) throw invalid();
    const report=task[field];
    if (revision===event.revision && report) throw invalid();
    if (!report?.digest) continue;
    if (report.revision!==revision) throw invalid();
    const body=await readFile(join(dir,filename));
    if (hash(body)!==report.digest) throw invalid();
    const rows=JSON.parse(body);
    if (!Array.isArray(rows) || !rows.some(row=>row.target?.tree===event.tree &&
        row.target.id===task.id && row.target.attempt===task.attempt && row.target.head===task.head &&
        row.target.lockHash===task.lockHash && row.target.token===task.token)) throw invalid();
    return revision;
  }
  throw invalid();
}

async function verifyOrigin(root,ledger,event,previousRefs,files) {
  const before=await ledgerAt(recordDir(root,event.revision-1));
  const task=before.tasks.find(row=>row.id===event.id);
  if (before.campaign!==ledger.campaign || before.inputRevision!==ledger.inputRevision ||
      !task || task.attempt!==event.attempt || task.lockHash!==event.lockHash || task.head!==event.head ||
      task.worker?.session!==event.session || !isDeepStrictEqual(task.decisions ?? [],previousRefs)) throw invalid();
  if (event.reportHash) {
    const [source,file]=task.mergeCheck ? [task.mergeCheck,'merge_check.json'] :
      task.politruk?.digest ? [task.politruk,'politruk_verdict.json'] : [task.voenpred,'voenpred_report.json'];
    if (!Number.isSafeInteger(source?.revision) || source.revision<ledger.inputRevision || source.revision>=event.revision) throw invalid();
    const body=await readFile(join(recordDir(root,source.revision),file));
    if (hash(body)!==source.digest) throw invalid();
    const report=[JSON.parse(body)].flat().find(row=>hash(JSON.stringify(row))===event.reportHash);
    if (report?.verdict!=='REJECT' || report.target.tree!==event.tree || report.target.id!==task.id ||
        report.target.lockHash!==task.lockHash || report.target.token!==task.token || report.target.head!==task.head ||
        report.target.attempt!==task.attempt || !task.worker.candidates.some(candidate=>candidate.tree===event.tree)) throw invalid();
    if (event.action==='RECOVER') throw invalid();
    if (event.action==='REMEASURE' || event.action==='FAULT') {
      const eligible=await canRemeasure(root,task,event.code);
      if (event.action==='REMEASURE' && !eligible || eligible && source!==task[measurementField(event.code)]) throw invalid();
    }
    if (['FAULT','REMEASURE'].includes(event.action) && (report.type!=='FAULT' || report.faultCode!==event.code)) throw invalid();
    if (['CORRECT','EXHAUSTED'].includes(event.action) && !(report.delta || report.localBuild)) throw invalid();
    return source.revision;
  } else if (['EXHAUSTED','CORRECT','REMEASURE'].includes(event.action)) throw invalid();
  else if (event.action==='FAULT' || event.action==='RECOVER') {
    const lease=task.politruk?.status==='RUNNING' ? task.politruk : task.worker;
    const orphaned=event.code==='ESRCH' && Number.isSafeInteger(event.pid) && event.pid===lease.pid;
    if (event.action==='RECOVER' && (!recoverableWorker(task,event.code) || event.reportHash)) throw invalid();
    if (task.worker?.processes && recoverableWorker(task,event.code)) {
      const bytes=files?.['worker-drain.json'] ?? await readFile(join(recordDir(root,event.revision),'worker-drain.json'),'utf8');
      const evidence=JSON.parse(bytes);
      if (hash(bytes)!==event.drainHash || evidence.session!==task.worker.session ||
          !Array.isArray(evidence.slots) || evidence.slots.length!==task.worker.processes.slots)throw invalid();
    }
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
    const sourceRevision=await verifyOrigin(root,ledger,event,task.decisions.slice(0,events.length),ref.revision===ledger.revision+1?files:undefined);
    events.push({...event,sourceRevision});
    last=ref.revision;
  }
  return events;
}

// The rejections a replacement counts from the ledger it replaced are not taken from the number it stored: they are read again from that
// ledger's own record. The task of the same id in the ledger the proof's ledger supersedes made as many bans as the number says (decision 66).
async function carriedRejections(root,ledger,task) {
  const stored=task.carriedPurges ?? 0;
  if (!stored) return 0;
  // Only a replacement of a ledger that waited, was refused or stopped on a changed setting carries rejections.
  if (!Number.isSafeInteger(stored) || stored<0 || typeof ledger.supersedes!=='string' ||
      !['waiting','provider-refusal','timeout-refusal','settings-changed'].includes(ledger.supersededStop?.kind)) throw invalid();
  let before;
  for (let revision=ledger.inputRevision-1; revision>=1 && !before; revision--) {
    const earlier=await ledgerAt(recordDir(root,revision)).catch(()=>undefined);
    if (earlier?.campaign===ledger.supersedes) before=earlier;
  }
  const prior=before?.tasks?.find(row=>row.id===task.id)?.priorRecord;
  if (!prior) throw invalid();
  const bytes=await readFile(join(recordDir(root,prior.revision),'anti_priors.json'));
  if (hash(bytes)!==prior.digest || JSON.parse(bytes).length!==stored) throw invalid();
  return stored;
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
    if (uses.length+(local ? 0 : await carriedRejections(root,ledger,task))!==(local?policy.corrections:policy.purges) ||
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
      const before=await ledgerAt(recordDir(root,event.revision-1));
      const stopped=before.tasks.find(t=>t.id===task.id);
      if (await canRemeasure(root,stopped,event.code)) {
        const retries=events.filter(row=>row.action==='REMEASURE');
        if (retries.length!==policy.remeasurements) throw invalid();
        for (const [index,retry] of retries.entries()) {
          const next=retries[index+1] ?? event;
          const measured=await verifiedRemeasurement(root,ledger,retry,next.revision);
          if (!Number.isSafeInteger(next.sourceRevision) || next.sourceRevision<measured) throw invalid();
        }
      }
    }
    if (policy.recoveries && !event.reportHash) {
      const before=await ledgerAt(recordDir(root,event.revision-1));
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

// A halt proof is checked with the method of the format that wrote it (rule 9). A ledger written before
// stamping, or by an older writer, keeps its method when a later release changes how proofs are made: the
// quarantine then stays a quarantine instead of failing the new method and being run again. A proof that its
// own method does not confirm is an illegal halt, as before. `methods` and `table` are for tests.
export const haltProofMethods = Object.freeze({A0:makeHaltProof});
export async function validateHalts(root,ledger,{methods=haltProofMethods,table}={}) {
  const make=methods[algorithms.select('haltProof',originOf(ledger),table)];
  if (!make) throw invalid();
  for (const task of ledger.tasks.filter(row=>row.state==='QUARANTINED')) {
    const proof=task.halt_proof;
    if (!proof || !isDeepStrictEqual(proof,await make(root,ledger,task,proof.reason))) throw invalid();
  }
}
