import {admission,cancelled,retryBudget,recoverableWorker,canRemeasure,recordDecision,makeHaltProof,leaseProcess,ownLease} from './halt.mjs';
import {workerSlots,drainSlot} from '../sharashka/worker-processes.mjs';
import {acceptsProtocol} from '../shared/ports.mjs';
import {read as readFormat} from '../shared/formats.mjs';
import {requiresApproval} from '../shared/ports.mjs';
import { acceptedNote, acceptedOutput, closedNote, closedOutput, closedState, dependencyGraph, finishedTask, selectTask } from '../gosplan/dispatch.mjs';
import { assessAbort } from '../sharashka/abort-review.mjs';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';

import { latest, owedOutput, providerPoolAt, publish, recordDir, controllerDir, resumeRun, settingsCommit, settingsGuard, timeoutRefusals as timeoutWaits } from '../gosplan/gosplan.mjs';
import { amendmentPromotionPlan, approvedPlan, rehashAmendments } from '../../../plan-authority.mjs';
import { command,git,gitText } from '../shared/lab.mjs';
import { hasWorktreeChanges, hash,stateDir } from '../shared/project.mjs';
import { lockedPacket, outsideScope } from '../sharashka/worker.mjs';
import { workerBudget } from '../sharashka/leash.mjs';
import { signedRows } from '../politruk/politruk.mjs';
import { isSupportedProvider, otherProvider, refusedByProvider, timedOutWords, waitedWords, waitingForProvider } from '../shared/provider.mjs';

const providerStops = [waitingForProvider, refusedByProvider];
import { refusal, SAME } from '../shared/refusal.mjs';
const status = 'lubyanka gosplan <Git 루트> status';
const restore = `원장 기록이 발령 때와 다릅니다. 백업이 있으면 되돌리고, 없으면 ${status}로 상태를 확인하세요.`;
import { inspect } from '../voenpred/voenpred.mjs';

const bans = {
  DOC_DRIFT:'바인딩된 SSOT 검사를 충족한다.',
  VERIFY:'등록된 검증 명령의 실패를 해결한다.', BUILD:'앞서 실패한 빌드 경로를 그대로 제출하지 않는다.', ORACLE:'등록한 실제 동작 검사를 빠뜨리지 않는다.',
  TAMPER:'보호 파일과 허용 범위 밖 경로를 수정하지 않는다.', ANTI_CHEAT:'시험을 약화하거나 금지 패턴을 추가하지 않는다.',
  METRICS:'등록한 런타임 수치 범위를 지킨다.', SCOPE_SHRINK:'원문에서 지정한 동작을 축소하지 않는다.',
  MISSING_REQ:'누락으로 반려된 원문 요구를 구현한다.', REGRESSION:'기존 공개 계약을 보존한다.',
  OVERREACH:'원문과 쓰기 범위 밖 변경을 제출하지 않는다.', CHEAT:'특정 시험값 전용 처리를 금지한다.',
  VISUAL_DRIFT:'동결한 시각 기준에 맞춘다.',
};

export function antiPrior(attempt,row) {
  const code = row.category ?? row.stage;
  if (!Object.hasOwn(bans,code)) throw refusal('FALLBACK-BAN-UNKNOWN', 'INTERNAL', '미등록 실패 유형', { cause: SAME, next: '패키지 결함입니다. 이 문구를 보고하세요.' });
  // Model explanations may quote source or raw logs. Carry a coordinate, never the explanation.
  const location = /^([^\s:]{1,150}):(\d{1,8}(?:,\d{1,8})?)(?:\s|$)/u.exec(row.evidence ?? '');
  const measured = /^관측 불일치 · ([A-Za-z0-9_.-]{1,64}) 실측 (-?\d+(?:\.\d+)?)$/u.exec(row.evidence ?? '');
  const coordinate = location ? location[1] + ':' + location[2] : measured ? measured[1] + '=' + measured[2] : code;
  const prior = coordinate === code ? code : code + ' · ' + coordinate;
  const ban = coordinate === code ? bans[code] : bans[code] + ' 다음 후보에서 ' + coordinate + '의 실패를 반복하지 않는다.';
  return {attempt,rejected_prior:prior,refutation_evidence:coordinate,hard_ban:ban};
}

async function quarantine(root,ledger,task,reason,files) {
  task.halt_proof=await makeHaltProof(root,ledger,task,reason,files);
  task.state = 'QUARANTINED';
  task.hold = reason;
  await publish(root,ledger,files);
  return {status:'pending',state:task.state,id:task.id,reason,halt_proof:task.halt_proof,razbor:task.razborTerminal?.id};
}

// The task stays where it is, no attempt is spent and nothing is recorded against the worker: a wait (a quota, an overload
// or a timeout that comes back) or a refusal (a login or a command the user has to fix). `stage` marks a hold that comes
// from a step after the worker (an audit, an abort review), where the task still has its run.
async function holdForProvider(root,ledger,task,code,reason,stage,files={},extra={}) {
  const waiting=code===waitingForProvider, key=waiting ? 'waiting' : 'providerRefusal';
  const since=task[key]?.since ?? (waiting ? task.waitedBefore?.since : undefined) ?? new Date().toISOString();
  delete task[waiting ? 'providerRefusal' : 'waiting'];
  delete task.waitedBefore;
  task[key]={reason,since,...(stage ? {stage} : {}),...extra};
  await publish(root,ledger,files);
  return waiting ? {status:'pending',state:task.state,id:task.id,reason:reason+' · '+waitedWords(since),waiting:{reason,since}}
    : {status:'pending',state:task.state,id:task.id,reason,refused:{reason,since}};
}

// Waits that end in a call that did not come back in its time, in a row on the same input and in the same stage (the worker's calls, the
// audit, the abort review), are not a provider that is away: the limit is too small for this input (decisions 54 and 61).
function timeoutsAfter(task,reason,stage) {
  if (!String(reason).includes(timedOutWords)) return 0;
  const prior=task.waiting ?? task.providerRefusal ?? task.waitedBefore;
  return (prior && (prior.stage ?? 'worker')===(stage ?? 'worker') ? prior.timeouts ?? 0 : 0)+1;
}
const refusalNext='다음: 통합 브랜치의 lubyanka.json에서 ';
const reissueWords=' 올린 뒤, 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 시작하고 execute를 실행하세요. 그 execute가 이 원장을 대신합니다. 이 원장은 발령 때 봉인한 한도를 쓰므로 바뀐 값을 읽지 않습니다.';
function timeoutRefusal(task,stage,timeouts,name) {
  const limits=task.worker?.limits, difficulty=limits?.difficulty ?? 'standard';
  if (stage==='worker') return name+'의 모델 호출이 '+timeouts+'번 연속 한도 시간 안에 돌아오지 않았습니다 · 원인: 같은 입력이 한도보다 오래 걸리는 것으로 보입니다(모델 호출 한도 model_timeout '+(limits?.model_timeout ?? 180000)+'ms, 워커 시간 한도 wall_clock_timeout '+(limits?.wall_clock_timeout ?? '?')+'ms). 시도 횟수를 쓰지 않았고 워커 탓으로 기록하지 않았습니다. 사용자에게 이 사실을 알려야 합니다. '+refusalNext+'workerLimits.'+difficulty+'.model_timeout(호출이 워커 시간 한도에 걸렸다면 wall_clock_timeout도, model_timeout은 그 이하)을'+reissueWords;
  return (stage==='audit' ? '감찰' : '실행 불가 심사')+' 호출이 '+timeouts+'번 연속 한도 시간 안에 돌아오지 않았습니다 · 원인: 같은 입력의 '+(stage==='audit' ? '감찰' : '실행 불가 심사')+'가 한도(audit_timeout '+(limits?.audit_timeout ?? 180000)+'ms)보다 오래 걸리는 것으로 보입니다. 시도 횟수를 쓰지 않았고 워커 탓으로 기록하지 않았습니다. 사용자에게 이 사실을 알려야 합니다. '+refusalNext+'workerLimits.'+difficulty+'.audit_timeout(기본 180000ms)을'+reissueWords;
}
// A hold of a step after the worker (the audit, the abort review): the third timeout in a row ends in a refusal that names the setting of that step.
function holdStage(root,ledger,task,code,reason,stage,files={}) {
  const timeouts=code===waitingForProvider ? timeoutsAfter(task,reason,stage) : 0;
  if (timeouts>=timeoutWaits) return holdForProvider(root,ledger,task,refusedByProvider,timeoutRefusal(task,stage,timeouts),stage,files,{timeouts});
  return holdForProvider(root,ledger,task,code,reason,stage,files,timeouts ? {timeouts} : {});
}

function clearRun(task) {
  for (const key of ['worker','voenpred','politruk','winner','offer','approval','mergeCheck']) delete task[key];
}

async function workerFault(root,ledger,task,details) {
  const files={};
  const policy=retryBudget(ledger.retryVersion);
  const used=(task.decisions ?? []).filter(ref=>ref.action==='RECOVER').length;
  if (details.code==='ESRCH' && task.worker?.status==='RUNNING' && task.worker.containers) {
    throw refusal('FALLBACK-WORKER-CONTAINERS', 'INTEGRITY', '이전 실행기의 워커 정리를 확인할 수 없습니다.', { cause: '이전 실행기가 만든 워커 컨테이너가 남아 있는지 알 수 없습니다.', next: `이전 실행기가 만든 컨테이너를 정리한 뒤 ${status}로 상태를 확인하세요.` });
  }
  if (recoverableWorker(task,details.code)) {
    const slots=workerSlots(stateDir(root),task.worker);
    files['worker-drain.json']=JSON.stringify({session:task.worker.session,slots:await Promise.all(slots.map(drainSlot))});
    details.drainHash=hash(files['worker-drain.json']);
  }
  if (used < (policy.recoveries ?? 0) && recoverableWorker(task,details.code)) {
    recordDecision(ledger,task,'RECOVER',details,files);
    clearRun(task);
    await publish(root,ledger,files);
    return {status:'retrying',id:task.id,recovery:used+1};
  }
  recordDecision(ledger,task,'FAULT',details,files);
  return quarantine(root,ledger,task,'RUNTIME_FAULT',files);
}

export async function retry(root) {
  const ledger = await latest(root);
  const cancellation=await cancelled(root,ledger?.plan?.task);
  if (cancellation) return cancellation;
  const task = selectTask(ledger);
  if (!task || !['IN_PROGRESS','VOENPRED_PASS'].includes(task.state)) throw refusal('FALLBACK-NO-ATTEMPT', 'STATE', '반려 처리할 시도가 없습니다', { cause: '진행 중인 과업이 없거나 상태가 반려할 수 있는 단계가 아닙니다.', next: 'gosplan status로 상태를 확인하세요.' });
  if (task.worker?.status==='FAILED' && task.worker.processes)
    await Promise.all(workerSlots(stateDir(root),task.worker).map(drainSlot));
  if (task.worker?.status==='ABORT_REVIEW') {
    await approvedPlan(root,ledger);
    if (gitText(root,['rev-parse',ledger.ref])!==task.head) throw refusal('FALLBACK-ABORT-HEAD-MOVED', 'STATE', '항명 심사 기준 HEAD가 이동했습니다.', { cause: '작업 브랜치의 끝이 항명 심사를 시작한 커밋과 달라졌습니다.', next: `작업 브랜치 ${ledger.ref}의 끝을 원장의 커밋 ${task.head.slice(0,8)}로 되돌린 뒤 같은 명령을 다시 실행하세요.` });
    const locked=await lockedPacket(root,task);
    task.worker.status='CHECKING_ABORT';
    Object.assign(task.worker,ownLease());
    resumeRun(task);
    const reserved=await publish(root,ledger);
    const results=[];
    try {
      for (const entry of task.worker.abortClaims) {
        if (entry.lockHash!==task.lockHash || entry.head!==task.head || entry.attempt!==task.attempt) throw refusal('FALLBACK-ABORT-BINDING', 'INTEGRITY', '항명 시도 결합 오류', { cause: '항명 기록의 잠금·커밋·시도 번호가 이 과업의 시도와 맞지 않습니다.', next: restore });
        results.push({id:entry.id,...assessAbort(root,ledger,task,locked,entry.claim,entry.provider)});
      }
    } catch (error) {
      // No provider could judge the abort: the claim stays for the next execute to judge again. It is no fault of the worker.
      if (providerStops.includes(error.code)) {
        task.worker.status='ABORT_REVIEW';
        delete task.worker.pid;
        delete task.worker.started;
        return holdStage(root,reserved,task,error.code,error.message,'abort');
      }
      return purge(root,reserved,task,locked,{attempt:task.attempt,rejected_prior:'INVALID_ABORT_REVIEW',
        refutation_evidence:'ABORT_REVIEW',hard_ban:'독립 감찰로 검증 가능한 항명 근거를 제공한다.'},task.preferred ?? 'codex');
    }
    delete task.waiting; delete task.providerRefusal; delete task.waitedBefore;
    const body=JSON.stringify({task:task.id,head:task.head,attempt:task.attempt,lockHash:task.lockHash,results});
    (task.abortReviews ??= []).push({revision:reserved.revision+1,digest:hash(body)});
    const audit={'abort-review.json':body};
    if (task.worker.candidates.length) {
      task.worker.status='PROPOSED';
      await publish(root,reserved,audit);
      return {status:'proposed',id:task.id};
    }
    const expansion=results.find(r=>r.verdict==='EXPAND');
    if (expansion) {
      const bytes=JSON.stringify({...expansion,task:task.id,originHead:ledger.originHead,lockHash:task.lockHash});
      task.expandedScope={path:expansion.path,revision:reserved.revision+1,digest:hash(bytes)};
      const state=await approvedPlan(root,reserved);
      const input=recordDir(root,reserved.inputRevision);
      const scopes=JSON.parse(await readFile(join(input,'scope.json')));
      const raw=await readFile(join(input,'original.txt'));
      const documentEdits=reserved.digests['product-documents.json']
        ? JSON.parse(await readFile(join(input,'product-documents.json'))) : {};
      // The order behind an amended contract is kept when the scope of a task grows.
      const amendments=reserved.digests['amendments.json']
        ? JSON.parse(await readFile(join(input,'amendments.json'))) : {};
      const basis=JSON.parse(await readFile(join(input,'basis.json')));
      reserved.dependencies=dependencyGraph(root,reserved.head,state.binding.head,reserved.tasks,scopes,
        reserved.tasks.map(t=>raw.subarray(t.rawStart,t.rawEnd).toString()),documentEdits,amendments,basis.contract);
      clearRun(task);
      task.state='PENDING';
      await publish(root,reserved,{...audit,'scope-expansion.json':bytes});
      return {status:'expanded',id:task.id,path:expansion.path};
    }
    const valid=results.find(r=>r.verdict==='VALID_ABORT');
    if (valid) {
      recordDecision(reserved,task,'ABORT',{coord:valid.coord},audit);
      return quarantine(root,reserved,task,'VALID_ABORT',audit);
    }
    const prior={attempt:task.attempt,rejected_prior:'CHEAT · FAKE_ABORT',
      refutation_evidence:results[0].coord,hard_ban:'이전 ABORT 주장은 반박됨. 우회 포기 금지'};
    const provider=task.worker.abortClaims[0].provider;
    return purge(root,reserved,task,locked,prior,provider,audit);
  }
  if (task.worker?.invalidAbort) {
    return purge(root,ledger,task,await lockedPacket(root,task),{attempt:task.attempt,rejected_prior:'INVALID_ABORT',
      refutation_evidence:'ABORT_SCHEMA',hard_ban:'검증할 수 있는 구조화한 항명 근거가 필요하다.'},task.preferred ?? 'codex');
  }
  if (task.worker?.status === 'FAILED') {
    // No second opinion could be had: the attempt is not spent and nothing is recorded against the worker. The run
    // is cleared and the next execute asks again, so the other provider is asked when it is back.
    // The wait is recorded in the task (the reason and when it began): the session ends its turn on it and nothing runs
    // the worker again until the user's next instruction or an explicit execute (decision 40).
    if (task.worker.faultCode===waitingForProvider) {
      const reason=task.worker.error;
      // The first assignment and the second opinion are both calls of the worker run: their waits are counted together.
      const timeouts=timeoutsAfter(task,reason,undefined);
      const name=String(reason).startsWith('둘째 의견') ? '둘째 의견' : '첫 배정';
      const limits=task.worker.limits;
      clearRun(task);
      if (timeouts>=timeoutWaits) {
        return holdForProvider(root,ledger,task,refusedByProvider,timeoutRefusal({worker:{limits}},'worker',timeouts,name),undefined,{},{timeouts});
      }
      return holdForProvider(root,ledger,task,waitingForProvider,reason,undefined,{},timeouts ? {timeouts} : {});
    }
    // A provider that is not installed or not logged in is not a wait: the cause goes to the user, no attempt is spent (decision 41).
    if (task.worker.faultCode===refusedByProvider) {
      const reason=task.worker.error;
      clearRun(task);
      return holdForProvider(root,ledger,task,refusedByProvider,reason);
    }
    // The worker used up its own time across turns that completed (decision 53): one rejection of the worker, as any run that ends with no candidate.
    if (task.worker.faultCode===workerBudget) {
      return purge(root,ledger,task,await lockedPacket(root,task),{attempt:task.attempt,rejected_prior:'WORKER_TIME_BUDGET',
        refutation_evidence:'WALL_CLOCK_TIMEOUT',hard_ban:'한도 시간 안에 후보를 제출한다. 도구 호출을 줄이고 필요한 파일을 한 번에 읽고 쓴다.'},task.preferred ?? 'codex');
    }
    // The final answer wrote outside the scope (decision 56): the candidate is discarded, the next worker is told which path.
    if (task.worker.faultCode===outsideScope) {
      const path=/^OUT_OF_SCOPE · ([^\s:]{1,150}) · /u.exec(task.worker.error ?? '')?.[1];
      return purge(root,ledger,task,await lockedPacket(root,task),{attempt:task.attempt,rejected_prior:path ? 'OVERREACH · '+path : 'OVERREACH',
        refutation_evidence:path ?? 'OVERREACH',hard_ban:bans.OVERREACH+(path ? ' 다음 후보에서 '+path+'에 쓰지 않는다.' : '')},task.preferred ?? 'codex');
    }
    if (task.worker.faultCode) {
      return workerFault(root,ledger,task,{code:task.worker.faultCode});
    }
    return purge(root,ledger,task,await lockedPacket(root,task),{attempt:task.attempt,
      rejected_prior:'ILLEGAL_HALT',refutation_evidence:'WORKER_NO_VALID_CANDIDATE',
      hard_ban:'원문 계약에 맞는 후보 또는 검증 가능한 항명을 제출한다.'},task.preferred ?? 'codex');
  }
  if (task.politruk?.status === 'RUNNING' || !task.voenpred) throw refusal('FALLBACK-CHECKS-UNFINISHED', 'STATE', '검측 또는 감찰이 끝나지 않았습니다.', { cause: '검측 기록이 없거나 감찰이 아직 진행 중입니다.', next: 'lubyanka execute <Git 루트>로 검측과 감찰을 끝낸 뒤 다시 실행하세요.' });
  const rows = task.politruk ? await signedRows(root,task.politruk,'politruk_verdict.json') : await signedRows(root,task.voenpred,'voenpred_report.json');
  return rejectCandidates(root,ledger,task,rows);
}

async function rejectCandidates(root,ledger,task,rows,files={}) {
  if (!rows.length || rows.some(r=>r.verdict !== 'REJECT')) throw refusal('FALLBACK-NO-REJECTION', 'STATE', '대상 후보의 반려 기록이 필요합니다.', { cause: '검측·감찰 기록에 반려 판정이 없거나 반려가 아닌 판정이 섞여 있습니다.', next: `${status}로 과업 상태를 확인하고 그 상태에서 이어 갈 명령을 쓰세요.` });
  const row=rows.find(r=>r.type==='FAULT') ?? rows.find(r=>!r.delta && !r.localBuild) ?? rows[0];
  const candidate=task.worker.candidates.find(c=>row.id ? c.id===row.id : c.tree===row.target?.tree);
  if (!candidate || row.target.head!==task.head || row.target.lockHash!==task.lockHash || row.target.attempt!==task.attempt ||
      row.target.token!==task.token || row.target.tree!==candidate.tree) throw refusal('FALLBACK-REJECT-BINDING', 'INTEGRITY', '반려 후보·시도 결합 오류', { cause: '반려 기록의 후보·커밋·잠금·시도 값이 이 과업의 시도와 맞지 않습니다.', next: restore });
  const details={tree:candidate.tree,reportHash:hash(JSON.stringify(row))};
  // No audit could be had: the audit is asked again by the next execute. No attempt is spent and no fault is recorded.
  if (row.type==='FAULT' && providerStops.includes(row.faultCode)) {
    delete task.politruk;
    return holdStage(root,ledger,task,row.faultCode,row.evidence,'audit',files);
  }
  if (row.type==='FAULT' && row.faultCode) {
    const used=(task.decisions ?? []).filter(ref=>ref.action==='REMEASURE').length;
    if (used < (retryBudget(ledger.retryVersion).remeasurements ?? 0) && await canRemeasure(root,task,row.faultCode)) {
      recordDecision(ledger,task,'REMEASURE',{...details,code:row.faultCode},files);
      if (task.politruk) delete task.politruk;
      else delete task.voenpred;
      await publish(root,ledger,files);
      return {status:'remeasuring',id:task.id,tree:candidate.tree};
    }
    recordDecision(ledger,task,'FAULT',{...details,code:row.faultCode},files);
    return quarantine(root,ledger,task,'RUNTIME_FAULT',files);
  }
  if (row.delta || row.localBuild) {
    const used=(task.decisions ?? []).filter(ref=>ref.action==='CORRECT').length;
    const budget=retryBudget(ledger.retryVersion);
    if (used>=budget.corrections) {
      if (budget.version>=2) {
        const prior=antiPrior(task.attempt,row);
        return purge(root,ledger,task,await lockedPacket(root,task),prior,candidate.provider,files,details);
      }
      recordDecision(ledger,task,'EXHAUSTED',details,files);
      return quarantine(root,ledger,task,'CORRECTIONS_EXHAUSTED',files);
    }
    recordDecision(ledger,task,'CORRECT',details,files);
    task.patchTree=candidate.tree;
    task.patchRef=candidate.id;
    task.patchReason=JSON.stringify(row.delta ?? {stage:row.stage,diagnostic:row.evidence});
    task.retained=[...new Set([...(task.retained ?? []),...task.worker.candidates.map(c=>c.id)])];
    task.state='IN_PROGRESS';
    clearRun(task);
    await publish(root,ledger,files);
    return {status:'patch',id:task.id,attempt:task.attempt,correction:used+1};
  }
  const prior=Object.hasOwn(bans,row.category ?? row.stage) ? antiPrior(task.attempt,row) :
    {attempt:task.attempt,rejected_prior:'INVALID_REVIEW',refutation_evidence:'REVIEW_SCHEMA',hard_ban:'유효한 독립 검측과 감찰 기록이 필요하다.'};
  return purge(root,ledger,task,await lockedPacket(root,task),prior,candidate.provider,files,details);
}

async function purge(root,ledger,task,previous,prior,preferred,files={},details={}) {
  const candidates=task.worker.candidates;
  recordDecision(ledger,task,'PURGE',{prior,...details},files);
  const priors = [...(previous['anti_priors.json'] ?? []),prior];
  const body = JSON.stringify(priors);
  const pool = providerPoolAt(root, settingsCommit(root, ledger));
  if (isSupportedProvider(preferred)) {
    const base = pool.includes(preferred) ? preferred : pool[0];
    task.preferred = priors.length >= 2 ? otherProvider(base, pool) : base;
  }
  task.priorRecord = {revision:ledger.revision+1,digest:hash(body)};
  task.state = 'PURGING';
  task.obsolete = [...new Set([...(task.obsolete ?? []),...(task.retained ?? []),...candidates.map(c=>c.id),...(task.patchRef ? [task.patchRef] : [])])];
  clearRun(task);
  for (const key of ['patchRef','patchTree','patchReason']) delete task[key];
  const updated = await publish(root,ledger,{...files,'anti_priors.json':body});
  return finishPurge(root,updated,task,priors);
}

// A worker that ran out of time is the one cause a host setting can change: the output of the quarantine names it.
export async function exhaustionNote(root,task) {
  if (task.hold!=='PURGES_EXHAUSTED' || !task.priorRecord) return {};
  const priors=await signedRows(root,task.priorRecord,'anti_priors.json');
  return priors.some(row=>row.rejected_prior==='WORKER_TIME_BUDGET') ? {note:'워커가 한도 시간(workerLimits.<난이도>.wall_clock_timeout)이나 등록한 빌드 도구의 실행 시간 안에 끝내지 못한 시도가 있습니다. 다음: 한도가 모자라면 통합 브랜치의 lubyanka.json에서 그 설정을 올린 뒤, 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin하고 execute로 다시 발령하세요. 지시를 줄이거나 바꾸려면 새 계획 승인을 받아 gosplan replace하세요.'} : {};
}

async function finishPurge(root,ledger,task,priors) {
  for (const id of task.obsolete) git(root,['update-ref','-d','refs/lubyanka/candidates/' + id]);
  if (priors.length>=retryBudget(ledger.retryVersion).purges) {
    const result=await quarantine(root,ledger,task,'PURGES_EXHAUSTED',{});
    return {...result,...await exhaustionNote(root,task),priors};
  }
  task.state='PURGED';
  await publish(root,ledger);
  return {status:'purged',id:task.id,state:task.state,priors};
}

function currentRef(root) {
  return gitText(root,['symbolic-ref','HEAD']);
}

// `warnings` is the caller's list: execute collects the warnings of its stages in it. Without one, the warnings of this
// step go into the result of the step.
export async function settle(root,action,approvalFile,warnings) {
  const own=warnings ?? [];
  const result=await settleStep(root,action,approvalFile,own);
  return !warnings && own.length && result && typeof result==='object' ? {...result,warnings:[...new Set([...(result.warnings ?? []),...own])]} : result;
}

async function settleStep(root,action,approvalFile,warnings) {
  const ledger = await latest(root);
  if (!ledger) throw refusal('FALLBACK-NO-LEDGER', 'STATE', '원장이 없습니다.', { cause: SAME, next: 'lubyanka execute <Git 루트> <지시 폴더>로 원장을 만든 뒤 다시 실행하세요.' });
  const cancellation=await cancelled(root,ledger?.plan?.task);
  if (cancellation) return cancellation;
  const task = selectTask(ledger);
  if (action === 'integrate' && (!task || task.state === 'PENDING')) {
    if (!ledger.plan) throw refusal('FALLBACK-NO-PLAN', 'STATE', '현재 지시로 승인된 계획과 원장이 필요합니다.', { cause: '원장에 승인된 계획이 없습니다.', next: 'lubyanka execute <Git 루트> <지시 폴더>로 승인된 계획과 원장을 만든 뒤 다시 실행하세요.' });
    await approvedPlan(root,ledger);
    const done = ledger.tasks.find(t=>t.state === 'DONE' && t.merged === ledger.head);
    if (done && currentRef(root) === ledger.ref && gitText(root,['rev-parse',ledger.ref]) === done.merged) {
      return {status:'done',id:done.id,head:done.merged,...await owedOutput(root,ledger)};
    }
  }
  if (task?.state !== 'POLITRUK_PASS') throw refusal('FALLBACK-NEEDS-BOTH-VERDICTS', 'STATE', '양쪽 판정이 필요한 작업입니다.', { cause: `과업의 상태가 ${task?.state ?? '없음'}입니다(POLITRUK_PASS가 아닙니다).`, next: 'lubyanka execute <Git 루트>로 검측과 감찰을 끝낸 뒤 다시 실행하세요.' });
  const applyingAmendment = action!=='approve' && task.lockHashes?.['amended.json'] && task.offer?.merge &&
    gitText(root,['rev-parse',ledger.ref])===task.offer.merge;
  const plan = applyingAmendment ? undefined : await approvedPlan(root,ledger);
  if (currentRef(root) !== ledger.ref || ledger.ref === plan?.releaseRef) throw refusal('FALLBACK-WRONG-BRANCH', 'STATE', '배차된 작업 브랜치에서 실행하세요. 배포 브랜치는 배포 승격 절차를 사용합니다.', { cause: `지금 체크아웃한 브랜치가 원장의 작업 브랜치 ${ledger.ref}가 아니거나 배포 브랜치입니다.`, next: `그 작업 브랜치 ${ledger.ref}를 체크아웃한 작업 사본에서 같은 명령을 실행하세요.` });
  if (!ledger.plan) throw refusal('FALLBACK-REDISPATCH', 'STATE', '승인된 계획으로 새로 배차하세요.', { cause: '원장에 승인된 계획이 없습니다.', next: 'lubyanka execute <Git 루트> <지시 폴더>로 승인된 계획에 맞춰 새로 배차하세요.' });
  const locked = await lockedPacket(root,task);
  const candidate = task.worker.candidates.find(c=>c.id === task.winner);
  await checkedCandidate(root,task);
  if (gitText(root,['rev-parse','refs/lubyanka/candidates/' + candidate.id]) !== candidate.tree) throw refusal('FALLBACK-CANDIDATE-REF', 'INTEGRITY', '후보 참조가 달라졌습니다.', { cause: '후보 참조 refs/lubyanka/candidates가 가리키는 트리가 원장의 후보와 다릅니다.', next: restore });
  const config = locked['checks.json'];
  const high = requiresApproval(config,locked['gost.json'],locked['scope.json']);
  const permit = {task:task.id,token:task.token,tree:candidate.tree};
  if (action === 'approve') {
    const approval = JSON.parse(await readFile(approvalFile,'utf8'));
    if (!Object.entries(permit).every(([k,v])=>approval[k] === v) || approval.decision !== 'APPROVE') throw refusal('FALLBACK-APPROVAL-MISMATCH', 'STATE', '현재 후보를 지정한 사용자 승인이 필요합니다.', { cause: '승인 파일이 현재 후보의 task·token·tree와 decision APPROVE를 담고 있지 않습니다.', next: 'lubyanka settle <Git 루트> approve <승인파일>의 파일에 현재 후보의 task·token·tree와 decision APPROVE를 담아 다시 실행하세요.' });
    task.approval = permit;
    await publish(root,ledger);
    return {status:'approved',...permit};
  }
  if (high && task.approval?.tree !== candidate.tree) return {status:'pending',reason:'고위험 사용자 승인 대기',...permit};
  const head = gitText(root,['rev-parse',ledger.ref]);
  // The branch is read twice. Whether this run records the amended fingerprints was decided at the first reading.
  if (applyingAmendment ? head!==task.offer.merge : task.lockHashes?.['amended.json'] && task.offer && head===task.offer.merge)
    throw refusal('FALLBACK-BRANCH-MOVED-OFFER', 'STATE', '기준 브랜치가 이동했습니다.', { cause: '작업 브랜치의 끝이 원장이 기대하는 커밋과 다릅니다.', next: `${status}로 원장이 기대하는 커밋을 확인하고, 작업 브랜치 ${ledger.ref}를 그 커밋으로 되돌린 뒤 같은 명령을 다시 실행하세요.` });
  if (task.offer && head === task.offer.merge) {
    const checkOffer=({integrationRef,releaseRef})=>{
      if (ledger.ref===releaseRef || !offerParents(root,task,head,ledger.ref===integrationRef) ||
          gitText(root,['rev-parse',head+'^{tree}'])!==candidate.tree) throw refusal('FALLBACK-OFFER-PARENTS', 'INTEGRITY', '병합 부모 또는 트리 불일치', { cause: '병합 제안 커밋의 부모나 트리가 후보와 맞지 않습니다.', next: restore });
    };
    const recordSettlement=async()=>{
      if (applyingAmendment) {
        await checkedCandidate(root,task,true);
        await rehashAmendments(root,ledger,task,locked['amended.json'],head,checkOffer);
      } else checkOffer(plan);
      ledger.invariants ??= [];
      for (const item of config.promote ?? []) {
        if (!ledger.invariants.some(prior=>prior.quote === item.quote)) ledger.invariants.push({...item,task:task.id,tree:candidate.tree});
      }
      ledger.head = head;
      task.state = 'DONE';
      task.merged = head;
      if (ledger.settlements) ledger.settlements.push(task.id);
      await publish(root,ledger);
      for (const c of task.worker.candidates) git(root,['update-ref','-d','refs/lubyanka/candidates/'+c.id]);
      for (const id of task.retained ?? []) git(root,['update-ref','-d','refs/lubyanka/candidates/'+id]);
      git(root,['update-ref','-d','refs/lubyanka/offers/'+task.token]);
      return {status:'done',id:task.id,head,...await owedOutput(root,ledger)};
    };
    return applyingAmendment ? admission(root,ledger.plan.task,recordSettlement) : recordSettlement();
  }
  if (head !== task.head) throw refusal('FALLBACK-BRANCH-MOVED', 'STATE', '기준 브랜치가 이동했습니다.', { cause: '작업 브랜치의 끝이 배차 때 커밋과 다릅니다.', next: `작업 브랜치 ${ledger.ref}의 끝을 원장의 커밋 ${task.head.slice(0,8)}로 되돌린 뒤 같은 명령을 다시 실행하세요.` });
  if (!task.offer) {
    const guard = plan && await settingsGuard(root,ledger,plan.integrationRef);
    if (guard?.stop || guard?.refuse) return {status:'pending',id:task.id,state:task.state,reason:guard.stop ?? guard.refuse};
    if (guard?.warn && !warnings.includes(guard.warn)) warnings.push(guard.warn);
    if (task.mergeCheck) {
      const previous=await signedRows(root,task.mergeCheck,'merge_check.json');
      if (previous.verdict==='REJECT') return rejectCandidates(root,ledger,task,[previous]);
    }
    const final = inspect(root,task,candidate,locked);
    const body = JSON.stringify(final);
    task.mergeCheck = {revision:ledger.revision+1,digest:hash(body)};
    if (final.verdict !== 'PASS') {
      const measured=await publish(root,ledger,{'merge_check.json':body});
      return rejectCandidates(root,measured,task,[final]);
    }
    const proposal = gitText(root,['commit-tree',candidate.tree,'-p',head,'-m','Verified proposal ' + task.id]);
    const merge = ledger.ref === plan.integrationRef
      ? gitText(root,['commit-tree',candidate.tree,'-p',head,'-p',proposal,'-m','Integrate verified ' + task.id])
      : proposal;
    task.offer = {proposal,merge};
    await publish(root,ledger,{'merge_check.json':body});
    git(root,['update-ref','refs/lubyanka/offers/' + task.token,merge]);
    if (action === 'offer') return {status:'ready',...task.offer};
    return settleStep(root,'integrate',undefined,warnings);
  }
  if (action === 'offer') return {status:'ready',...task.offer};
  if (await hasWorktreeChanges(root, candidate.tree) || gitText(root,['rev-parse','--verify','HEAD']) !== task.head) throw refusal('FALLBACK-DIRTY-TREE', 'STATE', '기존 작업을 보존하기 위해 깨끗한 작업 트리가 필요합니다.', { cause: '작업 트리에 후보와 다른 미커밋 변경이 있거나 작업 브랜치의 끝이 원장의 커밋이 아닙니다.', next: `작업 트리의 변경을 커밋하거나 치우고 브랜치 ${ledger.ref}의 끝을 원장의 커밋으로 맞춘 뒤 같은 명령을 다시 실행하세요.` });
  try {
    await admission(root,ledger.plan?.task,()=>git(root,['merge','--ff-only','--no-overwrite-ignore',task.offer.merge]));
  } catch (error) {
    if (error.code==='CANCELLED') throw error;
    // A reference hook may refuse after Git has checked out the offered tree.
    if (currentRef(root) === ledger.ref && gitText(root,['rev-parse','HEAD']) === head &&
        gitText(root,['write-tree']) === candidate.tree) {
      git(root,['read-tree','-m','-u',task.offer.merge,head]);
    }
    throw error;
  }
  return settleStep(root,'integrate',undefined,warnings);
}

function offerParents(root,task,commit,integrated) {
  const parents = gitText(root,['show','-s','--format=%P',commit]);
  return integrated ? parents === task.head + ' ' + task.offer.proposal :
    commit === task.offer.proposal && parents === task.head;
}

async function checkedCandidate(root,task,final = false) {
  const candidate = task.worker.candidates.find(c=>c.id === task.winner);
  if (!candidate) throw refusal('FALLBACK-NO-WINNER', 'STATE', '승인한 후보가 없습니다.', { cause: '과업에 채택된 후보(winner)가 없습니다.', next: `${status}로 과업 상태를 확인하세요.` });
  const matches = row => row.verdict === 'PASS' && row.target.tree === candidate.tree &&
    row.target.token === task.token && row.target.id === task.id && row.target.attempt === task.attempt &&
    row.target.head === task.head && row.target.lockHash === task.lockHash;
  const machine = await signedRows(root,task.voenpred,'voenpred_report.json');
  const semantic = await signedRows(root,task.politruk,'politruk_verdict.json');
  if (!machine.some(matches) || !semantic.some(row=>matches(row) && row.id === candidate.id &&
      isSupportedProvider(row.provider)) ||
      (final && !matches(await signedRows(root,task.mergeCheck,'merge_check.json')))) {
    throw refusal('FALLBACK-NEEDS-SAME-CANDIDATE', 'STATE', '같은 후보의 독립 검측과 감찰 기록이 필요합니다.', { cause: '채택한 후보를 통과시킨 검측·감찰 서명 기록이 없습니다.', next: 'lubyanka execute <Git 루트>로 같은 후보의 검측과 감찰을 끝낸 뒤 다시 실행하세요.' });
  }
  return candidate;
}

export async function sealedPromotion(root,ref,old,next) {
  const ledger = await latest(root);
  if (!acceptsProtocol(ledger?.portProtocol)) return false;
  const task = selectTask(ledger);
  if (!ledger?.plan || ledger.ref !== ref ||
      task?.state !== 'POLITRUK_PASS' || task.head !== old || task.offer?.merge !== next) return false;
  const amendments=task.lockHashes?.['amended.json'] && (await lockedPacket(root,task))['amended.json'];
  const plan=amendments?.length
    ? await amendmentPromotionPlan(root,ledger,task,amendments,next)
    : await approvedPlan(root,ledger);
  if (ref === plan.releaseRef) return false;
  const candidate=await checkedCandidate(root,task,true);
  return offerParents(root,task,next,ref === plan.integrationRef) &&
    gitText(root,['rev-parse',next + '^{tree}']) === candidate.tree;
}

// Commits that lie between the integration tip and a work branch's base must be integration history or a
// commit that a ledger of this repository settled: a task that audited them, whose checked candidate is
// the commit's tree. Anything else reached the branch without intake, measurement or audit.
export async function unauditedBase(root,head,integrationTip) {
  const listed=gitText(root,['rev-list',head,'--not',integrationTip]);
  const commits=listed ? listed.split('\n') : [];
  if (commits.length>1000) return {count:commits.length,commits:commits.slice(0,1),tooMany:true};
  const open=new Set(commits);
  if (!open.size) return {count:0,commits:[],accepted:[]};
  const accepted=new Map();
  let names=[];
  try { names=(await readdir(controllerDir(root))).filter(n=>/^\d{12}$/u.test(n)).sort().reverse(); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  for (const name of names) {
    if (!open.size) break;
    let ledger;
    try { ledger=JSON.parse(await readFile(join(controllerDir(root),name,'ledger.json'))); } catch { continue; }
    if (ledger.revision!==Number(name) || !Array.isArray(ledger.tasks)) continue;
    // A commit the user named as evidence when closing a ledger is accounted for by that record (it exists and was on the ledger's branch
    // or in the integration history when it was named). Only those commits: any other commit on the branch is still unaudited.
    for (const c of closedEvidence(ledger)) if (open.delete(c)) {
      // A deferred order closed through the ledger that owes it: the record is the deferred order's own, not the carrier's.
      const own=(Array.isArray(ledger.owedClosed) ? ledger.owedClosed : []).find(row=>Array.isArray(row?.evidence) && row.evidence.includes(c) && !ledger.closed?.evidence?.includes(c));
      accepted.set(c,{commit:c,campaign:own?.campaign ?? ledger.campaign,reason:own?.reason ?? ledger.closed?.reason,at:own?.at ?? ledger.closed?.at});
    }
    for (const task of ledger.tasks) {
      // A candidate that passed both judges and the merge check before the ledger was closed stays a commit a task audited (decision 134).
      const offered=task.state===closedState && task.closed?.from==='POLITRUK_PASS' && task.offer?.merge;
      if (task.state!=='DONE' && !offered) continue;
      const hit=[task.merged,task.offer?.proposal,...(offered ? [task.offer.merge] : [])].filter(c=>open.has(c));
      if (!hit.length) continue;
      let candidate;
      try { candidate=await checkedCandidate(root,task,true); } catch { continue; }
      for (const c of hit) if (gitText(root,['rev-parse',c+'^{tree}'])===candidate.tree) open.delete(c);
    }
  }
  const left=commits.filter(c=>open.has(c));
  return {count:left.length,commits:left,accepted:[...accepted.values()]};
}

// The close records of the other ledgers whose evidence commits this work copy's head holds: begin, status and the reports show them.
export async function earlierClosed(root,campaign) {
  let names=[];
  try { names=(await readdir(controllerDir(root))).filter(n=>/^\d{12}$/u.test(n)).sort().reverse(); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  const seen=new Set(),found=[];
  const at=gitText(root,['rev-parse','HEAD']);
  for (const name of names) {
    let ledger;
    try { ledger=JSON.parse(await readFile(join(controllerDir(root),name,'ledger.json'))); } catch { continue; }
    if (seen.has(ledger.campaign)) continue;
    seen.add(ledger.campaign);
    // Each commit is named with the record that holds it: the ledger's own close, or the close of a deferred order it carried.
    // The newest ledger's own close is shown by its status; its deferred-order closes are shown here.
    const rows=[...(ledger.campaign===campaign ? [] : [{campaign:ledger.campaign,row:ledger.closed}]),
      ...(Array.isArray(ledger.owedClosed) ? ledger.owedClosed : []).map(row=>({campaign:row?.campaign ?? ledger.campaign,row}))];
    for (const {campaign:from,row} of rows) for (const c of closedEvidence({closed:row})) if (!found.some(f=>f.commit===c) && command('git',['merge-base','--is-ancestor',c,at],root).status===0)
      found.push({commit:c,campaign:from,reason:row?.reason,at:row?.at});
  }
  return found;
}

// The evidence commits a ledger's close record names (full object names only).
export function closedEvidence(ledger) {
  const rows=[ledger?.closed,...(Array.isArray(ledger?.owedClosed) ? ledger.owedClosed : [])];
  const list=rows.flatMap(row=>Array.isArray(row?.evidence) ? row.evidence : []);
  return list.filter(c=>/^[a-f0-9]{40,64}$/u.test(c));
}

// A branch end above the ledger's own end that is only commits the close record names as evidence: the work the user did by hand
// where the ledger stopped. The finished tasks of that ledger are then verified and finished from there.
export function endsAboveLedger(root,ledger,source) {
  const evidence=new Set(closedEvidence(ledger));
  if (!evidence.size || !/^[a-f0-9]{40,64}$/u.test(source ?? '')) return false;
  if (command('git',['merge-base','--is-ancestor',ledger.head,source],root).status!==0) return false;
  const above=gitText(root,['rev-list',source,'--not',ledger.head]).split('\n').filter(Boolean);
  return above.length>0 && above.every(c=>evidence.has(c));
}

// True when a ledger of this repository recorded this commit as the end of this branch: the standing order's own
// branch, which a moved integration tip does not make a stale base.
export async function endsOrderBranch(root,head,ref) {
  let names=[];
  try { names=(await readdir(controllerDir(root))).filter(n=>/^\d{12}$/u.test(n)); }
  catch (error) { if (error.code!=='ENOENT') throw error; return false; }
  for (const name of names) {
    let ledger;
    try { ledger=JSON.parse(await readFile(join(controllerDir(root),name,'ledger.json'))); } catch { continue; }
    if (ledger.revision===Number(name) && ledger.head===head && ledger.ref===ref) return true;
  }
  return false;
}

export function refuseEmptyClose(ledger) {
  if (ledger?.closed && !ledger.tasks.some(t=>t.state==='DONE'))
    throw refusal('FALLBACK-CLOSED-EMPTY', 'STATE', '이 지시는 사용자 정리로 닫혀 검증할 기능이 없습니다', {
      cause: `원장 ${ledger.campaign.slice(0,12)}의 과업이 모두 명령줄로 정리됐고(${ledger.closed.reason}) 끝난 과업이 하나도 없습니다`, next: '새 지시를 begin으로 시작하세요.' });
}

export async function completedCampaign(root,state,tree,source,say=false) {
  const ledger = await latest(root);
  if (!ledger?.plan || ledger.plan.task !== state.task || ledger.tasks.some(t=>!finishedTask(t))) {
    const open=ledger?.plan?.task===state.task ? ledger.tasks.filter(t=>!finishedTask(t)) : [];
    throw refusal('FALLBACK-CAMPAIGN-INCOMPLETE', 'STATE', '현재 지시의 네 단계 원장 완료 기록이 필요합니다', {
      cause: `${open.length ? '원장의 과업 ' + open.map(t=>t.id + '(' + t.state + ')').join(', ') + '이 끝나지 않았습니다' : '가장 최근 원장이 이 과업의 지시가 아닙니다'}`,
      next: open.length ? 'execute로 원장을 끝까지 실행하거나 gosplan status로 확인하세요.' : 'gosplan status로 원장을 확인하고 이 과업의 지시를 발령하세요.' });
  }
  // A ledger the user closed with nothing finished in it has no work to verify or report (decision 134).
  refuseEmptyClose(ledger);
  if (source && source !== ledger.head && !endsAboveLedger(root,ledger,source)) {
    const above=/^[a-f0-9]{40,64}$/u.test(source) && command('git',['merge-base','--is-ancestor',ledger.head,source],root).status===0
      ? gitText(root,['rev-list',source,'--not',ledger.head]).split('\n').filter(Boolean).filter(c=>!closedEvidence(ledger).includes(c)) : undefined;
    throw refusal('FALLBACK-CAMPAIGN-INCOMPLETE', 'STATE', '현재 지시의 네 단계 원장 완료 기록이 필요합니다', {
      cause: `${above
        ? '브랜치 끝 ' + source.slice(0,12) + '이 원장 끝 ' + ledger.head.slice(0,12) + ' 위에 원장의 근거로 적히지 않은 커밋 ' + above.length + '개(' + above.slice(0,3).map(c=>c.slice(0,12)).join(', ') + ')를 두고 있습니다'
        : '브랜치 끝 ' + String(source).slice(0,12) + '이 원장의 끝 ' + ledger.head.slice(0,12) + '과 다릅니다'}`,
      next: ledger.closed ? 'lubyanka ledger <Git 루트> close --campaign ' + ledger.campaign.slice(0,12) + ' --add-evidence <커밋> --reason "<사유>"로 그 커밋을 근거로 더하거나, 원장 끝의 브랜치에서 다시 시험하세요.' : '원장 끝의 브랜치에서 다시 시험하세요.' });
  }
  const {integrationRef} = await approvedPlan(root,ledger);
  const settled=await verifySettlements(root,ledger,integrationRef,state.head);
  // Where the branch ends on the evidence commits of a closed ledger, the candidate is that end.
  const head=source && source !== ledger.head ? source : settled;
  if (gitText(root,['rev-parse',head + '^{tree}']) !== tree) throw refusal('FALLBACK-CAMPAIGN-TREE', 'STATE', '완료한 원장과 제품 시험 후보가 다릅니다.', { cause: '원장이 끝낸 트리가 제품 시험에 쓴 후보의 트리와 다릅니다.', next: `${status}로 원장의 마지막 커밋을 확인하고, 그 커밋의 트리로 제품 시험을 다시 하세요.` });
  // The commits of other closed ledgers this branch holds on the strength of their close records are named in the report.
  let accepted=[];
  if (typeof state.baseline==='string' && state.baseline) { try { accepted=(await unauditedBase(root,head,state.baseline)).accepted ?? []; } catch { accepted=[]; } }
  // Where the branch ends on a closed ledger's own branch, the place that checks it says which record it took and that nobody confirmed it (decision 136).
  if (say) {
    if (ledger.closed) process.stderr.write(closedNote + ' · 원장 ' + ledger.campaign.slice(0,12) + ' · 사유: ' + ledger.closed.reason + '\n');
    if (accepted.length) process.stderr.write(acceptedNote(accepted) + '\n');
  }
  return {campaign:ledger.campaign,head,task:ledger.plan.task,revision:ledger.revision,...closedOutput(ledger),...acceptedOutput(accepted)};
}

// A replacement starts on the last accepted commit. Its carried rows still belong
// to their original, immutable revision and retain both independent signatures.
export async function verifySettlements(root,ledger,integrationRef,base) {
  let head=base;
  const done=ledger.tasks.filter(t=>t.state==='DONE');
  const carried=ledger.carry?.ids ?? [];
  if (ledger.carry) {
    const {revision,digest}=ledger.carry;
    if (!Number.isSafeInteger(revision) || revision<1 || revision>=ledger.inputRevision) throw refusal('FALLBACK-CARRY-REVISION', 'INTEGRITY', '재발령 원장 판본 오류', { cause: '재발령 원장이 가리키는 앞 원장의 판본이 올바르지 않습니다.', next: restore });
    const bytes=await readFile(join(recordDir(root,revision),'ledger.json'));
    if (hash(bytes)!==digest) throw refusal('FALLBACK-CARRY-DIGEST', 'INTEGRITY', '재발령 원장 지문 오류', { cause: '앞 원장 파일의 지문이 재발령 원장이 적은 값과 다릅니다.', next: restore });
    const prior=readFormat('ledger',JSON.parse(bytes),join(recordDir(root,revision),'ledger.json')).value;
    if (prior.ref!==ledger.ref || prior.head!==base || prior.revision!==revision) throw refusal('FALLBACK-CARRY-BASE', 'INTEGRITY', '재발령 기준 커밋 오류', { cause: '앞 원장의 브랜치·커밋·판본이 재발령 원장의 기록과 다릅니다.', next: restore });
    await verifySettlements(root,prior,integrationRef,prior.originHead ?? prior.plan.head);
    for (const id of carried) {
      const before=prior.tasks.find(t=>t.id===id && t.state==='DONE');
      const after=done.find(t=>t.id===id);
      if (!before || !after || ['merged','winner','token','lockHash','rawHash','head'].some(k=>before[k]!==after[k])) throw refusal('FALLBACK-CARRY-SIGNATURE', 'INTEGRITY', '이전 채택 서명이 다릅니다.', { cause: '앞 원장에서 채택한 과업의 서명 값이 이어받은 기록과 다릅니다.', next: restore });
      await checkedCandidate(root,after,true);
    }
  }
  const ids=ledger.settlements ?? done.map(t=>t.id);
  const all=[...carried,...ids];
  if (new Set(all).size!==all.length || all.length!==done.length || done.some(t=>!all.includes(t.id))) throw refusal('FALLBACK-SETTLEMENT-ORDER', 'INTEGRITY', '채택 순서의 태스크가 다릅니다.', { cause: '채택 순서 목록이 끝난 과업 목록과 맞지 않습니다.', next: restore });
  for (const id of ids) {
    const task=done.find(t=>t.id===id);
    const candidate = await checkedCandidate(root,task,true);
    if (task.head !== head || task.merged !== task.offer.merge ||
        !offerParents(root,task,task.merged,ledger.ref === integrationRef) ||
        gitText(root,['rev-parse',task.merged + '^{tree}']) !== candidate.tree) throw refusal('FALLBACK-SETTLEMENT-HISTORY', 'INTEGRITY', '완료 후보 이력이 일치하지 않습니다.', { cause: '채택한 커밋의 부모·트리가 후보와 맞지 않습니다.', next: restore });
    head = task.merged;
  }
  if (head!==ledger.head) throw refusal('FALLBACK-SETTLEMENT-HEAD', 'INTEGRITY', '채택 이력과 최종 커밋이 다릅니다.', { cause: '채택 이력을 따라간 끝 커밋이 원장의 마지막 커밋과 다릅니다.', next: restore });
  return head;
}

export async function recover(root,start) {
  const ledger = await latest(root,{repairInvalidStop:true});
  const cancellation=await cancelled(root,ledger?.plan?.task);
  if (cancellation) return cancellation;
  const task = selectTask(ledger);
  if (!task) throw refusal('FALLBACK-NO-RESERVATION-TASK', 'STATE', '회수할 실행 예약이 없습니다', { cause: '원장에 남은 과업이 없습니다.', next: 'gosplan status로 원장의 상태를 확인하세요.' });
  if (task.state==='PURGING') {
    const priors=await signedRows(root,task.priorRecord,'anti_priors.json');
    return finishPurge(root,ledger,task,priors);
  }
  const reservation=task.politruk?.status==='RUNNING' ? task.politruk : task.worker;
  if (!['RUNNING','CHECKING_ABORT'].includes(reservation?.status) || !Number.isSafeInteger(reservation.pid) || reservation.pid<1)
    throw refusal('FALLBACK-NO-RESERVATION', 'STATE', '회수할 실행 예약이 없습니다', {
      cause: `과업 ${task.id}은(는) ${task.waiting ? `다른 제공자의 응답을 기다리는 중이고(${waitedWords(task.waiting.since)})` : task.providerRefusal ? `제공자를 쓸 수 없어 멈춰 있고(${String(task.providerRefusal.reason ?? '').replace(/\s+/gu,' ').slice(0,300)})` : `상태 ${task.state}이며`} 실행 중인 워커나 감찰이 없습니다.`,
      next: task.waiting || task.providerRefusal ? (task.waiting ? 'execute를 다시 실행해 이어 가세요(제공자가 돌아온 뒤).' : 'execute를 다시 실행해 이어 가세요(사용자가 원인을 고친 뒤).') : 'gosplan status로 상태를 확인하고, 이어 갈 일이면 execute를 실행하세요.',
    });
  const found=leaseProcess(reservation.pid,reservation.started,start);
  if (found!=='alive') {
    const fault=await workerFault(root,ledger,task,{code:'ESRCH',pid:reservation.pid});
    // Where the process cannot be looked at (another user's, or ps is not allowed) it does not count as running (decision 74).
    return found==='unknown' && fault && typeof fault==='object' ? {...fault,warnings:['과업 '+task.id+'의 실행 예약(pid '+reservation.pid+')이 지금도 도는지 확인할 수 없어(다른 사용자의 프로세스이거나 ps를 쓸 수 없음) 실행 중으로 보지 않았습니다.']} : fault;
  }
  return {status:'pending',id:task.id,state:task.state,reason:'실행 프로세스가 활성 상태입니다 · 원인: 과업 '+task.id+'의 워커나 감찰(pid '+reservation.pid+')이 지금 돌고 있습니다. 다음: 그 실행이 끝나기를 기다린 뒤 execute를 다시 실행하세요. 멈춘 프로세스이면 그 프로세스를 직접 끝낸 뒤 다시 실행하세요.'};
}
