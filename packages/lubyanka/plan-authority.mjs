import {cancelled} from './src/core/control/halt.mjs';
import { approvedIntake } from './intake.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gitText } from './src/core/shared/lab.mjs';
import { baseFile } from './gosplan.mjs';
import { readRegularFile, resolveDocument } from './src/core/shared/lifecycle.mjs';
import { hash, json, loadState, readProject, save, stateDir } from './src/core/shared/project.mjs';
import { requireHooks } from './hooks.mjs';
import { read as readFormat } from './src/core/shared/formats.mjs';
import { SAME, refusal } from './src/core/shared/refusal.mjs';

export const reread = '자아비판문 전문을 다시 읽고 begin부터 시작하세요.';
const resumeNext = root => `lubyanka begin ${root} <같은 사용자 지시 파일> --resume으로 이어 가세요.`;
const restartNext = root => `lubyanka begin ${root} <사용자 지시 파일>로 새 과업을 시작하세요.`;

async function readAuthority(root, directory, checkPending) {
  const docs = await readProject(root);
  const state = await loadState(directory);
  if (checkPending && state.root === root && state.pendingRequest && !state.failed && !state.draftFailure)
    await checkPending(root,directory,state,docs);
  if (state.root !== root) throw refusal('AUTHORITY-OTHER-ROOT', 'STATE', `다른 경로에서 시작한 작업입니다 · 기록 ${state.root} · 현재 ${root}. ${reread}`, {
    cause: SAME, next: `이 경로에서 ${restartNext(root)} 기록한 경로(${state.root})에서 이어 가려면 그 경로로 같은 명령을 실행하세요.`,
  });
  if (state.failed) throw refusal('AUTHORITY-PHASE-FAILED', 'STATE', `${state.failed.phase} 시험을 통과하지 못했습니다 · 증거 ${state.failed.filename}. ${reread}`, {
    cause: SAME, next: resumeNext(root),
  });
  if (state.draftFailure) throw refusal('AUTHORITY-DRAFT-RECHECK', 'STATE', `보고 초안이 재검증 대상입니다 · 근거 ${state.draftFailure.filename}. ${reread}`, {
    cause: SAME, next: resumeNext(root),
  });
  return { docs, state };
}

function assertHashes(expected,actual) {
  if (!isDeepStrictEqual(expected,actual)) {
    const changed = [...new Set([...Object.keys(expected ?? {}), ...Object.keys(actual)])].filter(path => expected?.[path] !== actual[path]);
    throw refusal('AUTHORITY-DOCUMENTS-CHANGED', 'STATE', `착수 뒤 필수 문서가 바뀌었습니다 · ${changed.join(', ')}. ${reread}`, {
      cause: SAME, next: `사용자가 승인하지 않은 변경이면 ${changed.join(', ')}를 되돌리세요. 승인한 변경이면 lubyanka begin <Git 루트> <같은 사용자 지시 파일> --resume으로 바뀐 문서를 기준으로 이어 가세요.`,
    });
  }
}

export async function current(root, directory, checkPending) {
  const authority=await readAuthority(root,directory,checkPending);
  assertHashes(authority.state.hashes,authority.docs.hashes);
  return authority;
}

const recordChanged = (state, phase) => refusal('AUTHORITY-RECORD-CHANGED', 'INTEGRITY', `${phase} 시험 기록이 바뀌었습니다. 다시 검증하세요.`, {
  cause: SAME, next: `lubyanka verify ${state.root} ${phase}로 ${phase} 시험을 다시 검증하세요. 이전 기록은 새 검증이 통과해야 대체됩니다.`,
});

export async function receiptFor(directory, state, phase) {
  if (state.pendingRequest?.kind === 'verify' && state.pendingRequest.phase === phase)
    throw refusal('AUTHORITY-VERIFY-PENDING', 'STATE', '접수한 재검측이 진행 중입니다.', {
      cause: SAME, next: `lubyanka verify ${state.root} ${phase}를 같은 인자로 다시 실행해 접수한 재검측을 끝내세요.`,
    });
  const receipt = state.receipts[phase];
  const filename = `evidence-${state.task}-${phase}.json`;
  if (!receipt || receipt.filename !== filename) {
    throw refusal('AUTHORITY-NO-RECEIPT', 'STATE', `${phase} 시험의 통과 기록이 없습니다.`, {
      cause: SAME, next: `lubyanka verify ${state.root} ${phase}로 ${phase} 시험을 먼저 통과하세요.`,
    });
  }
  const content = await readFile(join(directory, filename));
  // A record whose bytes no longer match the receipt was altered: say so before judging its format.
  if (hash(content) !== receipt.evidenceHash) throw recordChanged(state, phase);
  const evidence = readFormat('evidence', json(content, filename), join(directory, filename)).value;
  if (hash(content) !== receipt.evidenceHash || evidence.task !== state.task || evidence.phase !== phase ||
      evidence.tree !== receipt.tree || evidence.verdict?.status !== 'pass') {
    throw recordChanged(state, phase);
  }
  return { ...receipt, evidence };
}

// Bind the immutable orders and the original Git base to the independent plan receipt.
export async function approvedPlan(root, ledger) {
  const directory = stateDir(root);
  return planFor(root,ledger,directory,await current(root,directory));
}

async function planFor(root,ledger,directory,{state,docs}) {
  if (await cancelled(root,state.task)) throw refusal('AUTHORITY-CANCELLED', 'STATE', '사용자가 취소한 과업입니다.', {
    cause: SAME, next: restartNext(root),
  });
  await requireHooks(root, directory);
  const receipt = await receiptFor(directory, state, 'plan');
  const base = ledger.originHead ?? ledger.tasks[0].head ?? ledger.head;
  const original = hash(state.instruction);
  const numbered = ledger.tasks.length === 1 && hash('1. ' + state.instruction) === ledger.digests['orders.md'];
  const intake = state.intakeVersion ? approvedIntake(state) : null;
  const matches = intake ? ledger.intakeSeal===intake.seal && receipt.evidence.intakeSeal===intake.seal &&
    hash(intake.record.mapped.orders)===ledger.digests['orders.md'] : original === ledger.digests['orders.md'] || numbered;
  if (state.kind !== 'development' || ledger.ref !== 'refs/heads/' + state.branch ||
      state.head !== base || receipt.parent !== base || receipt.evidence.parent !== base ||
      receipt.tree !== gitText(root,['rev-parse',base + '^{tree}']) ||
      !matches) {
    throw refusal('AUTHORITY-PLAN-MISMATCH', 'STATE', '승인한 개발 계획과 고스플란의 원문 또는 기준 커밋이 다릅니다.', {
      cause: SAME, next: `이 지시를 승인받은 계획의 원문과 기준 커밋(${String(base).slice(0, 8)})에서 다시 발령하세요. 계획이나 지시가 바뀌었다면 ${restartNext(root)}`,
    });
  }
  const binding = {task:state.task, head:base, instruction:original, receipt:receipt.evidenceHash, ...(intake ? {intakeSeal:intake.seal} : {})};
  if (ledger.plan && !isDeepStrictEqual(ledger.plan, binding)) {
    throw refusal('AUTHORITY-PLAN-CHANGED', 'INTEGRITY', '배차 때 승인한 계획이 변경되었습니다.', {
      cause: SAME, next: `계획을 배차 때 상태로 되돌리세요. 되돌릴 수 없으면 ${restartNext(root)}`,
    });
  }
  // The host names its release branch. Hosts adopted before this setting keep main.
  return {binding, integrationRef:'refs/heads/' + docs.config.integrationBranch,
    releaseRef:'refs/heads/' + (docs.config.releaseBranch ?? 'main')};
}

async function amendmentAuthority(root,ledger,task,amendments,commit,settled) {
  const directory=stateDir(root);
  const authority=await readAuthority(root,directory);
  const {state,docs}=authority;
  const previous=[], approved=[];
  for (const {path,sha256,text} of amendments) {
    if (hash(text)!==sha256 || hash(baseFile(root,commit,path))!==sha256)
      throw refusal('AUTHORITY-AMENDMENT-SEAL', 'INTEGRITY', `병합할 지침·계약의 봉인 지문이 다릅니다 · ${path}`, {
        cause: SAME, next: `${path}의 병합 커밋 내용이 제안 때 봉인한 것과 같은지 확인하고, 다르면 lubyanka settle <Git 루트> offer로 병합을 처음부터 다시 제안하세요.`,
      });
    if (settled) {
      const file=await resolveDocument(root,path);
      if (file.name!==path || hash((await readRegularFile(file.path,path)).content)!==sha256)
        throw refusal('AUTHORITY-AMENDMENT-WORKTREE', 'INTEGRITY', `작업 트리 지침·계약의 봉인 지문이 다릅니다 · ${path}`, {
          cause: SAME, next: `작업 트리의 ${path}를 병합 커밋 내용으로 되돌린 뒤 lubyanka settle <Git 루트> integrate를 다시 실행하세요.`,
        });
    }
    if (Object.hasOwn(state.hashes ?? {},path)) {
      previous.push([path,hash(baseFile(root,task.head,path))]);
      approved.push([path,sha256]);
    }
  }
  const before=Object.fromEntries(previous), after=Object.fromEntries(approved);
  const record={commit,before,after};
  const prior=state.rehashed?.find(row=>row.commit===commit);
  if (prior && (!settled || !isDeepStrictEqual(prior,record))) {
    throw refusal('AUTHORITY-REHASH-MISMATCH', 'INTEGRITY', '지침·계약 지문 재기록이 병합과 다릅니다.', {
      cause: SAME, next: 'task.json의 rehashed 기록이 병합 커밋과 맞는지 확인하세요. 맞출 수 없으면 lubyanka settle <Git 루트> offer로 병합을 처음부터 다시 제안하세요.',
    });
  }
  const expected={...state.hashes};
  for (const [path,sha256] of Object.entries(after)) {
    if (state.hashes[path] !== (prior ? sha256 : before[path]))
      throw refusal('AUTHORITY-DOCUMENTS-CHANGED', 'STATE', `착수 뒤 필수 문서가 바뀌었습니다 · ${path}. ${reread}`, {
        cause: SAME, next: `사용자가 승인하지 않은 변경이면 ${path}를 되돌리세요. 승인한 변경이면 lubyanka begin <Git 루트> <같은 사용자 지시 파일> --resume으로 바뀐 문서를 기준으로 이어 가세요.`,
      });
    if (settled || docs.hashes[path]===sha256) expected[path]=sha256;
  }
  assertHashes(expected,docs.hashes);
  return {directory,state,record,prior,plan:await planFor(root,ledger,directory,authority)};
}

// A prepared ref transaction can see the checked-out offer while the branch still points at its parent.
export async function amendmentPromotionPlan(root,ledger,task,amendments,commit) {
  return (await amendmentAuthority(root,ledger,task,amendments,commit,false)).plan;
}

export async function rehashAmendments(root,ledger,task,amendments,commit,checkOffer) {
  const {directory,state,record,prior,plan}=await amendmentAuthority(root,ledger,task,amendments,commit,true);
  checkOffer(plan);
  if (gitText(root,['symbolic-ref','HEAD'])!==ledger.ref || gitText(root,['rev-parse',ledger.ref])!==commit)
    throw refusal('AUTHORITY-REHASH-TIP', 'STATE', '원장 브랜치 끝의 병합만 지문을 다시 기록할 수 있습니다.', {
      cause: SAME, next: `원장 브랜치(${ledger.ref})를 체크아웃해 그 끝이 병합 커밋 ${String(commit).slice(0, 8)}인지 확인한 뒤 lubyanka settle <Git 루트> integrate를 다시 실행하세요.`,
    });
  if (!prior && Object.keys(record.after).length) {
    await save(directory,'task.json',{...state,hashes:{...state.hashes,...record.after},rehashed:[...(state.rehashed ?? []),record]});
  }
}

export async function requireDispatchPlan(root, ledger) {
  if (!ledger?.plan || gitText(root,['symbolic-ref','HEAD']) !== ledger.ref ||
      gitText(root,['rev-parse',ledger.ref]) !== ledger.head) {
    throw refusal('AUTHORITY-REDISPATCH', 'STATE', '현재 작업 브랜치에 승인된 계획으로 다시 배차하세요.', {
      cause: SAME, next: `원장 브랜치(${ledger?.ref ?? '원장의 브랜치'})를 체크아웃해 그 끝에서 lubyanka gosplan <Git 루트> prepare <지시 폴더>로 승인된 계획과 함께 다시 발령하세요.`,
    });
  }
  return approvedPlan(root, ledger);
}
