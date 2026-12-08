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

export const reread = '자아비판문 전문을 다시 읽고 begin부터 시작하세요.';

async function readAuthority(root, directory, checkPending) {
  const docs = await readProject(root);
  const state = await loadState(directory);
  if (checkPending && state.root === root && state.pendingRequest && !state.failed && !state.draftFailure)
    await checkPending(root,directory,state,docs);
  if (state.root !== root) throw new Error(`다른 경로에서 시작한 작업입니다 · 기록 ${state.root} · 현재 ${root}. ${reread}`);
  if (state.failed) throw new Error(`${state.failed.phase} 시험을 통과하지 못했습니다 · 증거 ${state.failed.filename}. ${reread}`);
  if (state.draftFailure) throw new Error(`보고 초안이 재검증 대상입니다 · 근거 ${state.draftFailure.filename}. ${reread}`);
  return { docs, state };
}

function assertHashes(expected,actual) {
  if (!isDeepStrictEqual(expected,actual)) {
    const changed = [...new Set([...Object.keys(expected ?? {}), ...Object.keys(actual)])].filter(path => expected?.[path] !== actual[path]);
    throw new Error(`착수 뒤 필수 문서가 바뀌었습니다 · ${changed.join(', ')}. ${reread}`);
  }
}

export async function current(root, directory, checkPending) {
  const authority=await readAuthority(root,directory,checkPending);
  assertHashes(authority.state.hashes,authority.docs.hashes);
  return authority;
}

export async function receiptFor(directory, state, phase) {
  if (state.pendingRequest?.kind === 'verify' && state.pendingRequest.phase === phase)
    throw Error('접수한 재검측이 진행 중입니다.');
  const receipt = state.receipts[phase];
  const filename = `evidence-${state.task}-${phase}.json`;
  if (!receipt || receipt.filename !== filename) throw new Error(`${phase} 시험의 통과 기록이 없습니다.`);
  const content = await readFile(join(directory, filename));
  // A record whose bytes no longer match the receipt was altered: say so before judging its format.
  if (hash(content) !== receipt.evidenceHash) throw new Error(`${phase} 시험 기록이 바뀌었습니다. 다시 검증하세요.`);
  const evidence = readFormat('evidence', json(content, filename), join(directory, filename)).value;
  if (hash(content) !== receipt.evidenceHash || evidence.task !== state.task || evidence.phase !== phase ||
      evidence.tree !== receipt.tree || evidence.verdict?.status !== 'pass') {
    throw new Error(`${phase} 시험 기록이 바뀌었습니다. 다시 검증하세요.`);
  }
  return { ...receipt, evidence };
}

// Bind the immutable orders and the original Git base to the independent plan receipt.
export async function approvedPlan(root, ledger) {
  const directory = stateDir(root);
  return planFor(root,ledger,directory,await current(root,directory));
}

async function planFor(root,ledger,directory,{state,docs}) {
  if (await cancelled(root,state.task)) throw Error('사용자가 취소한 과업입니다.');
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
    throw new Error('승인한 개발 계획과 고스플란의 원문 또는 기준 커밋이 다릅니다.');
  }
  const binding = {task:state.task, head:base, instruction:original, receipt:receipt.evidenceHash, ...(intake ? {intakeSeal:intake.seal} : {})};
  if (ledger.plan && !isDeepStrictEqual(ledger.plan, binding)) throw new Error('배차 때 승인한 계획이 변경되었습니다.');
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
      throw Error('병합할 지침·계약의 봉인 지문이 다릅니다 · '+path);
    if (settled) {
      const file=await resolveDocument(root,path);
      if (file.name!==path || hash((await readRegularFile(file.path,path)).content)!==sha256)
        throw Error('작업 트리 지침·계약의 봉인 지문이 다릅니다 · '+path);
    }
    if (Object.hasOwn(state.hashes ?? {},path)) {
      previous.push([path,hash(baseFile(root,task.head,path))]);
      approved.push([path,sha256]);
    }
  }
  const before=Object.fromEntries(previous), after=Object.fromEntries(approved);
  const record={commit,before,after};
  const prior=state.rehashed?.find(row=>row.commit===commit);
  if (prior && (!settled || !isDeepStrictEqual(prior,record))) throw Error('지침·계약 지문 재기록이 병합과 다릅니다.');
  const expected={...state.hashes};
  for (const [path,sha256] of Object.entries(after)) {
    if (state.hashes[path] !== (prior ? sha256 : before[path]))
      throw Error('착수 뒤 필수 문서가 바뀌었습니다 · '+path+'. '+reread);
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
    throw Error('원장 브랜치 끝의 병합만 지문을 다시 기록할 수 있습니다.');
  if (!prior && Object.keys(record.after).length) {
    await save(directory,'task.json',{...state,hashes:{...state.hashes,...record.after},rehashed:[...(state.rehashed ?? []),record]});
  }
}

export async function requireDispatchPlan(root, ledger) {
  if (!ledger?.plan || gitText(root,['symbolic-ref','HEAD']) !== ledger.ref ||
      gitText(root,['rev-parse',ledger.ref]) !== ledger.head) {
    throw new Error('현재 작업 브랜치에 승인된 계획으로 다시 배차하세요.');
  }
  return approvedPlan(root, ledger);
}
