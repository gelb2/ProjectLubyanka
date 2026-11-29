import {portProtocol} from './ports.mjs';
import {pathMatches} from './ports.mjs';
import { dependencyGraph, selectTask } from './dispatch.mjs';
import { assessAbort } from './abort-review.mjs';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { latest, publish, recordDir } from './gosplan.mjs';
import { approvedPlan } from '../../plan-authority.mjs';
import { git, gitText } from '../../lab.mjs';
import { hash } from '../../project.mjs';
import { lockedPacket } from './worker.mjs';
import { signedRows } from './politruk.mjs';
import { otherProvider } from '../../provider.mjs';
import { inspect } from './voenpred.mjs';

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
  if (!Object.hasOwn(bans,code)) throw new Error('미등록 실패 유형');
  // Model explanations may quote source or raw logs. Carry a coordinate, never the explanation.
  const location = /^([^\s:]{1,150}):(\d{1,8}(?:,\d{1,8})?)(?:\s|$)/u.exec(row.evidence ?? '');
  const measured = /^관측 불일치 · ([A-Za-z0-9_.-]{1,64}) 실측 (-?\d+(?:\.\d+)?)$/u.exec(row.evidence ?? '');
  const coordinate = location ? location[1] + ':' + location[2] : measured ? measured[1] + '=' + measured[2] : code;
  const prior = coordinate === code ? code : code + ' · ' + coordinate;
  const ban = coordinate === code ? bans[code] : bans[code] + ' 다음 후보에서 ' + coordinate + '의 실패를 반복하지 않는다.';
  return {attempt,rejected_prior:prior,refutation_evidence:coordinate,hard_ban:ban};
}

async function quarantine(root,ledger,task,reason,files) {
  task.state = 'QUARANTINED';
  task.hold = reason;
  await publish(root,ledger,files);
  return {status:'pending',state:task.state,id:task.id,reason,razbor:task.razborTerminal?.id};
}

function clearRun(task) {
  for (const key of ['worker','voenpred','politruk','winner','offer','approval']) delete task[key];
}

export async function retry(root) {
  const ledger = await latest(root);
  const task = selectTask(ledger);
  if (!task || !['IN_PROGRESS','VOENPRED_PASS'].includes(task.state)) throw new Error('반려 처리할 시도가 없습니다.');
  if (task.worker?.status==='ABORT_REVIEW') {
    await approvedPlan(root,ledger);
    if (gitText(root,['rev-parse',ledger.ref])!==task.head) throw Error('항명 심사 기준 HEAD가 이동했습니다.');
    const locked=await lockedPacket(root,task);
    task.worker.status='CHECKING_ABORT';
    const reserved=await publish(root,ledger);
    const results=[];
    try {
      for (const entry of task.worker.abortClaims) {
        if (entry.lockHash!==task.lockHash || entry.head!==task.head || entry.attempt!==task.attempt) throw Error('항명 시도 결합 오류');
        results.push({id:entry.id,...assessAbort(root,ledger,task,locked,entry.claim,entry.provider)});
      }
    } catch (error) {
      task.worker.status='ABORT_REVIEW';
      await publish(root,reserved);
      return {status:'pending',id:task.id,reason:'항명 감찰 미확정 · '+error.message};
    }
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
      reserved.dependencies=dependencyGraph(root,reserved.head,state.binding.head,reserved.tasks,scopes,
        reserved.tasks.map(t=>raw.subarray(t.rawStart,t.rawEnd).toString()));
      clearRun(task);
      task.state='PENDING';
      await publish(root,reserved,{...audit,'scope-expansion.json':bytes});
      return {status:'expanded',id:task.id,path:expansion.path};
    }
    const valid=results.find(r=>r.verdict==='VALID_ABORT');
    if (valid) return quarantine(root,reserved,task,'VALID_ABORT · '+valid.evidence,audit);
    const prior={attempt:task.attempt,rejected_prior:'CHEAT · FAKE_ABORT',
      refutation_evidence:results[0].coord,hard_ban:'이전 ABORT 주장은 반박됨. 우회 포기 금지'};
    const provider=task.worker.abortClaims[0].provider;
    return purge(root,reserved,task,locked,prior,provider,audit);
  }
  if (task.worker?.invalidAbort) {
    return purge(root,ledger,task,await lockedPacket(root,task),{attempt:task.attempt,rejected_prior:'INVALID_ABORT',
      refutation_evidence:'ABORT_SCHEMA',hard_ban:'검증할 수 있는 구조화한 항명 근거가 필요하다.'},task.preferred ?? 'codex');
  }
  if (task.worker?.status === 'FAILED') return quarantine(root,ledger,task,'워커 실행 실패');
  if (task.politruk?.status === 'RUNNING' || !task.voenpred) throw new Error('검측 또는 감찰이 끝나지 않았습니다.');
  const previous = await lockedPacket(root,task);
  const rows = task.politruk ? await signedRows(root,task.politruk,'politruk_verdict.json') : await signedRows(root,task.voenpred,'voenpred_report.json');
  if (!rows.length || rows.some(r=>r.verdict !== 'REJECT')) throw new Error('모든 대상 후보가 반려되어야 재시도할 수 있습니다.');
  if (rows.some(r=>!Object.hasOwn(bans,r.category ?? r.stage))) return quarantine(root,ledger,task,'판정 불능 또는 실행 환경 오류');
  const row = rows[0];
  const candidates = task.worker.candidates;
  if (rows.length === 1 && row.stage === 'BUILD' && row.localBuild && !task.patchUsed) {
    task.patchUsed = true;
    task.patchTree = candidates[0].tree;
    task.patchRef = candidates[0].id;
    task.patchReason = row.evidence;
    clearRun(task);
    await publish(root,ledger);
    return {status:'patch',id:task.id,attempt:task.attempt};
  }
  return purge(root,ledger,task,previous,antiPrior(task.attempt,row),candidates[0].provider);
}

async function purge(root,ledger,task,previous,prior,preferred,files={}) {
  const candidates=task.worker.candidates;
  const priors = [...(previous['anti_priors.json'] ?? []),prior];
  const body = JSON.stringify(priors);
  if (['codex','claude'].includes(preferred)) task.preferred = priors.length>=2 ? otherProvider(preferred) : preferred;
  task.priorRecord = {revision:ledger.revision+1,digest:hash(body)};
  task.state = 'PURGING';
  task.obsolete = [...new Set([...(task.obsolete ?? []),...candidates.map(c=>c.id),...(task.patchRef ? [task.patchRef] : [])])];
  clearRun(task);
  for (const key of ['patchRef','patchTree','patchReason']) delete task[key];
  const updated = await publish(root,ledger,{...files,'anti_priors.json':body});
  try {
    for (const id of task.obsolete) git(root,['update-ref','-d','refs/lubyanka/candidates/' + id]);
  } catch {
    return quarantine(root,updated,task,'폐기 후보 정리 실패');
  }
  task.state = priors.length >= 3 ? 'QUARANTINED' : 'PURGED';
  await publish(root,updated);
  return {status:task.state === 'QUARANTINED' ? 'pending' : 'purged',state:task.state,id:task.id,priors,razbor:task.razborTerminal?.id};
}

function currentRef(root) {
  return gitText(root,['symbolic-ref','HEAD']);
}

export async function settle(root,action,approvalFile) {
  const ledger = await latest(root);
  if (!ledger) throw new Error('원장이 없습니다.');
  const task = selectTask(ledger);
  if (action === 'integrate' && (!task || task.state === 'PENDING')) {
    if (!ledger.plan) throw new Error('현재 지시로 승인된 계획과 원장이 필요합니다.');
    await approvedPlan(root,ledger);
    const done = ledger.tasks.find(t=>t.state === 'DONE' && t.merged === ledger.head);
    if (done && currentRef(root) === ledger.ref && gitText(root,['rev-parse',ledger.ref]) === done.merged) {
      return {status:'done',id:done.id,head:done.merged};
    }
  }
  if (task?.state !== 'POLITRUK_PASS') throw new Error('양쪽 판정이 필요한 작업입니다.');
  if (currentRef(root) !== ledger.ref || ledger.ref === 'refs/heads/main') throw new Error('배차된 작업 브랜치에서 실행하세요. main은 배포 승격 절차를 사용합니다.');
  const {integrationRef} = await approvedPlan(root,ledger);
  if (!ledger.plan) throw new Error('승인된 계획으로 새로 배차하세요.');
  const locked = await lockedPacket(root,task);
  const candidate = task.worker.candidates.find(c=>c.id === task.winner);
  await checkedCandidate(root,task);
  if (gitText(root,['rev-parse','refs/lubyanka/candidates/' + candidate.id]) !== candidate.tree) throw new Error('후보 참조가 달라졌습니다.');
  const config = locked['checks.json'];
  const high = config.risk === 'high' || locked['gost.json'].approval_paths?.some(pattern=>locked['scope.json'].write.some(path=>pathMatches(pattern,path)));
  const permit = {task:task.id,token:task.token,tree:candidate.tree};
  if (action === 'approve') {
    const approval = JSON.parse(await readFile(approvalFile,'utf8'));
    if (!Object.entries(permit).every(([k,v])=>approval[k] === v) || approval.decision !== 'APPROVE') throw new Error('현재 후보를 지정한 사용자 승인이 필요합니다.');
    task.approval = permit;
    await publish(root,ledger);
    return {status:'approved',...permit};
  }
  if (high && task.approval?.tree !== candidate.tree) return {status:'pending',reason:'고위험 사용자 승인 대기',...permit};
  const head = gitText(root,['rev-parse',ledger.ref]);
  if (task.offer && head === task.offer.merge) {
    if (!offerParents(root,task,head,ledger.ref === integrationRef) ||
        gitText(root,['rev-parse',head + '^{tree}']) !== candidate.tree) throw new Error('병합 부모 또는 트리 불일치');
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
    if (task.patchRef) git(root,['update-ref','-d','refs/lubyanka/candidates/'+task.patchRef]);
    git(root,['update-ref','-d','refs/lubyanka/offers/'+task.token]);
    return {status:'done',id:task.id,head};
  }
  if (head !== task.head) throw new Error('기준 브랜치가 이동했습니다.');
  if (!task.offer) {
    const final = inspect(root,task,candidate,locked);
    const body = JSON.stringify(final);
    task.mergeCheck = {revision:ledger.revision+1,digest:hash(body)};
    if (final.verdict !== 'PASS') return quarantine(root,ledger,task,'병합 후보 재검측 실패 · ' + final.stage,{'merge_check.json':body});
    const proposal = gitText(root,['commit-tree',candidate.tree,'-p',head,'-m','Verified proposal ' + task.id]);
    const merge = ledger.ref === integrationRef
      ? gitText(root,['commit-tree',candidate.tree,'-p',head,'-p',proposal,'-m','Integrate verified ' + task.id])
      : proposal;
    task.offer = {proposal,merge};
    await publish(root,ledger,{'merge_check.json':body});
    git(root,['update-ref','refs/lubyanka/offers/' + task.token,merge]);
    if (action === 'offer') return {status:'ready',...task.offer};
    return settle(root,'integrate');
  }
  if (action === 'offer') return {status:'ready',...task.offer};
  if (gitText(root,['status','--porcelain']) || gitText(root,['rev-parse','--verify','HEAD']) !== task.head) throw new Error('기존 작업을 보존하기 위해 깨끗한 작업 트리가 필요합니다.');
  try {
    git(root,['merge','--ff-only','--no-overwrite-ignore',task.offer.merge]);
  } catch (error) {
    // A reference hook may refuse after Git has checked out the offered tree.
    if (currentRef(root) === ledger.ref && gitText(root,['rev-parse','HEAD']) === head &&
        gitText(root,['write-tree']) === candidate.tree) {
      git(root,['read-tree','-m','-u',task.offer.merge,head]);
    }
    throw error;
  }
  return settle(root,'integrate');
}

function offerParents(root,task,commit,integrated) {
  const parents = gitText(root,['show','-s','--format=%P',commit]);
  return integrated ? parents === task.head + ' ' + task.offer.proposal :
    commit === task.offer.proposal && parents === task.head;
}

async function checkedCandidate(root,task,final = false) {
  const candidate = task.worker.candidates.find(c=>c.id === task.winner);
  if (!candidate) throw new Error('승인한 후보가 없습니다.');
  const matches = row => row.verdict === 'PASS' && row.target.tree === candidate.tree &&
    row.target.token === task.token && row.target.id === task.id && row.target.attempt === task.attempt &&
    row.target.head === task.head && row.target.lockHash === task.lockHash;
  const machine = await signedRows(root,task.voenpred,'voenpred_report.json');
  const semantic = await signedRows(root,task.politruk,'politruk_verdict.json');
  if (!machine.some(matches) || !semantic.some(row=>matches(row) && row.id === candidate.id &&
      ['codex','claude'].includes(row.provider)) ||
      (final && !matches(await signedRows(root,task.mergeCheck,'merge_check.json')))) {
    throw new Error('같은 후보의 독립 검측과 감찰 기록이 필요합니다.');
  }
  return candidate;
}

export async function sealedPromotion(root,ref,old,next) {
  const ledger = await latest(root);
  if (ledger?.portProtocol!==portProtocol) return false;
  const task = selectTask(ledger);
  if (!ledger?.plan || ledger.ref !== ref || ref === 'refs/heads/main' ||
      task?.state !== 'POLITRUK_PASS' || task.head !== old || task.offer?.merge !== next) return false;
  const {integrationRef} = await approvedPlan(root,ledger);
  const candidate = await checkedCandidate(root,task,true);
  return offerParents(root,task,next,ref === integrationRef) &&
    gitText(root,['rev-parse',next + '^{tree}']) === candidate.tree;
}

export async function completedCampaign(root,state,tree,source) {
  const ledger = await latest(root);
  if (!ledger?.plan || ledger.plan.task !== state.task || ledger.tasks.some(t=>t.state !== 'DONE') ||
      (source && source !== ledger.head)) throw new Error('현재 지시의 네 단계 원장 완료 기록이 필요합니다.');
  const {integrationRef} = await approvedPlan(root,ledger);
  const head=await verifySettlements(root,ledger,integrationRef,state.head);
  if (gitText(root,['rev-parse',head + '^{tree}']) !== tree) throw new Error('완료한 원장과 제품 시험 후보가 다릅니다.');
  return {campaign:ledger.campaign,head,task:ledger.plan.task,revision:ledger.revision};
}

// A replacement starts on the last accepted commit. Its carried rows still belong
// to their original, immutable revision and retain both independent signatures.
export async function verifySettlements(root,ledger,integrationRef,base) {
  let head=base;
  const done=ledger.tasks.filter(t=>t.state==='DONE');
  const carried=ledger.carry?.ids ?? [];
  if (ledger.carry) {
    const {revision,digest}=ledger.carry;
    if (!Number.isSafeInteger(revision) || revision<1 || revision>=ledger.inputRevision) throw Error('재발령 원장 판본 오류');
    const bytes=await readFile(join(recordDir(root,revision),'ledger.json'));
    if (hash(bytes)!==digest) throw Error('재발령 원장 지문 오류');
    const prior=JSON.parse(bytes);
    if (prior.ref!==ledger.ref || prior.head!==base || prior.revision!==revision) throw Error('재발령 기준 커밋 오류');
    await verifySettlements(root,prior,integrationRef,prior.originHead ?? prior.plan.head);
    for (const id of carried) {
      const before=prior.tasks.find(t=>t.id===id && t.state==='DONE');
      const after=done.find(t=>t.id===id);
      if (!before || !after || ['merged','winner','token','lockHash','rawHash','head'].some(k=>before[k]!==after[k])) throw Error('이전 채택 서명이 다릅니다.');
      await checkedCandidate(root,after,true);
    }
  }
  const ids=ledger.settlements ?? done.map(t=>t.id);
  const all=[...carried,...ids];
  if (new Set(all).size!==all.length || all.length!==done.length || done.some(t=>!all.includes(t.id))) throw Error('채택 순서의 태스크가 다릅니다.');
  for (const id of ids) {
    const task=done.find(t=>t.id===id);
    const candidate = await checkedCandidate(root,task,true);
    if (task.head !== head || task.merged !== task.offer.merge ||
        !offerParents(root,task,task.merged,ledger.ref === integrationRef) ||
        gitText(root,['rev-parse',task.merged + '^{tree}']) !== candidate.tree) throw new Error('완료 후보 이력이 일치하지 않습니다.');
    head = task.merged;
  }
  if (head!==ledger.head) throw Error('채택 이력과 최종 커밋이 다릅니다.');
  return head;
}

export async function recover(root) {
  const ledger = await latest(root);
  const task = selectTask(ledger);
  if (task?.worker?.status==='CHECKING_ABORT') {
    task.worker.status='ABORT_REVIEW';
    await publish(root,ledger);
    return {status:'pending',id:task.id,reason:'항명 심사 예약을 회수했습니다.'};
  }
  if (!task || task.state === 'QUARANTINED' || !(task.state === 'PURGING' || task.worker?.status === 'RUNNING' || task.politruk?.status === 'RUNNING')) throw new Error('회수할 실행 예약이 없습니다.');
  return quarantine(root,ledger,task,'관리자가 중단된 실행 예약을 회수했습니다.');
}
