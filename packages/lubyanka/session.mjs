#!/usr/bin/env node
import { devNull } from 'node:os';
import { readFileSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { command, git, gitText,runLab } from './src/core/shared/lab.mjs';
import {taskExecution,controlLease,admission,cancelled,drainedCancellation,recordCancellation} from './src/core/control/halt.mjs';
import { baseFile,latest } from './gosplan.mjs';
import { amendmentTokens, forgetCarry, openingPaths, readOpeningPaths } from './src/core/gosplan/intake.mjs';
import { noticeFor } from './src/core/gosplan/carry.mjs';
import { actionChoices, openingApproval } from './src/core/shared/pipeline-contract.mjs';
import {completedReport,mayCorrectFinish,rejectOverlappingRequest,finish as finishRecovered, verify as verifyCandidate} from './gate.mjs';
import {scenarioContract} from './src/core/sharashka/sharashka.mjs';
import {current,receiptFor} from './plan-authority.mjs';
import {isDeepStrictEqual} from 'node:util';
import {closedNote,finishedTask,selectTask} from './dispatch.mjs';
import { signedRows } from './politruk.mjs';
import { waitedWords } from './src/core/shared/provider.mjs';
import { sessionHooks } from './hooks.mjs';
import { hasWorktreeChanges, hash, readProject, stateDir } from './src/core/shared/project.mjs';

const entry = fileURLToPath(import.meta.url);
const cli = join(dirname(entry), 'managed.mjs');
const help =
  'For development call workflow begin first. Read tracked files with inspect. On scan the package drafts the applicable documentation before dispatch; check its proposed changes with the requirements. Submit scope and basis with scan, then the reviewed plan with plan, then execute. Only Sharashka edits product files. Quote pending questions to the user. When a scan reports NO_ASSUMPTIONS, tell the user that the scout found nothing to settle and request their approval. Show the proposed amendments, every path to be opened and every amendment token. The user writes the approval word followed by all those paths and tokens. Never approve on their behalf. When approve returns a pending revised draft, show its amendments and ask again for the new tokens. Report the verified task, commit and measurements.';
const tools = [
  {
    name: 'workflow',
    description: help,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['session', 'action'],
      properties: {
        session: { type: 'string' },
        action: {
          enum: ['begin', 'scan', 'approve', 'plan', 'execute', 'integrate', 'verify', 'finish', 'status'],
        },
        data: {
          type: 'object',
          description:
            'scan: {scope,basis:{contract},intake?}; scope maps TASK-01 etc. to {read,write,snapshots,intentional_constraints}. Each intentional constraint must quote that task verbatim. Set intake.kind to change for an existing behavior change. The tracked host GOST supplies verification commands. plan: {instruction,decisions}. verify: omit scenario unless the host has registered a scenario inventory; supply original observations, never a stage name. finish: submit the host review with original instruction, target:{task,phase,tree}, claims and independent evidence. For missing fields call status and retry finish on this task.',
        },
      },
    },
  },
  {
    name: 'inspect',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: 'Read a tracked text file from HEAD or list tracked paths.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { path: { type: 'string' }, prefix: { type: 'string' } },
    },
  },
];

async function atomic(path, data) {
  const temp = path + '.' + randomUUID();
  await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
  await rename(temp, path);
}
const jsonFile = async (path) => JSON.parse(await readFile(path, 'utf8'));
const sessionDir = (root, id) => {
  if (!/^[a-f0-9]{64}$/u.test(id)) throw Error('세션 식별자가 다릅니다.');
  return join(stateDir(root), 'sessions', id);
};
function managed(root, action, ...args) {
  const r = command(process.execPath, [cli, action, root, ...args], root, {
    timeout: 0,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (![0, 2].includes(r.status))
    throw Error(r.stderr.toString().trim() || r.stdout.toString().trim() || action + ' 실패');
  return JSON.parse(r.stdout);
}

function ticket(root, args) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical(value[key])]),
          )
        : value;
  return join(sessionDir(root, args.session), 'tool-' + hash(JSON.stringify(canonical(args))) + '.json');
}

async function optionalRecord(path) {
  try { return await jsonFile(path); }
  catch (error) { if (error.code==='ENOENT') return undefined; throw error; }
}

// A statement that names a task to cancel, whether or not it is complete. An incomplete one is answered
// with the form it must take, not taken for a new order.
export const cancellationAttempt=/^(?:취소|cancel)(?:(?:\s+(?:(?=[a-f0-9-]*[0-9-])[a-f0-9-]+|[a-f0-9]{8,}))?\.?$|\s+[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})/iu;
// An order is not given up. The user who cancels one says why, in one line, and the receipt keeps it.
// The whole statement is that one line: no line break of any kind and no control character but a tab.
export const cancellationOrder=/^(?:취소|cancel)[ \t]+([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})[ \t]+((?=[^\p{L}\p{N}]*[\p{L}\p{N}])[^\s\p{Cc}](?:[^\p{Cc}\u2028\u2029]|\t){0,499})$/iu;

// A ledger closed from the command line with no task done holds no task of the session: nothing was done and nothing is left to settle (decision 136).
const closedUndone=ledger=>Boolean(ledger?.closed) && ledger.tasks.length>0 && ledger.tasks.every(finishedTask) && !ledger.tasks.some(task=>task.state==='DONE');

async function cancelSession(root,session,task,submission,reason) {
  const dir=sessionDir(root,session);
  const owner=await jsonFile(join(dir,'owner.json'));
  const active=await jsonFile(join(stateDir(root),'session-owner.json'));
  const state=await jsonFile(join(stateDir(root),'task.json'));
  if (state.finished || state.task!==task || owner.task!==task || active.task!==task || active.session!==session)
    throw Error('현재 작업의 세션 ID와 과업 ID를 확인하세요.');
  const ledger=await latest(root);
  const campaign=ledger?.plan?.task===task ? ledger : null;
  const row=campaign && selectTask(campaign);
  if (row?.offer && gitText(root,['rev-parse',campaign.ref])===row.offer.merge || campaign?.tasks.every(finishedTask) && !closedUndone(campaign))
    throw Error('이미 반영된 과업의 정산이 진행 중입니다.');
  const interrupted=await jsonFile(join(dir,'prompt.json'));
  const receipt=await recordCancellation(root,{status:'cancelled',task,session,submission,reason,originalHash:hash(state.instruction),
    interruptedSubmission:interrupted.submission,interruptedHash:hash(interrupted.prompt),
    campaign:campaign?.campaign ?? null,revision:campaign?.revision ?? null,id:row?.id ?? null,attempt:row?.attempt ?? null});
  // An order the user gave up is not carried into a later begin.
  await forgetCarry(root,state.instruction);
  return receipt;
}

const noAssumptions='정찰이 지시에서 정할 것을 찾지 못했습니다. 지시 원문대로 진행하려면 승인이라고 답하세요.';
const rescanned='사용자 응답을 기다리던 예심을 다시 정찰해 물을 것이 없어졌습니다. 바뀐 예심대로 진행하려면 승인이라고 답하세요.';
const intakeQuestions=record=>record?.amendmentDecision ? [] : record?.draft?.questions;
const approvalActions=record=>record?.amendmentActions ? [] : record?.actions ?? [];
const readTokens=record=>readOpeningPaths(record).map(path=>'read:'+path);
export function awaited(record,owner) {
  const open=openingPaths(record), amend=amendmentTokens(record), draft=record?.draft;
  const reads=readTokens(record), actions=approvalActions(record);
  if (reads.length || actions.length) {
    const entries=Object.values(record.readOpenings ?? {}).flat();
    const readList=[...new Set(entries.map(({path,kind,protected:guarded})=>
      path+' ('+(kind==='document' ? '문서' : '시험')+(guarded ? ', 보호 경로' : '')+')'))].join(', ');
    const naming=['승인',...open,...reads,...amend].join(' ');
    const examples=[...(intakeQuestions(record) ?? []).map(({id})=>id+' A'),
      ...actions.map(({id})=>id+' 원문대로'),naming].join(', ');
    const details=actions.map(({id,quote,act,checks,proposed})=>id+' '+JSON.stringify(quote)+' · '+act+
      ' · 묶을 수 있는 검사 '+(checks.join(', ') || '없음')+' · 정찰 제안 '+(proposed ?? '없음'));
    const questions=intakeQuestions(record) ?? [];
    const guarded=Object.values(record.amendments ?? {}).some(rows=>rows.some(row=>row.protected===true))
      ? '변경 대상에 보호 경로의 문서가 있으며 이 과업의 워커가 승인된 본문을 읽습니다. ' : '';
    const defaults=questions.length ? ' · 기본값을 모두 받으려면 '+[...actions.map(({id})=>id+' 원문대로'),'기본값 승인',naming].join(', ') : '';
    const unsettled=actions.length ? '정찰이 행위 선택 외에 확정할 가정을 찾지 못했습니다. ' : '정찰이 지시에서 정할 것을 찾지 못했습니다. ';
    return (reads.length ? '이 지시는 닫혀 있는 문서·시험 경로를 읽기 전용으로 엽니다 · '+readList+' · ' : '')+
      (open.length ? '이 지시는 닫혀 있는 문서·시험 경로를 엽니다 · '+open.join(', ')+' · ' : '')+
      (amend.length ? (record.amendmentDecision ? '답변을 반영해 지침·계약 변경안을 다시 작성했습니다. ' : '')+
        guarded+'지침·계약의 최종 본문마다 승인이 필요합니다. ' : '')+
      (draft?.unassumed ? unsettled : '')+
      (details.length ? '파일 편집으로 이룰 수 없는 행위마다 선택하세요. '+details.join(' / ')+
        ' · id 검사 이름 또는 id 원문대로를 적으세요. 멈추려면 승인하지 말고, 지시를 고쳐 새 원문으로 착수하거나 검사를 등록하는 변경을 통합 브랜치에 먼저 반영한 뒤 새로 착수하세요. ' : '')+
      '다음과 같이 답하세요('+examples+defaults+').';
  }
  if (amend.length) {
    const naming='승인 '+[...open,...amend].join(' ');
    const revised=record.amendmentDecision ? '답변을 반영해 지침·계약 변경안을 다시 작성했습니다. ' : '';
    const unsettled=draft?.unassumed ? '정찰이 지시에서 정할 것을 찾지 못했습니다. 지시 원문대로 진행하려면 아래처럼 승인하세요. ' : '';
    const opening=open.length ? '이 지시는 닫혀 있는 문서·시험 경로를 엽니다 · '+open.join(', ')+' · ' : '';
    const guarded=Object.values(record.amendments).some(rows=>rows.some(row=>row.protected===true))
      ? '변경 대상에 보호 경로의 문서가 있으며 이 과업의 워커가 승인된 본문을 읽습니다. ' : '';
    const questions=intakeQuestions(record) ?? [];
    const defaults=questions.map(({id})=>id+' A').join(', ');
    return revised+unsettled+opening+guarded+'지침·계약의 최종 본문마다 승인이 필요합니다. '+
      (questions.length ? '질문마다 직접 고른 답을 적고 다음 승인을 덧붙이세요(예: '+defaults+', '+naming+
        ' · 기본값을 모두 받으려면 기본값 승인, '+naming+').' : '다음과 같이 답하세요('+naming+').');
  }
  if (open.length) {
    const prefix=draft?.unassumed ? '정찰이 지시에서 정할 것을 찾지 못했습니다. ' : '';
    // The user names what is opened: the approval word, then every path. With questions the one message
    // carries the answers first.
    const naming='승인 '+open.join(' ');
    return prefix+'이 지시는 닫혀 있는 문서·시험 경로를 엽니다 · '+open.join(', ')+' · 열고 지시대로 진행하려면 '+
      (draft?.questions?.length ? '질문의 답 뒤에 승인과 그 경로를 덧붙여 답하세요(예: Q1 A, '+naming+' · 기본값이면 승인, '+naming+')' : '승인 뒤에 그 경로를 적어 답하세요('+naming+')');
  }
  return draft?.unassumed ? noAssumptions : owner?.owed && !draft?.questions?.length ? rescanned : undefined;
}
const approval=/^(?:승인|approve)\.?$/iu;

// The user's answer to the questions as an intake decision. Without a reading the answer is undefined.
// With actions the free text arrives alone after the action choices were taken out.
function questionDecision(response,questions,actions) {
  if (actions && questions.length===1 && response.startsWith('직접 입력 '))
    return {answers:{[questions[0].id]:{text:response.slice(6).trim()}}};
  if (/^(?:승인|기본값 승인|approve)$/iu.test(response)) return {approveDefaults:true};
  const answers = {};
  for (const part of response.split(/[,\n]/u).map((s) => s.trim())) {
    const matches = /^(\S+)\s+([AB])$/u.exec(part);
    if (matches) answers[matches[1]] = matches[2];
    else if (questions.length === 1 && /^[AB]$/u.test(part)) answers[questions[0].id] = part;
    else if (questions.length === 1 && response.startsWith('직접 입력 '))
      answers[questions[0].id] = { text: response.slice(6).trim() };
    else return;
  }
  return { answers };
}

export function selectedApproval(response,record,questions) {
  const open=[...openingPaths(record),...readTokens(record)], amend=amendmentTokens(record), actions=approvalActions(record);
  let answers;
  if (open.length || amend.length) answers=openingApproval(response,Boolean(questions.length || actions.length),open,amend);
  else if (actions.length) {
    const end=/(?:^|[,\r\n\u2028\u2029])[^\S\r\n\u2028\u2029]*(?:승인|approve)\.?[\s,]*$/iu.exec(response);
    if (end) answers=response.slice(0,end.index);
  } else if (approval.test(response)) answers='';
  if (answers===undefined) return;
  const parsed=actionChoices(answers,actions);
  if (actions.length && parsed) {
    // The message is an approval only if the approve step can then use it.
    if (questions.length) {
      const decision=questionDecision(parsed.answers,questions,true);
      // Every question is answered once, or the defaults are taken: the approve step throws on anything else.
      if (!decision || !decision.approveDefaults && (Object.keys(decision.answers).length!==questions.length ||
          !questions.every(({id})=>Object.hasOwn(decision.answers,id)))) return;
    } else if (parsed.answers) return;
  }
  return parsed;
}

// Only package-owned state may cross a reporting boundary. Model prose is never a receipt.
// The warnings of the controller's stages (an older task continued, a measurement that can be forged) are kept with the
// submission that ran them and returned with its outcome.
export async function sessionOutcome(root,session) {
  const outcome=await outcomeOf(root,session);
  if (!outcome || typeof outcome!=='object') return outcome;
  const dir=sessionDir(root,session);
  const saved=await optionalRecord(join(dir,'warnings.json'));
  const prompt=await optionalRecord(join(dir,'prompt.json'));
  return saved?.warnings?.length && saved.submission===prompt?.submission ? {...outcome,warnings:saved.warnings} : outcome;
}

async function outcomeOf(root,session) {
  const dir=sessionDir(root,session);
  const prompt=await optionalRecord(join(dir,'prompt.json'));
  if (!prompt) return null;
  if (prompt.cancelError) return {status:'input_required',reason:prompt.cancelError,submission:prompt.submission};
  const owner=await optionalRecord(join(dir,'owner.json'));
  const state=await optionalRecord(join(stateDir(root),'task.json'));
  const cancellation=owner && await cancelled(root,owner.task);
  if (cancellation?.session===session && cancellation.submission===prompt.submission) return drainedCancellation(root,cancellation);
  if (!owner || !state || state.task!==owner.task) return null;
  const binding = state.finishBinding;
  if (state.finished && (owner.submission===prompt.submission || binding?.session===session && binding.submission===prompt.submission)) {
    if (state.failed || state.draftFailure || state.pendingRequest || cancellation) return null;
    const active = await optionalRecord(join(stateDir(root),'session-owner.json'));
    if (active?.session !== session || active.task !== state.task) return null;
    await current(root,stateDir(root));
    const review=await jsonFile(state.reviewPath);
    const report=await completedReport(root,stateDir(root),state,review,{session,submission:prompt.submission});
    if (!report) return null;
    return {status:'done',task:state.task,verification:report.verification};
  }
  // A cancelled task waits for nothing. A draft that can no longer be read, because the branch moved or a
  // required document changed, gives no outcome here; the steps that follow report it.
  let draft;
  if (!cancellation && state.intake?.status==='pending' && owner.scan) {
    try { draft=managed(root,'intake','status'); } catch {}
  }
  if (draft) {
    const scanned=owner.scan.submission===prompt.submission;
    // A draft that waits for the user's approval keeps waiting through any message that is not the approval,
    // whether or not the agent tried to approve in that turn.
    const questions=intakeQuestions(draft.record) ?? [];
    const waiting=draft.status==='pending' && owner.scan.digest===draft.digest && awaited(draft.record,owner);
    if (waiting) {
      const response=prompt.prompt.trim();
      const approved=selectedApproval(response,draft.record,questions);
      if (scanned || !approved) return {status:'input_required',task:state.task,questions,reason:waiting};
    }
    if (scanned && draft.status==='pending' && questions.length) return {status:'input_required',task:state.task,questions};
  }
  const ledger=await latest(root);
  if (ledger?.plan?.task!==state.task) return null;
  // A ledger the user closed from the command line, with nothing of it done: there is nothing left to run or finish, and the turn ends on that.
  if (ledger.closed && ledger.tasks.every(t=>t.state==='USER_CLOSED'))
    return {status:'closed',task:state.task,note:closedNote,reason:ledger.closed.reason,evidence:ledger.closed.evidence};
  if (owner.offer?.submission===prompt.submission && ledger.tasks.some(t=>t.state==='POLITRUK_PASS' &&
      t.token===owner.offer.token && t.worker?.candidates.some(c=>c.id===t.winner && c.tree===owner.offer.tree)))
    return {status:'approval_required',task:state.task,tree:owner.offer.tree,token:owner.offer.token};
  const active=selectTask(ledger);
  // The turn that found the task waiting for a provider, or stopped by one that is not coming back, ends on it
  // (decision 40): the reason is the outcome, and nothing runs the worker again for this submission.
  // A hold from a step after the worker (an audit, an abort review) belongs to a task that still has its run.
  const stoppedBy=active?.waiting ?? active?.providerRefusal;
  const stopped=stoppedBy && (!active.worker || stoppedBy.stage);
  if (stopped) {
    const noted=await optionalRecord(join(dir,'wait.json'));
    if (noted?.submission===prompt.submission && noted.task===state.task) return active.waiting
      ? {status:'waiting',task:state.task,id:active.id,reason:active.waiting.reason,since:active.waiting.since,waited:waitedWords(active.waiting.since),
        next:'사용자의 다음 지시나 workflow execute(명령줄은 execute)로만 이어 갑니다.'}
      : {status:'input_required',cause:'provider',task:state.task,id:active.id,reason:active.providerRefusal.reason,since:active.providerRefusal.since};
  }
  const held=ledger.tasks.filter(t=>t.state==='QUARANTINED');
  if ((!active || active.state==='QUARANTINED') && held.length && held.every(t=>t.halt_proof))
    return {status:'quarantined',task:state.task,proofs:held.map(t=>t.halt_proof),
      completed:ledger.tasks.filter(t=>t.state==='DONE').map(t=>({id:t.id,head:t.merged}))};
  return null;
}

async function needsScenario(root,state) {
  const docs=await readProject(root);
  return scenarioContract(root,docs,state,gitText(root,['write-tree'])) !== null;
}

async function scenarioStatus(root,state) {
  try { return {scenarioRequired: await needsScenario(root,state)}; }
  catch (error) { return {scenarioRequired:null,scenarioError:error.message}; }
}

// A refusal with no change in the task or the ledger since the last one means the session cannot act on it.
// After three in a row the turn ends. The task stays open and the runner still finds no receipt.
async function refuseStop(root,dir,submission,task,reason) {
  const ledger=await latest(root).catch(()=>undefined);
  const bytes=await readFile(join(stateDir(root),'task.json')).catch(error=>{ if (error.code==='ENOENT') return ''; throw error; });
  const progress=hash(bytes+'|'+JSON.stringify(ledger ?? null));
  const prior=await optionalRecord(join(dir,'illegal-halt.json'));
  // The wording of a refusal may vary. What counts is that nothing moved between refusals.
  const count=prior?.submission===submission && prior.progress===progress ? (prior.count ?? 1)+1 : 1;
  const released=count>=3;
  await atomic(join(dir,'illegal-halt.json'),JSON.stringify({submission,task,reason,progress,count,...(released?{released:true}:{})}));
  return released ? {} : {decision:'block',reason};
}

// The turn may end. A wait or a provider that is not coming back is also said to the user, in the reason it found.
function allowStop(outcome) {
  if (outcome?.status==='waiting') return {systemMessage:'루비얀카 · 이번 턴을 대기로 끝냅니다 · '+outcome.reason+' · '+outcome.waited+' · '+outcome.next};
  if (outcome?.status==='closed') return {systemMessage:'루비얀카 · 이번 턴을 끝냅니다 · 이 과업의 원장은 '+outcome.note+' · 사유: '+outcome.reason+(outcome.evidence?.length ? ' · 근거 커밋: '+outcome.evidence.join(', ') : '')};
  if (outcome?.cause==='provider') return {systemMessage:'루비얀카 · 이번 턴을 멈춥니다 · '+outcome.reason};
  return {};
}

async function stopDecision(root,session) {
  const dir=sessionDir(root,session);
  const prompt=await optionalRecord(join(dir,'prompt.json'));
  if (!prompt) return {};
  const found=await sessionOutcome(root,session);
  if (found) return allowStop(found);
  const owner=await optionalRecord(join(dir,'owner.json'));
  const state=await optionalRecord(join(stateDir(root),'task.json'));
  // A session that holds no open task has nothing to settle. Its reply is prose, never a receipt.
  // A task the user cancelled is closed by its receipt: the task file keeps its last state.
  const holdsTask=owner && state && state.task===owner.task && !state.finished;
  if (!holdsTask && state?.pendingRequest?.request?.session!==session) return {};
  if (await cancelled(root,state.task)) return {};
  let next = 'Continue the original workflow. Use its current state; obtain the approved outcome or a verified halt.';
  // A premature stop after plan verification itself dispatches the approved work.
  if (state?.pendingRequest) {
    next=mayCorrectFinish(state.pendingRequest,session,prompt)
      ? 'Use workflow finish to submit a corrected report for task '+state.task+'.'
      : 'Recover the submitted '+state.pendingRequest.kind+' on the same task.';
  } else if (owner && state?.task===owner.task && state.receipts?.plan && !state.finished) {
    const ledger=await latest(root);
    if (ledger?.plan?.task === state.task && ledger.tasks.length && ledger.tasks.every(finishedTask)) {
      const ready = state.receipts.feature && state.pendingRequest?.kind !== 'verify';
      const action = ready ? 'workflow finish' : 'workflow verify';
      const registration=await scenarioStatus(root,state);
      const hint = registration.scenarioError ?? (ready ? 'Read workflow status for instruction and target; supply claims with evidence, codeReview, oracle, selfCritique and remaining.'
        : !registration.scenarioRequired ? 'Omit scenario; this host has no registered inventory.' : 'Supply the original registered observations.');
      next = 'Task ' + state.task + ' is integrated. Use ' + action + ' for session ' + session + '. ' + hint;
    } else {
      const result=managed(root,'execute',join(dir,owner.task));
      if (result.warnings?.length) {
        const kept=await optionalRecord(join(dir,'warnings.json'));
        const warnings=[...new Set([...(kept?.submission===prompt.submission ? kept.warnings ?? [] : []),...result.warnings])];
        await atomic(join(dir,'warnings.json'),JSON.stringify({submission:prompt.submission,task:owner.task,warnings}));
        next+=' Warnings of this run: '+result.warnings.join(' | ');
      }
      if (result.status==='pending' && result.tree && result.token) {
        owner.offer={task:result.task,tree:result.tree,token:result.token,submission:prompt.submission};
        await atomic(join(dir,'owner.json'),JSON.stringify(owner));
      }
      // A wait is the end of this turn, not a halt to refuse: the submission is noted so the next stop does not run the worker.
      if (result.waiting || result.refused) await atomic(join(dir,'wait.json'),JSON.stringify({submission:prompt.submission,task:owner.task}));
      const after=await sessionOutcome(root,session);
      if (after) return allowStop(after);
    }
  }
  return refuseStop(root,dir,prompt.submission,owner?.task,'ILLEGAL_HALT '+prompt.submission+' · '+next);
}

// A dead client cannot supply new observations. Replay its saved inputs, then
// let the existing independent finish verifier check the proposed claims.
async function finishSettled(root,session,submission) {
  const dir=sessionDir(root,session),directory=stateDir(root);
  const owner=await optionalRecord(join(dir,'owner.json'));
  const state=await optionalRecord(join(directory,'task.json'));
  const ledger=await latest(root);
  if (!owner || state?.failed || state?.draftFailure || owner.task!==state?.task || ledger?.plan?.task!==state.task ||
      !ledger.tasks.every(finishedTask) || await cancelled(root,state.task)) return null;
  const pending = state.pendingRequest;
  const activeOwner=await optionalRecord(join(directory,'session-owner.json'));
  if (activeOwner?.session !== session || activeOwner.task !== state.task) return null;
  if (pending && (pending.request.session !== session || pending.request.submission !== submission)) {
    const prompt=await jsonFile(join(dir,'prompt.json'));
    if (prompt.submission === submission && mayCorrectFinish(pending,session,prompt)) return null;
    throw Error('중단된 요청은 원래 세션과 제출에서만 재개할 수 있습니다.');
  }
  if (pending?.kind === 'verify') {
    const result=await sessionVerification(root, state, pending.request, true);
    if (result.status !== 'pass') throw Error(JSON.stringify(result));
  } else if (!state.receipts.feature) {
    const args=[];
    const registered=await needsScenario(root,state);
    for (const name of ['manual','scenario']) {
      if (name==='scenario' && !registered) continue;
      const path=join(dir,state.task,name+'.json');
      const present=await lstat(path).then(()=>true,error=>{if(error.code==='ENOENT') return false; throw error;});
      if (present) args.push('--'+name+'-file',path);
    }
    // The child command takes the task's execution lease itself. Holding it here would wait on our own child.
    managed(root,'verify','feature',...args);
  }
  await taskExecution(root,state.task, async () => {
    if (pending?.kind === 'finish') {
      try {
        await finishRecovered(root,'feature',{task:state.task,previousHash:pending.request.previousHash,
          review:pending.request.data,request:pending.request,replay:true});
        return;
      } catch (error) {
        if (error.code !== 'INVALID_CLAIM') throw error;
      }
    }
    await finishFromEvidence(root,directory,state,ledger,{session,submission});
  });
  const latestOwner=await jsonFile(join(dir,'owner.json'));
  if (latestOwner.task !== state.task) throw Error('종료 결과의 소유 과업이 변경됐습니다.');
  await atomic(join(dir,'owner.json'),JSON.stringify({...latestOwner,submission}));
  return sessionOutcome(root,session);
}

async function finishFromEvidence(root,directory,state,ledger,owner) {
  const active=await current(root,directory);
  const verified=await receiptFor(directory,active.state,'feature');
  const previous=await readFile(state.reviewPath);
  const record=JSON.parse(previous);
  const saved=record.review?.target;
  const finishReport = data => {
    const previousHash=hash(previous);
    const request={id:randomUUID(),task:state.task,tree:verified.tree,baseline:state.baseline,...owner,data,previousHash};
    return finishRecovered(root,'feature',{task:state.task,previousHash,review:data,request});
  };
  let approved=false;
  if (active.state.rejectedFinish?.tree !== verified.tree && record.review?.instruction?.trim()===state.instruction.trim() && saved?.tree===verified.tree &&
      saved.task===state.task && saved.phase==='feature') {
    try {
      await finishReport(record.review);
      approved=true;
    }
    catch (error) {
      if (error.code!=='INVALID_CLAIM' || !active.docs.config.recoveryReport) throw error;
    }
  }
  if (!approved) {
    const baseline=JSON.parse(baseFile(root,state.baseline,'lubyanka.json'));
    const collector=baseline.recoveryReport;
    if (!Array.isArray(collector) || !collector.length || !collector.every(arg=>typeof arg==='string' && arg.trim()) ||
        !isDeepStrictEqual(collector,active.docs.config.recoveryReport))
      throw Error('기능 검증은 통과했습니다. 저장된 종료 보고 원본 또는 통합 기준의 recoveryReport 수집기가 필요합니다.');
    const tasks=[];
    for (const task of ledger.tasks) {
      const candidate=task.worker?.candidates?.find(c=>c.id===task.winner);
      if (!candidate) throw Error('정산된 승자 후보의 증거가 없습니다.');
      const machine=(await signedRows(root,task.voenpred,'voenpred_report.json')).find(r=>r.target.tree===candidate.tree && r.verdict==='PASS');
      const auditor=(await signedRows(root,task.politruk,'politruk_verdict.json')).find(r=>r.id===candidate.id && r.verdict==='PASS');
      if (!machine || !auditor) throw Error('같은 후보의 독립 실측과 감찰이 필요합니다.');
      tasks.push({id:task.id,measured:machine,auditor,machineHash:task.voenpred.digest,auditHash:task.politruk.digest});
    }
    const output=runLab(root,state.baseline,verified.evidence.image,collector,undefined,{verifyTools:baseline.verifyTools,reportInput:{
      instruction:state.instruction,task:state.task,tree:verified.tree,feature:verified.evidence,tasks}});
    if (output.exitCode!==0) throw Error('호스트의 종료 보고 원본 수집 실패');
    await finishReport(JSON.parse(output.stdout));
  }
}

// Only the native Stop handler can issue a Stop receipt. The outer runner may
// complete approved work after client exit but cannot manufacture that receipt.
export async function afterClientExit(root,session,submission) {
  return controlLease(root,'session-control',async ()=>{
    const dir=sessionDir(root,session);
    const prompt=await jsonFile(join(dir,'prompt.json'));
    const outcome=await sessionOutcome(root,session);
    if (outcome?.status==='cancelled' && [outcome.submission,outcome.interruptedSubmission].includes(submission)) return outcome;
    if (prompt.submission!==submission) throw Error('현재 사용자 지시가 달라졌습니다.');
    const stop=await optionalRecord(join(dir,'stop.json'));
    if (stop?.submission!==submission || stop.session!==session) throw Error('ILLEGAL_HALT · 현재 지시의 Stop 호출 기록이 없습니다.');
    const activity=await optionalRecord(join(dir,'activity.json'));
    if (outcome && activity?.id===stop.activity) return {...outcome,termination:'native_stop'};
    if (outcome) return {...outcome,termination:'controller_recovery'};
    await stopDecision(root,session);
    const recovered=(await sessionOutcome(root,session)) ?? await finishSettled(root,session,submission);
    return recovered && {...recovered,termination:'controller_recovery'};
  });
}

// Both user entry points supply the original command. The MCP workflow exposes no cancel action.
export async function submitCancellation(root,session,prompt) {
  const request=cancellationOrder.exec(prompt.trim());
  if (!request) throw Error('취소에는 현재 과업 UUID와 이유 한 줄이 필요합니다 · 취소 <과업 UUID> <이유>');
  const receipt=await admission(root,null,async ()=>{
    const receipt=await cancelSession(root,session,request[1].toLowerCase(),randomUUID(),request[2].trim());
    await atomic(join(sessionDir(root,session),'prompt.json'),JSON.stringify({prompt,submission:receipt.submission}));
    return receipt;
  });
  return drainedCancellation(root,receipt);
}

// Host tools the session may use besides its own: names listed in `sessionTools` of lubyanka.json on the
// local integration branch. The list is read from git, never from the working copy or the current branch,
// and any failure means no extra tools. The session's own workflow tool cannot be opened by the list.
function registeredSessionTool(root, name) {
  if (typeof name !== 'string' || !name || name.startsWith('mcp__lubyanka__')) return false;
  try {
    const head = JSON.parse(gitText(root, ['show', 'HEAD:lubyanka.json']));
    if (typeof head.integrationBranch !== 'string' || !head.integrationBranch) return false;
    const host = JSON.parse(gitText(root, ['show', 'refs/heads/' + head.integrationBranch + ':lubyanka.json']));
    return Array.isArray(host.sessionTools) && host.sessionTools.includes(name);
  } catch {
    return false;
  }
}

export async function hook(event, root) {
  if (!event.session_id) throw Error('세션 식별자가 없습니다.');
  const session = hash(event.session_id);
  if (event.hook_event_name === 'Stop') return controlLease(root,'session-control',async ()=>{
    const dir=sessionDir(root,session);
    const prompt=await optionalRecord(join(dir,'prompt.json'));
    if (prompt) {
      const activity=await optionalRecord(join(dir,'activity.json'));
      await atomic(join(dir,'stop.json'),JSON.stringify({session,submission:prompt.submission,id:randomUUID(),activity:activity?.id}));
    }
    try {
      const state=await optionalRecord(join(stateDir(root),'task.json'));
      const pending=state?.pendingRequest;
      if (pending?.request.session === session && pending.request.submission === prompt?.submission) {
        if (pending.kind === 'finish') await finishSettled(root,session,prompt.submission);
        else await sessionVerification(root,state,pending.request,true);
      }
      return await stopDecision(root,session);
    } catch (error) {
      if (!prompt) throw error;
      return refuseStop(root,dir,prompt.submission,undefined,'ILLEGAL_HALT '+prompt.submission+' · '+error.message+' · Check workflow status and retry on this task.');
    }
  });
  if (event.hook_event_name === 'UserPromptSubmit') {
    if (typeof event.prompt !== 'string' || !event.prompt.trim()) throw Error('사용자 원문이 없습니다.');
    const dir = sessionDir(root, session);
    const continuation=await optionalRecord(join(dir,'illegal-halt.json'));
    if (continuation && event.prompt===continuation.reason) return {};
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const submission=randomUUID();
    // A statement that sets out to cancel is answered as one: taken when it is complete, refused with the
    // form when it is not. It is not stored as a new order.
    if (cancellationAttempt.test(event.prompt.trim())) {
      try {
        const receipt=await submitCancellation(root,session,event.prompt);
        return {hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'User cancelled task '+receipt.task}};
      } catch (error) {
        return {decision:'block',reason:error.message};
      }
    }
    const nextPrompt={prompt:event.prompt,submission};
    const blocked=await controlLease(root,'session-control',async ()=>{
      const state=await optionalRecord(join(stateDir(root),'task.json'));
      const pending=state?.pendingRequest;
      if (pending?.request.session === session) {
        const original=await jsonFile(join(dir,'prompt.json'));
        if (mayCorrectFinish(pending,session,original)) {
          nextPrompt.correctionOf=pending.digest;
        } else {
          if (pending.request.submission !== original.submission) return '접수된 요청의 제출자가 변경됐습니다.';
          try {
            if (pending.kind === 'verify') await sessionVerification(root,state,pending.request,true);
            else await finishSettled(root,session,original.submission);
          } catch (error) {
            const latest=await jsonFile(join(stateDir(root),'task.json'));
            if (latest.pendingRequest?.digest === pending.digest && mayCorrectFinish(latest.pendingRequest,session,original))
              nextPrompt.correctionOf=pending.digest;
            else if (latest.pendingRequest) return error.message;
          }
          if (!nextPrompt.correctionOf && (await jsonFile(join(stateDir(root),'task.json'))).pendingRequest)
            return '기존 요청이 아직 정산되지 않았습니다.';
        }
      }
      await atomic(join(dir,'prompt.json'),JSON.stringify(nextPrompt));
    });
    if (blocked) return {decision:'block',reason:blocked};
    return {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: (nextPrompt.correctionOf
          ? 'Read workflow status and submit a corrected workflow finish for the existing task. ' : '') + help + ' Session: ' + session,
      },
    };
  }
  if (event.hook_event_name !== 'PreToolUse') throw Error('지원하지 않는 세션 이벤트입니다.');
  if (event.tool_name === 'mcp__lubyanka__workflow' && event.tool_input?.session === session) {
    const prompt = await jsonFile(join(sessionDir(root, session), 'prompt.json'));
    await atomic(join(sessionDir(root,session),'activity.json'),JSON.stringify({id:randomUUID(),submission:prompt.submission}));
    await atomic(
      ticket(root, event.tool_input),
      JSON.stringify({ submission: prompt.submission, issued: Date.now() }),
    );
    return {};
  }
  if (
    ['mcp__lubyanka__inspect', 'tool_search', 'request_user_input', 'request_user_input_async'].includes(
      event.tool_name,
    )
  )
    return {};
  if (registeredSessionTool(root, event.tool_name)) return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        '이 세션은 루비얀카의 workflow와 inspect 도구로만 일합니다 · ' +
        (typeof event.tool_name === 'string' ? event.tool_name + ' · ' : '') +
        '제품 변경은 승인된 샤라시카 워커가 수행합니다. 작업 트리를 읽거나 쓰지 않는 도구는 통합 브랜치 lubyanka.json의 sessionTools에 이름을 등록하면 이 세션에서 쓸 수 있습니다. Use the lubyanka workflow and inspect tools.',
    },
  };
}

async function sessionVerification(root, state, request, replay = false) {
  const verdict = await taskExecution(root, state.task, () =>
    verifyCandidate(root, 'feature', undefined, {request, replay}));
  if (verdict.status === 'fail') throw Error(JSON.stringify(verdict));
  return verdict;
}

async function workflow(root, args) {
  const { session, action, data = {} } = args;
  const dir = sessionDir(root, session);
  const prompt = await jsonFile(join(dir, 'prompt.json'));
  const file = ticket(root, args);
  const receipt = await jsonFile(file).catch((error) => {
    if (error.code === 'ENOENT')
      throw Error('Codex 세션의 도구 승인 기록이 없습니다. 프로젝트 훅의 활성 상태를 확인하세요.');
    throw error;
  });
  await rm(file);
  if (prompt.cancelError) throw Error(prompt.cancelError);
  if (receipt.submission !== prompt.submission || Date.now() - receipt.issued > 120000)
    throw Error('도구 승인 기록이 만료됐습니다.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('data는 JSON 객체여야 합니다.');
  const owner = join(dir, 'owner.json');
  if (action === 'begin') {
    let prior;
    try {
      prior = await jsonFile(owner);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const active = await jsonFile(join(stateDir(root), 'task.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    const ownership = await jsonFile(join(stateDir(root), 'session-owner.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    const priorCancelled=active && await cancelled(root,active.task);
    const released=Boolean(active && !active.finished && closedUndone(await latest(root).then(held=>held?.plan?.task===active.task ? held : null).catch(()=>null)));
    if (priorCancelled?.session===session &&
        (priorCancelled.submission===prompt.submission || prior?.submission===prompt.submission)) return priorCancelled;
    if (active?.pendingRequest && !priorCancelled) throw Error('현재 과업에서 접수된 요청을 먼저 복구하세요.');
    if (active && !active.finished && !priorCancelled && !released && ownership?.task === active.task && active.task !== prior?.task)
      throw Error('다른 세션의 과업이 진행 중입니다.');
    let original = prompt.prompt;
    const resume = Boolean(!priorCancelled && prior && prior.task === active?.task && (active.failed || active.draftFailure));
    if (resume) original = prior.begin.instruction;
    else if (
      prior && !priorCancelled &&
      ((prior.task === active?.task && !active.finished && !released) || prior.submission === prompt.submission)
    )
      return prior.begin;
    await sessionHooks(root);
    const host = JSON.parse(gitText(root, ['show', 'HEAD:lubyanka.json']));
    const branch = gitText(root, ['symbolic-ref', '--short', 'HEAD']);
    if (branch === (host.releaseBranch ?? 'main') || branch === host.integrationBranch) {
      if (await hasWorktreeChanges(root, 'refs/heads/' + host.integrationBranch))
        throw Error(
          '기존 변경이 있는 통합 브랜치를 보존했습니다. 호스트의 깨끗한 기능 작업 트리에서 시작하세요.',
        );
      gitText(root, [
        'switch',
        '--no-overwrite-ignore',
        '-c',
        'lubyanka/' + prompt.submission,
        'refs/heads/' + host.integrationBranch,
      ]);
    }
    const order = join(dir, 'order-' + prompt.submission + '.txt');
    await atomic(order, original);
    const result = managed(root, 'begin', order, ...(resume ? ['--resume'] : []));
    const control = join(dir, result.task);
    await mkdir(control, { mode: 0o700 });
    await atomic(join(control, 'orders.md'), original);
    await atomic(
      owner,
      // An order that waited for the user has still waited when it is begun again under a new task id.
      JSON.stringify({ task: result.task, submission: prompt.submission, begin: result, ...(resume && prior?.owed ? { owed: true } : {}) }),
    );
    await atomic(
      join(stateDir(root), 'session-owner.json'),
      JSON.stringify({ task: result.task, session }),
    );
    return result;
  }
  const current = await jsonFile(owner);
  const state = await jsonFile(join(stateDir(root), 'task.json'));
  const activeOwner=await jsonFile(join(stateDir(root),'session-owner.json'));
  if (activeOwner.session !== session || activeOwner.task !== state.task || current.task !== state.task) throw Error('다른 지시가 활성화됐습니다.');
  const cancellation=await cancelled(root,current.task);
  if (cancellation) return cancellation;
  if (state.pendingRequest && !['verify','finish','status'].includes(action))
    throw Error('접수된 검측 또는 종료 보고가 진행 중입니다.');
  const control = join(dir, current.task);
  if (action === 'scan') {
    if (
      Object.keys(data).some((k) => !['scope', 'basis', 'intake'].includes(k)) ||
      !data.scope ||
      !data.basis
    )
      throw Error('과업별 scope와 basis가 필요합니다.');
    if (Object.keys(data.basis).join() !== 'contract' || typeof data.basis.contract !== 'string')
      throw Error('기준 커밋의 정본 파일을 지정하세요.');
    const names = gitText(root, [
      'ls-tree',
      '--name-only',
      state.head,
      '--',
      'gost.json',
      'lubyanka.manifest.json',
    ])
      .split('\n')
      .filter(Boolean);
    if (
      names.length !== 1 ||
      JSON.parse(gitText(root, ['show', state.head + ':' + names[0]])).version !== 3
    )
      throw Error('세션 검측에는 기준 커밋에 등록한 GOST v3와 verify_commands가 필요합니다.');
    if (state.intake?.status === 'approved') throw Error('예심이 이미 봉인됐습니다.');
    const lastScan = current.scan;
    // A draft that an earlier version left waiting for the user counts as one that waited.
    const earlier = state.intake?.record;
    if (state.intake?.status === 'fail' || state.intake?.status === 'pending' &&
        (awaited(earlier) || earlier?.draft?.questions?.length || earlier?.draft?.lazy)) current.owed = true;
    delete current.scan;
    await atomic(owner, JSON.stringify(current));
    if (!Object.hasOwn(data, 'intake')) await rm(join(control, 'intake.json'), { force: true });
    for (const [key, value] of Object.entries(data))
      await atomic(join(control, key + '.json'), JSON.stringify(value));
    const draft = managed(root, 'intake', 'scan', control);
    current.scan = lastScan?.digest === draft.digest ? lastScan : {
      digest: draft.digest,
      submission: (await jsonFile(join(dir, 'prompt.json'))).submission,
    };
    // Once a draft of this task has waited for the user, a later draft is not sealed without a word from them.
    if (awaited(draft.record,current) || intakeQuestions(draft.record)?.length) current.owed = true;
    await atomic(owner, JSON.stringify(current));
    // An approval that is taken over asks the user for nothing. The result says so.
    return draft.status==='approved' && draft.carried?.status==='approved' ? {...draft,notice:noticeFor(draft)} : draft;
  }
  if (action === 'approve') {
    // The approval is what the user wrote, never something the caller hands in.
    if (args.data!==undefined && (args.data===null || typeof args.data!=='object' || Array.isArray(args.data) || Object.keys(args.data).length) ||
        Object.keys(args).some(key=>!['session','action','data'].includes(key)))
      throw Error('예심 승인은 사용자 메시지로만 받습니다.');
    const draft = managed(root, 'intake', 'status');
    if (draft.status === 'approved') return draft;
    const questions = intakeQuestions(draft.record);
    if (!questions || draft.status !== 'pending') throw Error('승인할 예심이 없습니다.');
    if (current.scan?.digest !== draft.digest) throw Error('봉인하기 전에 마지막 예심 범위 검사를 통과하세요.');
    let decision = { approveDefaults: true };
    let response = prompt.prompt.trim();
    const waiting = awaited(draft.record, current);
    const open = openingPaths(draft.record);
    const openRead = readOpeningPaths(draft.record);
    const amend = amendmentTokens(draft.record);
    let actions;
    if (waiting) {
      // The agent cannot approve this for the user: the approval is a message the user sends after the scan.
      const approved=selectedApproval(response,draft.record,questions);
      if (current.scan.submission === prompt.submission || !approved) throw Error(waiting);
      ({answers:response,actions}=approved);
      if (draft.record.draft.unassumed) decision = { approveUnassumed: true };
    }
    if (questions.length) {
      if (current.scan.submission === prompt.submission)
        throw Error('예심 질문에 대한 사용자 응답이 필요합니다.');
      if (!/^(?:승인|기본값 승인|approve)$/iu.test(response)) {
        decision=questionDecision(response,questions,Boolean(actions));
        if (!decision) throw Error('질문 ID와 A/B 또는 기본값 승인으로 답하세요.');
      }
    }
    const path = join(control, 'reply.json');
    await atomic(path, JSON.stringify({ digest: draft.digest, ...(!draft.record.amendmentDecision ? {decision} : {}),
      ...(open.length ? {open} : {}), ...(amend.length ? {amend} : {}), ...(openRead.length ? {openRead} : {}), ...(actions ? {actions} : {}),
      viaSession: { session, submission: prompt.submission } }));
    const result=managed(root, 'intake', 'approve', path);
    if (result.reason==='AMENDMENT_RESCOUTED') {
      current.scan={digest:result.digest,submission:prompt.submission};
      await atomic(owner,JSON.stringify(current));
    }
    return result;
  }
  if (action === 'plan') {
    const path = join(control, 'plan.json');
    await atomic(path, JSON.stringify(data));
    managed(root, 'plan', path);
    return managed(root, 'verify', 'plan');
  }
  if (action === 'execute') {
    if (state.receipts?.plan) {
      const probe=await optionalRecord(join(dir,'stop.json'));
      if (probe?.session!==session || probe.submission!==prompt.submission)
        return {status:'stop_probe_required',task:state.task,instruction:'End this turn now. The native Stop hook will dispatch the approved task.'};
    }
    const result = managed(root, 'execute', control);
    // The agent has been told of the wait or the refusal: the first stop of this turn ends on it without asking a provider again.
    if (result.waiting || result.refused) await atomic(join(dir,'wait.json'),JSON.stringify({submission:prompt.submission,task:state.task}));
    if (result.status === 'pending' && result.token && result.tree) {
      const { task, token, tree } = result;
      if (current.offer?.token !== token || current.offer.tree !== tree) {
        current.offer = {
          task,
          token,
          tree,
          submission: (await jsonFile(join(dir, 'prompt.json'))).submission,
        };
        await atomic(owner, JSON.stringify(current));
      }
    }
    return result;
  }
  if (action === 'integrate') {
    const offer = current.offer;
    if (
      !offer ||
      offer.submission === prompt.submission ||
      !/^(?:승인|approve)$/iu.test(prompt.prompt.trim())
    )
      throw Error('현재 고위험 후보에 대한 사용자 승인이 필요합니다.');
    const path = join(control, 'integration.json');
    await atomic(path, JSON.stringify({ ...offer, decision: 'APPROVE' }));
    managed(root, 'settle', 'approve', path);
    return managed(root, 'execute', control);
  }
  if (action === 'verify' || action === 'finish') {
    const request = {id:randomUUID(), task:state.task, baseline:state.baseline, tree:gitText(root,['write-tree']),
      session, submission:prompt.submission, data};
    const pending = state.pendingRequest;
    const sameOwner = pending?.kind === action && pending.request.session === session &&
      pending.request.submission === prompt.submission;
    const replay = sameOwner && isDeepStrictEqual(pending.request.data,data);
    if (pending && !replay && !(action === 'finish' && mayCorrectFinish(pending,session,prompt)))
      return rejectOverlappingRequest(root,session,prompt.submission);
    if (action === 'verify') return sessionVerification(root,state,replay ? pending.request : request,replay);
    request.previousHash = hash(await readFile(state.reviewPath));
    const input = replay ? pending.request : request;
    const report = await taskExecution(root,state.task,() => finishRecovered(root,'feature',{
      task:state.task, previousHash:input.previousHash, review:data, request:input, replay,
    }));
    const latestOwner = await jsonFile(owner);
    if (latestOwner.task !== state.task) throw Error('종료 결과의 소유 과업이 변경됐습니다.');
    await atomic(owner,JSON.stringify({...latestOwner,submission:prompt.submission}));
    return report;
  }
  if (action === 'status') {
    const ledger = await latest(root);
    const tasks = [];
    if (ledger?.plan?.task === state.task) {
      for (const row of ledger.tasks) {
        tasks.push({
          id: row.id,
          state: row.state,
          head: row.merged,
          halt_proof: row.halt_proof,
          workers: row.worker?.candidates?.map((c) => c.provider),
          machine: row.voenpred ? await signedRows(root, row.voenpred, 'voenpred_report.json') : undefined,
          auditors: row.politruk
            ? await signedRows(root, row.politruk, 'politruk_verdict.json')
            : undefined,
        });
      }
    }
    return {
      task: state.task,
      instruction: state.instruction,
      finishFields: ['instruction','target','claims','codeReview','oracle','selfCritique','remaining'],
      pending: state.pendingRequest?.kind,
      target: state.pendingRequest?.kind !== 'verify' && state.receipts?.feature ? {task:state.task,phase:'feature',tree:state.receipts.feature.tree} : null,
      ...await scenarioStatus(root,state),
      intake: state.intake?.status,
      branch: state.branch,
      tasks,
      receipts: Object.keys(state.receipts ?? {}),
      finished: state.finished,
    };
  }
  throw Error('지원하지 않는 과업 명령입니다.');
}

function inspect(root, { path, prefix = '' }) {
  if (path === undefined)
    return gitText(root, ['ls-tree', '-rz', '--name-only', 'HEAD'])
      .split('\0')
      .filter((p) => p && p.startsWith(prefix))
      .slice(0, 1000);
  if (
    typeof path !== 'string' ||
    !path ||
    path.startsWith('/') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw Error('저장소 상대 경로가 필요합니다.');
  return git(root, ['cat-file', 'blob', 'HEAD:' + path])
    .toString()
    .slice(0, 100000);
}

async function serve(root) {
  for await (const line of createInterface({ input: process.stdin })) {
    let request;
    try {
      request = JSON.parse(line);
      if (!Object.hasOwn(request, 'id')) continue;
      let result;
      switch (request.method) {
        case 'initialize':
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'lubyanka', version: '1' },
          };
          break;
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools };
          break;
        case 'tools/call': {
          try {
            const { name, arguments: args = {} } = request.params;
            if (!tools.some((t) => t.name === name)) throw Error('지원하지 않는 도구입니다.');
            const value =
              name === 'workflow'
                ? await controlLease(root,'session-control', () => workflow(root, args))
                : inspect(root, args);
            result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
          } catch (error) {
            result = { isError: true, content: [{ type: 'text', text: error.message }] };
          }
          break;
        }
        default:
          throw Error('지원하지 않는 MCP 메서드입니다.');
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    } catch (error) {
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request?.id ?? null,
          error: { code: -32601, message: error.message },
        }),
      );
    }
  }
}

if (process.argv[1] && (await realpath(process.argv[1])) === entry) {
  // Replacement refs and grafts are local and unverified. No command of this package reads through them.
  process.env.GIT_NO_REPLACE_OBJECTS = '1';
  process.env.GIT_GRAFT_FILE = devNull;
  try {
    const mode = process.argv[2];
    if (mode === 'hook') {
      const event = JSON.parse(readFileSync(0, 'utf8'));
      const cwd = await realpath(event.cwd);
      const root = process.argv[3]
        ? await realpath(process.argv[3])
        : gitText(cwd, ['rev-parse', '--show-toplevel']);
      if (process.argv[4]) {
        const workspace = await realpath(process.argv[4]);
        const within = relative(root, cwd);
        if (cwd !== workspace && (isAbsolute(within) || within === '..' || within.startsWith('../')))
          throw Error('등록한 세션 폴더와 작업 저장소를 확인하세요.');
      }
      console.log(JSON.stringify(await hook(event, root)));
    } else if (mode === 'serve')
      await serve(
        await realpath(process.argv[3] || gitText(process.cwd(), ['rev-parse', '--show-toplevel'])),
      );
    else throw Error('세션 어댑터 명령 오류');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
