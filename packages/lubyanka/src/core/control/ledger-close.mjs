import { controlLease } from './halt.mjs';
import { closedNote, closedOutput, closedState, finishedTask } from '../gosplan/dispatch.mjs';
import { baseFile, latest, publish, runningTask } from '../gosplan/gosplan.mjs';
import { command, gitText } from '../shared/lab.mjs';
import { hash } from '../shared/project.mjs';
import { packageVersion } from '../shared/version.mjs';

// `lubyanka ledger <Git 루트> close (--campaign <id> | --task <id>) --reason "<사유>" [--evidence <커밋>...]` (decision 128).
// It closes a ledger that no process is running: every task of it that is not finished becomes USER_CLOSED, in a new revision that keeps
// every record. The ledger then counts as finished: it holds no new order back and owes nothing. Nothing here is a user confirmation:
// the close comes from the command line, and every place that shows it says so.

const refuse = (head, cause, next) => new Error(head + ' · 원인: ' + cause + ' · 다음: ' + next);
const objectName = /^[a-f0-9]{40,64}$/u;
const branchOf = ref => String(ref ?? '').replace(/^refs\/heads\//u, '');

function identify(ledger, campaign, task) {
  const given = campaign ?? task;
  const named = campaign !== undefined ? 'campaign' : '과업(task)';
  if (typeof given !== 'string' || !/^[a-f0-9-]{8,64}$/iu.test(given)) {
    throw refuse('정리할 원장을 알 수 없습니다', named + ' 값 ' + JSON.stringify(given) + '이 식별자(앞 8자 이상)로 읽히지 않습니다',
      'lubyanka gosplan <Git 루트> status로 원장의 campaign과 과업 ID를 확인한 뒤 그 값(앞 8자 이상)으로 --campaign 또는 --task를 주세요');
  }
  const own = campaign !== undefined ? ledger.campaign : ledger.plan?.task;
  if (typeof own !== 'string' || !own.toLowerCase().startsWith(given.toLowerCase())) {
    throw refuse('정리할 원장이 이 저장소에 없습니다', named + ' ' + given + '에 맞는 원장이 없습니다. 가장 최근 원장은 campaign ' + String(ledger.campaign).slice(0, 12) +
      (ledger.plan?.task ? ', 과업 ' + ledger.plan.task : '') + '(브랜치 ' + branchOf(ledger.ref) + ')입니다',
      'lubyanka gosplan <Git 루트> status로 확인한 campaign 또는 과업 ID로 다시 실행하세요. 정리할 수 있는 원장은 가장 최근 원장 하나입니다');
  }
}

function refuseRunning(ledger, warn) {
  const running = ledger.tasks.find(task => runningTask(task, warn));
  if (!running) return;
  const lease = running.politruk?.status === 'RUNNING' ? running.politruk : running.worker;
  throw refuse('실행 중인 원장은 정리할 수 없습니다', '과업 ' + running.id + '의 워커나 감찰(pid ' + lease.pid + ')이 지금 돌고 있습니다(원장 ' + ledger.campaign.slice(0, 12) + '). 정리하면 그 실행의 결과가 버려집니다',
    '그 실행이 끝나기를 기다린 뒤 gosplan status로 상태를 확인하세요. 멈춘 프로세스이면 그 프로세스(pid ' + lease.pid + ')를 직접 끝낸 뒤 같은 명령을 다시 실행하세요');
}

function refuseFinished(ledger) {
  if (ledger.tasks.every(finishedTask)) {
    if (ledger.closed) {
      throw refuse('이미 정리된 원장입니다', '원장 ' + ledger.campaign.slice(0, 12) + '은 ' + ledger.closed.at + '에 명령줄로 정리됐습니다(사유: ' + ledger.closed.reason + ')',
        '다시 정리할 일은 없습니다. 새 지시는 지시 폴더를 지정해 execute로 발령하세요');
    }
    throw refuse('끝난 원장은 정리할 수 없습니다', '원장 ' + ledger.campaign.slice(0, 12) + '의 과업이 모두 반영되어 닫을 과업이 없습니다',
      'finish 절차로 이어 가거나 새 지시를 발령하세요');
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

// Every evidence commit exists in this repository and is on the ledger's branch (its end now or the end the ledger recorded) or in the
// integration history. They are recorded as full object names.
function checkedEvidence(root, ledger, given) {
  const integration = tipOf(root, integrationRefOf(root, ledger));
  const branch = tipOf(root, ledger.ref);
  const found = [];
  for (const value of given) {
    if (typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
      throw refuse('근거 커밋을 읽을 수 없습니다', JSON.stringify(value) + '은 커밋 이름이 아닙니다', '--evidence 뒤에 이 저장소에 있는 커밋의 이름이나 해시를 적으세요');
    }
    const shown = command('git', ['rev-parse', '--verify', '--quiet', value + '^{commit}'], root);
    const commit = shown.status === 0 ? shown.stdout.toString().trim() : '';
    if (!objectName.test(commit)) {
      throw refuse('근거 커밋이 이 저장소에 없습니다', value + '은 이 저장소에서 커밋으로 읽히지 않습니다',
        '커밋이 있는 저장소에서 git log로 해시를 확인해 --evidence에 적으세요. 다른 복제본의 커밋이면 그 커밋을 가져온 뒤 다시 실행하세요');
    }
    if (![branch, ledger.head, integration].some(tip => reachable(root, commit, tip))) {
      throw refuse('근거 커밋이 원장의 브랜치에도 통합 이력에도 없습니다', '커밋 ' + commit.slice(0, 12) + '은 원장의 브랜치(' + branchOf(ledger.ref) + (branch ? '' : ', 지금은 없음') +
        ')의 이력에도 통합 브랜치' + (integration ? '' : '(이 저장소에 없음)') + '의 이력에도 들어 있지 않습니다',
        '그 커밋이 있는 브랜치를 원장의 브랜치로 되살리거나 통합 브랜치에 병합한 뒤 다시 실행하거나, 근거에서 그 커밋을 빼세요');
    }
    if (!found.includes(commit)) found.push(commit);
  }
  return found;
}

export async function ledgerClose(root, { campaign, task, reason, evidence = [] } = {}) {
  if ((campaign === undefined) === (task === undefined)) {
    throw refuse('정리할 원장을 하나 지정하세요', '--campaign과 --task 중 정확히 하나가 필요합니다',
      'lubyanka ledger <Git 루트> close --campaign <campaign> --reason "<사유>" 또는 --task <과업 ID>로 실행하세요');
  }
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!why || why.length > 500 || /[\p{Cc}\u2028\u2029]/u.test(why)) {
    throw refuse('정리 사유가 필요합니다', '--reason에 사람이 읽을 한 줄(500자 이내, 줄바꿈 없음)이 없습니다',
      '왜 이 기록을 닫는지 한 줄로 적어 --reason "<사유>"를 붙이세요. 기록에는 이 문구가 그대로 남습니다');
  }
  const warnings = [];
  const look = async () => {
    const ledger = await latest(root, { repairInvalidStop: true });
    if (!ledger) throw refuse('정리할 원장이 없습니다', '이 저장소에는 고스플란 원장이 없습니다', 'lubyanka gosplan <Git 루트> status로 확인하세요');
    identify(ledger, campaign, task);
    refuseFinished(ledger);
    refuseRunning(ledger, text => warnings.push(text));
    return ledger;
  };
  // A running ledger is refused before the command waits for the reservation of an active run.
  await look();
  return controlLease(root, 'active-work', async () => {
    const ledger = await look();
    const commits = checkedEvidence(root, ledger, evidence);
    const at = new Date().toISOString();
    const closing = ledger.tasks.filter(row => !finishedTask(row));
    const tasks = closing.map(row => ({ id: row.id, from: row.state }));
    const record = { via: 'cli', campaign: ledger.campaign, ref: ledger.ref, head: ledger.head, reason: why, evidence: commits, at, version: packageVersion, tasks };
    const body = JSON.stringify(record);
    for (const row of closing) {
      row.closed = { from: row.state, via: 'cli', reason: why, evidence: commits, at, version: packageVersion };
      row.state = closedState;
    }
    ledger.closed = { ...record, record: hash(body), revision: ledger.revision + 1 };
    try { await publish(root, ledger, { 'ledger-close.json': body }); }
    catch (error) {
      if (error.code === 'CANCELLED') {
        throw refuse('취소된 과업의 원장은 정리할 수 없습니다', '과업 ' + ledger.plan?.task + '는 사용자가 취소해 취소 영수증이 있습니다', 'gosplan status로 원장을 확인하고 새 지시를 발령하세요');
      }
      throw error;
    }
    const closed = await latest(root);
    return { status: 'closed', campaign: ledger.campaign, branch: branchOf(ledger.ref), revision: closed.revision, ...closedOutput(closed), note: closedNote,
      ...(warnings.length ? { warnings } : {}) };
  });
}
