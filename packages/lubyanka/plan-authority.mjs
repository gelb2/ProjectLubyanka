import {cancelled} from './src/core/control/halt.mjs';
import { approvedIntake } from './intake.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gitText } from './src/core/shared/lab.mjs';
import { hash, json, loadState, readProject, stateDir } from './src/core/shared/project.mjs';
import { requireHooks } from './hooks.mjs';

export const reread = '자아비판문 전문을 다시 읽고 begin부터 시작하세요.';

export async function current(root, directory, checkPending) {
  const docs = await readProject(root);
  const state = await loadState(directory);
  if (checkPending && state.root === root && state.pendingRequest && !state.failed && !state.draftFailure)
    await checkPending(root,directory,state,docs);
  if (state.root !== root) throw new Error(`다른 경로에서 시작한 작업입니다 · 기록 ${state.root} · 현재 ${root}. ${reread}`);
  if (state.failed) throw new Error(`${state.failed.phase} 시험을 통과하지 못했습니다 · 증거 ${state.failed.filename}. ${reread}`);
  if (state.draftFailure) throw new Error(`보고 초안이 재검증 대상입니다 · 근거 ${state.draftFailure.filename}. ${reread}`);
  if (!isDeepStrictEqual(state.hashes, docs.hashes)) {
    const changed = [...new Set([...Object.keys(state.hashes ?? {}), ...Object.keys(docs.hashes)])].filter(path => state.hashes?.[path] !== docs.hashes[path]);
    throw new Error(`착수 뒤 필수 문서가 바뀌었습니다 · ${changed.join(', ')}. ${reread}`);
  }
  return { docs, state };
}

export async function receiptFor(directory, state, phase) {
  if (state.pendingRequest?.kind === 'verify' && state.pendingRequest.phase === phase)
    throw Error('접수한 재검측이 진행 중입니다.');
  const receipt = state.receipts[phase];
  const filename = `evidence-${state.task}-${phase}.json`;
  if (!receipt || receipt.filename !== filename) throw new Error(`${phase} 시험의 통과 기록이 없습니다.`);
  const content = await readFile(join(directory, filename));
  const evidence = json(content, filename);
  if (hash(content) !== receipt.evidenceHash || evidence.task !== state.task || evidence.phase !== phase ||
      evidence.tree !== receipt.tree || evidence.verdict?.status !== 'pass') {
    throw new Error(`${phase} 시험 기록이 바뀌었습니다. 다시 검증하세요.`);
  }
  return { ...receipt, evidence };
}

// Bind the immutable orders and the original Git base to the independent plan receipt.
export async function approvedPlan(root, ledger) {
  const directory = stateDir(root);
  const {state, docs} = await current(root, directory);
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

export async function requireDispatchPlan(root, ledger) {
  if (!ledger?.plan || gitText(root,['symbolic-ref','HEAD']) !== ledger.ref ||
      gitText(root,['rev-parse',ledger.ref]) !== ledger.head) {
    throw new Error('현재 작업 브랜치에 승인된 계획으로 다시 배차하세요.');
  }
  return approvedPlan(root, ledger);
}
