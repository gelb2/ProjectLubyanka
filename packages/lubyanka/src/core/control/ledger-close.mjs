import { existsSync } from 'node:fs';
import { controlLease } from './halt.mjs';
import { closedNote, closedOutput, closedState, finishedTask } from '../gosplan/dispatch.mjs';
import { baseFile, latest, owedOrder, publish, runningTask } from '../gosplan/gosplan.mjs';
import { drainSlot, workerSlots } from '../sharashka/worker-processes.mjs';
import { command, gitText } from '../shared/lab.mjs';
import { hash, stateDir } from '../shared/project.mjs';
import { packageVersion } from '../shared/version.mjs';
import { refusal } from '../shared/refusal.mjs';

// `lubyanka ledger <Git 루트> close (--campaign <id> | --task <id>) --reason "<사유>" [--evidence <커밋>]...` (decisions 128, 134).
// A deferred order that a later ledger owes is closed by its own campaign (the debt is recorded as closed in the ledger that carries it).
// `--add-evidence <커밋>` adds evidence commits to a ledger that was closed already (a new close record revision).
// It closes a ledger that no process is running: every task of it that is not finished becomes USER_CLOSED, in a new revision that keeps
// every record. The ledger then counts as finished: it holds no new order back and owes nothing. Nothing here is a user confirmation:
// the close comes from the command line, and every place that shows it says so.

const objectName = /^[a-f0-9]{40,64}$/u;
const branchOf = ref => String(ref ?? '').replace(/^refs\/heads\//u, '');

const taskScope='--task는 과업(착수) ID의 앞 8자 이상이고 그 원장의 끝나지 않은 과업 전부를 정리합니다(과업 하나만 따로 정리하지 않습니다)';

// The ledger the command names: the latest one, or the deferred order that the latest one owes (its debt).
async function identify(root, ledger, campaign, task) {
  const given = campaign ?? task;
  const named = campaign !== undefined ? 'campaign' : '과업(task)';
  if (typeof given !== 'string' || !/^[a-f0-9-]{8,64}$/iu.test(given)) {
    throw refusal('LEDGER-CLOSE-ID', 'INPUT', '정리할 원장을 알 수 없습니다', { cause: `${named} 값 ${JSON.stringify(given)}이 식별자(앞 8자 이상)로 읽히지 않습니다`,
        next: 'lubyanka gosplan <Git 루트> status로 원장의 campaign과 과업 ID를 확인한 뒤 그 값(앞 8자 이상)으로 --campaign 또는 --task를 주세요. ' + taskScope });
  }
  const matches = (own) => typeof own === 'string' && own.toLowerCase().startsWith(given.toLowerCase());
  if (matches(campaign !== undefined ? ledger.campaign : ledger.plan?.task)) return {debt: undefined};
  if (ledger.owed) {
    let debt;
    try { debt = await owedOrder(root, ledger.owed); }
    catch (error) {
      throw refusal('LEDGER-CLOSE-DEFERRED-UNREADABLE', 'INTEGRITY', '미뤄 둔 지시의 원장을 읽을 수 없습니다', { cause: `캠페인 ${String(ledger.owed.campaign).slice(0, 12)}의 원장 판본을 확인하지 못했습니다(${String(error.message).split(' · ')[0].slice(0, 200)})`,
        next: 'lubyanka gosplan <Git 루트> status로 원장을 확인하세요' });
    }
    if (matches(campaign !== undefined ? debt.campaign : debt.plan?.task)) return {debt};
  }
  throw refusal('LEDGER-CLOSE-NOT-FOUND', 'INPUT', '정리할 원장이 이 저장소에 없습니다', { cause: `${named} ${given}에 맞는 원장이 없습니다. 가장 최근 원장은 campaign ${String(ledger.campaign).slice(0, 12)}${ledger.plan?.task ? ', 과업 ' + ledger.plan.task : ''}(브랜치 ${branchOf(ledger.ref)})입니다${ledger.owed ? '. 이 원장이 빚진 지시는 campaign ' + String(ledger.owed.campaign).slice(0, 12) + '입니다' : ''}`,
        next: 'lubyanka gosplan <Git 루트> status로 확인한 campaign 또는 과업 ID로 다시 실행하세요. 정리할 수 있는 원장은 가장 최근 원장과 그 원장이 빚진(미뤄 둔) 지시입니다' +
    (ledger.owed ? '. 미뤄 둔 지시를 그만두려면 --campaign ' + String(ledger.owed.campaign).slice(0, 12) + '로 정리하세요' : '') + '. ' + taskScope });
}

// What a process number names now, as the system lists it (undefined where it cannot be read).
function commandLine(root, pid) {
  const listed = command('ps', ['-o', 'command=', '-p', String(pid)], root);
  const text = listed.status === 0 ? String(listed.stdout ?? '').trim() : '';
  return text || undefined;
}
// A process this package started runs `managed.mjs` or the installed `lubyanka` command.
const packageProcess = /(?:^|[\\/\s])managed\.mjs(?:\s|$)|[\\/]lubyanka(?:\s|$)/u;
// Of this repository (decision 136): run by node or the lubyanka command, and naming no other repository's folder as an absolute argument.
function ownPackageProcess(root, line) {
  const words = line.split(/\s+/u);
  if (!/^(?:.*[\\/])?(?:node|lubyanka)$/u.test(words[0]) || !packageProcess.test(line)) return false;
  const others = words.slice(1).filter(word => word.startsWith('/') && !/managed\.mjs$|[\\/]lubyanka$/u.test(word));
  return others.every(word => word === root || word.startsWith(root + '/'));
}

function refuseRunning(root, ledger, warn, unverified) {
  for (const task of ledger.tasks) {
    const lease = task.politruk?.status === 'RUNNING' ? task.politruk : task.worker;
    let unreadable = false;
    if (!runningTask(task, text => { unreadable = true; warn(text); })) {
      if (unreadable) unverified.push({id: task.id, pid: lease.pid});
      continue;
    }
    // A reservation 0.14.7 wrote has no start time: its process number may belong to another process now. What the number names is looked at first.
    const line = commandLine(root, lease.pid);
    if (!lease.started && line !== undefined && !ownPackageProcess(root, line)) {
      warn('과업 ' + task.id + '의 실행 예약(pid ' + lease.pid + ', 시작 시각 없음)의 프로세스 번호를 지금은 다른 프로세스가 쓰고 있어(명령줄: ' + line.slice(0, 200) + ') 실행 중으로 보지 않고 기록으로 닫습니다. 그 프로세스는 건드리지 않았습니다.');
      unverified.push({id: task.id, pid: lease.pid, command: line.slice(0, 200)});
      continue;
    }
    throw refusal('LEDGER-CLOSE-RUNNING', 'STATE', '실행 중인 원장은 정리할 수 없습니다', { cause: `과업 ${task.id}의 워커나 감찰(pid ${lease.pid}${line === undefined ? '' : ', 명령줄: ' + line.slice(0, 200)})이 지금 돌고 있습니다(원장 ${ledger.campaign.slice(0, 12)}). 정리하면 그 실행의 결과가 버려집니다`,
        next: '그 실행이 끝나기를 기다린 뒤 gosplan status로 상태를 확인하세요. 위 명령줄이 이 원장의 워커가 아니라 멈춘 프로세스이면 그 프로세스(pid ' + lease.pid + ')를 직접 끝낸 뒤 같은 명령을 다시 실행하세요' });
  }
}

function refuseFinished(ledger) {
  if (ledger.tasks.every(finishedTask)) {
    if (ledger.closed) {
      throw refusal('LEDGER-CLOSE-ALREADY', 'STATE', '이미 정리된 원장입니다', { cause: `원장 ${ledger.campaign.slice(0, 12)}은 ${ledger.closed.at}에 명령줄로 정리됐습니다(사유: ${ledger.closed.reason})`,
        next: '근거 커밋을 더하려면 lubyanka ledger <Git 루트> close --campaign ' + ledger.campaign.slice(0, 12) + ' --add-evidence <커밋> --reason "<사유>"를 실행하세요. 그 밖에 다시 정리할 일은 없습니다. 새 지시는 지시 폴더를 지정해 execute로 발령하세요' });
    }
    throw refusal('LEDGER-CLOSE-FINISHED', 'STATE', '끝난 원장은 정리할 수 없습니다', { cause: `원장 ${ledger.campaign.slice(0, 12)}의 과업이 모두 반영되어 닫을 과업이 없습니다`,
        next: 'finish 절차로 이어 가거나 새 지시를 발령하세요' });
  }
}

// The integration branch the order named, read from the settings the ledger sealed (or the commit it started from).
function integrationRefOf(root, ledger) {
  try {
    const name = JSON.parse(baseFile(root, ledger.settings?.commit ?? ledger.originHead ?? ledger.head, 'lubyanka.json')).integrationBranch;
    return typeof name === 'string' && name ? 'refs/heads/' + name : undefined;
  } catch { return undefined; }
}

const reachable = (root, commit, tip) => Boolean(tip) && command('git', ['merge-base', '--is-ancestor', commit, tip], root).status === 0;
const tipOf = (root, ref) => {
  const shown = ref && command('git', ['show-ref', '--verify', '--hash', ref], root);
  return shown && shown.status === 0 ? shown.stdout.toString().trim() : undefined;
};

// The ends the close seals (decision 136): the ledger's branch, the end the ledger recorded and the integration branch, as they are when the
// close is made. A commit made after the close is no evidence of it.
const sealedTips = (root, ledger) => [...new Set([tipOf(root, ledger.ref), ledger.head, tipOf(root, integrationRefOf(root, ledger))].filter(Boolean))];

// Every evidence commit exists in this repository and is on the ledger's branch (its end now or the end the ledger recorded) or in the
// integration history. They are recorded as full object names. Evidence added later is taken from the ends the close sealed only.
function checkedEvidence(root, ledger, given, sealed) {
  const integration = tipOf(root, integrationRefOf(root, ledger));
  const branch = tipOf(root, ledger.ref);
  const tips = sealed ?? [branch, ledger.head, integration];
  const found = [];
  for (const value of given) {
    if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
      throw refusal('LEDGER-CLOSE-EVIDENCE-NAME', 'INPUT', '근거 커밋을 읽을 수 없습니다', { cause: `${JSON.stringify(value)}은 커밋 이름이 아닙니다`,
        next: '--evidence 뒤에 이 저장소에 있는 커밋의 이름이나 해시를 적으세요' });
    }
    const shown = command('git', ['rev-parse', '--verify', '--quiet', value + '^{commit}'], root);
    const commit = shown.status === 0 ? shown.stdout.toString().trim() : '';
    if (!objectName.test(commit)) {
      throw refusal('LEDGER-CLOSE-EVIDENCE-MISSING', 'INPUT', '근거 커밋이 이 저장소에 없습니다', { cause: `${value}은 이 저장소에서 커밋으로 읽히지 않습니다`,
        next: '커밋이 있는 저장소에서 git log로 해시를 확인해 --evidence에 적으세요. 다른 복제본의 커밋이면 그 커밋을 가져온 뒤 다시 실행하세요' });
    }
    if (sealed && !sealed.some(tip => reachable(root, commit, tip))) {
      throw refusal('LEDGER-CLOSE-EVIDENCE-AFTER', 'INPUT', '근거 커밋이 정리 때 있던 이력에 없습니다', { cause: `커밋 ${commit.slice(0, 12)}은 이 원장을 정리한 때의 원장 브랜치·원장 끝·통합 브랜치(${sealed.map(tip => tip.slice(0, 12)).join(', ')})의 이력에 들어 있지 않습니다. 정리한 뒤에 만든 커밋은 근거가 될 수 없습니다`,
        next: '정리 뒤의 변경은 새 지시를 begin으로 시작해 정해진 절차로 들이세요. 정리 때 이미 있던 커밋이면 그 커밋의 해시를 확인해 다시 실행하세요' });
    }
    if (!sealed && !tips.some(tip => reachable(root, commit, tip))) {
      throw refusal('LEDGER-CLOSE-EVIDENCE-UNREACHABLE', 'INPUT', '근거 커밋이 원장의 브랜치에도 통합 이력에도 없습니다', { cause: `커밋 ${commit.slice(0, 12)}은 원장의 브랜치(${branchOf(ledger.ref)}${branch ? '' : ', 지금은 없음'})의 이력에도 통합 브랜치${integration ? '' : '(이 저장소에 없음)'}의 이력에도 들어 있지 않습니다`,
        next: '그 커밋이 있는 브랜치를 원장의 브랜치로 되살리거나 통합 브랜치에 병합한 뒤 다시 실행하거나, 근거에서 그 커밋을 빼세요' });
    }
    if (!found.includes(commit)) found.push(commit);
  }
  return found;
}

// The reservation of an active run is held per work copy; the ledger is shared by all of them. The close takes it in every work copy of this
// repository (in a fixed order), so a run in another work copy is waited for as a run in this one is.
function workCopies(root) {
  const listed = command('git', ['worktree', 'list', '--porcelain'], root);
  const paths = listed.status === 0 ? String(listed.stdout).split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice('worktree '.length)) : [];
  return [...new Set([root, ...paths.filter(path => existsSync(path))])].sort();
}
function inEveryWorkCopy(root, purpose, action) {
  const roots = workCopies(root);
  const hold = index => index >= roots.length ? action() : controlLease(roots[index], purpose, () => hold(index + 1));
  return hold(0);
}

async function drainClosed(root, rows, warn) {
  for (const row of rows) {
    if (!row.worker?.processes) continue;
    try { await Promise.all(workerSlots(stateDir(root), row.worker).map(drainSlot)); }
    catch (error) { warn('과업 ' + row.id + '의 워커 슬롯을 비우지 못했습니다(' + String(error.message).slice(0, 120) + '). 기록은 정리했습니다.'); }
  }
}

export async function ledgerClose(root, { campaign, task, reason, evidence = [], addEvidence = [] } = {}) {
  if ((campaign === undefined) === (task === undefined)) {
    throw refusal('LEDGER-CLOSE-TARGET', 'INPUT', '정리할 원장을 하나 지정하세요', { cause: '--campaign과 --task 중 정확히 하나가 필요합니다',
        next: 'lubyanka ledger <Git 루트> close --campaign <campaign> --reason "<사유>" 또는 --task <과업 ID>로 실행하세요' });
  }
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!why || why.length > 500 || /[\p{Cc}\u2028\u2029]/u.test(why)) {
    throw refusal('LEDGER-CLOSE-REASON', 'INPUT', '정리 사유가 필요합니다', { cause: '--reason에 사람이 읽을 한 줄(500자 이내, 줄바꿈 없음)이 없습니다',
        next: '왜 이 기록을 닫는지 한 줄로 적어 --reason "<사유>"를 붙이세요. 기록에는 이 문구가 그대로 남습니다' });
  }
  const adding = addEvidence.length > 0;
  if (adding && evidence.length) {
    throw refusal('LEDGER-CLOSE-EVIDENCE-BOTH', 'INPUT', '근거를 두 가지로 줄 수 없습니다', { cause: '--evidence(정리와 함께 주는 근거)와 --add-evidence(이미 정리한 원장에 더하는 근거)를 한 번에 줄 수 없습니다',
        next: '정리하는 명령에는 --evidence만, 이미 정리한 원장에 근거를 더하는 명령에는 --add-evidence만 주세요' });
  }
  const warnings = [], unverified = [];
  const look = async () => {
    warnings.length = 0; unverified.length = 0;
    const ledger = await latest(root, { repairInvalidStop: true });
    if (!ledger) throw refusal('LEDGER-CLOSE-NO-LEDGER', 'STATE', '정리할 원장이 없습니다', { cause: '이 저장소에는 고스플란 원장이 없습니다',
        next: 'lubyanka gosplan <Git 루트> status로 확인하세요' });
    const {debt} = await identify(root, ledger, campaign, task);
    if (adding) {
      if (debt || !ledger.closed) {
        throw refusal('LEDGER-CLOSE-NOT-CLOSED', 'STATE', '근거를 더할 정리된 원장이 없습니다', { cause: `${debt ? '미뤄 둔 지시의 정리에는 근거를 더하는 길이 없습니다' : '원장 ' + ledger.campaign.slice(0, 12) + '은 명령줄로 정리된 적이 없습니다'}`,
        next: '정리하지 않은 원장은 lubyanka ledger <Git 루트> close --campaign <campaign> --reason "<사유>" --evidence <커밋>으로 근거와 함께 정리하세요' });
      }
      return {ledger};
    }
    if (debt) {
      refuseRunning(root, debt, text => warnings.push(text), unverified);
      // The ledger that carries the debt is not waited for while it runs: it is refused with its cause and next step, as a running ledger is.
      refuseRunning(root, ledger, () => {}, []);
      return {ledger, debt};
    }
    refuseFinished(ledger);
    refuseRunning(root, ledger, text => warnings.push(text), unverified);
    return {ledger};
  };
  // A running ledger is refused before the command waits for the reservation of an active run.
  await look();
  return inEveryWorkCopy(root, 'active-work', async () => {
    const {ledger, debt} = await look();
    const target = debt ?? ledger;
    const at = new Date().toISOString();
    const publishRecord = async (files) => {
      try { await publish(root, ledger, files); }
      catch (error) {
        if (error.code === 'CANCELLED') {
          throw refusal('LEDGER-CLOSE-CANCELLED', 'STATE', '취소된 과업의 원장은 정리할 수 없습니다', { cause: `과업 ${ledger.plan?.task}는 사용자가 취소해 취소 영수증이 있습니다`,
        next: 'gosplan status로 원장을 확인하고 새 지시를 발령하세요' });
        }
        throw error;
      }
    };
    if (adding) {
      const commits = checkedEvidence(root, ledger, addEvidence, Array.isArray(ledger.closed.tips) && ledger.closed.tips.length ? ledger.closed.tips : [ledger.head]);
      const known = closedEvidenceOf(ledger);
      const fresh = commits.filter(commit => !known.includes(commit));
      if (!fresh.length) {
        throw refusal('LEDGER-CLOSE-NO-NEW-EVIDENCE', 'INPUT', '더할 근거가 없습니다', { cause: '준 커밋은 모두 이미 이 원장의 정리 기록에 근거로 들어 있습니다',
        next: 'gosplan status로 정리 기록의 근거 커밋을 확인하세요' });
      }
      const record = { via: 'cli', add: true, campaign: ledger.campaign, ref: ledger.ref, head: ledger.head, reason: why, evidence: [...known, ...fresh], added: fresh, at, version: packageVersion, tasks: ledger.closed.tasks, ...(ledger.closed.tips ? { tips: ledger.closed.tips } : {}) };
      const body = JSON.stringify(record);
      ledger.closed = { ...ledger.closed, evidence: record.evidence, additions: [...(ledger.closed.additions ?? []), { reason: why, evidence: fresh, at, version: packageVersion }], record: hash(body), revision: ledger.revision + 1 };
      await publishRecord({ 'ledger-close.json': body });
      const closed = await latest(root);
      return { status: 'closed', campaign: ledger.campaign, branch: branchOf(ledger.ref), revision: closed.revision, added: fresh, ...closedOutput(closed), note: closedNote,
        ...(warnings.length ? { warnings } : {}) };
    }
    const commits = checkedEvidence(root, target, evidence);
    const tips = sealedTips(root, target);
    const closing = target.tasks.filter(row => !finishedTask(row));
    const tasks = closing.map(row => ({ id: row.id, from: row.state }));
    await drainClosed(root, closing, text => warnings.push(text));
    const record = { via: 'cli', campaign: target.campaign, ref: target.ref, head: target.head, reason: why, evidence: commits, at, version: packageVersion, tasks, tips,
      ...(unverified.length ? { unverified } : {}), ...(debt ? { debt: true, carrier: ledger.campaign } : {}) };
    const body = JSON.stringify(record);
    if (debt) {
      // The deferred order is closed in the ledger that owes it: the debt is recorded as closed there and is no longer shown or owed.
      const {revision, campaign: owed} = ledger.owed;
      ledger.owedClosed = [...(ledger.owedClosed ?? []), { campaign: owed, revision, ref: debt.ref, head: debt.head, via: 'cli', reason: why, evidence: commits, at, version: packageVersion, tasks, tips, record: hash(body) }];
      delete ledger.owed;
      await publishRecord({ 'ledger-close.json': body });
      const closed = await latest(root);
      return { status: 'closed', debt: true, campaign: debt.campaign, branch: branchOf(debt.ref), carrier: ledger.campaign, revision: closed.revision,
        closed: { note: closedNote, ...record }, note: closedNote, ...(warnings.length ? { warnings } : {}) };
    }
    for (const row of closing) {
      row.closed = { from: row.state, via: 'cli', reason: why, evidence: commits, at, version: packageVersion };
      row.state = closedState;
    }
    ledger.closed = { ...record, record: hash(body), revision: ledger.revision + 1 };
    await publishRecord({ 'ledger-close.json': body });
    const closed = await latest(root);
    return { status: 'closed', campaign: ledger.campaign, branch: branchOf(ledger.ref), revision: closed.revision, ...closedOutput(closed), note: closedNote,
      ...(warnings.length ? { warnings } : {}) };
  });
}

const closedEvidenceOf = ledger => Array.isArray(ledger.closed?.evidence) ? ledger.closed.evidence : [];
