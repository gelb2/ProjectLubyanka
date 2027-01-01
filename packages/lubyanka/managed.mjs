#!/usr/bin/env node
import { installSession } from './session-install.mjs';
import { intake } from './intake.mjs';
import { wakeDrain } from './src/core/razbor/razbor-evidence.mjs';
import { razbor, status as auditStatus } from './razbor.mjs';
import { readFileSync } from 'node:fs';
import { mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { evaluateOracle } from './engine.mjs';
import { audit, begin, finish, guardCommit, guardPush, guardReferences, permit, plan, reviewDraft, verify } from './gate.mjs';
import { ensureConnected, hookDepthVariable, hookLoopMessage, hookWorktree, installHooks, nextHookDepth, previousHookSkipped } from './hooks.mjs';
import { command, gitText } from './src/core/shared/lab.mjs';
import { buildTaskDelivery, loadSchema, readSafeFile, validateAgainstSchema, validateHandoffReceipt, validateOrderIntake, validateTaskDelivery, verifyAndIssueReceipt } from './src/core/shared/schemas.mjs';
import { adopt, json } from './src/core/shared/project.mjs';
import { validateGost, validateScope } from './pipeline-contract.mjs';
import { amendmentKind } from './worker-space.mjs';
import { gosplan } from './gosplan.mjs';
import { worker } from './worker.mjs';
import { voenpred } from './voenpred.mjs';
import { politruk } from './politruk.mjs';
import { recover, retry, settle } from './fallback.mjs';
import {taskExecution,controlLease,completeCancellation,cancelled,cancellationPath} from './src/core/control/halt.mjs';
import {loadState,readState,stateDir} from './src/core/shared/project.mjs';
import { execute } from './execute.mjs';
import { hookContext } from './src/core/shared/git.mjs';
import { ensureInventory } from './src/core/shared/legacy-inventory.mjs';
import { SAME, refusal, unclassified } from './src/core/shared/refusal.mjs';

const usage = [
    'lubyanka <adopt|audit|install-hooks|session-install> <Git 루트>',
    'lubyanka install-hooks <Git 루트> --accept-tip <전체 커밋> --reason <확인한 내용>',
    'lubyanka install-hooks <Git 루트> --accept-release-tip <전체 커밋> --reason <확인한 내용>',
    'lubyanka install-hooks <Git 루트> --accept-remotes --reason <확인한 내용>',
    'lubyanka session-run <Git 루트> <지시 파일> [승인 대기 중인 세션 ID]',
    'lubyanka session-install <Git 루트> [--workspace 세션폴더] [--allow-workflow] [--host 어댑터]',
    'lubyanka guard-install <Git 루트> [--shared] [--integration <브랜치>] [--release <브랜치>]',
    'lubyanka contract <gost.json> [scope.json]',
    'lubyanka schema <order-intake|task-delivery|handoff-receipt> <JSON 파일>',
    'lubyanka delivery <Git 루트> <매니페스트 JSON> <출력 JSON>',
    'lubyanka receipt <Git 루트> <납품 JSON> <수신자> [출력 JSON]',
    'lubyanka razbor <Git 루트> <configure 설정|status|drain|ratify 서명|reject 서명>',
    'lubyanka intake <Git 루트> <scan 지시폴더|status|approve 답변파일>',
    'lubyanka execute <Git 루트> [지시 폴더]',
    'lubyanka gosplan <Git 루트> <prepare 지시폴더|replace 지시폴더|dispatch|status>',
    'lubyanka ledger <Git 루트> close (--campaign <campaign> | --task <과업 ID>) --reason <사유> [--evidence <커밋>]...',
    'lubyanka ledger <Git 루트> close --campaign <campaign> --add-evidence <커밋> [--add-evidence <커밋>]... --reason <사유>',
    'lubyanka ledger <Git 루트> close --campaign <미뤄 둔 지시의 campaign> --reason <사유> [--evidence <커밋>]...',
    'lubyanka worker <Git 루트> run [격리 시험 설정]',
    'lubyanka <voenpred|politruk|retry|recover> <Git 루트>',
    'lubyanka settle <Git 루트> <offer|integrate|approve 승인파일>',
    'lubyanka begin <Git 루트> <사용자 지시 파일> [--kind answer|development] [--resume]',
    'lubyanka plan <Git 루트> <계획 JSON>',
    'lubyanka permit <Git 루트> <작업 ID>',
    'lubyanka review-draft <Git 루트> <사용자에게 보낼 초안.txt>',
    'lubyanka verify <Git 루트> <plan|feature|merge> [병합할 브랜치] [--manual-file 증거.json] [--scenario-file 실측.json]',
    'lubyanka finish <Git 루트> <plan|feature|merge|failure>',
    'lubyanka judge <정답지 JSON> <plan|feature|merge> <실측 JSON>',
  ];

// Replacement refs and grafts are local and unverified. No command of this package reads through them:
// not the guards, and not the pipeline when it reads a configuration or a tree from a fixed commit.
const inherited = { replace: process.env.GIT_NO_REPLACE_OBJECTS, grafts: process.env.GIT_GRAFT_FILE };
process.env.GIT_NO_REPLACE_OBJECTS = '1';
process.env.GIT_GRAFT_FILE = devNull;

async function main() {
  if (process.argv[2] === '_razbor_drain' && process.argv.length===4) {
    const root=await realpath(process.argv[3]);
    let result;
    do {
      result=await razbor(root,'drain');
      if (result.status==='busy') await new Promise(resolve=>setTimeout(resolve,1000));
    } while (result.status==='busy');
    return report(result);
  }
  if (process.argv[2] === '_hook') {
    hookContext();
    const [, , , recorded, hook, branch, prior, ...args] = process.argv;
    // A hook that is entered again and again through the host's own hooks ends in a refusal, never in a skipped check.
    const depth = nextHookDepth(process.env[hookDepthVariable]);
    if (depth === undefined) { console.error(hookLoopMessage(prior || '(없음)')); return 1; }
    process.env[hookDepthVariable] = String(depth);
    // The working tree is the one Git names through GIT_DIR, not the one the wrapper was written for.
    const root = await hookWorktree(recorded);
    // The first run of this code in a repository may be a hook an earlier version installed.
    await ensureInventory(root);
    const input = ['reference-transaction', 'pre-push'].includes(hook) ? readFileSync(0) : undefined;
    if (hook === 'pre-commit') await guardCommit(root, branch);
    if (hook === 'pre-push') await guardPush(root, branch, input.toString());
    if (hook === 'reference-transaction' && args[0] === 'prepared') await guardReferences(root, branch, input.toString());
    // The host's own earlier hook runs in the environment Git gave it.
    for (const [name, value] of [['GIT_NO_REPLACE_OBJECTS', inherited.replace], ['GIT_GRAFT_FILE', inherited.grafts]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    // The previous hook is not called when it is this wrapper or another one this package wrote: the chain ends there.
    if (await previousHookSkipped(prior)) return 0;
    if (!input) return command(prior, args, root, { stdio: ['ignore', 'inherit', 'inherit'], env: process.env }).status ?? 1;

    // A previous hook may exit successfully without reading Git's transaction.
    const directory = await mkdtemp(join(tmpdir(), 'lubyanka-hook-'));
    try {
      const path = join(directory, 'transaction');
      await writeFile(path, input, { mode: 0o600 });
      const transaction = await open(path, 'r');
      try {
        return command(prior, args, root, { stdio: [transaction.fd, 'inherit', 'inherit'], env: process.env }).status ?? 1;
      } finally {
        await transaction.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      workspace: { type: 'string' }, 'allow-workflow': { type: 'boolean' }, host: { type: 'string' }, shared: { type: 'boolean' }, integration: { type: 'string' }, release: { type: 'string' },
      resume: { type: 'boolean' }, kind: { type: 'string' },
      'manual-file': { type: 'string' }, 'scenario-file': { type: 'string' },
      'accept-tip': { type: 'string' }, 'accept-release-tip': { type: 'string' }, 'accept-remotes': { type: 'boolean' }, reason: { type: 'string' },
      campaign: { type: 'string' }, task: { type: 'string' }, evidence: { type: 'string', multiple: true }, 'add-evidence': { type: 'string', multiple: true },
    },
  });
  const [action, path, arg, source, ...extra] = positionals;
  // Evidence commits are named only by `--evidence` and `--add-evidence` (repeated for several): a word after them is no commit (decision 134).
  const closing = action === 'ledger' && arg === 'close';
  if (!path || (action !== 'receipt' && extra.length) || (action === 'receipt' && extra.length > 1) || (closing && source !== undefined) || (action !== 'guard-install' && (values.shared || values.integration !== undefined || values.release !== undefined)) || (action !== 'session-install' && (values.workspace || values['allow-workflow'] || values.host !== undefined)) || (action !== 'begin' && (values.resume || values.kind)) ||
      (action !== 'verify' && (values['manual-file'] !== undefined || values['scenario-file'] !== undefined)) ||
      (action !== 'install-hooks' && !closing && values.reason !== undefined) ||
      (action !== 'install-hooks' && (values['accept-tip'] !== undefined || values['accept-release-tip'] !== undefined || values['accept-remotes'] !== undefined)) ||
      (!closing && (values.campaign !== undefined || values.task !== undefined || values.evidence !== undefined || values['add-evidence'] !== undefined))) {
    throw refusal('MANAGED-USAGE', 'INPUT', `lubyanka 사용법을 확인하세요.\n${usage.join('\n')}`, {
      cause: SAME, next: '위 사용법에서 명령과 인수를 확인해 같은 명령을 다시 실행하세요.',
    });
  }
  if (action === 'judge' && arg && source) {
    const manifest = json(await readFile(path), '정답지');
    const observations = json(await readFile(source), '실측');
    return report(evaluateOracle(manifest, arg, observations));
  }
  if (action === 'contract' && !source) {
    const policy = validateGost(json(await readFile(path), path));
    if (arg) validateScope(json(await readFile(arg), arg), policy, undefined, amendmentKind);
    return report({ status: 'valid', version: policy.version });
  }
  if (action === 'schema') {
    if (!arg || source) throw refusal('MANAGED-USAGE', 'INPUT', `lubyanka 사용법을 확인하세요.\n${usage.join('\n')}`, { cause: SAME, next: '위 사용법에서 명령과 인수를 확인해 같은 명령을 다시 실행하세요.' });
    const payload = json(await readFile(arg), arg);
    if (path === 'order-intake') validateOrderIntake(payload);
    else if (path === 'task-delivery') validateTaskDelivery(payload);
    else if (path === 'handoff-receipt') validateHandoffReceipt(payload);
    else validateAgainstSchema(loadSchema(path), payload, path);
    return report({ status: 'valid', schema: path });
  }
  if (action === 'delivery') {
    if (!arg || !source) throw refusal('MANAGED-USAGE', 'INPUT', `lubyanka 사용법을 확인하세요.\n${usage.join('\n')}`, { cause: SAME, next: '위 사용법에서 명령과 인수를 확인해 같은 명령을 다시 실행하세요.' });
    const root = await realpath(path);
    const spec = json(await readFile(arg), arg);
    const intakeValue = spec.intake_file ? json(readSafeFile(root, spec.intake_file, 'intake_file'), spec.intake_file) : spec.intake;
    if (!intakeValue) throw refusal('DELIVERY-INTAKE-MISSING', 'INPUT', '납품 명세에 intake가 없습니다', { cause: '매니페스트에 intake_file도 intake 객체도 없습니다.', next: '매니페스트에 intake_file 또는 intake를 적은 뒤 같은 명령을 다시 실행하세요.' });
    const commit = spec.commit ?? gitText(root, ['rev-parse', 'HEAD']);
    if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/u.test(commit) || command('git', ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], root).status !== 0) {
      throw refusal('DELIVERY-COMMIT-MISSING', 'INPUT', '납품 커밋을 저장소에서 찾을 수 없습니다', { cause: `커밋 ${String(commit)}이 올바른 해시가 아니거나 저장소에 없습니다.`, next: '저장소에 존재하는 40~64자 커밋 해시를 지정하거나 HEAD에서 lubyanka delivery를 다시 실행하세요.' });
    }
    if (Array.isArray(spec.paths)) {
      for (const rel of spec.paths) {
        const disk = readSafeFile(root, rel, 'paths');
        const expected = command('git', ['rev-parse', '--verify', '--quiet', `${commit}:${rel}`], root);
        const actual = command('git', ['hash-object', `--path=${rel}`, '--stdin'], root, { input: disk });
        if (expected.status !== 0 || actual.status !== 0 || expected.stdout.toString().trim() !== actual.stdout.toString().trim()) {
          throw refusal('DELIVERY-DIRTY-PATH', 'STATE', '납품 대상 파일에 미커밋 변경이 있습니다', { cause: `${rel}의 작업 트리 내용이 커밋 ${commit.slice(0, 12)}과 다릅니다.`, next: '납품 대상 파일을 커밋한 뒤 lubyanka delivery를 다시 실행하세요.' });
        }
      }
    }
    const delivery = buildTaskDelivery({ root, project: spec.project, intake: intakeValue, producer: spec.producer, qa: spec.qa, paths: spec.paths, commit });
    await writeFile(source, JSON.stringify(delivery, null, 2) + '\n');
    return report(delivery);
  }
  if (action === 'receipt') {
    if (!arg || !source) throw refusal('MANAGED-USAGE', 'INPUT', `lubyanka 사용법을 확인하세요.\n${usage.join('\n')}`, { cause: SAME, next: '위 사용법에서 명령과 인수를 확인해 같은 명령을 다시 실행하세요.' });
    const root = await realpath(path);
    const deliveryBytes = await readFile(arg);
    const receivedCommit = gitText(root, ['rev-parse', 'HEAD']);
    const receipt = verifyAndIssueReceipt({ root, deliveryBytes, recipient: source, receivedCommit });
    const parsed = json(deliveryBytes, arg);
    for (const file of parsed.files) {
      const disk = readSafeFile(root, file.path, 'files');
      const expected = command('git', ['rev-parse', '--verify', '--quiet', `${receivedCommit}:${file.path}`], root);
      const actual = command('git', ['hash-object', `--path=${file.path}`, '--stdin'], root, { input: disk });
      if (expected.status !== 0 || actual.status !== 0 || expected.stdout.toString().trim() !== actual.stdout.toString().trim()) {
        throw refusal('DELIVERY-DIRTY-PATH', 'STATE', '납품 대상 파일에 미커밋 변경이 있습니다', { cause: `${file.path}의 작업 트리 내용이 커밋 ${receivedCommit.slice(0, 12)}과 다릅니다.`, next: '수신 파일을 커밋한 뒤 lubyanka receipt를 다시 실행하세요.' });
      }
    }
    if (extra[0]) await writeFile(extra[0], JSON.stringify(receipt, null, 2) + '\n');
    return report(receipt);
  }
  const root = await realpath(path);
  if (action === 'guard-install' && !arg) return report(await (await import('./src/core/session-guard/install.mjs')).guardInstall(root, { shared: values.shared, integration: values.integration, release: values.release }));
  // Before any task logic: what stands here now is what an earlier version left (decision 35).
  await ensureInventory(root);
  if (action !== 'install-hooks') await ensureConnected(root);
  if (closing) {
    const {ledgerClose}=await import('./src/core/control/ledger-close.mjs');
    return report(await ledgerClose(root,{campaign:values.campaign,task:values.task,reason:values.reason,evidence:values.evidence ?? [],addEvidence:values['add-evidence'] ?? []}));
  }
  if (action==='session-run' && arg) {
    const {runControlled}=await import('./session-run.mjs');
    return report(await runControlled(root,await readFile(arg,'utf8'),source));
  }
  if (action === 'razbor') {
    const value = await razbor(root,arg,source);
    // A decision that the busy lock kept from being recorded must not look like a success.
    if (value?.status === 'busy' && ['configure','ratify','reject'].includes(arg)) {
      console.error('다른 감사 작업이 진행 중이라 결정을 기록하지 못했습니다. 다시 실행하세요.');
      report(value);
      return 2;
    }
    return report(value);
  }
  async function reportTask(value) {
    if (value.state==='QUARANTINED' && value.razbor) {
      const state=await auditStatus(root);
      const event=state.events.find(e=>e.id===value.razbor);
      value.audit={event:value.razbor,configured:state.configured,reports:event?.audits ?? [],ecn:state.pending.filter(p=>p.event===value.razbor).map(p=>p.id)};
    }
    return report(value);
  }
  if (['execute','gosplan','worker','voenpred','politruk','retry','recover','settle'].includes(action)) wakeDrain(root);
  if (action==='intake' && arg==='status') return report(await intake(root,arg,source));
  if (action==='gosplan' && arg==='status') return report(await gosplan(root,arg,source));
  if (['execute','gosplan','worker','voenpred','politruk','retry','recover','settle','verify','finish','intake','plan','permit','review-draft'].includes(action)) {
    const directory=stateDir(root);
    const activeTask=async ()=>(await loadState(directory)).task;
    const task=await activeTask();
    return taskExecution(root,task,async ()=>{
      if (await activeTask()!==task) throw refusal('MANAGED-TASK-CHANGED', 'STATE', '대기 중 승인 과업이 변경됐습니다.', {
        cause: '이 명령이 다른 명령의 잠금을 기다리는 동안 활성 과업이 바뀌었습니다.',
        next: `lubyanka intake ${path} status로 지금 활성 과업을 확인한 뒤 그 과업에 맞는 명령을 다시 실행하세요.`,
      });
      process.env.LUBYANKA_ACTIVE_CANCEL_FILE=cancellationPath(root,task);
      if (action === 'execute' && !source) return reportTask(await execute(root,arg));
      if (action === 'worker' && arg === 'run') return report(await worker(root, source));
      if (action === 'voenpred' && !arg) return report(await voenpred(root));
      if (action === 'politruk' && !arg) return report(await politruk(root));
      if (action === 'retry' && !arg) return reportTask(await retry(root));
      if (action === 'recover' && !arg) return reportTask(await recover(root));
      if (action === 'settle' && (['offer','integrate'].includes(arg) && !source || arg === 'approve' && source)) return reportTask(await settle(root,arg,source));
      if (action === 'permit' && arg && !source) return report(await permit(root, arg));
      if (action === 'review-draft' && arg && !source) return report(await reviewDraft(root, arg));
      if (action==='intake') return report(await intake(root,arg,source));
      if (action==='plan' && arg && !source) return report(await plan(root,arg));
      if (action === 'verify' && arg && (!source || arg === 'merge')) {
        return report(await verify(root, arg, source, { manualFile: values['manual-file'], scenarioFile: values['scenario-file'] }));
      }
      if (action === 'finish' && arg && !source) return finish(root, arg);
      if (action==='gosplan') return report(await gosplan(root,arg,source));
      // Name the arguments this action takes.
      throw refusal('MANAGED-ARGUMENTS', 'INPUT', `인수를 확인하세요.\n${usage.filter(row => row.split(' ')[1].split(/[<|>]/u).includes(action)).join('\n')}`, {
        cause: SAME, next: '위 사용법의 인수에 맞춰 같은 명령을 다시 실행하세요.',
      });
    });
  }
  if (action === 'adopt' && !arg) return report({ ...await adopt(root), session: await installSession(root) });
  if (action === 'session-install' && !arg) return report(await installSession(root,values.workspace,values['allow-workflow'],values.host));
  if (action === 'audit' && !arg) return report(await audit(root));
  if (action === 'install-hooks' && !arg) {
    const installed = await installHooks(root, { acceptTip: values['accept-tip'], acceptReleaseTip: values['accept-release-tip'], acceptRemotes: values['accept-remotes'], reason: values.reason });
    if (installed.status === 'pending') console.error(installed.reason);
    return report(installed);
  }
  if (action === 'begin' && arg && !source) return controlLease(root,'active-work',async ()=>{
    const prior=await readFile(join(stateDir(root),'task.json')).then(bytes=>readState(bytes,join(stateDir(root),'task.json')),error=>{
      if (error.code!=='ENOENT') throw error;
    });
    const receipt=prior && await cancelled(root,prior.task);
    if (receipt) await completeCancellation(root,receipt);
    return report(await begin(root,arg,values));
  });

  throw refusal('MANAGED-COMMAND', 'INPUT', `${usage.join('\n')}`, {
    cause: SAME, next: '위 사용법에 있는 명령으로 다시 실행하세요.',
  });
}

function report(value) {
  console.log(JSON.stringify(value, null, 2));
  return value.status === 'fail' ? 1 : ['cancelled','partial','pending','quarantined','approval_required','input_required'].includes(value.status) ? 2 : 0;
}

try {
  process.exitCode = (await main()) ?? 0;
} catch (error) {
  if (error.code==='CANCELLED' && error.receipt?.status==='cancelled') process.exitCode=report(error.receipt);
  else {
    const refused = unclassified(error);
    console.error(refused.message);
    // The warnings of the stages that ran before the refusal.
    for (const warning of refused.warnings ?? []) console.error(warning.startsWith('경고 ·') ? warning : '경고 · ' + warning);
    process.exitCode=1;
  }
}
