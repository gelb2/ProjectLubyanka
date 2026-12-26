import {admission,cancelled,withProjectLock} from './src/core/control/halt.mjs';
import {acceptedNote,acceptedOutput,selectTask} from './dispatch.mjs';
import {latest as latestLedger, latestClosedOutput, latestOwedOutput} from './gosplan.mjs';
import {settingsRefusal} from './src/core/gosplan/gosplan.mjs';
import { approvedIntake } from './intake.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { evaluateOracle, findUnresolved, phases, rulesForPhase } from './engine.mjs';
import { command, git, gitText, imageId, runLab } from './src/core/shared/lab.mjs';
import { messageParts, requireHookReceipt, requireHooks, unguardedWorktrees } from './hooks.mjs';
import { SAME, isRefusal, refusal } from './src/core/shared/refusal.mjs';
import { finish as documentReport, invalidReview, validateReview, readCodeReview, readRegularFile, resolveDocuments, start } from './src/core/shared/lifecycle.mjs';
import { archive, checkIntegrationTip, checkReleaseTip, checkRemotesRecord, configName, hasText, hash, json, projectOracle, readProject, readState, recordedRemotes, recordIntegrationTips, recordReleaseTips, releaseBranchOf, save, stateDir } from './src/core/shared/project.mjs';
import { read as readFormat } from './src/core/shared/formats.mjs';
import { isTakenOverTask, legacyTaskOf, legacyWarning, restartFromTip, taskDamage } from './src/core/shared/legacy-inventory.mjs';
import { checkFinishExtension, checkHarness, reportPolicy, verifyReport } from './report.mjs';
import { auditMethod, methodAuditRegistered } from './method-audit.mjs';
import { executeScenarioGate, scenarioContract } from './src/core/sharashka/sharashka.mjs';
import { current, receiptFor, reread } from './plan-authority.mjs';
import { completedCampaign, endsOrderBranch, refuseEmptyClose, sealedPromotion, unauditedBase } from './fallback.mjs';
import { selfUpgrade } from './self-upgrade.mjs';

const procedure = 'LUBYANKA-ORACLE.md';
// The ways on from a stopped step, written once. Each is a command that runs in the state that names it.
const resumeNext = 'lubyanka begin <Git 루트> <같은 사용자 지시 파일> --resume으로 이어 가세요.';
const freshNext = 'lubyanka begin <Git 루트> <사용자 지시 파일>로 새 과업을 시작하세요.';
const sessionNext = 'lubyanka session-run <Git 루트> <지시 파일> [승인 대기 중인 세션 ID]로 요청을 접수한 세션에서 다시 시작하세요.';
const verifyNext = phase => `lubyanka verify <Git 루트> ${phase}로 현재 후보를 다시 검증하세요.`;
const settleNext = 'lubyanka settle <Git 루트> offer로 서명 후보를 올린 뒤 lubyanka settle <Git 루트> integrate로 반영하세요.';
const mergeNext = 'lubyanka verify <Git 루트> merge <기능 브랜치>로 최신 통합 브랜치 끝과 병합 후보를 함께 검증한 뒤 검증한 병합 커밋으로 갱신하세요.';
// A message another module wrote as "머리말 · 원인: … · 다음: …" keeps its text: the head and the next step are split from it.
const unauditedFrom = text => { const part = messageParts(text); return refusal('GATE-BASE-UNAUDITED', 'STATE', `${part.head}`, { cause: part.cause, next: part.next }); };
const damagedFrom = text => { const part = messageParts(text); return refusal('GATE-TASK-DAMAGED', 'INTEGRITY', `${part.head}`, { cause: part.cause, next: part.next }); };
const settingsFrom = text => { const part = messageParts(text); return refusal('GATE-SETTINGS-DIFFER', 'TREE', `${part.head}`, { cause: part.cause, next: part.next }); };
// Said when the text a hook adds after a refusal also names a step: it goes to the end of the next step.
function extended(error, text) {
  error.message += text;
  if (isRefusal(error)) error.next += text;
}
const unauditedRefusal = async (root, found, tip, name) => unauditedFrom(await unauditedMessage(root, found, tip, name));
const baselineMoved = () => refusal('GATE-BASELINE-MOVED', 'STATE', `통합 기준이 바뀌었습니다. ${reread}`, { cause: SAME, next: resumeNext });
const finishedMismatch = () => refusal('GATE-FINISHED-MISMATCH', 'INTEGRITY', '기존 종료 결과와 재요청의 소유자·근거가 다릅니다.', {
  cause: SAME, next: '이미 끝난 과업의 보고는 같은 근거로만 다시 낼 수 있습니다. 다른 근거로 보고하려면 새 지시로 lubyanka begin <Git 루트> <사용자 지시 파일>을 실행하세요.',
});
const reviewConflict = head => refusal('REVIEW_CONFLICT', 'STATE', `${head}`, {
  code: 'REVIEW_CONFLICT', cause: SAME, next: 'lubyanka finish <Git 루트> <단계>로 현재 정본·후보에서 종료 보고를 다시 제출하세요.',
});


function oracleIssues(name, content, profile) {
  return findUnresolved(projectOracle(json(content, name),profile));
}

const comparable = text => text.normalize('NFKC').replace(/\s+/g, ' ');

function integration(root, docs, optional = false) {
  const args = ['rev-parse', '--verify', `refs/heads/${docs.config.integrationBranch}^{commit}`];
  if (optional) {
    const result = command('git', args, root);
    return result.status === 0 ? result.stdout.toString().trim() : null;
  }
  return gitText(root, args);
}

function head(root) {
  return gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
}

function treeOf(root, object) {
  return gitText(root, ['rev-parse', '--verify', `${object}^{tree}`]);
}

function parentsOf(root, object) {
  return gitText(root, ['show', '-s', '--format=%P', object]).split(' ');
}

function isTestedMerge(root, receipt, commit) {
  if (treeOf(root, commit) !== receipt.tree) return false;
  if (commit !== receipt.source) return isDeepStrictEqual(parentsOf(root, commit), [receipt.target, receipt.source]);
  return command('git', ['merge-base', '--is-ancestor', receipt.target, commit], root).status === 0;
}

// A work branch starts at the integration tip, or on commits a ledger of this repository settled.
// A ledger of this repository that was closed from the command line takes commits as evidence afterwards (decision 134).
async function closeHint(root) {
  let ledger;
  try { ledger=await latestLedger(root); } catch { return ''; }
  return ledger?.closed ? ` 정리한 원장(campaign ${ledger.campaign.slice(0,12)})에 이 커밋들이 그 원장의 일이면 lubyanka ledger <Git 루트> close --campaign ${ledger.campaign.slice(0,12)} --add-evidence <커밋> --reason "<사유>"로 근거를 더하세요.` : '';
}

async function unauditedMessage(root, found, tip, name) {
  if (found.tooMany) return `작업 브랜치의 밑에 검사받지 않은 커밋이 1000개를 넘습니다 · 통합 브랜치 ${name}(${tip.slice(0,12)}). 다음: 통합 브랜치의 끝에서 작업 브랜치를 새로 만들어 begin부터 시작하세요.`;
  const first=found.commits.at(-1);
  const subject=gitText(root,['show','-s','--format=%s',first]).slice(0,60);
  return `작업 브랜치의 밑에 검사받지 않은 커밋이 있습니다 · ${found.count}개 · 첫 커밋 ${first.slice(0,12)} ${subject} · 통합 브랜치 ${name}(${tip.slice(0,12)})에 없고 이 저장소의 원장이 정산한 커밋도 아닙니다. 이 커밋들은 예심·검측·감찰을 거치지 않았습니다. 다음: 통합 브랜치의 끝에서 작업 브랜치를 새로 만들어 begin부터 시작하세요. 그 커밋의 변경이 필요하면 그 변경을 지시로 내어 과업으로 만드세요.${await closeHint(root)}`;
}

async function startingPoint(root, docs, baseline, accepted) {
  const at=head(root);
  if (at===baseline) return {integration:baseline};
  const name=docs.config.integrationBranch;
  // The branch of a standing order ends where that order's ledger recorded it: it is that order's own end, not a stale base.
  const ownBranch=command('git',['symbolic-ref','-q','HEAD'],root).stdout.toString().trim();
  if (ownBranch && await endsOrderBranch(root,at,ownBranch)) return {stack:true};
  if (command('git',['merge-base','--is-ancestor',at,baseline],root).status===0) {
    const behind=gitText(root,['rev-list','--count',`${at}..${baseline}`]);
    const branch=command('git',['symbolic-ref','-q','--short','HEAD'],root).stdout.toString().trim() || 'HEAD';
    throw refusal('GATE-BRANCH-BEHIND', 'STATE', `작업 브랜치 ${branch}가 통합 브랜치 ${name}의 끝보다 ${behind}커밋 뒤에 있습니다 · 브랜치 끝 ${at.slice(0,12)} · 통합 끝 ${baseline.slice(0,12)}`, {
      cause: '개발 지시는 통합 브랜치의 끝에서 시작합니다.',
      next: `git switch -c <새 브랜치> ${name}으로 새 브랜치를 만들어 다시 begin하세요. 같은 지시의 예심 승인은 예심이 읽은 것이 그대로이면 이월됩니다.`,
    });
  }
  const found=await unauditedBase(root,at,baseline);
  if (found.count) throw await unauditedRefusal(root,found,baseline,name);
  accepted?.push(...found.accepted ?? []);
  return {stack:true};
}

export async function begin(root, requestFile, { kind = 'development', resume = false } = {}) {
  if (!['development', 'answer'].includes(kind)) throw refusal('GATE-KIND', 'INPUT', 'kind는 development 또는 answer여야 합니다.', { cause: SAME, next: '--kind에 development 또는 answer를 지정해 같은 명령을 다시 실행하세요.' });
  const directory = stateDir(root);
  return withProjectLock(root, directory, async () => {
    const docs = await readProject(root);
    const baseline = await anchored(root, docs.config.integrationBranch) ?? null;
    const branches = hostBranches(root, docs.config.integrationBranch, baseline ?? undefined);
    if (branches.releaseRef !== branches.integrationRef) await checkReleaseTip(root, branches.release, branchTip(root, branches.releaseRef));
    await checkRemotesRecord(root);
    await requireHookReceipt(root);
    const instruction = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(requestFile));
    if (!hasText(instruction)) throw refusal('GATE-INSTRUCTION-EMPTY', 'INPUT', '사용자 지시 원문이 필요합니다.', { cause: SAME, next: '사용자 지시 파일에 지시 원문을 적어 같은 명령을 다시 실행하세요.' });
    const unresolved = findUnresolved(docs.manifest);
    const task = randomUUID();
    let reviewPath = join(directory, `review-${task}.json`);
    let previousFailure;
    let recoveryRequired = kind === 'development' && (docs.config.recoveryPhrases ?? []).some(s=>comparable(instruction).includes(comparable(s)));
    // A state this version cannot place is not continued: a new begin replaces it, and its bytes stay in pre-upgrade/.
    // One a newer writer left is refused by name.
    const prior = await readFile(join(directory, 'task.json')).then(bytes => readState(bytes, join(directory, 'task.json')), error => {
      if (error.code !== 'ENOENT' && error.code !== 'FORMAT_UNKNOWN') throw error;
    });
    if (prior?.pendingRequest && !await cancelled(root,prior.task)) {
      await retireStaleRequest(root,directory,prior,docs);
      throw refusal('GATE-REQUEST-PENDING', 'STATE', '이미 접수한 요청을 같은 세션에서 먼저 복구하세요.', { cause: SAME, next: sessionNext });
    }
    // A resumed task on the same commit keeps what its first start recorded; a task begun by 0.14.7 or
    // earlier has no record and continues.
    const warnings = [];
    const accepted = [];
    // A task a released version wrote that this code does not list (begun after this code was installed, or its list is lost)
    // is taken over as a task of this code: its start is recorded now by the same rules as a new task (decision 48).
    const takenOver = resume && prior && kind === 'development' && prior.kind === kind && isTakenOverTask(root, prior);
    const base = kind !== 'development' || !baseline ? undefined
      : resume && prior?.head === head(root) && !takenOver ? prior.base : await startingPoint(root, docs, baseline, accepted);
    // A branch behind the tip is refused above first: its older settings are fixed by moving the branch.
    // A task the inventory lists (begun by 0.14.7 or earlier) continues with warnings; one it does not list that lacks
    // its base is damaged. A resumed task is a new task id: it is the listed one only where it shows the listed task's
    // instruction, branch and review record again and records no start of its own.
    const branchName = gitText(root,['rev-parse','--abbrev-ref','HEAD']);
    const priorDamage = resume && prior && !takenOver ? taskDamage(root, prior) : undefined;
    if (priorDamage) throw damagedFrom(priorDamage);
    const legacyId = resume && prior && kind === 'development' && !base
      ? legacyTaskOf(root, {task, instruction, branch: branchName, reviewPath: prior.reviewPath, base}) : undefined;
    if (resume && prior && kind === 'development' && prior.kind === kind && prior.instruction.trim() === instruction.trim() && baseline && !base && legacyId === undefined) {
      throw refusal('GATE-RESUME-NO-BASE', 'STATE', '이어받을 과업이 시작 기준(base) 없이 이어질 수 없습니다', {
        cause: `이 과업은 시작 기준 없이 이어받을 수 있는 옛 과업(0.14.7 이하)의 목록 항목과 지시·브랜치·검토 기록이 모두 같아야 하는데 현재 브랜치(${branchName})와 기록이 맞지 않습니다.`,
        next: '과업을 시작한 브랜치에서 begin --resume을 실행하거나, 통합 브랜치의 끝에서 새 브랜치를 만들고 그 브랜치에서 begin --resume을 실행하세요(새 시작 기준이 기록됩니다).',
      });
    }
    if (takenOver) warnings.push('이 과업은 0.14.7이 이 판의 설치 뒤에 시작했거나 옛 과업 목록에 없어, 이 판의 새 과업으로 이어받았습니다 · 옛 과업 유예 없이 새 규칙(시작 기준 기록, 통합 기준의 설정)을 적용합니다.');
    if (kind === 'development' && baseline) {
      const differs = settingsRefusal(root, head(root), baseline, docs.config.integrationBranch, legacyId !== undefined);
      if (legacyId !== undefined) {
        warnings.push(legacyWarning('begin --resume'));
        if (differs) warnings.push(differs);
      } else if (differs) throw settingsFrom(differs);
    }
    if (resume) {
      if (prior?.instruction.trim() !== instruction.trim() || prior.kind !== kind || prior.root !== root) {
        throw refusal('GATE-RESUME-MISMATCH', 'INPUT', '이어받을 사용자 지시 또는 작업 종류가 다릅니다.', {
          cause: SAME, next: '--resume에는 과업을 시작한 지시 파일과 같은 파일(같은 --kind)을 지정하세요. 다른 지시는 --resume 없이 lubyanka begin <Git 루트> <사용자 지시 파일>로 시작하세요.',
        });
      }
      const review = json(await readFile(prior.reviewPath), '작업 검토');
      if (review.before.oracle.name !== docs.oracle.path || review.before.selfCritique.name !== docs.critique[0].path) {
        throw refusal('GATE-RESUME-PATHS', 'STATE', '정답지 또는 자아비판문 경로가 바뀌었습니다. 새 작업으로 시작하세요.', {
          cause: SAME, next: '정답지·자아비판문 경로를 과업 시작 때의 값으로 되돌려 --resume으로 이어 가거나, 새 지시 파일로 lubyanka begin <Git 루트> <새 사용자 지시 파일>을 실행하세요. 같은 지시 파일은 미해결 검증 기록 때문에 거부될 수 있습니다.',
        });
      }
      reviewPath = prior.reviewPath;
      previousFailure = prior.failed || prior.previousFailure;
      if (prior.draftFailure) {
        const filename = `draft-recheck-${prior.task}.json`;
        if (prior.draftFailure.filename !== filename ||
            hash(await readFile(join(directory, filename))) !== prior.draftFailure.evidenceHash) {
          throw refusal('GATE-DRAFT-EVIDENCE', 'INTEGRITY', '보고 초안의 재검증 근거가 바뀌었습니다.', {
            cause: SAME, next: '초안 재검증 기록(draft-recheck)이 바뀌어 이어받을 수 없습니다. 지시 원문을 한 줄 바꾼 새 지시 파일로 lubyanka begin <Git 루트> <새 사용자 지시 파일>을 실행하세요.',
          });
        }
      }
      recoveryRequired ||= Boolean(previousFailure || prior.draftFailure || prior.recoveryRequired);
    } else {
      if (prior?.root === root && prior.kind === kind && prior.instruction.trim() === instruction.trim() &&
          (prior.failed || prior.draftFailure || prior.previousFailure || (prior.recoveryRequired && !prior.finished))) {
        throw refusal('GATE-UNRESOLVED-RECORD', 'STATE', '같은 요청의 미해결 검증 기록이 있습니다', {
          cause: '같은 지시로 시작한 과업이 검증에 실패했거나 복구할 일이 남은 채 끝나지 않았습니다. 새로 시작하면 그 기록이 이어지지 않습니다.',
          next: '같은 지시 파일로 begin --resume으로 이어 가세요.',
        });
      }
      const paths = await resolveDocuments(root, docs.config.oracle, docs.config.selfCritique, procedure);
      await start(root, paths, reviewPath, new Set(), (name,content)=>oracleIssues(name,content,docs.config.oracleProfile), { quiet: true });
    }
    const owed = { ...await latestClosedOutput(root), ...await latestOwedOutput(root) };
    await save(directory, 'task.json', {
      root, task, kind, intakeVersion:kind === 'development' ? 1 : undefined, resumed: resume, instruction, branch: branchName, head: head(root), baseline, base,
      hashes: docs.hashes, reconsiderPhrases:docs.config.reconsiderPhrases ?? [], reviewPath, receipts: {}, previousFailure, recoveryRequired,
    });
    const unguarded = await unguardedWorktrees(root);
    return { task, instruction, selfCritique: docs.critique, contract: docs.contract, oracle: docs.oracle, unresolved, reviewPath, ...owed, ...acceptedOutput(accepted), ...(warnings.length ? { warnings } : {}), ...(unguarded.length ? { unguarded } : {}) };
  });
}

async function checkDraft(directory, state, texts) {
  // The draft and the registered phrases are compared in the same Unicode form.
  const draft = comparable(texts.filter(hasText).join('\n'));
  const triggers = (state.reconsiderPhrases ?? []).filter(phrase => draft.includes(comparable(phrase)));
  if (!triggers.length) return { status: 'clear' };
  const failure = { task: state.task, draftHash: hash(draft), triggers };
  const filename = `draft-recheck-${state.task}.json`;
  const evidenceHash = await save(directory, filename, failure);
  await save(directory, 'task.json', {
    ...state, pendingRequest: undefined, finishBinding: undefined, receipts: {}, draftFailure: { filename, evidenceHash }, finished: undefined,
  });
  return { status: 'fail', evidence: join(directory, filename), next: reread };
}

export async function reviewDraft(root, file) {
  const directory = stateDir(root);
  return withProjectLock(root, directory, async () => {
    const { state } = await current(root, directory);
    const { content } = await readRegularFile(file, '보고 초안');
    if (!hasText(content.toString('utf8'))) throw refusal('GATE-DRAFT-EMPTY', 'INPUT', '보고 초안이 비어 있습니다.', { cause: SAME, next: '초안 파일에 보고 초안 본문을 적어 lubyanka review-draft <Git 루트> <초안.txt>를 다시 실행하세요.' });
    return checkDraft(directory, state, [content.toString('utf8')]);
  });
}

export async function plan(root, planFile) {
  const directory = stateDir(root);
  return withProjectLock(root, directory, async () => {
    const { state, docs } = await current(root, directory);
    if (docs.contract.content.includes('<!-- lubyanka-contract-pending -->')) {
      throw refusal('GATE-CONTRACT-PENDING', 'POLICY', '프로젝트 정본에 사용자 요구와 보존 범위를 기입하고 전문을 다시 읽으세요.', {
        cause: SAME, next: `정본 ${docs.contract.path ?? docs.config.contract}에서 lubyanka-contract-pending 표시를 지우고 사용자 요구와 보존 범위를 기입한 뒤, ${resumeNext} 그다음 plan을 다시 실행하세요.`,
      });
    }
    if (!state.baseline) throw refusal('GATE-NO-BASELINE', 'STATE', '통합 브랜치를 준비하고 현재 지시로 다시 시작하세요.', {
      cause: SAME, next: 'lubyanka.json의 integrationBranch가 가리키는 통합 브랜치를 만든 뒤 lubyanka begin <Git 루트> <같은 사용자 지시 파일>로 다시 시작하세요.',
    });
    for (const phase of state.kind === 'answer' ? ['plan'] : phases) reportPolicy(root, docs, state.baseline, phase);
    const proposal = json(await readFile(planFile), '실행 계획');
    const rules = state.kind === 'answer' ? rulesForPhase(docs.manifest, 'plan') : docs.manifest.requirements;
    const required = new Set(rules.map(rule => rule.requirementId));
    if (!Array.isArray(proposal?.decisions) || !hasText(proposal?.instruction) ||
        proposal.instruction.trim() !== state.instruction.trim()) {
      throw refusal('GATE-PLAN-INSTRUCTION', 'INPUT', '계획에 현재 사용자 지시 원문과 그에 따른 결정을 작성하세요.', {
        cause: SAME, next: '계획 JSON의 instruction에 사용자 지시 원문을 그대로 쓰고 decisions 배열을 채워 lubyanka plan <Git 루트> <계획 JSON>을 다시 실행하세요.',
      });
    }
    for (const decision of proposal.decisions) {
      const doc = docs.critique.find(item => item.path === decision?.path);
      if (!required.delete(decision?.id) || !doc ||
          ![decision?.quote, decision?.decision, decision?.reason, decision?.falsifier].every(hasText) ||
          !doc.content.includes(decision.quote.trim())) {
        throw refusal('GATE-PLAN-DECISION', 'INPUT', `계획의 요구·자아비판 원문·결정·이유·기각 조건을 점검하세요 · ${decision?.id ?? '?'}`, {
          cause: SAME, next: `계획 JSON의 ${decision?.id ?? '해당'} 결정에 정답지의 요구 ID, 자아비판문에 있는 원문 quote, decision, reason, falsifier를 모두 채워 lubyanka plan <Git 루트> <계획 JSON>을 다시 실행하세요.`,
        });
      }
    }
    if (required.size) {
      throw refusal('GATE-PLAN-MISSING-REQUIREMENT', 'INPUT', `계획에서 빠진 사용자 요구 · ${[...required].join(', ')}`, {
        cause: SAME, next: `계획 JSON의 decisions에 ${[...required].join(', ')}의 결정을 더해 lubyanka plan <Git 루트> <계획 JSON>을 다시 실행하세요.`,
      });
    }
    if (head(root) !== state.head) throw refusal('GATE-PLAN-HEAD-MOVED', 'STATE', `계획 대상 커밋이 바뀌었습니다. ${reread}`, { cause: SAME, next: resumeNext });
    if (state.intakeVersion) {
      const row = approvedIntake(state);
      proposal.intake = {seal:row.seal,documents:row.documents ?? row.record.documents, decisions:row.decisions, axes:row.record.draft.axes, orders:row.record.mapped.parts};
    }
    await save(directory, 'task.json', { ...state, plan: proposal, receipts: {} });
    return { status: 'recorded', task: state.task, next: 'verify plan', semanticReview: '기준 커밋에 있는 독립 계획 검토기가 결정과 근거를 대조합니다.' };
  });
}

// The trusted reviewer supplies these quotations after matching the task to tests.
function coversInstruction(plan, coverage) {
  if (!Array.isArray(coverage) || !coverage.length) return false;
  const decisions = new Set(plan.decisions.map(row => row.id));
  let remaining = plan.instruction.trim();
  for (const row of coverage) {
    if (!hasText(row?.quote) || !Array.isArray(row.ids) || !row.ids.length ||
        !row.ids.every(id => decisions.has(id))) return false;
    const quote = row.quote.trim();
    if (!remaining.startsWith(quote)) return false;
    remaining = remaining.slice(quote.length).trimStart();
  }
  return remaining.length === 0;
}

function confirmTreeDocs(root, tree, hashes, merge) {
  for (const [path, digest] of Object.entries(hashes)) {
    if (hash(git(root, ['show', `${tree}:${path}`])) !== digest) {
      // The merge candidate carries the integration tip's documents; the task recorded the ones its branch had.
      const why = merge ? `병합 후보는 통합 브랜치(${merge.integration}) 끝의 정본을 가지는데 이 과업은 작업 브랜치가 시작한 때의 것을 기록했습니다(브랜치가 통합 끝에서 갈라지지 않았거나 통합 브랜치가 그사이 바꿨습니다).`
        : '후보의 정본이나 정답지가 이 과업이 착수할 때 기록한 것과 다릅니다.';
      const fix = merge ? restartFromTip(merge.integration).replace(/^다음: /u, '') : `후보에서 ${path}를 착수 때의 내용으로 되돌린 뒤 같은 검증을 다시 실행하세요. 바꾼 내용이 맞다면 ${resumeNext}`;
      throw refusal('GATE-TREE-DOCUMENTS', 'TREE', `시험 후보에서 정본이나 정답지가 달라졌습니다 · ${path}`, { cause: why, next: fix });
    }
  }
}

async function featureEvidence(root, directory, state, source) {
  const receipt = await receiptFor(directory, state, 'feature');
  if (receipt.tree === treeOf(root,source) && receipt.completedHead === source) {
    await completedCampaign(root,state,receipt.tree,source,true);
    return;
  }
  if (receipt.tree !== treeOf(root, source) || !isDeepStrictEqual(parentsOf(root, source), [state.head])) {
    throw refusal('GATE-FEATURE-COMMIT', 'STATE', '기능 시험을 통과한 커밋이 필요합니다.', {
      cause: SAME, next: 'lubyanka verify <Git 루트> feature로 병합할 기능 브랜치의 끝을 먼저 시험하세요. 시험한 커밋만 병합 후보가 됩니다.',
    });
  }
}

// Tasks begun under the new rule carry the record of where they started; their base is checked again where
// the work lands. A task begun by 0.14.7 or earlier continues with a warning.
async function checkBase(root, state, docs, target) {
  if (state.kind !== 'development') return;
  const damaged=taskDamage(root, state);
  if (damaged) throw damagedFrom(damaged);
  const found=await unauditedBase(root, state.head, target);
  // Past the damage test, a task with no base is one the inventory lists.
  if (found.accepted?.length) process.stderr.write(acceptedNote(found.accepted) + '\n');
  if (!state.base) {
    process.stderr.write(`${legacyWarning('verify merge')}${found.count ? ' · ' + await unauditedMessage(root, found, target, docs.config.integrationBranch) : ''}\n`);
    return;
  }
  if (!found.count) return;
  throw await unauditedRefusal(root, found, target, docs.config.integrationBranch);
}

// `notes` collects what the closed-ledger check says (the ledger closed by the user, evidence accepted on a close record) so the result carries it too.
async function candidate(root, directory, phase, state, docs, source, notes = {}) {
  if (!state.plan) throw refusal('GATE-NO-PLAN', 'STATE', 'plan을 완료해야 시험할 수 있습니다.', { cause: SAME, next: 'lubyanka plan <Git 루트> <계획 JSON>으로 계획을 기록한 뒤 verify를 다시 실행하세요.' });
  if (phase === 'plan') {
    if (head(root) !== state.head) throw refusal('GATE-PLAN-HEAD-MOVED', 'STATE', `계획 대상 커밋이 바뀌었습니다. ${reread}`, { cause: SAME, next: resumeNext });
    return { tree: gitText(root, ['write-tree']), parent: state.head };
  }
  if (state.kind === 'answer') throw refusal('GATE-ANSWER-PHASE', 'STATE', '질문 응답은 계획 단계에서 실측을 검증하세요.', { cause: SAME, next: 'lubyanka verify <Git 루트> plan으로 실측을 검증하세요.' });
  await receiptFor(directory, state, 'plan');
  const issued=await latestLedger(root);
  if (issued?.plan?.task===state.task && issued.tasks.some(t=>t.state==='QUARANTINED')) {
    throw refusal('GATE-QUARANTINED-TASK', 'STATE', '격리된 태스크가 남아 있습니다.', {
      cause: SAME, next: '격리된 과업은 이 과업 안에서 되돌리지 못합니다. 그 과업의 지시 구간에 줄을 더한 지시로 새 계획 승인을 받은 뒤 이 브랜치에서 lubyanka gosplan <Git 루트> replace <지시 폴더>로 대신 발령하고, verify를 다시 실행하세요.',
    });
  }
  if (phase === 'feature' && issued?.plan?.task===state.task) refuseEmptyClose(issued);
  if (phase === 'feature') {
    const commit = head(root);
    if (commit !== state.head) {
      const tree = gitText(root,['write-tree']);
      const done=await completedCampaign(root,state,tree,commit,true);
      if (done.closed) notes.closed=done.closed;
      if (done.accepted_evidence) notes.accepted_evidence=done.accepted_evidence;
      return {tree,parent:state.head,completedHead:commit};
    }
    const branch = gitText(root, ['symbolic-ref', '--short', 'HEAD']);
    if (branch === docs.config.integrationBranch) throw refusal('GATE-FEATURE-BRANCH', 'STATE', '별도 기능 브랜치에서 시험하세요.', {
      cause: SAME, next: 'git switch -c <새 기능 브랜치>로 기능 브랜치를 만들어 변경을 옮긴 뒤 lubyanka verify <Git 루트> feature를 다시 실행하세요.',
    });
    return { tree: gitText(root, ['write-tree']), parent: state.head };
  }
  if (!hasText(source) || source.startsWith('-')) throw refusal('GATE-MERGE-SOURCE', 'INPUT', '병합할 기능 브랜치 또는 커밋을 지정하세요.', {
    cause: SAME, next: 'lubyanka verify <Git 루트> merge <기능 브랜치 또는 커밋>으로 병합할 대상을 지정해 다시 실행하세요.',
  });
  const target = integration(root, docs);
  if (target !== state.baseline) throw baselineMoved();
  const commit = gitText(root, ['rev-parse', '--verify', `${source}^{commit}`]);
  await checkBase(root, state, docs, target);
  await featureEvidence(root, directory, state, commit);
  return { tree: gitText(root, ['merge-tree', '--write-tree', target, commit]), target, source: commit };
}

export async function audit(root) {
  const docs = await readProject(root);
  const baseline = branchTip(root, `refs/heads/${docs.config.integrationBranch}`);
  if (!baseline) throw refusal('GATE-NO-INTEGRATION-BRANCH', 'STATE', `이 복제본에 통합 브랜치 ${docs.config.integrationBranch}가 없습니다. 브랜치를 만든 뒤 다시 실행하세요.`, {
    cause: SAME, next: `git branch ${docs.config.integrationBranch} <통합 브랜치로 쓸 커밋>으로 브랜치를 만든 뒤 lubyanka audit <Git 루트>를 다시 실행하세요.`,
  });
  // A host that has just added its configuration has not integrated it yet. That is said in words, not as a Git error.
  if (command('git', ['cat-file', '-e', `${baseline}:${configName}`], root).status !== 0) {
    throw refusal('GATE-NO-CONFIG', 'STATE', `통합 브랜치 ${docs.config.integrationBranch}에 ${configName}이 아직 없습니다. 설정을 통합 브랜치에 병합한 뒤 다시 실행하세요.`, {
      cause: SAME, next: `${configName}을 통합 브랜치 ${docs.config.integrationBranch}에 병합한 뒤 lubyanka audit <Git 루트>를 다시 실행하세요.`,
    });
  }
  // The method audit is optional. A host without it has nothing to fail here.
  if (!methodAuditRegistered(root, docs, baseline)) return { status: 'unconfigured', reason: '자아비판·정답지 검산(methodAudit)을 등록하지 않은 호스트입니다. 이 검사는 선택 기능이며 통합 기준 lubyanka.json의 methodAudit과 methodReview로 등록합니다.' };
  return auditMethod(root, docs, baseline, gitText(root, ['write-tree']), imageId(root, docs.config.image));
}

function requestDigest(request) {
  return hash(JSON.stringify(request));
}

export function mayCorrectFinish(pending, session, prompt) {
  return pending?.kind === 'finish' && pending.retryable === true &&
    pending.request.session === session && !!pending.digest &&
    (pending.request.submission === prompt.submission || pending.digest === prompt.correctionOf);
}

async function bindRequest(directory, state, tree, kind, request, replay) {
  if (request.task !== state.task || request.baseline !== state.baseline || request.tree !== tree ||
      !/^[a-f0-9]{64}$/u.test(request.session) || !hasText(request.submission)) {
    throw refusal('GATE-REQUEST-BINDING', 'STATE', '현재 과업·후보에 결합된 요청이 필요합니다.', { cause: SAME, next: sessionNext });
  }
  const sessionDir = join(directory,'sessions',request.session);
  const owner = json(await readFile(join(directory,'session-owner.json')),'현재 소유 세션');
  const session = json(await readFile(join(sessionDir,'owner.json')),'세션 소유 과업');
  const prompt = json(await readFile(join(sessionDir,'prompt.json')),'현재 사용자 제출');
  if (owner.session !== request.session || owner.task !== state.task || session.task !== state.task ||
      prompt.submission !== request.submission || (state.finished && !state.finishBinding?.session && session.submission !== prompt.submission))
    throw refusal('GATE-REQUEST-OWNER', 'STATE', '현재 과업의 소유자·제출이 달라졌습니다.', { cause: SAME, next: sessionNext });
  const pending = { kind, phase: 'feature', request, digest: requestDigest(request) };
  if (kind === 'finish' && !replay && mayCorrectFinish(state.pendingRequest, request.session, prompt))
    pending.supersedes = state.pendingRequest.digest;
  if (replay && (state.pendingRequest?.kind !== kind || state.pendingRequest.digest !== pending.digest ||
      !isDeepStrictEqual(state.pendingRequest.request, request))) {
    throw refusal('GATE-REQUEST-REPLAY', 'INTEGRITY', '재개할 요청 원본이 달라졌습니다.', { cause: SAME, next: sessionNext });
  }
  return pending;
}

// A changed candidate cannot inherit a pass from a verification that lost its client.
async function retireStaleRequest(root,directory,state,docs) {
  const pending=state.pendingRequest;
  if (!pending || (pending.request.tree === gitText(root,['write-tree']) &&
      pending.request.baseline === integration(root,docs) && isDeepStrictEqual(state.hashes,docs.hashes))) return;
  await admission(root,state.task,async ()=>{
    const next={...state,receipts:{...state.receipts}};
    delete next.pendingRequest;
    delete next.finished;
    delete next.finishBinding;
    delete next.receipts.feature;
    delete next.receipts.merge;
    const prepared=pending.prepared;
    if (prepared && (prepared.hash !== requestDigest(prepared.evidence) ||
        prepared.evidence.requestDigest !== pending.digest || prepared.evidence.tree !== pending.request.tree ||
        prepared.evidence.task !== state.task || prepared.evidence.requestId !== pending.request.id))
      throw refusal('GATE-PREPARED-FINGERPRINT', 'INTEGRITY', '보관한 검측 결과의 과업·후보 지문이 다릅니다.', { cause: SAME, next: verifyNext('<plan|feature|merge>') });
    if (prepared && prepared.evidence.verdict.status !== 'pass') {
      const filename=`evidence-${state.task}-${pending.phase}.json`;
      const evidenceHash=await save(directory,filename,prepared.evidence);
      next.failed={task:state.task,phase:pending.phase,filename,evidenceHash};
      next.receipts={};
    }
    await save(directory,'task.json',next);
  });
  throw refusal('GATE-CANDIDATE-MOVED', 'STATE', '검측 도중 후보가 변경됐습니다. 현재 후보를 다시 검증하세요.', { cause: SAME, next: verifyNext('<plan|feature|merge>') });
}

// A different submission may retire a stale candidate, never replace a live one.
export async function rejectOverlappingRequest(root,session,submission) {
  const directory=stateDir(root);
  return withProjectLock(root,directory,async ()=>{
    await current(root,directory,async (root,directory,state,docs)=>{
      const prior=state.pendingRequest.request;
      if (prior.session === session && prior.submission === submission)
        await retireStaleRequest(root,directory,state,docs);
    });
    throw refusal('GATE-REQUEST-INTERRUPTED', 'STATE', '중단된 원래 요청을 먼저 복구하세요.', { cause: SAME, next: sessionNext });
  });
}

async function measureCandidate(root, docs, state, evidence, matrix, manualFile, scenarioFile, request) {
  const {phase,tree}=evidence;
  const observations = Object.create(null);
  rulesForPhase(docs.manifest, phase);
  const checks = docs.config.checks?.[phase];
  if (!Array.isArray(checks) || checks.length === 0) {
    throw refusal('GATE-NO-CHECKS', 'POLICY', `${phase} 단계의 시험 명령을 설정하세요.`, {
      cause: SAME, next: `통합 브랜치의 lubyanka.json checks.${phase}에 시험 명령을 설정해 반영한 뒤 ${resumeNext}`,
    });
  }
  confirmTreeDocs(root, tree, state.hashes, phase === 'merge' ? {integration: docs.config.integrationBranch} : undefined);
  const host = checkHarness(root, docs, state.baseline, phase, tree);
  const limits = { verifyTools: host.verifyTools, ...(host.checkTimeout ? { timeout: host.checkTimeout } : {}) };
  evidence.image = imageId(root, docs.config.image);
  evidence.methodAudit = auditMethod(root, docs, state.baseline, tree, evidence.image);
  if (evidence.methodAudit?.status === 'fail') {
    throw refusal('GATE-METHOD-AUDIT', 'POLICY', `${evidence.methodAudit.issues.join('\n')}`, {
      cause: SAME, next: '정답지와 자아비판문을 위 항목대로 고친 뒤 같은 검증을 다시 실행하세요. 검산 기준은 통합 브랜치의 methodAudit 문서입니다.',
    });
  }
  if (phase === 'plan') {
    if (state.intakeVersion) {
      evidence.intakeSeal=approvedIntake(state).seal;
      if (state.plan.intake?.seal !== evidence.intakeSeal) {
        throw refusal('GATE-INTAKE-SEAL', 'STATE', '계획의 예심 봉인이 다릅니다.', {
          cause: SAME, next: 'lubyanka intake <Git 루트> status로 승인된 예심을 확인한 뒤 lubyanka plan <Git 루트> <계획 JSON>으로 계획을 다시 기록하세요.',
        });
      }
    }
    const baseline = treeOf(root, state.head);
    const baselineConfig = json(git(root, ['show', `${baseline}:${configName}`]), configName);
    if (!isDeepStrictEqual(baselineConfig.reviewPlan, docs.config.reviewPlan)) {
      throw refusal('GATE-REVIEW-PLAN-CHANGED', 'POLICY', '후보에서 독립 계획 검토 명령을 바꿀 수 없습니다.', {
        cause: SAME, next: '후보의 lubyanka.json reviewPlan을 기준 커밋의 값으로 되돌린 뒤 같은 검증을 다시 실행하세요. 바꾸려면 통합 브랜치에 반영한 뒤 그 끝에서 새로 시작하세요.',
      });
    }
    const review = runLab(root, baseline, evidence.image, baselineConfig.reviewPlan, state.plan, { verifyTools: host.verifyTools });
    evidence.planReview = { ...review, tree: baseline };
    if (review.exitCode !== 0) {
      throw refusal('GATE-REVIEW-PLAN-FAILED', 'ENVIRONMENT', `독립 계획 검토 명령 실패 · ${review.exitCode} · ${review.stderr.trim().slice(-800)}`, {
        cause: SAME, next: '독립 계획 검토 명령(lubyanka.json의 reviewPlan)이 격리 실행에서 0으로 끝나게 고친 뒤 lubyanka verify <Git 루트> plan을 다시 실행하세요.',
      });
    }
    const output = json(review.stdout, '독립 계획 검토 결과');
    if (!Array.isArray(output?.reasons) || !output.reasons.length || !output.reasons.every(hasText) ||
        output.accepted !== true) {
      throw refusal('GATE-PLAN-REVIEW-REJECTED', 'STATE', '독립 검토가 계획 근거의 90% 기준을 충족하지 못했거나 이유가 없습니다.', {
        cause: SAME, next: '계획 JSON의 결정·근거·기각 조건을 정답지와 자아비판문 원문에 맞게 보강해 lubyanka plan <Git 루트> <계획 JSON>으로 다시 기록한 뒤 lubyanka verify <Git 루트> plan을 다시 실행하세요.',
      });
    }
    if (!coversInstruction(state.plan, output.coverage)) {
      throw refusal('GATE-PLAN-COVERAGE', 'STATE', '독립 계획 검토에서 사용자 지시 원문에 대응하는 시험 범위가 빠졌습니다.', {
        cause: SAME, next: '계획 JSON의 결정이 사용자 지시 원문 전체를 구절 단위로 덮도록 보강해 lubyanka plan <Git 루트> <계획 JSON>으로 다시 기록한 뒤 lubyanka verify <Git 루트> plan을 다시 실행하세요.',
      });
    }
    // A requirement may be unrelated to this order. The record shows which ones the reviewer linked to no passage.
    const linked = new Set(output.coverage.flatMap(row => row.ids));
    evidence.planReview.unlinked = state.plan.decisions.map(row => row.id).filter(id => !linked.has(id));
    if (evidence.planReview.unlinked.length && baselineConfig.strictPlanCoverage === true) {
      throw refusal('GATE-PLAN-UNLINKED', 'STATE', `독립 계획 검토가 요구를 지시 원문의 구절에 연결하지 않았습니다 · ${evidence.planReview.unlinked.join(', ')}`, {
        cause: SAME, next: `계획 JSON에서 ${evidence.planReview.unlinked.join(', ')}를 지시 원문의 구절에 연결하거나 그 결정을 빼 lubyanka plan <Git 루트> <계획 JSON>으로 다시 기록한 뒤 lubyanka verify <Git 루트> plan을 다시 실행하세요.`,
      });
    }
  }
  for (const args of checks) {
    const result = runLab(root, tree, evidence.image, args, undefined, limits);
    evidence.checks.push(result);
    if (result.exitCode !== 0) {
      throw refusal('GATE-CHECK-FAILED', 'ENVIRONMENT', `격리 시험 명령 실패 · 종료 코드 ${result.exitCode}`, {
        cause: SAME, next: `lubyanka.json checks.${phase}의 시험 명령이 격리 실행에서 0으로 끝나게 고친 뒤 lubyanka verify <Git 루트> ${phase}를 다시 실행하세요.`,
      });
    }
    const output = json(result.stdout, '시험 출력');
    if (!output || typeof output !== 'object' || Array.isArray(output)) {
      throw refusal('GATE-CHECK-OUTPUT', 'POLICY', '시험 출력은 요구 ID를 키로 쓰는 JSON 객체여야 합니다.', {
        cause: SAME, next: `lubyanka.json checks.${phase}의 시험 명령이 {"요구ID": 관측값} 형태의 JSON 객체를 출력하게 고친 뒤 lubyanka verify <Git 루트> ${phase}를 다시 실행하세요.`,
      });
    }
    for (const [id, value] of Object.entries(output)) {
      if (Object.hasOwn(observations, id)) {
        throw refusal('GATE-CHECK-DUPLICATE', 'POLICY', `중복 관측 · ${id}`, {
          cause: SAME, next: `시험 명령들이 요구 ${id}를 한 번만 관측하게 고친 뒤 lubyanka verify <Git 루트> ${phase}를 다시 실행하세요.`,
        });
      }
      observations[id] = value;
    }
  }
  const latest = await readProject(root);
  if (!isDeepStrictEqual(state.hashes, latest.hashes)) {
    throw refusal('GATE-DOCUMENTS-CHANGED-DURING', 'STATE', '실행 중 정본문서나 정답지가 바뀌었습니다.', {
      cause: SAME, next: `정본문서와 정답지를 시험 전 내용으로 되돌린 뒤 ${verifyNext(phase)} 바꾼 내용이 맞다면 ${resumeNext}`,
    });
  }
  const verdict = evaluateOracle(docs.manifest, phase, observations);
  if (manualFile || request?.data.manual !== undefined) {
    const manual = manualFile ? json((await readRegularFile(manualFile, '수동 검토 증거')).content, '수동 검토 증거') : request.data.manual;
    evidence.manual = await verifyReport(root, docs, state, manual,
      { ...evidence, verdict }, { manual: true });
    const approved = new Set(evidence.manual.claims.map(claim => claim.id));
    verdict.results = verdict.results.map(row => approved.has(row.id)
      ? { id: row.id, status: 'pass', reason: '독립 검토기의 원본 증거 판정' } : row);
    verdict.status = verdict.results.some(row => row.status === 'fail') ? 'fail' :
      verdict.results.some(row => row.status === 'pending') ? 'pending' : 'pass';
  }
  evidence.scenarios = await executeScenarioGate(root, docs, state, phase, tree, evidence.image, scenarioFile, matrix, request?.data.scenario);
  if (evidence.scenarios?.status === 'fail' || (evidence.scenarios?.status === 'pending' && verdict.status !== 'fail')) {
    verdict.status = evidence.scenarios.status;
    verdict.reason = evidence.scenarios.results.filter(row => row.status !== 'pass')
      .map(row => `${row.id} · ${row.reason ?? row.status}`).join('\n');
  }
  evidence.verdict = verdict;
}

export async function verify(root, phase, source, { manualFile, scenarioFile, request, replay = false } = {}) {
  if (!phases.includes(phase)) throw refusal('GATE-VERIFY-PHASE', 'INPUT', '시험 단계는 plan, feature, merge 중 하나여야 합니다.', { cause: SAME, next: 'lubyanka verify <Git 루트> <plan|feature|merge>로 단계를 지정해 다시 실행하세요.' });
  const directory = stateDir(root);
  return withProjectLock(root, directory, async () => {
    const { state, docs } = await current(root, directory, retireStaleRequest);
    if (state.kind === 'development') await requireHooks(root, directory);
    if (await cancelled(root,state.task)) throw refusal('GATE-CANCELLED', 'STATE', '취소된 과업입니다.', { cause: SAME, next: freshNext });
    const notes = {};
    const snapshot = await candidate(root, directory, phase, state, docs, source, notes);
    const filename = `evidence-${state.task}-${phase}.json`;
    const evidence = { task: state.task, phase, ...snapshot, checks: [] };
    if (request && phase !== 'feature') throw refusal('GATE-SESSION-PHASE', 'INPUT', '세션 검측 요청은 feature 단계에서만 지원합니다.', { cause: SAME, next: '세션에서는 feature 단계의 검측만 요청하세요. plan·merge는 명령줄의 lubyanka verify <Git 루트> <plan|merge>로 실행하세요.' });
    const pending = request ? await bindRequest(directory,state, snapshot.tree, 'verify', request, replay) : undefined;
    const providedScenario = Boolean(scenarioFile) || request?.data.scenario !== undefined;
    if (state.pendingRequest && !replay)
      throw refusal('GATE-VERIFY-PENDING', 'STATE', '이 세션에서 접수한 검측을 복구한 뒤에 재시도하세요.', { cause: SAME, next: sessionNext });
    const recorded = replay && state.pendingRequest.prepared;
    if (recorded && (requestDigest(recorded.evidence) !== recorded.hash ||
        recorded.evidence.task !== state.task || recorded.evidence.tree !== snapshot.tree ||
        recorded.evidence.requestId !== request.id || recorded.evidence.requestDigest !== pending.digest))
      throw refusal('GATE-PREPARED-MISMATCH', 'INTEGRITY', '보관한 검측 결과가 현재 입력과 일치하지 않습니다.', { cause: SAME, next: sessionNext });
    if (pending) {
      evidence.requestId = request.id;
      evidence.requestDigest = pending.digest;
    }
    try {
      if (!recorded) {
        const matrix = scenarioContract(root, docs, state, snapshot.tree);
        if (matrix === null && providedScenario) return {
          status: 'fail', reason: '미등록 시나리오 요청입니다.', next: '같은 과업에서 scenario 옵션 없이 다시 호출하세요.',
        };
        if (phase !== 'plan' && !providedScenario && matrix) {
          return {
            status: 'fail', reason: '실제 시나리오 검증 원본을 --scenario-file로 제공하세요.',
            next: '같은 작업과 후보의 원본 파일을 지정해 이 검사를 다시 실행하세요.',
          };
        }
        if (pending) {
          await save(directory, 'task.json', { ...state, pendingRequest: pending });
        }
        await measureCandidate(root, docs, state, evidence, matrix, manualFile, scenarioFile, request);
      } else Object.assign(evidence, recorded.evidence);
    } catch (error) {
      evidence.verdict = { status: 'fail', reason: error.message };
    }
    if (pending && !recorded) {
      const prepared = { evidence, hash: requestDigest(evidence) };
      await save(directory,'task.json',{...state,pendingRequest:{...pending, prepared}});
    }
    return admission(root,state.task,async () => {
      const settled = { ...state, pendingRequest: undefined };
      if (evidence.verdict.status !== 'pass' || phase !== 'merge' || state.finished !== 'feature') {
        delete settled.finished;
        delete settled.finishBinding;
      }
      const evidenceHash = await save(directory, filename, evidence);
      const archived = await archive(root, state.task, filename, await readFile(join(directory, filename)));
      if (evidence.verdict.status !== 'pass') {
        await save(directory, 'task.json', { ...settled, receipts: {}, failed: { task: state.task, phase, filename, evidenceHash } });
        return { ...evidence.verdict, ...notes, evidence: join(directory, filename), archive: archived, next: reread };
      }
      const receipts = { ...state.receipts };
      for (const following of phases.slice(phases.indexOf(phase) + 1)) delete receipts[following];
      receipts[phase] = { ...snapshot, filename, evidenceHash };
      const previousFailure = state.previousFailure?.phase === phase ? undefined : state.previousFailure;
      await save(directory, 'task.json', { ...settled, receipts, previousFailure });
      return { ...evidence.verdict, ...notes, evidence: join(directory, filename), archive: archived, tree: snapshot.tree,
        ...(evidence.planReview?.unlinked?.length ? { unlinkedRequirements: evidence.planReview.unlinked } : {}) };
    });
  });
}

export async function permit(root, task) {
  const directory = stateDir(root);
  const { state } = await current(root, directory);
  if (state.kind === 'development') await requireHooks(root, directory);
  if (state.task !== task || head(root) !== state.head) {
    throw refusal('GATE-PERMIT-RECEIPT', 'STATE', `현재 요청의 계획 통과 기록이 필요합니다. ${reread}`, {
      cause: SAME, next: 'lubyanka verify <Git 루트> plan으로 현재 작업·커밋의 계획 통과 기록을 만든 뒤 lubyanka permit <Git 루트> <작업 ID>를 다시 실행하세요.',
    });
  }
  const receipt = await receiptFor(directory, state, 'plan');
  if (state.intakeVersion && receipt.evidence.intakeSeal !== approvedIntake(state).seal) {
    throw refusal('GATE-INTAKE-APPROVAL', 'STATE', '현재 예심 승인이 필요합니다.', {
      cause: SAME, next: 'lubyanka intake <Git 루트> status로 예심 승인 상태를 확인하고, 승인되지 않았으면 lubyanka intake <Git 루트> approve <답변파일>로 승인하세요.',
    });
  }
  return { status: 'permitted', task };
}

// A hook reads the host's branch names from the integration baseline, not from the working tree.
// The branch itself, by its full name. A tag or another ref of a similar name is not the branch.
function branchTip(root, name) {
  const shown = command('git', ['show-ref', '--verify', '--hash', name], root);
  return shown.status === 0 ? shown.stdout.toString().trim() : undefined;
}

// The integration tip is read once by the caller and passed along: the record check, the configuration
// that names the release branch and the ancestry the release branch is held to all speak about the same
// commit. Without a tip there is no integration branch here: the default release name applies.
function hostBranches(root, protectedBranch, tip) {
  const release = releaseBranchOf(root, tip);
  return { integrationRef: `refs/heads/${protectedBranch}`, releaseRef: `refs/heads/${release}`, release, tip };
}

const ancestor = (root, older, newer) => command('git', ['merge-base', '--is-ancestor', older, newer], root).status === 0;

// A release commit carries only what the integration branch already holds: a fast-forward to an
// integrated commit, or a merge of one whose tree is that commit's tree.
function integratedRelease(root, integrated, old, next) {
  if (!integrated || !/^[a-f0-9]{40,64}$/u.test(old)) return false;
  if (ancestor(root, old, next) && ancestor(root, next, integrated)) return true;
  const parents = parentsOf(root, next);
  return parents.length === 2 && parents[0] === old && ancestor(root, parents[1], integrated) &&
    treeOf(root, next) === treeOf(root, parents[1]);
}

// A shared branch may fast-forward to the commit its remote branch has now. The hook asks the remote
// that install-hooks recorded: a local remote-tracking ref or a repointed remote is not evidence.
async function mirrorsRemote(root, name, old, next, anyRecorded = false) {
  // An empty old value is a branch being created: there is nothing to fast-forward from.
  if (old !== '' && (!/^[a-f0-9]{40,64}$/u.test(old) || !ancestor(root, old, next))) return false;
  const recorded = await recordedRemotes(root);
  if (!recorded) return false;
  const short = name.slice('refs/heads/'.length);
  const configured = command('git', ['config', '--get', `branch.${short}.remote`], root);
  // A branch being created has no remote of its own yet: any recorded remote may be the one that holds it.
  const own = configured.status === 0 ? [configured.stdout.toString().trim()] : [];
  // A protected branch follows its own remote, or origin. An ordinary branch without a remote of its own may
  // follow any remote that install-hooks recorded.
  const remotes = old === '' || (anyRecorded && !own.length) ? [...new Set([...own, ...Object.keys(recorded)])] : own.length ? own : ['origin'];
  return remotes.some(remote => heldByRemote(root, recorded, remote, name, next));
}

function heldByRemote(root, recorded, remote, name, next) {
  const url = command('git', ['remote', 'get-url', remote], root);
  if (!Object.hasOwn(recorded, remote) || url.status !== 0 || recorded[remote] !== url.stdout.toString().replace(/\n$/u, '')) return false;
  // A rewrite rule that matches the recorded address would send the question to another repository.
  const asked = command('git', ['ls-remote', '--get-url', '--', recorded[remote]], root);
  if (asked.status !== 0 || asked.stdout.toString() !== recorded[remote] + '\n') return false;
  try {
    const listed = command('git', ['ls-remote', '--refs', '--', recorded[remote], name], root, { timeout: 20000 });
    return listed.status === 0 && listed.stdout.toString().split('\n').includes(next + '\t' + name);
  } catch { return false; }
}

// Hooks linked by a version that kept no remote record cannot tell a pulled commit from a local one.
async function unrecordedRemote(root) {
  let recorded;
  try { recorded = await recordedRemotes(root); } catch { recorded = null; }
  const names = command('git', ['remote'], root).stdout.toString().split('\n').filter(Boolean);
  const current = name => command('git', ['remote', 'get-url', name], root).stdout.toString().replace(/\n$/u, '');
  if (!recorded) return names.length ? ' 원격에서 병합한 커밋을 받는 중이라면 원격 주소의 기록(remotes.json)이 없거나 읽을 수 없습니다. 주소를 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-remotes --reason "<확인한 내용>"을 실행하세요.' : '';
  if (names.every(name => recorded[name] === current(name))) return '';
  const moved = names.filter(name => Object.hasOwn(recorded, name) && recorded[name] !== current(name));
  if (moved.length) return ' 원격에서 병합한 커밋을 받는 중이라면 원격 주소(' + moved.join(', ') + ')가 설치 때의 기록과 다릅니다. 주소를 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-remotes --reason "<확인한 내용>"을 실행하세요.';
  return ' 원격에서 병합한 커밋을 받는 중이라면 설치 뒤에 더한 원격(' + names.filter(name => !Object.hasOwn(recorded, name)).join(', ') + ')이 기록에 없습니다. 주소를 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-remotes --reason "<확인한 내용>"을 실행하세요.';
}

// Only the local branch of the same name is pushed to the remote integration or release branch.
export async function guardPush(root, protectedBranch, text) {
  const host = hostBranches(root, protectedBranch, text.trim() ? await anchored(root, protectedBranch) : undefined);
  for (const line of text.split('\n')) {
    const [, localSha, remoteRef] = line.split(' ');
    if (![host.integrationRef, host.releaseRef].includes(remoteRef)) continue;
    if (/^0+$/.test(localSha) || branchTip(root, remoteRef) !== localSha) {
      throw refusal('GATE-PUSH-SAME-BRANCH', 'STATE', `원격 ${remoteRef.slice('refs/heads/'.length)}에는 로컬의 같은 브랜치만 올립니다. 다른 커밋은 풀 리퀘스트로 병합하세요.`, {
        cause: SAME, next: `로컬 ${remoteRef.slice('refs/heads/'.length)}를 올리려는 커밋으로 갱신한 뒤 git push <원격> ${remoteRef.slice('refs/heads/'.length)}로 올리세요. 다른 커밋은 풀 리퀘스트로 병합하세요.`,
      });
    }
    // What leaves for the remote is a tip the hooks accepted.
    if (remoteRef === host.integrationRef) await checkIntegrationTip(root, localSha);
    else await checkReleaseTip(root, host.release, localSha);
  }
}

// The commit object itself names its tree and parents. Grafts and replacement refs do not reach it.
function rawCommit(root, id) {
  const shown = command('git', ['-C', root, 'cat-file', 'commit', id], root, { env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } });
  if (shown.status !== 0) return null;
  // Git reads the tree on the first line and the parents on the lines right after it. A later line
  // that looks like a parent is not one.
  const lines = shown.stdout.toString().split('\n');
  const tree = /^tree ([a-f0-9]{40,64})$/u.exec(lines[0] ?? '')?.[1];
  if (!tree) return null;
  const parents = [];
  for (let at = 1; /^parent [a-f0-9]{40,64}$/u.test(lines[at] ?? ''); at++) parents.push(lines[at].slice(7));
  return { tree, parents };
}

// A commit that only raises this package's own version to an official release needs no task.
// A change that has the shape of a raise but could not be confirmed is not accepted here. It goes on to
// the ordinary rule, and its reason is added if that rule refuses it too.
function versionRaise(root, base, tree) {
  const result = selfUpgrade(root, base, tree);
  return { accepted: result.upgrade === true, reason: result.reason ? ' 패키지 판 올림 커밋으로도 확인하지 못했습니다 · ' + result.reason : '' };
}

// Everything the guards decide rests on the integration branch: its committed configuration names the
// release branch, and its history is what the release branch may take. A tip the hooks never accepted
// is no ground for either, so nothing is judged from it.
async function anchored(root, protectedBranch) {
  const tip = branchTip(root, `refs/heads/${protectedBranch}`);
  await checkIntegrationTip(root, tip);
  return tip;
}

export async function guardCommit(root, protectedBranch) {
  const directory = stateDir(root);
  // The full name of the branch. A short name turns ambiguous when a tag of the same name exists.
  const checkedOut = command('git', ['symbolic-ref', '-q', 'HEAD'], root);
  const host = hostBranches(root, protectedBranch, await anchored(root, protectedBranch));
  const on = checkedOut.stdout.toString().trim();
  const raise = checkedOut.status === 0 && (on !== host.releaseRef || on === host.integrationRef)
    ? versionRaise(root, head(root), gitText(root, ['write-tree'])) : { accepted: false, reason: '' };
  if (raise.accepted) {
    await requireHooks(root, directory);
    return;
  }
  try {
    const { docs, state } = await current(root, directory);
    await requireHooks(root, directory);
    if (protectedBranch !== docs.config.integrationBranch) throw hooksMismatch();
    if (on === host.integrationRef) throw refusal('GATE-INTEGRATION-DIRECT', 'STATE', '통합 브랜치는 검증한 후보를 병합해 갱신하세요.', { cause: SAME, next: mergeNext });
    const receipt = await receiptFor(directory, state, 'feature');
    if (receipt.parent !== head(root) || receipt.tree !== gitText(root, ['write-tree'])) {
      throw refusal('GATE-STAGED-RECEIPT', 'STATE', '현재 스테이징 내용의 샤라시카 기능 시험 통과 기록이 필요합니다.', {
        cause: SAME, next: 'lubyanka verify <Git 루트> feature로 현재 스테이징 내용을 시험한 뒤 다시 커밋하세요.',
      });
    }
    throw refusal('GATE-SETTLE-INTEGRATE', 'STATE', '네 단계의 서명 후보를 settle integrate로 반영하세요.', { cause: SAME, next: settleNext });
  } catch (error) {
    extended(error, raise.reason);
    throw error;
  }
}

const hooksMismatch = () => refusal('GATE-HOOKS-MISMATCH', 'POLICY', '설치된 훅과 통합 브랜치 설정이 다릅니다.', {
  cause: SAME, next: 'lubyanka install-hooks <Git 루트>로 훅을 다시 연결하고, 통합 브랜치 설정(lubyanka.json의 integrationBranch)이 설치 때와 같은지 확인한 뒤 다시 실행하세요.',
});

async function prunesPackedCopy(root, name, old) {
  if (!/^[a-f0-9]{40,64}$/u.test(old) || /^0+$/u.test(old)) return false;
  const file = gitText(root,['rev-parse','--path-format=absolute','--git-path','packed-refs']);
  const loose = gitText(root,['rev-parse','--path-format=absolute','--git-path',name]);
  try {
    if (await stat(file + '.lock').then(()=>true,error=>{ if (error.code === 'ENOENT') return false; throw error; })) return false;
    const [packed,bytes] = await Promise.all([readFile(file,'utf8'),readFile(loose,'utf8')]);
    return bytes.trim() === old && packed.split('\n').includes(old + ' ' + name);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function guardReferences(root, protectedBranch, text) {
  const ref = `refs/heads/${protectedBranch}`;
  const touched = text.split('\n').some(line => line.split(' ')[2]?.startsWith('refs/heads/'));
  const host = hostBranches(root, protectedBranch, touched ? await anchored(root, protectedBranch) : undefined);
  // Accepted tips are written once every line of the transaction has passed: a transaction that a later
  // line refuses moves nothing and must record nothing.
  const accepted = [];
  for (const line of text.split('\n')) {
    const [previous, next, name] = line.split(' ');
    if (!name?.startsWith('refs/heads/')) continue;
    const target = name === ref;
    const release = name === host.releaseRef && !target;
    if (/^0+$/.test(next) || !/^[a-f0-9]+$/.test(next)) {
      if (target && !( /^0+$/.test(next) && await prunesPackedCopy(root,name,previous))) {
        throw refusal('GATE-INTEGRATION-DELETE', 'STATE', '통합 브랜치 삭제·대상 변경은 이 작업에서 허용되지 않습니다. 샤라시카로 병합을 검증하세요.', { cause: SAME, next: mergeNext });
      }
      // A release branch pointed at another branch would carry whatever that branch carries.
      if (release && !/^0+$/.test(next)) {
        throw refusal('GATE-RELEASE-SYMBOLIC', 'STATE', '배포 브랜치를 다른 참조로 돌릴 수 없습니다. 통합 브랜치에 반영된 커밋으로만 갱신합니다.', {
          cause: SAME, next: '배포 브랜치는 심볼릭 참조로 바꾸지 말고 통합 브랜치에 반영된 커밋으로 git branch -f <배포 브랜치> <그 커밋>으로 갱신하세요.',
        });
      }
      continue;
    }
    if (previous === next) continue;
    // The branch itself, by its full name. A tag or another ref of a similar name is not the branch.
    const existing = /^0+$/.test(previous) ? command('git', ['show-ref', '--verify', '--hash', name], root) : null;
    if (existing && existing.status !== 0 && release) {
      // A release branch that is deleted and created again starts where the rule allows, not anywhere.
      if (host.tip && ancestor(root, next, host.tip) || await mirrorsRemote(root, name, '', next)) {
        accepted.push(() => recordReleaseTips(root, host.release, [next]));
        continue;
      }
      throw refusal('GATE-RELEASE-CREATE', 'STATE', '배포 브랜치는 통합 브랜치에 반영된 커밋이나 원격 배포 브랜치가 가진 커밋에서만 만듭니다.', {
        cause: SAME, next: `통합 브랜치에 반영된 커밋에서 git branch <배포 브랜치> <그 커밋>으로 만드세요. 원격 배포 브랜치가 가진 커밋이면 그것을 받은 뒤 만드세요.${await unrecordedRemote(root)}`,
      });
    }
    if (existing && existing.status !== 0 && !target) {
      // A commit made on a detached HEAD is not yet part of any verified branch.
      if (gitText(root, ['for-each-ref', '--count=1', '--format=%(refname)', '--contains', next, 'refs/heads', 'refs/remotes'])) continue;
    }
    const old = existing ? existing.stdout.toString().trim() : previous;
    if (old === next) continue;
    // The tip being replaced must be one the hooks accepted. A branch copy, the new name of a rename and a
    // file written into the ref store call no hook, so such a tip is met here for the first time.
    if (/^[a-f0-9]{40,64}$/u.test(old)) {
      if (target) await checkIntegrationTip(root, old);
      else if (release) await checkReleaseTip(root, host.release, old);
    }
    if (release) {
      if (integratedRelease(root, host.tip, old, next) || await mirrorsRemote(root, name, old, next)) {
        accepted.push(() => recordReleaseTips(root, host.release, [old, next]));
        continue;
      }
      throw refusal('GATE-RELEASE-UPDATE', 'STATE', '배포 브랜치는 통합 브랜치에 반영된 커밋이나 원격 배포 브랜치가 가진 커밋으로만 갱신합니다.', {
        cause: SAME, next: `통합 브랜치에 반영된 커밋으로 배포 브랜치를 갱신하세요(git merge --ff-only <통합 브랜치에 있는 커밋>). 원격 배포 브랜치가 가진 커밋이면 그것을 받은 뒤 갱신하세요.${await unrecordedRemote(root)}`,
      });
    }
    if (await sealedPromotion(root,name,old,next)) {
      await requireHooks(root,stateDir(root));
      if (target) accepted.push(() => recordIntegrationTips(root,[old,next]));
      continue;
    }
    if (target && await mirrorsRemote(root, name, old, next)) {
      await requireHooks(root,stateDir(root));
      accepted.push(() => recordIntegrationTips(root,[old,next]));
      continue;
    }
    const proposed = /^[a-f0-9]{40,64}$/u.test(old) ? rawCommit(root, next) : null;
    const raise = proposed && isDeepStrictEqual(proposed.parents, [old]) ? versionRaise(root, old, proposed.tree) : { accepted: false, reason: '' };
    if (raise.accepted) {
      await requireHooks(root,stateDir(root));
      if (target) accepted.push(() => recordIntegrationTips(root,[old,next]));
      continue;
    }
    // Any other branch may follow its remote the same way: a fast-forward to the commit the recorded
    // remote has for that branch now, or a new branch at that commit. The release branch never gets
    // here: its own rule above has already accepted or refused the update.
    if (!target && !release && await mirrorsRemote(root, name, old, next, true)) {
      await requireHooks(root,stateDir(root));
      continue;
    }
    const directory = stateDir(root);
    try {
      const { state, docs } = await current(root, directory);
      await requireHooks(root, directory);
      if (protectedBranch !== docs.config.integrationBranch) throw hooksMismatch();
      if (!target) {
        const receipt = await receiptFor(directory, state, 'feature');
        if (receipt.parent !== old || receipt.tree !== treeOf(root, next) ||
            !isDeepStrictEqual(parentsOf(root, next), [old])) {
          throw refusal('GATE-FEATURE-UNVERIFIED', 'STATE', '기능 브랜치 갱신 전에 정확한 후보를 샤라시카로 검증하세요.', {
            cause: SAME, next: 'lubyanka verify <Git 루트> feature로 갱신할 후보를 시험한 뒤 그 커밋으로 다시 갱신하세요.',
          });
        }
        throw refusal('GATE-SETTLE-INTEGRATE', 'STATE', '네 단계의 서명 후보를 settle integrate로 반영하세요.', { cause: SAME, next: settleNext });
      }
      const receipt = await receiptFor(directory, state, 'merge');
      if (receipt.target !== old || !isTestedMerge(root, receipt, next)) {
        throw refusal('GATE-MERGE-UNVERIFIED', 'STATE', '최신 통합 브랜치와 병합 후보를 함께 샤라시카로 검증하세요.', { cause: SAME, next: mergeNext });
      }
      await completedCampaign(root,state,receipt.tree,receipt.source,true);
      await checkBase(root, state, docs, old);
      accepted.push(() => recordIntegrationTips(root,[old,next]));
    } catch (error) {
      extended(error, raise.reason);
      if (target) extended(error, await unrecordedRemote(root));
      throw error;
    }
  }
  for (const record of accepted) await record();
}

async function failureReport(directory, state) {
  const failure = state.previousFailure;
  if (!failure || failure.filename !== `evidence-${failure.task}-${failure.phase}.json`) {
    throw refusal('GATE-FAILURE-RECORD', 'STATE', '실행된 실패 시험과 전문 재독 기록이 필요합니다.', {
      cause: SAME, next: '실패한 시험이 있는 과업을 lubyanka begin <Git 루트> <같은 사용자 지시 파일> --resume으로 이어받은 뒤 lubyanka finish <Git 루트> failure를 다시 실행하세요.',
    });
  }
  const path = join(directory, failure.filename);
  const bytes = await readFile(path);
  if (hash(bytes) !== failure.evidenceHash) {
    throw refusal('GATE-FAILURE-CHANGED', 'INTEGRITY', '실패 시험 기록이 바뀌었습니다.', {
      cause: SAME, next: 'lubyanka verify <Git 루트> <plan|feature|merge>로 시험을 다시 실행해 실패 기록을 새로 만든 뒤 lubyanka finish <Git 루트> failure를 다시 실행하세요.',
    });
  }
  const evidence = readFormat('evidence', json(bytes, failure.filename), path).value;
  const ran = [...evidence.checks, evidence.planReview].some(item =>
    Number.isInteger(item?.exitCode) && item.exitCode >= 0 && item.exitCode < 125);
  if (!ran || !['fail', 'pending'].includes(evidence.verdict?.status)) {
    throw refusal('GATE-FAILURE-UNOBSERVED', 'STATE', '실제 시험 실패가 관측되지 않았습니다.', {
      cause: SAME, next: 'lubyanka verify <Git 루트> <plan|feature|merge>로 시험 명령을 실제로 실행해 실패를 관측한 뒤 lubyanka finish <Git 루트> failure를 다시 실행하세요.',
    });
  }
  return {
    evidence,
    summary: { stage: failure.phase, status: evidence.verdict.status, previousTask: failure.task, tree: evidence.tree, sharashka: path },
  };
}

async function nativeOwner(directory,task) {
  const optional=path=>readFile(path).then(bytes=>json(bytes,path),error=>{
    if (error.code !== 'ENOENT') throw error;
  });
  const active=await optional(join(directory,'session-owner.json'));
  if (active?.task !== task || !/^[a-f0-9]{64}$/u.test(active.session)) return {};
  const dir=join(directory,'sessions',active.session);
  const owner=await optional(join(dir,'owner.json'));
  const prompt=await optional(join(dir,'prompt.json'));
  return owner?.task===task && owner.submission && owner.submission===prompt?.submission
    ? {session:active.session,submission:owner.submission} : {};
}

// Read a previously approved report without rerunning its independent reviewer.
export async function completedReport(root,directory,state,review,caller) {
  const stage=state.finished;
  const receipt=await receiptFor(directory,state,stage);
  if (stage === 'merge') {
    const tip=integration(root,await readProject(root));
    const merged=state.finishBinding?.mergedHead ?? tip;
    if (!isTestedMerge(root,receipt,merged) || command('git',['merge-base','--is-ancestor',merged,tip],root).status !== 0)
      return null;
  } else if (receipt.tree !== gitText(root,['write-tree'])) return null;
  const bytes=await readFile(join(directory,`report-${state.task}-${stage}.json`));
  const report=readFormat('report', json(bytes,'검증된 종료 보고'), join(directory,`report-${state.task}-${stage}.json`)).value;
  const saved=state.finishBinding;
  if (saved && (saved.tree !== receipt.tree || saved.baseline !== state.baseline ||
      saved.reportHash !== hash(bytes) || saved.envelopeDigest !== requestDigest(review) ||
      (caller && (saved.session !== caller.session || saved.submission !== caller.submission)))) return null;
  const verification=report.verification;
  if (!hasText(report.instruction) || report.instruction.trim() !== state.instruction.trim() || verification?.tree !== receipt.tree ||
      verification.stage !== stage || verification.sharashka !== join(directory,receipt.filename) ||
      verification.report?.verifierCommit !== state.baseline ||
      !isDeepStrictEqual(review.review?.target,{task:state.task,phase:stage,tree:receipt.tree}) ||
      !isDeepStrictEqual(verification.report.claims,review.review.claims)) return null;
  // 0.13.0 has no stored report hash. Match its approved record with the
  // original inputs and current document evidence. Never overwrite it.
  if (!saved) {
    const docs=await readProject(root);
    const expected=await documentReport(root,state.reviewPath,true,procedure,
      (name,content)=>oracleIssues(name,content,docs.config.oracleProfile),verification,review);
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(expected)),report)) return null;
  }
  return report;
}

export async function finish(root, stage, recovered) {
  const directory = stateDir(root);
  return withProjectLock(root, directory, async () => {
    const { docs, state } = await current(root, directory, retireStaleRequest);
    const receipt=await cancelled(root,state.task);
    if (receipt) throw Object.assign(refusal('CANCELLED', 'STATE', '취소된 과업입니다.', { code: 'CANCELLED', cause: SAME, next: freshNext }), { receipt });
    if (state.kind === 'development') await requireHooks(root, directory);
    const { content } = await readRegularFile(state.reviewPath, '작업 검토');
    const review = json(content, '작업 검토');
    const submitted = recovered?.request;
    const binding = submitted && await bindRequest(directory,state, gitText(root, ['write-tree']), 'finish', submitted, recovered.replay);
    const replace = binding?.supersedes && binding.supersedes === state.pendingRequest?.digest;
    if (state.pendingRequest && !recovered?.replay && !replace)
      throw refusal('GATE-REQUEST-PENDING', 'STATE', '이미 접수한 요청을 같은 세션에서 먼저 복구하세요.', { cause: SAME, next: sessionNext });
    if (state.finished === 'merge' && stage === 'feature') {
      throw refusal('GATE-MERGE-FINISHED', 'STATE', '병합 완료 과업을 기능 단계로 되돌릴 수 없습니다.', {
        cause: SAME, next: 'lubyanka finish <Git 루트> merge로 끝난 병합의 보고를 확인하거나, 새 지시로 lubyanka begin <Git 루트> <사용자 지시 파일>을 실행하세요.',
      });
    }
    if (state.finished === stage) {
      if (submitted && !isDeepStrictEqual(submitted.data,review.review))
        throw finishedMismatch();
      const approved=await completedReport(root,directory,state,review,submitted);
      if (!approved) throw finishedMismatch();
      if (submitted) return approved;
      if (!recovered) console.log(JSON.stringify(approved,null,2));
      return 0;
    }
    if (recovered) {
      if (stage !== 'feature' || state.task !== recovered.task || state.finished)
        throw refusal('GATE-FINISH-MISMATCH', 'STATE', '종료 보고가 현재 과업·단계와 다릅니다.', { cause: SAME, next: sessionNext });
      if (hash(content) !== recovered.previousHash &&
          !(binding && recovered.replay && requestDigest(review) === state.pendingRequest.envelopeDigest)) {
        if (binding && recovered.replay) await save(directory,'task.json',{...state,pendingRequest:undefined});
        throw refusal('GATE-FINISH-SOURCE-CHANGED', 'STATE', '종료 보고 수집 중 원본이 변경됐습니다.', { cause: SAME, next: sessionNext });
      }
      if (recovered.review!==undefined) review.review=recovered.review;
    }
    const fields = review.review ?? {};
    const draft = await checkDraft(directory, state, [
      fields.draft, fields.codeReview?.argument, fields.codeReview?.verification, fields.codeReview?.reread, fields.codeReview?.source,
      fields.oracle?.summary, fields.oracle?.evidence, fields.selfCritique?.summary, fields.selfCritique?.evidence,
      ...(Array.isArray(fields.remaining) ? fields.remaining : []),
      ...(Array.isArray(fields.claims) ? fields.claims.map(claim => claim?.statement) : []),
    ]);
    if (draft.status === 'fail') throw refusal('GATE-DRAFT-RECHECK', 'STATE', `보고 초안을 다시 검증해야 합니다. ${reread}`, { cause: SAME, next: resumeNext });
    if (!hasText(fields.instruction) || fields.instruction.trim() !== state.instruction.trim())
      throw refusal('GATE-FINISH-INSTRUCTION', 'INPUT', '종료 기록은 현재 사용자 지시 원문과 일치해야 합니다. 같은 과업에서 instruction을 확인하고 finish를 다시 제출하세요.', {
        cause: SAME, next: `작업 검토 파일(${state.reviewPath})의 review.instruction을 사용자 지시 원문으로 고친 뒤 lubyanka finish <Git 루트> ${stage}를 다시 실행하세요.`,
      });
    if (review.review?.codeReview?.result === 'no-fix-found' && !state.resumed) {
      throw refusal('GATE-NO-FIX-FOUND', 'STATE', '고칠 코드가 없어 보이면 begin --resume으로 전문을 다시 읽고 재검증하세요.', {
        cause: SAME, next: `${resumeNext} 전문을 다시 읽은 뒤 verify와 finish를 다시 실행하세요.`,
      });
    }
    const allowed = state.kind === 'answer' ? ['plan'] : ['feature', 'merge'];
    const failed = stage === 'failure';
    if (!failed && !allowed.includes(stage)) throw refusal('GATE-FINISH-STAGE', 'INPUT', '작업 종류에 해당하는 완료 보고 단계를 지정하세요.', {
      cause: SAME, next: `lubyanka finish <Git 루트> ${allowed.join('|')}|failure에서 이 과업 종류에 맞는 단계를 지정해 다시 실행하세요.`,
    });
    if (!failed && review.review?.codeReview?.result === 'pending') {
      throw refusal('GATE-CODE-REVIEW-PENDING', 'STATE', '코드 확인을 끝내고 현재 후보에서 재검증하세요.', {
        cause: SAME, next: `작업 검토 파일의 codeReview.result를 확인을 끝낸 값으로 고치고 ${verifyNext(stage)} 그다음 lubyanka finish <Git 루트> ${stage}를 다시 제출하세요.`,
      });
    }
    const result = failed ? await failureReport(directory, state) : await receiptFor(directory, state, stage);
    if (stage === 'plan' && (head(root) !== result.parent || gitText(root, ['write-tree']) !== result.tree)) {
      throw refusal('GATE-ANSWER-MOVED', 'STATE', '답변에서 검증한 후보가 바뀌었습니다.', { cause: SAME, next: `${verifyNext('plan')} 그다음 lubyanka finish <Git 루트> plan을 다시 제출하세요.` });
    }
    if (stage === 'feature' && (result.tree !== gitText(root, ['write-tree']) ||
        (head(root) !== result.parent && treeOf(root, head(root)) !== result.tree))) {
      throw refusal('GATE-FEATURE-MOVED', 'STATE', '보고 대상의 기능 후보가 바뀌었습니다.', { cause: SAME, next: `${verifyNext('feature')} 그다음 lubyanka finish <Git 루트> feature를 다시 제출하세요.` });
    }
    if (stage === 'merge') {
      const actual = integration(root, docs);
      if (!isTestedMerge(root, result, actual)) {
        throw refusal('GATE-MERGE-NOT-FOUND', 'STATE', '시험한 병합 후보를 통합 브랜치에서 확인할 수 없습니다.', {
          cause: SAME, next: 'lubyanka verify <Git 루트> merge <기능 브랜치>로 병합 후보를 다시 검증하고, 검증한 병합 커밋이 통합 브랜치에 있는지 확인한 뒤 lubyanka finish <Git 루트> merge를 다시 제출하세요.',
        });
      }
    }
    if (stage !== 'merge' && integration(root, docs) !== state.baseline) {
      throw baselineMoved();
    }
    if (failed && state.kind==='development') {
      const ledger=await latestLedger(root);
      const held=ledger?.tasks.filter(task=>task.state==='QUARANTINED');
      const runnable=ledger?.plan?.task===state.task && selectTask(ledger);
      if (ledger?.plan?.task!==state.task || !held?.length || held.some(task=>!task.halt_proof) ||
          (runnable && runnable.state!=='QUARANTINED'))
        throw refusal('GATE-ILLEGAL-HALT', 'STATE', 'ILLEGAL_HALT · 현재 과업의 독립 정지 증명이 없습니다.', {
          cause: SAME, next: 'lubyanka gosplan <Git 루트> status로 격리된 태스크와 정지 증명을 확인하세요. 독립 정지 증명이 생기기 전에는 failure 보고를 받지 않습니다.',
        });
      result.summary.halt_proof=held.map(task=>task.halt_proof);
    }
    if (binding) {
      const missing = ['target', 'claims'].filter(key => !Object.hasOwn(fields, key));
      if (missing.length) throw invalidReview('같은 과업에서 finish를 다시 제출하세요. 누락 필드: ' + missing.join(', '));
      if (!isDeepStrictEqual(fields.target, {task:state.task,phase:stage,tree:result.tree}) || !Array.isArray(fields.claims))
        throw invalidReview('현재 과업·후보의 target과 claims 배열이 필요합니다.');
      validateReview(review, root);
      readCodeReview(fields);
      // A syntactically complete report cannot reserve unfinished campaign work.
      await completedCampaign(root,state,result.tree,head(root));
      binding.envelopeDigest = requestDigest(review);
      await save(directory, 'task.json', { ...state, pendingRequest: binding });

    }
    let approved, summary;
    try {
      const report = await verifyReport(root, docs, state, review.review, result.evidence, { failed });
      const extension = await checkFinishExtension(root, directory, docs, state, review.review, result.evidence.phase, result.evidence.tree);
      const latest = await readProject(root);
      if (!isDeepStrictEqual(state.hashes, latest.hashes)) throw reviewConflict('종료 검토 중 정본이 바뀌었습니다.');
      if (stage === 'merge' ? !isTestedMerge(root, result, integration(root, latest)) :
          !failed && (result.tree !== gitText(root, ['write-tree']) || integration(root, latest) !== state.baseline)) {
        throw reviewConflict('종료 검토 중 보고 후보가 바뀌었습니다.');
      }
      summary = failed ? result.summary : { stage, tree: result.tree, sharashka: join(directory, result.filename) };
      if (!failed && state.kind === 'development') {
        summary.workflow = await completedCampaign(root,state,result.tree,stage === 'merge' ? result.source : head(root));
        if (summary.workflow.closed) summary.closed = summary.workflow.closed;
      }
      approved = await documentReport(root, state.reviewPath, true, procedure, (name,content)=>oracleIssues(name,content,docs.config.oracleProfile), { ...summary, report, extension }, review);
      await admission(root,state.task,async ()=>{
        if (binding && hash((await readRegularFile(state.reviewPath,'작업 검토')).content) !== hash(content))
          throw reviewConflict('종료 심사 중 원본이 변경됐습니다.');
        if (recovered?.review!==undefined) await save(dirname(state.reviewPath),basename(state.reviewPath),review);
        const owner = submitted ?? (stage === 'merge' && state.finishBinding?.session ? state.finishBinding :
          await nativeOwner(directory,state.task));
        const reportHash = await save(directory, `report-${state.task}-${stage}.json`, approved);
        await archive(root, state.task, `report-${state.task}-${stage}.json`, await readFile(join(directory, `report-${state.task}-${stage}.json`)));
        await archive(root, state.task, basename(state.reviewPath), await readFile(state.reviewPath));
        if (!failed) await save(directory, 'task.json', { ...state, pendingRequest: undefined, rejectedFinish: undefined, finished: stage,
          finishBinding: { tree: result.tree, baseline: state.baseline, mergedHead: stage === 'merge' ? integration(root,latest) : undefined,
            session: owner.session, submission: owner.submission, envelopeDigest: requestDigest(review), reportHash } });
      });
    } catch (error) {
      if (binding) {
        const latest=readState(await readFile(join(directory,'task.json')),join(directory,'task.json'));
        if (latest.pendingRequest?.digest === binding.digest) {
          if (['INVALID_CLAIM','REVIEW_CONFLICT'].includes(error.code))
            await save(directory,'task.json',{...latest,pendingRequest:undefined,rejectedFinish:{tree:result.tree,digest:binding.digest}});
          else if (error.code !== 'CANCELLED')
            await save(directory,'task.json',{...latest,pendingRequest:{...latest.pendingRequest,retryable:true}});
        }
      }
      throw error;
    }
    if (submitted) return approved;
    if (!recovered) console.log(JSON.stringify(approved, null, 2));
    if (failed) return summary.status === 'pending' ? 2 : 1;
  });
}
