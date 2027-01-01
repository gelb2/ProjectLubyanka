import {controllerDir,movedAsideWay,readLedgerFile,recordDir,revision,taskLock} from '../shared/ledger-paths.mjs';
export {controllerDir,recordDir,taskLock} from '../shared/ledger-paths.mjs';
import {applyDocumentEdit,editedDocument,readProductDocument,validateAmendment} from './product-documents.mjs';
import {amendmentKind} from '../sharashka/worker-space.mjs';
import {registeredChecks,verifyGoalReferences} from '../shared/ports.mjs';
import {admission,leaseProcess,limits,retryBudget,validateHalts,cancelled} from '../control/halt.mjs';
import {acceptsProtocol,policyFiles,portProtocol,protectedPath,requiresApproval} from '../shared/ports.mjs';
import {firstOfRecord,floorProblem,instructionDigest,stamp} from '../shared/formats.mjs';
import {graceFor,graceHolds,isLegacyLedger,legacyWarning,ledgerDamage,ledgerGrace,restartFromTip,taskDamage} from '../shared/legacy-inventory.mjs';
import { acceptedOutput, closedOutput, closedState, dependencyGraph, finishedTask, selectTask } from './dispatch.mjs';
import { projectInterface } from './interface-handoff.mjs';
import { workerLimits } from '../sharashka/leash.mjs';
import { isDeepStrictEqual } from 'node:util';
import { inputFiles, approvedIntake, clarifiedActions, digestsFor, taskAxioms } from './intake.mjs';
import { ruleSet } from '../razbor/ecn.mjs';
import { sealRevision, wakeDrain } from '../razbor/razbor-evidence.mjs';
import { sealDocuments } from '../shared/ssot.mjs';
import { approvedPlan } from '../../../plan-authority.mjs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { command, git, gitText, hostLimitsOf, imageId, runLab } from '../shared/lab.mjs';
import { readRegularFile } from '../shared/lifecycle.mjs';
import { providerModelsOf, providerPoolOf, useProviderModels, useProviderPool } from '../shared/provider.mjs';
import { checkIntegrationTip, configName, hasWorktreeChanges, hash, hasText, integrationTipRecorded, json, loadState, stateDir } from '../shared/project.mjs';
import { pathsOverlap, repoPath, validateGost, validateScope } from '../shared/pipeline-contract.mjs';
import { orderPaths, overlappingOwedPath, validateDefer } from './owed.mjs';
import { refusal, SAME } from '../shared/refusal.mjs';

export function splitOrders(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (/\r(?!\n)|\0/u.test(text)) throw refusal('GOSPLAN-ORDERS-LINE', 'INPUT', '번호 원문의 줄 경계 또는 NUL을 확인하세요.', {cause: 'orders.md에 줄바꿈 없는 CR 단독 줄바꿈이나 NUL 문자가 있습니다.', next: '지시 폴더의 orders.md에서 CR 단독 줄바꿈과 NUL 문자를 없앤 뒤 같은 명령을 다시 실행하세요.'});
  const tasks = [];
  let offset = 0;
  let fence;
  for (const raw of text.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
    let line = raw.replace(/\r?\n$/u, '');
    if (offset === 0) line = line.replace(/^\uFEFF/u, '');
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    } else if (marker && tasks.length) {
      fence = marker[1];
    } else if (/^[0-9]+[.)]/u.test(line)) {
      const match = /^([1-9]\d*)\.[ \t]+(\S.*)$/u.exec(line);
      if (!match || match[1] !== String(tasks.length + 1)) throw refusal('GOSPLAN-ORDERS-NUMBERING', 'INPUT', '최상위 번호의 누락·중복 또는 빈 지시입니다. 지시에 넣을 문구가 번호로 시작하는 줄을 담으면 그 문구를 코드 블록으로 감싸세요.', {cause: 'orders.md의 최상위 번호가 1부터 차례로 이어지지 않거나 번호 뒤 내용이 비었습니다.', next: 'orders.md의 번호를 1부터 차례로 고치고 빈 지시를 채운 뒤 같은 명령을 다시 실행하세요.'});
      const id = 'TASK-' + match[1].padStart(2, '0');
      if (tasks.length) tasks.at(-1).end = offset;
      tasks.push({ id, start: tasks.length ? offset : 0 });
    } else if (!tasks.length && line.trim()) {
      throw refusal('GOSPLAN-ORDERS-PREAMBLE', 'INPUT', '첫 최상위 번호 앞에 소속을 정할 수 없는 본문이 있습니다.', {cause: 'orders.md의 첫 번호 줄(1.) 앞에 본문이 있습니다.', next: 'orders.md에서 첫 번호 줄 앞의 본문을 지우거나 번호 항목 안으로 옮긴 뒤 같은 명령을 다시 실행하세요.'});
    }
    offset += Buffer.byteLength(raw);
  }
  if (fence || !tasks.length) throw refusal('GOSPLAN-ORDERS-EMPTY', 'INPUT', '원문에서 완결된 번호 항목을 읽을 수 없습니다.', {cause: 'orders.md에 번호 항목이 없거나 코드 블록이 닫히지 않았습니다.', next: 'orders.md에 `1.`로 시작하는 항목을 쓰고 열어 둔 코드 블록을 닫은 뒤 같은 명령을 다시 실행하세요.'});
  tasks.at(-1).end = bytes.length;
  return tasks;
}

async function readLedger(directory, number) {
  const ledger = await readLedgerFile(directory);
  if (ledger.version !== 1 || ledger.revision !== number || !Array.isArray(ledger.tasks) || !ledger.tasks.length) {
    throw refusal('GOSPLAN-LEDGER-VERSION', 'INTEGRITY', '고스플란 원장 판본이 손상되었습니다.', {cause: '원장 파일의 version·revision·tasks가 그 판본 번호와 맞지 않습니다.', next: '다른 복제본이나 백업에서 그 판본 폴더를 되돌리세요. ' + movedAsideWay(directory)});
  }
  return ledger;
}

async function readLatestLedger(root) {
  const directory = controllerDir(root);
  let names;
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  const name = names.filter(n => /^\d{12}$/u.test(n)).sort().at(-1);
  if (name) return readLedger(join(directory, name), Number(name));
}

export async function latest(root,{repairInvalidStop=false, onInvalidHalt}={}) {
  const ledger = await readLatestLedger(root);
  if (!ledger) return undefined;
  if (acceptsProtocol(ledger.portProtocol)) {
    const origin=ledger.inputRevision===ledger.revision ? ledger : await readLedgerFile(recordDir(root,ledger.inputRevision));
    if (origin.campaign!==ledger.campaign || origin.retryVersion!==ledger.retryVersion) throw refusal('GOSPLAN-RETRY-VERSION', 'INTEGRITY', '발령 당시 재시도 예산 판본이 다릅니다.', {cause: '원장이 발령 때 적은 재시도 예산 판본이 그 원장의 첫 기록과 다릅니다.', next: '다른 복제본이나 백업에서 그 판본 폴더를 되돌리세요. ' + movedAsideWay(recordDir(root, ledger.revision)) + ' 치운 뒤에도 같은 거부가 나오면 그다음으로 큰 번호의 판본을 같은 방법으로 치우세요.'});
    try { await validateHalts(root,ledger); }
    catch (error) {
      if (onInvalidHalt) throw await onInvalidHalt(error, ledger);
      if (!repairInvalidStop || !error.message.startsWith('ILLEGAL_HALT') || ledger.revision<2) throw error;
      const prior=await readLedgerFile(recordDir(root,ledger.revision-1));
      const changed=ledger.tasks.filter((task,i)=>!isDeepStrictEqual(task,prior.tasks[i]));
      // Replay a rejected halt proposal only from the adjacent, still-current task and tree.
      if (!acceptsProtocol(prior.portProtocol) || prior.revision!==ledger.revision-1 ||
          prior.campaign!==ledger.campaign || prior.inputRevision!==ledger.inputRevision || prior.ref!==ledger.ref ||
          prior.tasks.length!==ledger.tasks.length || prior.head!==ledger.head || gitText(root,['rev-parse',prior.ref])!==prior.head ||
          changed.length!==1 || changed[0].state!=='QUARANTINED' || changed[0].id!==selectTask(prior)?.id) throw error;
      await validateHalts(root,prior);
      await approvedPlan(root,prior);
      const recovered={...prior,revision:ledger.revision};
      return publish(root,recovered,{'illegal-halt.json':JSON.stringify({id:changed[0].id,rejected:ledger.revision,restored:prior.revision})});
    }
  }
  return ledger;
}

// The controller is the only writer. A complete nonempty directory wins one revision.
// An interrupted staging directory has no revision number and is never read.
export async function publish(root, ledger, files = {}) {
  const dir = controllerDir(root);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(dir, '.prepare-'));
  // A ledger a released version opened is continued under the inventory; each revision written for it records that.
  const carried = ledgerGrace(root, ledger);
  const next = { ...ledger, ...(carried ? { legacyGrace: carried } : {}), revision: ledger.revision + 1 };
  let wake;
  try {
    wake = await sealRevision(root,ledger,files);
    for (const [name, bytes] of Object.entries(files)) {
      const path = join(temp, name);
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, bytes, { mode: 0o400, flag: 'wx' });
    }
    // A ledger that opens a new order is first written now. Later revisions keep what the one before them said.
    const first = next.inputRevision === next.revision ? undefined
      : await readFile(join(recordDir(root, ledger.revision), 'ledger.json')).then(bytes => firstOfRecord(bytes.toString('utf8'), value => value.campaign === next.campaign), () => undefined);
    await writeFile(join(temp, 'ledger.json'), JSON.stringify(stamp('ledger', next, first), null, 2) + '\n', { mode: 0o400 });
    try {
      const commit=()=>rename(temp,join(dir,revision(next.revision)));
      if (ledger.plan?.task) await admission(root,ledger.plan.task,commit);
      else await commit();
    } catch (error) {
      if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw refusal('GOSPLAN-LEDGER-RACE', 'STATE', '같은 원장 판본을 다른 요청이 먼저 갱신했습니다', {cause: '같은 저장소의 다른 작업 트리나 명령이 이 원장을 먼저 바꿨습니다.', next: 'gosplan status로 원장의 현재 상태를 확인하고, 이어 갈 일이면 execute를 다시 실행하세요.'});
      throw error;
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  if (wake) wakeDrain(root,true);
  return next;
}

function linesAt(root, commit, path) {
  return git(root, ['--literal-pathspecs', 'ls-tree', '-r', '-z', commit, '--', path])
    .toString('utf8').split('\0').filter(Boolean).map(row => {
      const tab = row.indexOf('\t');
      const [mode, type, oid] = row.slice(0, tab).split(' ');
      const name = row.slice(tab + 1);
      if (!repoPath(name) || !['100644', '100755'].includes(mode) || type !== 'blob') {
        throw refusal('GOSPLAN-SCOPE-NOT-FILE', 'TREE', `허용 범위에 일반 파일 외 항목이 있습니다 · ${name}`, {cause: '쓰기 범위의 경로가 기준 커밋에서 일반 파일(100644·100755)이 아니거나 저장소 경로가 아닙니다.', next: '지시 폴더의 scope.json에서 그 경로를 일반 파일로 바꾸거나 범위에서 뺀 뒤 intake scan부터 다시 하세요.'});
      }
      return { path: name, oid, mode };
    });
}

export function baseFile(root, commit, path) {
  const rows = linesAt(root, commit, path);
  if (rows.length !== 1 || rows[0].path !== path) throw refusal('GOSPLAN-BASE-FILE', 'TREE', `기준 커밋에 일반 파일이 필요합니다 · ${path}`, {cause: '기준 커밋에서 그 경로가 일반 파일 하나로 읽히지 않습니다.', next: '그 경로가 기준 커밋에 있는지 확인하세요. 지시 폴더의 범위가 틀렸으면 고쳐 intake scan부터, 파일이 없으면 통합 브랜치에 반영한 뒤 그 끝에서 다시 착수하세요.'});
  return git(root, ['cat-file', 'blob', rows[0].oid]);
}

// The settings of an order come from one commit: the integration baseline sealed when the order was
// prepared. An order started by 0.14.7 or earlier has no seal: it reads the integration tip it recorded,
// which is what the intake showed the user, and falls back to the base commit only when that is gone.
// A ledger that carries `settings` reads host settings from the commit it sealed. One opened by 0.14.7 or
// earlier keeps reading them where that version did, at the commit the order started from: its worker space and
// its limits do not change halfway.
export function settingsCommit(root, ledger) {
  if (ledger.settings?.commit) return ledger.settings.commit;
  const damaged = ledgerDamage(root, ledger);
  if (damaged) throw new Error(damaged);
  return ledger.originHead ?? ledger.head;
}
// The model order of an order's calls, from the same sealed settings its limits come from (decision 46).
export function providerModelsAt(root, commit) {
  let text;
  try { text = baseFile(root, commit, 'lubyanka.json'); } catch { return providerModelsOf({}); }
  return providerModelsOf(json(text, '기준 설정'));
}
export function providerPoolAt(root, commit) {
  let text;
  try { text = baseFile(root, commit, 'lubyanka.json'); } catch { return providerPoolOf({}); }
  return providerPoolOf(json(text, '기준 설정'));
}
export const providerModelsFor = (root, ledger) => providerModelsAt(root, settingsCommit(root, ledger));
export const useModelsAt = (root, commit) => { useProviderPool({providers: providerPoolAt(root, commit)}); return useProviderModels({providerModels: providerModelsAt(root, commit)}); };
export const useModelsFor = (root, ledger) => { useProviderPool({providers: providerPoolAt(root, settingsCommit(root, ledger))}); return useProviderModels({providerModels: providerModelsFor(root, ledger)}); };
const settingNames = ['lubyanka.json', ...policyFiles];
const blobAt = (root, commit, name) => {
  const shown = command('git', ['rev-parse', '--verify', '--quiet', commit + ':' + name], root);
  return shown.status === 0 ? shown.stdout.toString().trim() : null;
};
export function sealSettings(root, baseline) {
  if (!baseline) return undefined;
  const files = {};
  for (const name of settingNames) { const oid = blobAt(root, baseline, name); if (oid) files[name] = oid; }
  return {commit: baseline, files};
}
const changedKeys = (root, from, to) => {
  try {
    const a = JSON.parse(git(root, ['cat-file', 'blob', from]).toString()), b = JSON.parse(git(root, ['cat-file', 'blob', to]).toString());
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(key => !isDeepStrictEqual(a[key], b[key]));
    return keys.join(', ') || '(내용)';
  } catch { return '(내용)'; }
};
const settingsDiffer = (root, left, right) => settingNames.filter(name => blobAt(root, left, name) !== blobAt(root, right, name));
// Returns {refuse}, {stop}, {warn} or {}.
// The base commit of a work branch must carry the settings of the integration baseline. Returns the refusal text.
// `legacy` is for a task begun before stamps: it is not refused, and the text says what it does read.
export function settingsRefusal(root, head, baseline, integrationRef, legacy = false) {
  integrationRef ??= (() => { try { return JSON.parse(baseFile(root, baseline, 'lubyanka.json')).integrationBranch; } catch { return undefined; } })();
  for (const name of settingNames) {
    const had = blobAt(root, head, name), now = blobAt(root, baseline, name);
    if (had !== now) {
      return '작업 브랜치의 기준 커밋이 가진 설정이 통합 기준과 다릅니다 · ' + name + '(' + (had && now ? changedKeys(root, had, now) : '(내용)') +
        ') · 기준 커밋 ' + head.slice(0, 12) + ' · 통합 기준 ' + baseline.slice(0, 12) + '(' + (integrationRef ?? '통합 브랜치') +
        (legacy ? '). 이 지시는 설정을 봉인하는 판 이전에 시작해 이어 갑니다. 이미 연 원장은 그 원장이 시작한 기준 커밋의 설정을 그대로 읽고, 새로 여는 원장은 통합 기준의 설정을 봉인하며 그 원장이 옛 지시를 위해 열렸다는 사실(legacyGrace)을 남겨 발령부터 정산까지 경고로 이어 갑니다. 다음: 가능하면 통합 브랜치의 끝에서 작업 브랜치를 다시 만들어 begin부터 시작하세요.'
          : '). 워커가 보는 범위와 검사 한도는 통합 기준의 설정으로 정합니다. 다음: 통합 브랜치의 끝에서 작업 브랜치를 다시 만들어 begin부터 시작하세요.');
    }
  }
}
// The seal a ledger carries for a task the inventory lists holds only for the order and the branch the listing records:
// the ledger's own original instruction (checked against its sealed digest) and ref are what the seal is tested against.
async function holdsGrace(root, ledger) {
  if (typeof ledger?.legacyGrace?.task !== 'string') return false;
  try {
    const original = await controlFile(recordDir(root, ledger.inputRevision), 'original.txt');
    if (hash(original) !== ledger.digests?.['original.txt']) return false;
    return graceHolds(root, ledger, {instruction: instructionDigest(original.toString('utf8')), ref: ledger.ref});
  } catch { return false; }
}

// A listed task can be continued by one order only (decision 42). The ledgers on record that carry the seal of this task,
// other than the chain of orders the active one replaces, are an earlier claim.
async function refuseSecondClaim(root, grace, active) {
  const directory = controllerDir(root), found = new Map();
  for (const name of (await readdir(directory).catch(() => [])).filter(row => /^\d{12}$/u.test(row)).sort()) {
    try {
      const value = JSON.parse(await readFile(join(directory, name, 'ledger.json'), 'utf8'));
      if (typeof value.campaign === 'string') found.set(value.campaign, value);
    } catch { /* an unreadable revision is not a claim */ }
  }
  const chain = new Set();
  for (let at = active?.campaign; at && !chain.has(at); at = found.get(at)?.supersedes) chain.add(at);
  const taken = [...found.values()].find(value => value.legacyGrace?.task === grace.task && !chain.has(value.campaign));
  if (taken) throw refusal('GOSPLAN-GRACE-TAKEN', 'STATE', '이 옛 과업은 이미 다른 원장이 이어받았습니다', {cause: `옛 과업 목록의 항목 ${grace.task.slice(0, 8)}을 원장 ${taken.campaign.slice(0, 12)}이 이어받았고(과업 ${String(taken.plan?.task ?? '').slice(0, 8)}), 같은 항목을 두 번째 원장이 이어받을 수 없습니다.`, next: '그 원장을 같은 브랜치에서 이어 가려면 gosplan replace를 쓰고, 새로 하려면 통합 브랜치의 끝에서 새 브랜치를 만들어 지시 원문으로 새 과업을 begin하세요(--resume 없이).'});
}

// A task 0.14.7 began cannot be merged from a branch whose recorded documents differ from the integration tip's: the merge
// candidate carries the tip's, and the merge check compares it with what the task recorded. Said before any worker runs.
function unmergeablePaths(root, owner) {
  return Object.entries(owner.hashes ?? {}).filter(([path, digest]) => {
    try { return hash(git(root, ['show', owner.baseline + ':' + path])) !== digest; } catch { return true; }
  }).map(([path]) => path);
}

// The refusal for a task that cannot be merged from its branch, with the way out.
export function unmergeableRefusal(root, owner, differing, ran = false) {
  let integration; try { integration = JSON.parse(baseFile(root, owner.baseline, 'lubyanka.json')).integrationBranch; } catch { /* named without it */ }
  return '이 지시는 이 브랜치로 병합 검증을 통과할 수 없어 ' + (ran ? '다음 워커를 돌리기 전에' : '워커를 돌리기 전에') + ' 멈춥니다 · 원인: 0.14.7이 시작한 과업이고 작업 브랜치의 ' + differing.join(', ') +
    '가 통합 브랜치' + (integration ? '(' + integration + ')' : '') + ' 끝의 것과 다릅니다. 병합 후보는 통합 브랜치 끝의 정본을 가지므로 verify merge가 "시험 후보에서 정본이나 정답지가 달라졌습니다"로 거부합니다(0.14.7도 같습니다). ' + restartFromTip(integration);
}

// A ledger a released version opened, or one this code opened for a listed task, is held to the same test as a new order
// (decision 47): refused before any worker runs when its branch cannot pass the merge check.
// Only where no worker has run: a ledger a worker ran in goes on to its end with the legacy warning, and the refusal of
// verify merge names the way out (decision 52). The refusal says "before any worker runs" only where that is true.
export const noWorkerYet = ledger => ledger.tasks.every(task => task.state === 'PENDING' || task.state === 'PURGED' || (task.state === 'IN_PROGRESS' && !task.worker && task.attempt <= 1));
// Whether a worker has run in the ledger at some time, read from what the history keeps and not from the worker record that
// the run clears after a correction, a purge, a recovery or a wait (decision 63).
export const workerRan = ledger => ledger.tasks.some(task => task.worker || task.state === 'PURGED' || task.attempt > 1 || task.priorRecord || task.patchTree ||
  task.patchRef || task.retained?.length || task.obsolete?.length || task.decisions?.length);
export async function legacyMergeRefusal(root, ledger) {
  if (!ledger?.plan?.task || !noWorkerYet(ledger)) return undefined;
  const legacy = ledger.settings ? await holdsGrace(root, ledger) : isLegacyLedger(root, ledger);
  if (!legacy) return undefined;
  let owner;
  try { owner = await loadState(stateDir(root)); } catch { return undefined; }
  if (owner?.task !== ledger.plan.task || !owner.baseline) return undefined;
  const differing = unmergeablePaths(root, owner);
  return differing.length ? unmergeableRefusal(root, owner, differing, workerRan(ledger)) : undefined;
}

export async function settingsGuard(root, ledger, integrationRef) {
  const base = ledger.originHead ?? ledger.head;
  const tip = integrationRef ? branchHead(root, integrationRef) : undefined;
  if (tip) await checkIntegrationTip(root, tip);
  // A ledger without its settings seal is older than the seal only when the inventory lists its campaign. Any other is damaged.
  const damaged = ledgerDamage(root, ledger);
  if (damaged) return {refuse: damaged};
  const unmergeable = await legacyMergeRefusal(root, ledger);
  if (unmergeable) return {refuse: unmergeable};
  if (ledger.settings) {
    const sealed = ledger.settings;
    // A ledger this code opened for a task the inventory lists carries the proof of it (legacyGrace): what would
    // refuse or stop a new order is a warning here, from dispatch through settlement.
    const grace = await holdsGrace(root, ledger);
    const settingsText = settingsRefusal(root, base, sealed.commit, integrationRef);
    if (settingsText) return grace ? {warn: settingsText.replace(/ 다음: .*$/u, '') + ' · 이 지시는 설정을 봉인하는 판 이전에 시작했고 원장이 그 사실(legacyGrace)을 담고 있어 이어 갑니다. 워커 공간과 한도는 원장이 봉인한 통합 기준의 설정을 씁니다. 다음: 가능하면 통합 브랜치의 끝에서 새로 시작하세요.'} : {refuse: settingsText};
    if (tip) for (const name of Object.keys(sealed.files)) {
      const now = blobAt(root, tip, name);
      if (now !== sealed.files[name]) {
        const text = '통합 브랜치의 설정이 이 지시를 발령한 뒤 바뀌었습니다 · ' + name + '(' +
          (now ? changedKeys(root, sealed.files[name], now) : '(내용)') + ') · 발령 때 ' + sealed.files[name].slice(0, 12) + ' · 지금 ' + (now ?? '없음').slice(0, 12) +
          '(' + tip.slice(0, 12) + ').';
        if (grace) return {warn: text + ' 이 지시는 설정을 봉인하는 판 이전에 시작했고 원장이 그 사실(legacyGrace)을 담고 있어 발령 때 봉인한 설정으로 이어 갑니다. 다음: 가능하면 통합 브랜치의 끝에서 새로 시작하세요.'};
        return {stop: text + ' 바뀐 설정으로 워커 공간과 검사를 다시 정해야 해서 멈춥니다. 다음: 통합 브랜치의 끝에서 작업 브랜치를 다시 만들어 같은 지시로 begin부터 시작하세요. 설정이 바뀌어 예심의 입력이 달라지므로 승인은 새로 받습니다.'};
      }
    }
    return grace ? {warn: legacyWarning('원장 · legacyGrace')} : {};
  }
  // Started by 0.14.7 or earlier: continue, and say what differs.
  const seen = settingsCommit(root, ledger);
  const differing = [...new Set([...settingsDiffer(root, base, seen), ...(tip ? settingsDiffer(root, seen, tip) : [])])];
  return {warn: differing.length ? '이 지시는 설정을 하나로 봉인하는 판 이전에 시작해, 설정이 달라도 이어 갑니다 · ' + differing.join(', ') +
    ' · 기준 커밋 ' + base.slice(0, 12) + ' · 통합 기준 ' + (tip ?? seen).slice(0, 12) + '. 워커 공간과 한도는 이 지시가 발령된 때 읽던 기준 커밋의 설정을 그대로 씁니다. 다음: 가능하면 통합 브랜치의 끝에서 새로 시작하세요.'
    : legacyWarning('원장 · 설정 봉인 없음')};
}

function verifyTarget(root, head, name) {
  const parts = name.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const path = parts.slice(0, i).join('/');
    const row = gitText(root, ['--literal-pathspecs', 'ls-tree', head, '--', path]);
    if (!row) return;
    const mode = row.split(' ')[0];
    if ((i < parts.length && mode !== '040000') || (i === parts.length && !['100644', '100755'].includes(mode))) {
      throw refusal('GOSPLAN-WRITE-CONTRACT', 'INPUT', `쓰기 대상 또는 상위 경로가 일반 파일 계약을 벗어납니다 · ${path}`, {cause: '쓰기 대상이나 그 상위 경로가 일반 파일 계약을 벗어납니다(심볼릭 링크·특수 파일 등).', next: '지시 폴더의 scope.json에서 그 경로를 일반 파일의 경로로 고친 뒤 같은 명령을 다시 실행하세요.'});
    }
  }
}

async function controlFile(dir, name) {
  return (await readRegularFile(join(dir, name), name)).content;
}

async function owedRecord(root, ledger, open, reason) {
  const input = recordDir(root, ledger.inputRevision);
  const original = await controlFile(input, 'original.txt');
  const originalHash = hash(original);
  if (originalHash !== ledger.digests['original.txt']) throw refusal('GOSPLAN-QUARANTINE-ORIGINAL', 'INTEGRITY', '격리된 원문의 지문이 다릅니다.', {cause: '격리된 과업이 가리키는 원문의 지문이 원장에 적힌 것과 다릅니다.'});
  const bytes = await controlFile(input, 'scope.json');
  if (hash(bytes) !== ledger.digests['scope.json']) throw refusal('GOSPLAN-QUARANTINE-SCOPE', 'INTEGRITY', '격리된 작업 범위의 지문이 다릅니다.', {cause: '격리된 과업이 가리키는 작업 범위의 지문이 원장에 적힌 것과 다릅니다.'});
  const scopes = json(bytes, '격리된 범위');
  const {campaign, revision, inputRevision, ref, head} = ledger;
  const tasks = open.map(task => ({id:task.id, write:scopes[task.id].write,
    expanded:task.expandedScope ? [task.expandedScope.path] : []}));
  return {campaign, revision, inputRevision, ref, head, tasks, originalHash, reason};
}

export async function owedOrder(root, owed, onInvalidOrder) {
  try {
    const prior = await readLedger(recordDir(root, owed.revision), owed.revision);
    const open = prior.tasks.filter(task => task.state !== 'DONE');
    if (!isDeepStrictEqual(await owedRecord(root, prior, open, owed.reason), owed)) {
      throw refusal('GOSPLAN-OWED-VERSION', 'INTEGRITY', '빚진 지시와 원장 판본이 다릅니다.', {cause: '미뤄 둔 지시의 기록이 앞 원장에서 다시 만든 기록과 다릅니다.'});
    }
    await validateHalts(root, prior);
    return prior;
  } catch (error) {
    throw onInvalidOrder ? onInvalidOrder(error) : error;
  }
}

export async function owedOutput(root, ledger) {
  if (!ledger?.owed) return {};
  const {campaign, ref, reason, inputRevision, originalHash} = ledger.owed;
  const summary = {campaign, branch:ref.slice('refs/heads/'.length), reason};
  const original = await controlFile(recordDir(root, inputRevision), 'original.txt').catch(() => undefined);
  if (!original || hash(original) !== originalHash) return {owed:{...summary, unreadable:true}};
  const line = original.toString('utf8').split(/[\r\n\u2028\u2029]/u, 1)[0];
  return {owed:{campaign, firstLine:[...line].slice(0,120).join(''), branch:summary.branch, reason}};
}

// A ledger that was closed from the command line says so wherever a person reads it: begin, gosplan status, execute and the reports.
export async function latestClosedOutput(root) {
  try { return closedOutput(await readLatestLedger(root)); }
  catch { return {}; }
}

export async function latestOwedOutput(root) {
  // Starting a task does not adjudicate the active ledger or require a readable halt proof.
  try { return await owedOutput(root, await readLatestLedger(root)); }
  catch { return {}; }
}

function validateBasis(basis) {
  const keys = Object.keys(basis ?? {}).sort().join(',');
  if (keys === 'contract' && repoPath(basis.contract)) return;
  if (keys === 'command,image' && hasText(basis.image) && Array.isArray(basis.command) &&
      basis.command.length && basis.command.every(hasText)) return;
  throw refusal('GOSPLAN-BASIS-SHAPE', 'INPUT', 'basis.json에 정본 경로 또는 격리 관측기(image, command)를 지정하세요.', {cause: 'basis.json에 contract 경로도, 격리 관측기(image, command)도 없습니다.', next: 'basis.json에 contract 경로나 image와 command를 적은 뒤 같은 명령을 다시 실행하세요.'});
}

async function followsQuarantinedOrder(root, previous, owner, ref, integrationRef, scopes) {
  if (!previous.intakeSeal || !previous.tasks.every(task => task.state === 'QUARANTINED') ||
      previous.ref === ref || previous.head === owner.head || previous.plan?.task === owner.task ||
      ref === integrationRef || gitText(root,['rev-parse',integrationRef]) !== owner.head ||
      branchHead(root,previous.ref) !== previous.head || await hasWorktreeChanges(root)) return false;
  const oldInput=recordDir(root,previous.inputRevision);
  const original=await controlFile(oldInput,'original.txt');
  if (hash(original)!==previous.digests['original.txt']) throw refusal('GOSPLAN-QUARANTINE-ORIGINAL', 'INTEGRITY', '격리된 원문의 지문이 다릅니다.', {cause: '격리된 과업이 가리키는 원문의 지문이 원장에 적힌 것과 다릅니다.'});
  const text=original.toString('utf8');
  const addition=owner.instruction.slice(text.length);
  if (!owner.instruction.startsWith(text) || !addition.trim() ||
      !(/[\r\n]$/u.test(text) || /^[\r\n]/u.test(addition))) return false;
  if (gitText(root,['merge-base',previous.head,owner.head]) !== previous.head) return false;
  const priorBytes=await controlFile(oldInput,'scope.json');
  if (hash(priorBytes)!==previous.digests['scope.json']) throw refusal('GOSPLAN-QUARANTINE-SCOPE', 'INTEGRITY', '격리된 작업 범위의 지문이 다릅니다.', {cause: '격리된 과업이 가리키는 작업 범위의 지문이 원장에 적힌 것과 다릅니다.'});
  const priorScopes=json(priorBytes,'격리된 범위');
  // An opening always belongs to the write scope of its order.
  const productPaths=new Set([...Object.values(priorScopes),...Object.values(scopes)].flatMap(scope=>scope.write));
  for (const task of previous.tasks) if (task.expandedScope) productPaths.add(task.expandedScope.path);
  return gitText(root,['--literal-pathspecs','diff','--name-only',previous.head,owner.head,'--',...productPaths]) === '';
}

// An independent audit confirmed that the order cannot be carried out as written. That campaign has
// ended and a different order may open the next one. A task quarantined because its retries ran out
// is still owed: it continues by an amended order or a replacement.
async function haltedWithProof(root, previous) {
  const quarantined = previous.tasks.filter(task => task.state === 'QUARANTINED');
  if (!quarantined.length || quarantined.some(task => task.halt_proof?.reason !== 'VALID_ABORT')) return false;
  try {
    const runnable = selectTask(previous);
    if (runnable && runnable.state !== 'QUARANTINED') return false;
    await validateHalts(root, previous);
    return true;
  } catch { return false; }
}

// A branch that was merged and deleted has no head any more. That is an answer, not an error.
function branchHead(root, ref) {
  const shown = command('git', ['show-ref', '--verify', '--hash', ref], root);
  return shown.status === 0 ? shown.stdout.toString().trim() : undefined;
}

// A ledger a released version opened that no worker has run for: nothing in it has been spent, and the way out that
// the refusal of an unmergeable branch names (the same order, issued again from a branch at the integration tip) replaces it.
function unrunLegacy(ledger, root) {
  return Boolean(root && ledger.plan && !ledger.settings && isLegacyLedger(root, ledger) &&
    noWorkerYet(ledger));
}

// The one judgement of a ledger that stands still with work left in it (decision 58). Returns null when the ledger can go on,
// and otherwise {open, kind, detail}: the tasks that are left, why it rests, and what the person reads of that. `kind`:
//   waiting            a provider that comes back (a quota, an overload, a timeout) is waited for
//   provider-refusal   a provider the user has to fix (a login, a missing command)
//   timeout-refusal    the calls did not come back in their time three times in a row: a setting has to change
//   settings-changed   the integration branch's settings changed after the order was issued
//   unrun-legacy       an order a released version opened that no worker has run for, refused before any worker (decisions 47, 52)
//   damaged            a record that lost its settings seal, refused by every command that would run it
//   below-floor        a record older than the floor, which this version does not continue
//   quarantined        every task that is left is quarantined: nothing can run
// A resting ledger is replaced by `gosplan replace` on its branch or by the same order issued again from the integration tip.
// `integrationRef` is the integration branch, to judge a change of its settings against the seal.
export const timeoutRefusals = 3;
// A worker, an abort review or an audit that is running now (decision 65): its reservation names a process that is alive. Such a ledger
// does not rest, whatever record of an earlier hold it still carries.
// The process is the one that wrote the reservation (its start time is compared with the recorded one, as a lease is). Where that cannot be
// told (another user's process, ps not allowed) it does not count as running, and `warn` is told why (decision 74).
export function runningTask(task, warn, start) {
  // A task the user closed runs nothing, whatever reservation its record still shows.
  if (task.state === closedState) return false;
  const lease = task.politruk?.status === 'RUNNING' ? task.politruk : task.worker;
  if (!['RUNNING', 'CHECKING_ABORT'].includes(lease?.status) || !Number.isSafeInteger(lease.pid) || lease.pid < 1) return false;
  const found = leaseProcess(lease.pid, lease.started, start);
  if (found === 'unknown') warn?.('과업 ' + task.id + '의 실행 예약(pid ' + lease.pid + ')이 지금도 도는지 확인할 수 없어(다른 사용자의 프로세스이거나 ps를 쓸 수 없음) 실행 중으로 보지 않았습니다. 그 프로세스가 이 원장의 실행이면 끝나기를 기다린 뒤 이어 가세요.');
  return found === 'alive';
}
// The step that restarts a ledger that waits ends the wait there (decision 65). What it counted stays, so that a wait that goes on keeps its
// first start and the waits that did not come back in their time still add up to the refusal.
export function resumeRun(task) {
  if (task.waiting) { task.waitedBefore = task.waiting; delete task.waiting; }
}
// The cause a hold recorded, without the closing sentences of the message it came in (what was not spent, and its own next step).
const stopCause = reason => String(reason ?? '').replace(/\s+/gu, ' ').split(/\. 시도 횟수를 쓰지 않았고/u)[0].slice(0, 300);
export async function restingLedger(root, ledger, integrationRef, warn) {
  const open = ledger.tasks.filter(task => !finishedTask(task));
  if (!open.length) return null;
  // A run that is alive is no rest, whatever it still carries of an earlier wait or refusal (decision 65).
  if (open.some(task => runningTask(task, warn))) return null;
  // The settings of the integration branch that differ from the ones this ledger sealed: a ledger in that state stops where it
  // dispatches or settles, whatever else it waits for, and a replacement on the same branch would seal the old ones again.
  const settingsChanged = async () => {
    if (!root || !integrationRef || !ledger.settings || !ledger.plan) return [];
    const tip = branchHead(root, integrationRef);
    const changed = tip ? Object.keys(ledger.settings.files).filter(name => blobAt(root, tip, name) !== ledger.settings.files[name]) : [];
    return changed.length && !await holdsGrace(root, ledger) ? changed : [];
  };
  const rest = async (kind, detail) => ({open, kind, detail, settingsChanged: await settingsChanged()});
  if (unrunLegacy(ledger, root)) return rest('unrun-legacy', '0.14.7 이하가 발령한 원장에서 워커가 아직 돌지 않았습니다');
  // A ledger that lost its settings seal is refused by every command that would run it: its order is open too, and the
  // refusal names the way out (the same order issued again).
  const damage = ledger.plan && root && ledgerDamage(root, ledger);
  if (damage) return rest('damaged', String(damage).split(' 다음: ')[0].slice(0, 300));
  // A ledger older than the floor is not continued by this version, so nothing in it can run: its order is open,
  // and issuing the same order again is the way out that its refusal names.
  if (ledger.plan && !acceptsProtocol(ledger.portProtocol) && floorProblem({...ledger,version:1})) return rest('below-floor', '이 판이 이어 가는 하한보다 오래된 원장입니다');
  const held = open.find(task => task.providerRefusal || task.waiting);
  if (held?.providerRefusal) {
    const timedOut = (held.providerRefusal.timeouts ?? 0) >= timeoutRefusals;
    return rest(timedOut ? 'timeout-refusal' : 'provider-refusal', '과업 ' + held.id + ' · ' + stopCause(held.providerRefusal.reason));
  }
  if (held?.waiting) return rest('waiting', '과업 ' + held.id + ' · ' + stopCause(held.waiting.reason));
  const changed = await settingsChanged();
  if (changed.length) return rest('settings-changed', '통합 브랜치의 설정이 발령한 뒤 바뀌었습니다 · ' + changed.join(', '));
  if (!open.some(task => task.state === 'QUARANTINED')) return null;
  try {
    const runnable = selectTask(ledger);
    if (runnable && runnable.state !== 'QUARANTINED') return null;
  } catch { return null; }
  return rest('quarantined', open.filter(task => task.state === 'QUARANTINED').map(task => '과업 ' + task.id + ' · ' + (task.hold ?? '격리')).join(', '));
}

async function cleanIntegrationBase(root, owner, ref, integrationRef, tip) {
  return ref !== integrationRef && tip && tip === owner.head &&
    await integrationTipRecorded(root, tip) && !await hasWorktreeChanges(root);
}

// The order's ledger rests (restingLedger). Where it was quarantined its branch is gone, and with it the place to continue or replace
// the order. Where it waits, was refused or stopped, its branch may still stand: the order is replaced from there or, as here, issued
// again from the integration tip. The same order, as it was or with something added, goes on. It is not closed.
async function reissuedAfterLoss(root, previous, owner, ref, integrationRef, tip, rest, parts) {
  // A ledger below the floor, and one damaged beyond running, count the same: neither is continued.
  const belowFloor = ['unrun-legacy', 'damaged', 'below-floor'].includes(rest?.kind);
  if (!rest || (!previous.intakeSeal && !belowFloor) || !previous.plan?.task || previous.plan.task === owner.task) return false;
  // A ledger below the floor counts as one whose branch is gone, whether or not the branch still exists; so does one that rests
  // for something other than a quarantine.
  if (previous.ref === ref || (rest.kind === 'quarantined' && branchHead(root, previous.ref) !== undefined)) return false;
  if (!await cleanIntegrationBase(root, owner, ref, integrationRef, tip)) return false;
  return resumingKinds.includes(rest.kind) ? resumedSections(root, previous, owner, parts) : orderFollows(root, previous, owner);
}

// A piece of an order as it was, whatever white space ends it, or with something added from the next line on.
export function sectionFollows(was, now) {
  const text = String(was).trimEnd();
  if (!text) return false;
  if (String(now).trimEnd() === text) return true;
  const addition = String(now).slice(text.length);
  return String(now).startsWith(text) && Boolean(addition.trim()) && /^[^\S\r\n]*[\r\n]/u.test(addition);
}

async function sealedOriginal(root, previous) {
  const original = await controlFile(recordDir(root, previous.inputRevision), 'original.txt');
  if (hash(original) !== previous.digests['original.txt']) throw refusal('GOSPLAN-QUARANTINE-ORIGINAL', 'INTEGRITY', '격리된 원문의 지문이 다릅니다.', {cause: '격리된 과업이 가리키는 원문의 지문이 원장에 적힌 것과 다릅니다.'});
  return original;
}

// The same order as the one a ledger sealed: as it was, whatever white space ends it, or with something added from the next line on.
async function orderFollows(root, previous, owner) {
  return sectionFollows((await sealedOriginal(root, previous)).toString('utf8'), owner.instruction);
}

// Each task of the earlier order is, in the new one, the same section or that section with lines added (decision 73). A task that is
// done does not make another one's rewrite the same order. The sections of the earlier order are told by where its tasks began and ended.
async function sectionsFollow(root, previous, parts) {
  const original = await sealedOriginal(root, previous);
  if (parts.length < previous.tasks.length) return false;
  return previous.tasks.every((task, index) => Number.isSafeInteger(task.rawStart) && Number.isSafeInteger(task.rawEnd) &&
    sectionFollows(original.subarray(task.rawStart, task.rawEnd).toString('utf8'), parts[index]));
}

// What an order that replaces or reissues a ledger which waits, was refused or stopped on a setting may change, task by task (decision 83):
// the number and the order of the tasks stay; a finished task keeps its section; a task quarantined for exhausted retries may have its
// section changed in any way (it is issued with a fresh count, decision 70; unchanged it is refused later, decision 82); any other
// task keeps its section or has lines added to it (decision 73). Where every task that is left is quarantined, nothing in the ledger
// says that the order is the same one, so the quarantined sections too may only be kept or have lines added: another order does not
// take the place of a debt. A ledger without section bounds is judged as a whole order.
async function resumedSections(root, previous, owner, parts) {
  if (!previous.tasks.every(task => Number.isSafeInteger(task.rawStart) && Number.isSafeInteger(task.rawEnd))) return orderFollows(root, previous, owner);
  if (parts.length !== previous.tasks.length) return false;
  const original = await sealedOriginal(root, previous);
  const mixed = previous.tasks.some(task => task.state !== 'DONE' && task.state !== 'QUARANTINED');
  return previous.tasks.every((task, index) => {
    const was = original.subarray(task.rawStart, task.rawEnd).toString('utf8');
    if (task.state === 'QUARANTINED' && mixed) return true;
    if (task.state === 'DONE') return String(parts[index]).trimEnd() === was.trimEnd();
    return sectionFollows(was, parts[index]);
  });
}

// The integrated history has changed what each remaining task was to write, after the order was
// opened: the order was settled by another route the hooks accepted, a merge on the remote for one.
// Its ledger then no longer holds a different order back. An order that was only given up leaves its
// targets as they were, and stays owed: it continues by an amended order or a replacement.
async function settledElsewhere(root, previous, owner, tip, rest) {
  if (!previous.plan?.task || previous.plan.task === owner.task) return false;
  // Only a ledger quarantined for exhausted retries can be closed by a change made elsewhere (decision 68). One that waits for a provider,
  // was refused, timed out or stopped on a setting comes back when its cause is gone: a changed target does not say its order was met.
  if (rest?.kind !== 'quarantined') return false;
  const open = rest.open;
  if (!tip || tip !== owner.head || !await integrationTipRecorded(root, tip)) return false;
  // The change must come after every point the order itself reached: the integration tip when its ledger
  // was opened, and the head its own work had. A ledger opened by an earlier version has no record of the
  // first and falls back to the commit it started from.
  const commit = mark => /^[a-f0-9]{40,64}$/u.test(mark ?? '');
  const opened = commit(previous.integrationHead) ? previous.integrationHead : previous.originHead;
  if (!commit(opened)) return false;
  const reached = [...new Set([opened, previous.head].filter(commit))]
    .filter(mark => command('git', ['merge-base', '--is-ancestor', mark, tip], root).status === 0);
  if (!reached.includes(opened)) return false;
  try { await validateHalts(root, previous); } catch { return false; }
  const bytes = await controlFile(recordDir(root, previous.inputRevision), 'scope.json');
  if (hash(bytes) !== previous.digests['scope.json']) throw refusal('GOSPLAN-QUARANTINE-SCOPE', 'INTEGRITY', '격리된 작업 범위의 지문이 다릅니다.', {cause: '격리된 과업이 가리키는 작업 범위의 지문이 원장에 적힌 것과 다릅니다.'});
  const scopes = json(bytes, '격리된 범위');
  const changed = (mark, paths) => {
    const listed = command('git', ['--literal-pathspecs', 'diff-tree', '-r', '--no-commit-id', '--name-only', mark, tip, '--', ...paths], root);
    return listed.status === 0 && listed.stdout.toString().trim() !== '';
  };
  // One and the same target differs from every mark: a change that was there when the order was opened,
  // or that the order's own work made, is not a change made since.
  // The new ledger keeps what stood in for the order: for each task, the targets that changed and, for each
  // target, the commits that changed it and are part of neither the state the order was opened on nor the
  // order's own work, newest first and twenty at most.
  const commitsSince = path => {
    const log = command('git', ['--literal-pathspecs', 'log', '--full-history', '--simplify-merges', '--format=%H', '--max-count=20', tip, '--not', ...reached, '--', path], root);
    if (log.status !== 0) throw refusal('GOSPLAN-SETTLED-HISTORY', 'ENVIRONMENT', `다른 경로로 반영된 변경의 이력을 읽을 수 없습니다 · ${path}`, {cause: 'git log가 그 경로의 이력을 읽지 못했습니다.'});
    return log.stdout.toString().split('\n').filter(Boolean);
  };
  const tasks = {};
  for (const task of open) {
    const paths = [...new Set([...(scopes[task.id]?.write ?? []), ...(task.expandedScope ? [task.expandedScope.path] : [])])];
    const settled = paths.filter(path => reached.every(mark => changed(mark, [path])));
    if (!settled.length) return false;
    tasks[task.id] = settled.map(path => ({ path, commits: commitsSince(path) }));
  }
  return { tip, since: opened, tasks };
}

// The stops whose ledger is replaced with what it spent and banned carried over (decisions 66 and 79).
export const resumingKinds = ['waiting', 'provider-refusal', 'timeout-refusal', 'settings-changed'];
const restLabels = {waiting:'제공자 응답 대기', 'provider-refusal':'제공자 거부(로그인·명령)', 'timeout-refusal':'시간 초과 거부(설정을 올려야 함)',
  'settings-changed':'설정 변경 멈춤', 'unrun-legacy':'0.14.7 이하가 발령해 워커가 아직 돌지 않은 원장', damaged:'손상', 'below-floor':'하한보다 오래된 원장', quarantined:'격리'};
// The ways that work out of the refusal to replace a ledger without changing the section of a task that it quarantined (decisions 82 and 84),
// told by what the other tasks of the ledger are in. The quarantined section is changed and approved anew in every one of them.
function stuckWays(previous, rest, begunAgain) {
  const branch = String(previous.ref ?? '').replace(/^refs\/heads\//u, '');
  const fix = '그 과업의 지시 구간을 고치고 새 계획 승인을 받은 뒤 ';
  const reissue = '통합 브랜치의 끝에서 새 브랜치를 만들어 begin하고 execute로 다시 발령하세요(지워진 브랜치가 아니라 새 브랜치에서 하며, 다른 과업의 구간은 그대로 두거나 줄만 더합니다)';
  const others = (rest.open ?? []).some(task => task.state !== 'QUARANTINED');
  if (rest.kind === 'timeout-refusal') {
    return fix + '통합 브랜치의 lubyanka.json에서 거부가 말한 설정(model_timeout 또는 audit_timeout)을 올린 뒤 ' + reissue + '. 이 브랜치(' + branch + ')의 execute와 replace는 봉인한 한도를 다시 써서 같은 거부로 돌아옵니다';
  }
  // A waiting or refused ledger whose integration settings also changed has the same way out as a stop on the setting (as holdingBack reads it).
  if (rest.kind === 'settings-changed' || rest.settingsChanged?.length) {
    // The settings that changed are sealed again by the new branch: reverting them is no step of the way (F-4). A cause on the provider's
    // side is named first; it need not be fixed to reach the end, because the ledger issued again says it once more.
    const lead = rest.kind === 'settings-changed' ? '' : '제공자 쪽 원인(응답 대기·로그인·명령)이 남아 있으면 먼저 고치고(고치지 않아도 막히지는 않으며 다시 발령한 원장이 그 원인을 또 알립니다) ';
    const sealed = rest.kind === 'settings-changed' ? '' : '. 바뀐 설정(' + rest.settingsChanged.join(', ') + ')은 새 브랜치가 봉인하므로 되돌리지 않아도 됩니다';
    return lead + fix + reissue + sealed + (others ? '. 이 브랜치(' + branch + ')의 execute와 replace는 봉인한 설정을 다시 써서 같은 거부로 돌아옵니다' : '. 남은 과업이 모두 격리되어 있어 격리된 구간의 끝에 줄을 더한 지시만 받습니다(다시 쓴 지시는 다른 지시로 봅니다)');
  }
  if (begunAgain) {
    return fix + '그 브랜치(' + branch + ')에서 gosplan replace <지시 폴더>로 대신하세요(이 브랜치에서 같은 지시를 다시 begin했으므로 execute는 현재 과업이 달라 쓸 수 없습니다)';
  }
  // The way (1) holds only in the work copy that begun the branch and has begun nothing else since (F-1): where one copy did both, it is shut.
  return '(1) 멈춘 과업은 원인을 고친 뒤, 그 브랜치(' + branch + ')를 begin한 작업 사본이 그 뒤 다른 begin을 하지 않았다면 그 작업 사본에서 execute로 이어 가거나(작업 사본이 하나이고 이 새 브랜치로 begin했다면 이 길은 같은 거부로 돌아오니 (2)를 쓰세요), (2) ' + fix + '그 브랜치에서 gosplan replace <지시 폴더>로 대신하세요';
}

// What the refusal to open a new order says about the ledger that holds it back: which one, in what state, why it stands, and the
// commands that are open in that state (decision 59). The head of the refusal does not change. Returns {cause, next}.
// `again`: this branch is the ledger's branch and the order was begun again on it, so the current task is no longer the ledger's (F-3).
function holdingBack(previous, rest, again = false) {
  const branch = String(previous.ref ?? '').replace(/^refs\/heads\//u, '');
  const where = '원장 ' + previous.campaign.slice(0, 12) + '(브랜치 ' + branch + ', ' + previous.tasks.filter(task => task.state !== 'DONE').map(task => task.id + ' ' + task.state).join(', ') + ')';
  if (!rest) return {cause: where + '는 실행할 수 있는 과업이 남아 있어 끝나지 않았습니다.', next: '(1) 그 브랜치(' + branch + ')에서 execute로 이어 가세요; (2) 그 브랜치에서 같은 지시를 다시 begin했다면 gosplan replace <지시 폴더>로 이 원장을 대신하세요. 이 상태의 원장은 미룰 수 없습니다.'};
  // Where the same order was begun again on the ledger's branch, `execute` there runs the new task and meets this refusal again: the ways
  // that continue the stopped task by execute are left out and the text says why (F-3).
  const executeWays = ['waiting', 'provider-refusal', 'unrun-legacy'];
  const begunNote = kind => again && executeWays.includes(kind) ? ' 이 브랜치에서 지시를 다시 begin해 현재 과업이 이 원장의 과업과 달라서 execute는 같은 거부로 돌아옵니다.' : '';
  const withoutExecute = (kind, list) => again && executeWays.includes(kind) ? list.slice(1) : list;
  const ways = {
    waiting: ['원인을 고친 뒤, 그 브랜치에서 다른 지시를 begin하지 않았다면 그 브랜치에서 execute로 이어 가기(다른 지시를 begin한 뒤에는 이 길이 같은 거부로 돌아오니 (2)를 쓰세요)', '그 브랜치에서 gosplan replace <지시 폴더>로 같은 지시(또는 원문에 줄을 더한 지시)로 대신하기', '통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin한 뒤 execute로 다시 발령하기'],
    'settings-changed': ['통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin한 뒤 execute로 다시 발령하기(이 브랜치에서는 대신할 수 없습니다)'],
    quarantined: ['지시를 바꾸고 새 계획 승인을 받은 뒤 그 브랜치에서 gosplan replace <지시 폴더>로 대신하기', '그 브랜치를 병합하고 지운 뒤 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin해 다시 발령하기'],
  };
  ways['provider-refusal'] = ways.waiting;
  // The same sealed limits are read again by the branch itself and by replace: only a raised setting and a new branch end the refusal.
  ways['timeout-refusal'] = ['통합 브랜치의 lubyanka.json에서 거부가 말한 설정(model_timeout 또는 audit_timeout)을 올린 뒤, 그 끝에서 새 브랜치를 만들어 같은 지시로 begin하고 execute로 다시 발령하기(이 브랜치의 execute와 replace는 봉인한 한도를 다시 써서 같은 거부로 돌아옵니다)'];
  ways['unrun-legacy'] = ['그 브랜치가 병합 검사를 통과하면 그 브랜치에서 execute로 이어 가기', '통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin한 뒤 execute로 다시 발령하기'];
  // A task that is quarantined for exhausted retries keeps the same order from being issued again (decision 82): the ways that name the
  // same order lead back to that refusal, so a ledger that holds such a task names only the ones that work (decision 84).
  const stuckTasks = (rest.open ?? []).filter(task => task.state === 'QUARANTINED');
  // Where nothing but quarantined tasks is left only an order with lines appended to their sections is the same debt (decision 91).
  const onlyStuck = stuckTasks.length === (rest.open ?? []).length;
  const fix = '격리된 과업(' + stuckTasks.map(task => task.id).join(', ') + ')의 지시 구간' + (onlyStuck ? ' 끝에 줄을 더하고(남은 과업이 모두 격리되어 있어 줄을 더한 지시만 받으며 다시 쓴 지시는 다른 지시로 봅니다)' : '을 고치고(다른 과업의 구간은 그대로 두거나 줄만 더함)') + ' 새 계획 승인을 받은 뒤 ';
  if (resumingKinds.includes(rest.kind) && stuckTasks.length) {
    const kind = rest.settingsChanged?.length ? 'settings-changed' : rest.kind;
    const reissue = '통합 브랜치의 끝에서 새 브랜치를 만들어 그 지시로 begin하고 execute로 다시 발령하기';
    ways.waiting = ['원인을 고친 뒤, 그 브랜치를 begin한 작업 사본이 그 뒤 다른 지시를 begin하지 않았다면 그 작업 사본에서 execute로 이어 가기(다른 지시를 begin한 이 작업 사본에서는 같은 거부로 돌아오니 (2)를 쓰세요)', fix + '그 브랜치에서 gosplan replace <지시 폴더>로 대신하기(같은 지시는 격리 과업이 풀리므로 거부됩니다)', fix + reissue];
    ways['provider-refusal'] = ways.waiting;
    ways['timeout-refusal'] = [fix + '통합 브랜치의 lubyanka.json에서 거부가 말한 설정(model_timeout 또는 audit_timeout)을 올린 뒤 ' + reissue + '(이 브랜치의 execute와 replace는 봉인한 한도를 다시 써서 같은 거부로 돌아옵니다)'];
    ways['settings-changed'] = [fix + reissue + '(같은 지시는 격리 과업이 풀리므로 거부되고, 이 브랜치에서는 대신할 수 없습니다)'];
    return {cause: where + '가 멈춰 있습니다 · ' + (restLabels[rest.kind] ?? rest.kind) + ' · ' + rest.detail + '.' + begunNote(kind),
      next: withoutExecute(kind, ways[kind]).map((way, index) => '(' + (index + 1) + ') ' + way).join('; ') + '. 다른 지시를 먼저 열려면 지시 폴더에 defer.json으로 그 campaign과 이유를 적어 미루세요.'};
  }
  const open = ways[rest.settingsChanged?.length ? 'settings-changed' : rest.kind] ?? ['통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin한 뒤 execute로 다시 발령하기'];
  const openKind = rest.settingsChanged?.length ? 'settings-changed' : rest.kind;
  return {cause: where + '가 멈춰 있습니다 · ' + (restLabels[rest.kind] ?? rest.kind) + ' · ' + rest.detail + '.' + begunNote(openKind),
    next: withoutExecute(openKind, open).map((way, index) => '(' + (index + 1) + ') ' + way).join('; ') + '. 다른 지시를 먼저 열려면 지시 폴더에 defer.json으로 그 campaign과 이유를 적어 미루세요.'};
}

const heldCause = error => error.next ? (error.causeText === error.head ? error.head : error.head + ' · ' + error.causeText) : error.message;

export async function prepare(root, control, replace = false, warnings = []) {
  // What holds the order back, said as the cause; a refusal that already names its way keeps that way.
  const blockedBy = error => replace ? error : Object.assign(refusal('GOSPLAN-UNFINISHED-LEDGER', 'STATE', '미완료 원장이 있어 새 지시 묶음을 열 수 없습니다.', {
    cause: heldCause(error),
    next: error.next ?? 'gosplan status로 막고 있는 원장의 상태를 확인하고, 그 원장을 이어 가거나 지시 폴더에 defer.json으로 그 campaign과 이유를 적어 미루세요.',
  }), {cause: error});
  const readDefer = () => !replace && controlFile(control, 'defer.json').catch(error => {
    if (error.code !== 'ENOENT') return error;
  });
  const active = await latest(root,{onInvalidHalt:async (error, ledger) =>
    !replace && (ledger.owed || await readDefer()) ? blockedBy(error) : error});
  const owner=await loadState(stateDir(root));
  const files=await inputFiles(root,owner.head,control);
  if (!owner.intakeVersion && !replace && active && !active.intakeSeal &&
      active.plan?.task===owner.task && isDeepStrictEqual(active.digests,digestsFor(files))) return active;
  const intake = approvedIntake(owner);
  if (!isDeepStrictEqual(digestsFor(files),intake.record.inputs)) throw refusal('GOSPLAN-INTAKE-INPUTS', 'STATE', '지시 폴더와 승인된 예심 입력이 다릅니다.', {cause: '승인한 뒤 지시 폴더의 파일이 바뀌었습니다.', next: 'intake scan <지시 폴더>로 예심을 다시 열고 승인한 뒤 같은 명령을 다시 실행하세요.'});
  files['orders.md']=Buffer.from(intake.record.mapped.orders);
  files['original.txt']=Buffer.from(owner.instruction);
  const actions=clarifiedActions(intake.record,intake.actions);
  files['clarified_axioms.json']=Buffer.from(JSON.stringify({seal:intake.seal, axes:intake.record.draft.axes, decisions:intake.decisions,
    ...(actions?.length ? {actions} : {}),...(Array.isArray(intake.documentsOnly) && intake.documentsOnly.length ? {documentsOnly:intake.documentsOnly} : {}),...(intake.carried ? {carried:intake.carried} : {})}));
  const documents=intake.documents ?? intake.record.documents;
  const openings=intake.record.openings;
  const readOpenings=intake.record.readOpenings;
  const amendments=intake.record.amendments;
  if (!documents || intake.record.scopeValidation!==2) throw refusal('GOSPLAN-INTAKE-DOCUMENTS', 'STATE', '제품 문서가 포함된 새 예심과 계획이 필요합니다.', {cause: '승인된 예심 기록에 제품 문서나 범위 검증 판본(2)이 없습니다. 옛 예심입니다.', next: 'intake scan <지시 폴더>로 새 예심을 열고 승인한 뒤 plan을 다시 실행하세요.'});
  files['product-documents.json']=Buffer.from(JSON.stringify(documents));
  if (openings) files['openings.json']=Buffer.from(JSON.stringify(openings));
  if (readOpenings) files['read-openings.json']=Buffer.from(JSON.stringify(readOpenings));
  if (amendments) files['amendments.json']=Buffer.from(JSON.stringify(amendments));
  const orders = files['orders.md'];
  const tasks = splitOrders(orders);
  const policy = validateGost(json(files['gost.json'], 'gost.json'));
  const scopes = json(files['scope.json'], 'scope.json');
  const basis = json(files['basis.json'], 'basis.json');
  validateBasis(basis);
  if (!scopes || Array.isArray(scopes) || Object.keys(scopes).length !== tasks.length) throw refusal('GOSPLAN-SCOPE-COUNT', 'INPUT', '원문 항목과 작업 범위 수가 다릅니다.', {cause: 'scope.json의 과업 수가 orders.md의 번호 항목 수와 다릅니다.', next: '지시 폴더의 scope.json을 번호 항목마다 하나씩 되도록 고친 뒤 같은 명령을 다시 실행하세요.'});
  const digests = digestsFor(files);
  const campaign = hash(JSON.stringify(digests));
  const ref = gitText(root, ['symbolic-ref', 'HEAD']);
  const superseded=active?.plan?.task && active.plan.task!==owner.task && await cancelled(root,active.plan.task);
  if (!replace && !superseded && active?.ref === ref) {
    const {'defer.json': sealedDefer, ...activeInputs} = active.digests;
    const repeated = sealedDefer ? isDeepStrictEqual(activeInputs, digests) : active.campaign === campaign;
    if (repeated) {
      if (!active.plan || active.tasks.some(task=>!finishedTask(task))) return active;
      const state = await loadState(stateDir(root));
      if (state.task === active.plan.task) return active;
    }
  }
  const deferInput = active && await readDefer();
  const defer = Buffer.isBuffer(deferInput) ? deferInput : undefined;
  let owed = active?.owed;
  const activeHalted = Boolean(active?.plan?.task) && active.plan.task !== owner.task && !superseded &&
    (!replace || owed && active.ref !== ref) && await haltedWithProof(root, active);
  const owedReady = owed && (active.tasks.every(finishedTask) || superseded || activeHalted);
  const unfinishedCarrier = owed && !owedReady ?
    '미뤄 둔 지시를 진 원장이 끝나지 않았습니다 · ' + active.campaign.slice(0,12) : undefined;
  const previous = owedReady ? await owedOrder(root, owed, blockedBy) : active;
  const activeEnded = !owedReady && (superseded || activeHalted);
  const held = !activeEnded && previous?.tasks.find(t=>!finishedTask(t));
  const head = gitText(root, ['rev-parse', ref]);
  const originHead=owner.head;
  // A task the inventory lists (begun by 0.14.7 or earlier) continues: the ledger opened for it seals the integration
  // baseline's settings and says why (legacyGrace), and the output carries the warnings. Another task without its base is damaged.
  const grace = owner.baseline ? graceFor(root, owner) : undefined;
  if (owner.baseline) {
    const damaged = taskDamage(root, owner);
    if (damaged) throw new Error(damaged);
    if (grace) {
      const differing = unmergeablePaths(root, owner);
      if (differing.length) throw new Error(unmergeableRefusal(root, owner, differing));
      // The order this one replaces, or the same task prepared again, is no second claim; any other earlier order is.
      await refuseSecondClaim(root, grace, replace || active?.plan?.task === owner.task ? active : undefined);
    }
    const settingsText = settingsRefusal(root, owner.head, owner.baseline, undefined, grace !== undefined);
    if (grace) warnings.push(legacyWarning('gosplan prepare'));
    if (settingsText && grace === undefined) throw new Error(settingsText);
    if (settingsText) warnings.push(settingsText);
  }
  const approved = await approvedPlan(root,{head,originHead,ref,digests,tasks,intakeSeal:intake.seal});
  if (head!==originHead) throw refusal('GOSPLAN-INTAKE-BASE-MOVED', 'STATE', '예심 기준 커밋이 이동했습니다.', {cause: 'begin 뒤 이 브랜치의 끝이 예심이 읽은 기준 커밋에서 움직였습니다.', next: '예심이 읽은 기준 커밋으로 브랜치를 되돌리거나, 지금 브랜치 끝에서 같은 지시로 begin부터 다시 시작하세요.'});
  // A record of the earlier order that cannot be read is the reason given to an order that defers or carries a debt.
  const judged = async check => {
    try { return await check(); }
    catch (error) { throw owed || deferInput ? blockedBy(error) : error; }
  };
  // Whether the ledger that holds the order back rests, and why (decision 58).
  const rest = held ? await judged(() => restingLedger(root, previous, approved.integrationRef, text => warnings.push(text))) : null;
  if (replace) {
    if (!held || previous.ref !== ref || previous.head !== head ||
        (!previous.plan && !previous.tasks.some(t=>t.attempt > 0) && previous.campaign === campaign)) {
      throw refusal('GOSPLAN-REPLACE-SAME-BRANCH', 'STATE', '기존 작업과 같은 브랜치와 기준에서 재발령하세요.', {cause: `gosplan replace는 대신할 원장과 같은 브랜치·같은 기준 커밋에서만 받습니다.${unfinishedCarrier && owed.ref === ref ? ' ' + unfinishedCarrier : ''}`, next: '대신할 원장의 브랜치(gosplan status가 보여 줍니다)에서 그 원장의 기준 커밋 그대로 gosplan replace <지시 폴더>를 실행하세요.'});
    }
    // A run that is going on is not replaced under its own feet: its result would be thrown away (decision 65).
    if (previous.tasks.some(task => runningTask(task, text => warnings.push(text)))) {
      throw refusal('GOSPLAN-REPLACE-RUNNING', 'STATE', '실행 중인 원장은 대신할 수 없습니다', {cause: `과업 ${held.id}의 워커나 감찰이 지금 돌고 있습니다(원장 ${previous.campaign.slice(0, 12)}). 대신하면 그 결과가 버려집니다.`, next: '그 실행이 끝나기를 기다린 뒤 gosplan status로 상태를 확인하세요. 멈춘 것이면 execute를 다시 실행해 이어 가세요.'});
    }
    // Only the same order, or the order with lines added, replaces a ledger (decision 67): another order leaves the earlier one owed.
    // A quarantine is the one stop that asks for a changed order: the user takes the order over and rewrites it (the refusal of a replace that
    // changes nothing says so), so a quarantined ledger is replaced by a changed order as before.
    if (previous.intakeSeal && previous.digests['original.txt'] && rest?.kind !== 'quarantined' &&
        !(resumingKinds.includes(rest?.kind) ? await resumedSections(root, previous, owner, intake.record.mapped.parts) :
          await orderFollows(root, previous, owner) || await sectionsFollow(root, previous, intake.record.mapped.parts))) {
      throw refusal('GOSPLAN-REPLACE-OTHER-ORDER', 'STATE', 'gosplan replace는 같은 지시이거나 원문에 줄을 더한 지시에만 쓸 수 있습니다', {cause: `이 브랜치의 지시가 앞 지시(원장 ${previous.campaign.slice(0, 12)})와 다릅니다. 앞 지시는 끝나지 않아 빚으로 남아야 하는데 replace는 빚을 남기지 않습니다.`, next: `새 지시의 지시 폴더에 defer.json으로 앞 지시의 campaign(${previous.campaign})과 이유를 적고, 통합 브랜치의 끝에서 만든 새 브랜치에서 새 지시를 발령하세요(execute). 앞 지시를 이어 가려면 그 지시 그대로 replace하세요.`});
    }
    const {binding} = approved;
    const {'defer.json': priorDefer, ...priorDigests} = previous.digests;
    const unchanged = priorDefer ? isDeepStrictEqual(priorDigests, digests) : previous.campaign === campaign;
    // A ledger that waits or was refused is replaced by the same order or by it with lines added; it is no quarantine that needs
    // a changed order (decision 58). One whose settings changed since it was sealed would stop at the same place again.
    if (rest?.settingsChanged?.length) {
      throw refusal('GOSPLAN-REPLACE-SETTINGS', 'STATE', '통합 브랜치의 설정이 이 지시를 발령한 뒤 바뀌어 같은 브랜치에서 대신할 수 없습니다', {cause: `통합 브랜치의 설정이 발령한 뒤 바뀌었습니다 · ${rest.settingsChanged.join(', ')}. 대신하는 원장도 이 브랜치를 시작할 때 봉인한 설정을 이어 받아 같은 곳에서 다시 멈춥니다.`, next: '통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 시작하세요. 그 브랜치의 execute가 이 원장을 대신합니다.'});
    }
    const replaceable = ['waiting', 'provider-refusal', 'timeout-refusal'].includes(rest?.kind);
    if (binding.task === previous.plan?.task && !replaceable && (held.state !== 'QUARANTINED' || unchanged)) {
      throw refusal('GOSPLAN-REPLACE-QUARANTINE-UNCHANGED', 'STATE', '격리 작업에는 변경한 지시와 새 계획 승인이 필요합니다.', {cause: '이 원장의 과업은 격리되어 있고, 지시 구간이 바뀌지 않은 지시로 대신하면 같은 격리로 돌아갑니다.', next: '격리된 과업의 지시 구간을 고친 지시 파일로 begin하고 새 계획 승인(예심 승인과 plan)을 받은 뒤 같은 브랜치에서 gosplan replace <지시 폴더>를 다시 실행하세요.'});
    }
    if (await hasWorktreeChanges(root)) throw refusal('GOSPLAN-REPLACE-DIRTY', 'STATE', '기존 변경을 보존하고 깨끗한 작업 트리에서 재발령하세요.', {cause: 'replace는 작업 트리에 커밋하지 않은 변경이 있으면 받지 않습니다.', next: 'git status로 변경을 확인해 커밋하거나 보존한 뒤 깨끗한 작업 트리에서 gosplan replace <지시 폴더>를 다시 실행하세요.'});
  }
  const amended = !replace && held && await judged(() => followsQuarantinedOrder(root,previous,owner,ref,approved.integrationRef,scopes));
  // The integration tip is read once: the settlement is judged against it and the ledger records it.
  const integrationHead = branchHead(root, approved.integrationRef);
  const settled = !replace && held && !amended && await judged(() => settledElsewhere(root,previous,owner,integrationHead,rest));
  // An order issued again may also find its targets changed since: the ledger then records both.
  const reissued = !replace && held && !amended && await judged(() => reissuedAfterLoss(root,previous,owner,ref,approved.integrationRef,integrationHead,rest,intake.record.mapped.parts));
  const blocked = !replace && held && !amended && !settled && !reissued;
  let deferTasks;
  if (owedReady && (replace || amended || settled || reissued)) {
    owed = undefined;
  } else if (!owedReady && blocked) {
    if (!deferInput) {
      if (unfinishedCarrier) throw blockedBy(refusal('GOSPLAN-CARRIER-UNFINISHED', 'STATE', `미뤄 둔 지시를 진 원장이 끝나지 않았습니다 · ${active.campaign.slice(0,12)}`, {
        cause: '미뤄 둔 지시를 진 원장의 과업이 아직 끝나지 않았습니다.',
        next: 'gosplan status로 그 원장의 상태를 확인하고, 그 브랜치에서 execute로 이어 가 끝낸 뒤 다시 하세요.',
      }));
      const why = holdingBack(previous, rest, previous.ref === ref && owner.task !== previous.plan?.task);
      throw refusal('GOSPLAN-UNFINISHED-LEDGER', 'STATE', '미완료 원장이 있어 새 지시 묶음을 열 수 없습니다.', {cause: why.cause, next: why.next});
    }
    if (owed) throw refusal('GOSPLAN-UNFINISHED-DEFERRED', 'STATE', `미완료 원장이 있어 새 지시 묶음을 열 수 없습니다. 이미 미뤄 둔 지시가 있습니다 · ${owed.campaign.slice(0,12)}`, {cause: '이 원장은 이미 앞 지시를 미뤄 둔 채 있습니다. 미룬 지시를 또 미룰 수 없습니다.', next: 'gosplan status로 미뤄 둔 지시의 원장을 확인하고, 그 지시를 이어 가거나 끝낸 뒤 다시 하세요.'});
    if (await haltedWithProof(root, previous)) throw blockedBy(refusal('GOSPLAN-DEFER-ABORTED', 'STATE', '실행 불가 판정으로 끝난 원장은 미룰 수 없습니다.', {cause: '실행 불가 판정으로 끝난 원장은 이어 갈 곳이 없어 빚으로 남길 수 없습니다.', next: '지시 폴더의 defer.json을 빼고 통합 브랜치의 끝에서 새 브랜치를 만들어 새 지시를 발령하세요.'}));
    // The integration and release branches move on under such an order, and no place is left to continue it.
    if ([approved.integrationRef, approved.releaseRef].includes(previous.ref)) {
      throw blockedBy(refusal('GOSPLAN-DEFER-INTEGRATION', 'STATE', '통합 브랜치나 배포 브랜치에서 발령한 원장은 미룰 수 없습니다.', {cause: '통합·배포 브랜치는 그 지시 밑에서 움직여 이어 갈 자리가 남지 않습니다.', next: '지시 폴더의 defer.json을 빼고, 그 원장은 그 브랜치에서 끝낸 뒤 새 지시를 발령하세요.'}));
    }
    if (!previous.intakeSeal) throw blockedBy(refusal('GOSPLAN-DEFER-NO-INTAKE', 'STATE', '예심 없이 발령한 원장은 미룰 수 없습니다.', {cause: '예심 없이 발령한 원장은 미뤄 둘 과업 구간 기록이 없습니다.', next: '지시 폴더의 defer.json을 빼고, 그 원장을 이어 가거나 끝낸 뒤 새 지시를 발령하세요.'}));
    deferTasks = rest?.open;
    if (!deferTasks) throw blockedBy(refusal('GOSPLAN-DEFER-RUNNABLE', 'STATE', '실행할 수 있는 과업이 남은 원장은 미룰 수 없습니다', {cause: `원장 ${previous.campaign.slice(0, 12)}의 워커나 감찰이 돌고 있거나 이어 갈 수 있는 상태입니다.`, next: '그 브랜치에서 execute로 이어 가거나 실행이 끝나기를 기다린 뒤 다시 하세요.'}));
    try { await validateHalts(root, previous); }
    catch (error) { throw blockedBy(error); }
  }
  const deferring = deferTasks || owed && !replace && !amended && !reissued;
  if (deferring) {
    if (!deferInput) throw blockedBy(refusal('GOSPLAN-OWED-PRESENT', 'STATE', `빚진 지시가 있습니다 · ${owed.campaign.slice(0,12)}`, {cause: '앞 지시를 미뤄 둔 원장이 있고 이 지시 폴더에는 defer.json이 없습니다.', next: `그 지시를 이어 가려면 그 지시의 브랜치(${String(owed.ref ?? '').replace(/^refs\/heads\//u, '')})에서 gosplan replace <지시 폴더>를 실행하고, 미루려면 지시 폴더에 defer.json 으로 그 campaign 과 이유를 적으세요.`}));
    const debt = owed ?? previous;
    try {
      if (!defer) throw deferInput;
      const reason = validateDefer(json(defer, 'defer.json'), debt.campaign);
      // Keep the original reason when a later deferral seals its own reason.
      owed ??= await owedRecord(root, previous, deferTasks, reason);
    } catch (error) {
      throw blockedBy(error);
    }
    files['defer.json'] = defer;
    digests['defer.json'] = hash(defer);
  }
  const taskChecks=files['checks.json'] ? json(files['checks.json'],'checks.json') : {};
  let rawOffset=0;
  for (const [index,task] of tasks.entries()) {
    const bytes=Buffer.from(intake.record.mapped.parts[index]);
    task.rawStart=rawOffset;
    rawOffset+=bytes.length;
    task.rawEnd=rawOffset;
    const raw = bytes;
    const isAmendment=path=>amendments?.[task.id]?.some(row=>row.path===path);
    const scope = validateScope(scopes[task.id], policy, raw.toString('utf8'), isAmendment);
    if (basis.contract && scope.write.some(path=>pathsOverlap(path,basis.contract) && !(path===basis.contract && isAmendment(path))))
      throw refusal('GOSPLAN-SCOPE-CONTRACT', 'INPUT', '태스크가 기준 정본을 변경할 수 없습니다.', {cause: 'scope.json의 쓰기 범위가 기준 정본(contract) 경로를 포함합니다.', next: '지시 폴더의 scope.json 쓰기 범위에서 기준 정본 경로를 뺀 뒤 같은 명령을 다시 실행하세요.'});
    if (taskChecks[task.id]?.visual && policy.verify_commands?.some(rule=>rule.goal?.capture))
      throw refusal('GOSPLAN-VISUAL-SOURCES', 'INPUT', '기준 화면의 출처가 두 곳입니다.', {cause: '기준 화면을 basis.json과 시각 기준 설정 두 곳에서 정했습니다.', next: '기준 화면의 출처를 한 곳으로 줄인 뒤 같은 명령을 다시 실행하세요.'});
    task.requiresApproval=requiresApproval(taskChecks[task.id],policy,scope);
    Object.assign(task, { state: 'PENDING', attempt: 0, rawHash: hash(raw) });
  }
  if (owed) {
    if (owed.ref === ref) throw blockedBy(refusal('GOSPLAN-DEFER-BRANCH', 'STATE', '미루는 지시의 브랜치에서는 다른 지시를 열 수 없습니다.', {cause: '이 브랜치는 미뤄 둔 지시가 이어 갈 자리입니다.', next: '통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 시작하세요.'}));
    if (approved.releaseRef === ref) throw blockedBy(refusal('GOSPLAN-OPEN-RELEASE-BRANCH', 'STATE', '배포 브랜치에서는 열 수 없습니다.', {cause: '배포 브랜치는 새 지시 묶음을 여는 자리가 아닙니다.', next: '통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 시작하세요.'}));
    if (deferring && !await cleanIntegrationBase(root, owner, ref, approved.integrationRef, integrationHead)) {
      throw refusal('GOSPLAN-UNFINISHED-BRANCH', 'STATE', '미완료 원장이 있어 새 지시 묶음을 열 수 없습니다. 통합 브랜치의 끝에서 만든 깨끗한 브랜치에서 여세요.', {cause: '미뤄 둔 지시를 가진 채 여는 지시는 통합 브랜치 끝에서 만든 브랜치에서만 받습니다.', next: '통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 시작하세요.'});
    }
    const conflict = overlappingOwedPath(owed, orderPaths(scopes, documents, amendments));
    if (conflict) throw blockedBy(refusal('GOSPLAN-OWED-OVERLAP', 'INPUT', `빚진 과업의 쓰기 경로와 겹칩니다 · ${conflict}`, {cause: '이 지시의 쓰기 경로가 미뤄 둔 과업의 쓰기 경로와 겹칩니다.', next: '지시 폴더의 scope.json에서 겹치는 경로를 빼거나, 미뤄 둔 지시를 먼저 끝낸 뒤 다시 하세요.'}));
  }
  const dependencies=dependencyGraph(root,head,originHead,tasks,scopes,intake.record.mapped.parts,documents,amendments,basis.contract);
  let carry;
  if (replace) {
    if (tasks.length !== previous.tasks.length) throw refusal('GOSPLAN-REPLACE-TASK-COUNT', 'INPUT', '격리 작업 재발령의 전체 태스크 수를 확인하세요.', {cause: '새 지시의 과업 수가 대신할 원장의 과업 수와 다릅니다.', next: 'orders.md의 번호 항목 수를 대신할 원장과 같게 맞춘 뒤 gosplan replace를 다시 실행하세요.'});
    const changed=new Set();
    const priorInput=recordDir(root,previous.inputRevision);
    const oldScopes=json(await controlFile(priorInput,'scope.json'),'이전 범위');
    const oldOpeningDigest=previous.digests['openings.json'];
    const oldOpeningBytes=oldOpeningDigest && await controlFile(priorInput,'openings.json');
    if (oldOpeningBytes && hash(oldOpeningBytes)!==oldOpeningDigest) throw refusal('GOSPLAN-SEALED-OPENINGS', 'INTEGRITY', '봉인한 입력이 변경되었습니다 · openings.json', {cause: '발령 때 봉인한 입력이 지금 저장된 것과 다릅니다.'});
    const oldOpenings=oldOpeningBytes ? json(oldOpeningBytes,'이전 열린 경로') : {};
    const oldReadDigest=previous.digests['read-openings.json'];
    const oldReadBytes=oldReadDigest && await controlFile(priorInput,'read-openings.json');
    if (oldReadBytes && hash(oldReadBytes)!==oldReadDigest) throw refusal('GOSPLAN-SEALED-READ-OPENINGS', 'INTEGRITY', '봉인한 입력이 변경되었습니다 · read-openings.json', {cause: '발령 때 봉인한 입력이 지금 저장된 것과 다릅니다.'});
    const oldReadOpenings=oldReadBytes ? json(oldReadBytes,'이전 읽기 열림 경로') : {};
    const oldAmendmentDigest=previous.digests['amendments.json'];
    const oldAmendmentBytes=oldAmendmentDigest && await controlFile(priorInput,'amendments.json');
    if (oldAmendmentBytes && hash(oldAmendmentBytes)!==oldAmendmentDigest) throw refusal('GOSPLAN-SEALED-AMENDMENTS', 'INTEGRITY', '봉인한 입력이 변경되었습니다 · amendments.json', {cause: '발령 때 봉인한 입력이 지금 저장된 것과 다릅니다.'});
    const oldAmendments=oldAmendmentBytes ? json(oldAmendmentBytes,'이전 지침·계약 변경') : {};
    const amendmentIntent=rows=>rows?.map(({path,sha256})=>({path,sha256}))
      .sort((a,b)=>a.path<b.path ? -1 : Number(a.path>b.path));
    const oldDocs=previous.digests['product-documents.json'] ? json(await controlFile(priorInput,'product-documents.json'),'이전 제품 문서') : {};
    const newDocs=files['product-documents.json'] ? json(files['product-documents.json'],'제품 문서') : {};
    const oldChecks=previous.digests['checks.json'] ? json(await controlFile(priorInput,'checks.json'),'이전 검사') : {};
    const checks=files['checks.json'] ? json(files['checks.json'],'검사') : {};
    const docIntent=(edits,tree)=>edits?.map(edit=>({
      path:edit.path,governs:edit.governs,text:applyDocumentEdit(readProductDocument(root,tree,edit.path),edit)
    }));
    const semantics=(record,task,raw)=>{
      const {seal,...meaning}=taskAxioms(record,task,raw);
      return meaning;
    };
    const oldAxioms=previous.intakeSeal && json(await controlFile(priorInput,'clarified_axioms.json'),'이전 공리');
    const oldRaw=previous.intakeSeal && await controlFile(priorInput,'original.txt');
    const newAxioms=json(files['clarified_axioms.json'],'확정 공리');
    for (const [i,task] of tasks.entries()) {
      const prior=previous.tasks[i];
      if (prior.id!==task.id) throw refusal('GOSPLAN-REPLACE-TASK-ID', 'INPUT', '재발령 원장 ID가 다릅니다.', {cause: '새 지시의 과업 번호가 대신할 원장의 과업 번호와 맞지 않습니다.', next: 'orders.md의 번호를 대신할 원장의 과업 순서와 같게 맞춘 뒤 gosplan replace를 다시 실행하세요.'});
      if (prior.rawHash!==task.rawHash && prior.state!=='QUARANTINED' && prior.id!==held.id) throw refusal('GOSPLAN-REPLACE-OUTSIDE-SECTION', 'STATE', '재발령 대상 밖 원문이 변경되었습니다.', {cause: `과업 ${prior.id}의 원문 구간이 앞 원장의 것과 다릅니다. 같은 브랜치의 replace는 격리된 과업과 지금 멈춘 과업(${held.id})의 구간만 바꿀 수 있고, 다른 과업의 구간은 앞 지시 그대로여야 합니다.`, next: `과업 ${prior.id}의 구간을 앞 지시의 원문으로 되돌린 지시 파일로 begin하고 새 계획 승인(예심 승인과 plan)을 받은 뒤 gosplan replace <지시 폴더>를 다시 실행하세요. 그 구간까지 바꾸려면 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin하고 execute로 다시 발령하세요(쉬는 원장만 이 길로 받습니다).`});
      if (prior.state!=='DONE' || !oldAxioms ||
          !isDeepStrictEqual(semantics(oldAxioms,prior,oldRaw),semantics(newAxioms,task,files['original.txt'])) ||
          !isDeepStrictEqual(oldScopes[task.id],scopes[task.id]) ||
          !isDeepStrictEqual(oldOpenings[task.id],openings?.[task.id]) ||
          !isDeepStrictEqual(oldReadOpenings[task.id],readOpenings?.[task.id]) ||
          !isDeepStrictEqual(amendmentIntent(oldAmendments[task.id]),amendmentIntent(amendments?.[task.id])) ||
          !isDeepStrictEqual(oldChecks[task.id],checks[task.id]) ||
          !isDeepStrictEqual(docIntent(oldDocs[task.id],previous.originHead),docIntent(newDocs[task.id],originHead)) ||
          ['basis.json','gost.json'].some(k=>previous.digests[k]!==digests[k])) changed.add(task.id);
    }
    // A changed prerequisite invalidates its downstream acceptance, even if it was previously signed.
    for (let size=-1; size!==changed.size;) {
      size=changed.size;
      for (const task of tasks) if (dependencies[task.id].some(id=>changed.has(id))) changed.add(task.id);
    }
    const ids=tasks.filter(t=>!changed.has(t.id)).map(t=>t.id);
    if (ids.length) {
      const {verifySettlements}=await import('../control/fallback.mjs');
      await verifySettlements(root,previous,approved.integrationRef,previous.originHead ?? previous.plan.head);
      const bytes=await controlFile(recordDir(root,previous.revision),'ledger.json');
      carry={revision:previous.revision,digest:hash(bytes),ids};
      for (const [i,task] of tasks.entries()) if (ids.includes(task.id)) {
        tasks[i]={...previous.tasks[i],start:task.start,end:task.end,rawStart:task.rawStart,rawEnd:task.rawEnd};
      }
    }
  }
  // A ledger that waited or was refused is replaced by the same order without the attempts it spent and the bans its rejections left
  // being cleared (decision 66): a task whose order is unchanged keeps its attempts, one whose order gained lines keeps its bans.
  // A ledger that stopped on a changed setting is replaced the same way (decision 79).
  if ((replace || reissued) && resumingKinds.includes(rest?.kind) && previous.intakeSeal) {
    // A task that is quarantined for exhausted retries carries nothing (decision 78): with its order section changed it is issued with
    // a fresh count (decision 70). With the section unchanged it stays quarantined, and the new ledger cannot hold the quarantine
    // (its halt proof is bound to the ledger that made it), so the replacement is refused and the quarantine stays where it is.
    const stuck = tasks.filter(task => previous.tasks.some(row => row.id === task.id && row.state === 'QUARANTINED' && row.rawHash === task.rawHash));
    if (stuck.length) {
      const ids = stuck.map(task => task.id).join(', ');
      throw refusal('GOSPLAN-REPLACE-QUARANTINE-KEPT', 'STATE', '격리된 과업을 그대로 두고는 대신할 수 없습니다', {cause: `과업 ${ids}은 재시도 소진으로 격리되었고 이 지시에서 그 구간이 바뀌지 않았습니다. 대신하면 격리가 풀려 같은 지시로 시도 횟수를 새로 받습니다(원장 ${previous.campaign.slice(0, 12)}).`, next: `${stuckWays(previous, rest, replace && owner.task !== previous.plan?.task)}.`});
    }
    for (const task of tasks) {
      const prior = previous.tasks.find(row => row.id === task.id);
      if (!prior || prior.state === 'DONE' || prior.state === 'QUARANTINED' || task.state !== 'PENDING') continue;
      if (prior.priorRecord) {
        const bytes = await controlFile(recordDir(root, prior.priorRecord.revision), 'anti_priors.json');
        if (hash(bytes) !== prior.priorRecord.digest) throw refusal('GOSPLAN-ANTI-PRIORS-DIGEST', 'INTEGRITY', '재시도 금지 조건 지문이 다릅니다.', {cause: '앞 원장이 남긴 재시도 금지 조건 파일의 지문이 기록과 다릅니다.'});
        task.priorRecord = prior.priorRecord;
        // The rejections of the ledger that is replaced stay counted: the halt proof of an exhaustion adds them to the ones made here.
        task.carriedPurges = json(bytes, '재시도 금지 조건').length;
      }
      if (prior.preferred) task.preferred = prior.preferred;
      // A run that was dispatched and has not ended spent no attempt yet.
      if (prior.rawHash === task.rawHash) task.attempt = ['PENDING', 'PURGED', 'PURGING', 'QUARANTINED'].includes(prior.state) ? prior.attempt : Math.max(0, prior.attempt - 1);
    }
  }
  const revision = active?.revision ?? 0;
  return publish(root, { version: 1, portProtocol, retryVersion:replace ? retryBudget(previous.retryVersion).version : limits.version, revision, inputRevision: revision + 1,
    campaign:files['defer.json'] ? hash(JSON.stringify(digests)) : campaign, ref, head, originHead, integrationHead, ...(owner.baseline ? {settings:sealSettings(root,owner.baseline)} : {}),...(grace ? {legacyGrace:grace} : {}), dependencies,settlements:[],carry,plan:approved.binding, intakeSeal:intake.seal, digests, tasks,
    invariants:active?.invariants ?? [], supersedes:replace || amended || settled || reissued ? previous.campaign : activeHalted ? active.campaign : undefined,
    ...((replace || amended || settled || reissued) && rest ? {supersededStop:{kind:rest.kind, reason:rest.detail}} : {}),
    settledElsewhere:settled || undefined, reissued:reissued || undefined, ...(owed ? {owed} : {}) }, files);
}

// The limits are the ones the task was issued with. The tree being observed may be a candidate, and a
// candidate does not set its own.
export function observe(root, head, basis, scope, limits = {}) {
  if (basis.contract) {
    const bytes = baseFile(root, head, basis.contract);
    if (!bytes.toString('utf8').trim()) throw refusal('GOSPLAN-BASIS-EMPTY', 'INPUT', '기준 정본이 비었습니다.', {cause: 'basis.json이 가리킨 기준 정본이 비어 있습니다.', next: 'basis.json이 가리키는 기준 정본 파일에 내용을 채운 뒤 같은 명령을 다시 실행하세요.'});
    return { contract: basis.contract, sha256: hash(bytes) };
  }
  const result = runLab(root, head, imageId(root, basis.image), basis.command, undefined,
    { reportInput: { head, scope }, ...limits });
  if (result.exitCode !== 0) throw refusal('GOSPLAN-BASIS-OBSERVER', 'ENVIRONMENT', '특성화 관측기가 기준 커밋에서 실패했습니다.', {cause: '기준 커밋에서 basis.json의 관측 명령이 실패했습니다.', next: 'basis.json의 image와 command를 확인해 기준 커밋에서 통과하게 고친 뒤 같은 명령을 다시 실행하세요.'});
  const snapshot = json(result.stdout, '특성화 관측');
  if (!Array.isArray(snapshot?.cases) || !snapshot.cases.length ||
      !snapshot.cases.every(c => c && Object.hasOwn(c, 'input') && Object.hasOwn(c, 'output')) ||
      !Array.isArray(snapshot.signatures) || !snapshot.signatures.every(hasText)) {
    throw refusal('GOSPLAN-BASIS-CASES', 'INPUT', '특성화 관측에 실제 입출력 사례와 공개 시그니처 목록이 필요합니다.', {cause: '특성화 관측의 출력에 입출력 사례(cases)나 공개 시그니처 목록이 없습니다.', next: 'basis.json의 관측기가 cases와 공개 시그니처 목록을 내도록 고친 뒤 같은 명령을 다시 실행하세요.'});
  }
  return snapshot;
}

// The descriptor measurement channel has been run on the macOS runner only. Anywhere else a newly dispatched task keeps
// the file channel, whose measurement a candidate can forge, and says so, until the host opts in with
// "measurementChannel": "descriptor" in the configuration of the integration branch.
export const descriptorPlatform = 'darwin';
export function measurementChannelFor(config, platform = process.platform) {
  const setting = config?.measurementChannel;
  if (setting !== undefined && setting !== 'descriptor')
    throw refusal('GOSPLAN-MEASUREMENT-CHANNEL', 'POLICY', 'measurementChannel 설정 오류', {cause: `값 ${JSON.stringify(setting)}은 지원하지 않습니다. "descriptor"만 지정할 수 있습니다`, next: `통합 브랜치의 ${configName}에서 측정 통로 설정을 지우거나 "descriptor"로 고치세요.`});
  if (platform === descriptorPlatform || setting === 'descriptor') return { channel: 'descriptor' };
  return { channel: 'file', warning: '이 과업의 측정은 파일 통로로 봉인됩니다. 후보가 측정값을 위조할 수 있어 관측 기록에 forgeable 표시가 붙습니다 · 원인: 서술자 통로는 ' + descriptorPlatform + '에서만 시험했고 이 플랫폼은 ' + platform + '입니다 · 다음: 이 플랫폼에서 서술자 통로를 확인했다면 통합 브랜치의 ' + configName + '에 "measurementChannel": "descriptor"를 적어 켜세요.' };
}

// What to do when a record of an unfinished ledger is not what was issued. Both ways were run for each refusal that says this.
export const damagedRecordNext = campaign => `백업이 있으면 되돌리세요. 없고 이 원장이 끝나지 않았으면 둘 가운데 하나를 하세요. (1) 이 원장의 브랜치에서 같은 지시로 begin부터 verify plan까지 다시 한 뒤 gosplan replace <지시 폴더>를 실행하기; (2) lubyanka ledger <Git 루트> close --campaign ${campaign} --reason "<사유>"로 이 원장을 닫고, 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 발령하기.`;

export async function dispatch(root) {
  const ledger = await latest(root);
  if (!ledger) throw refusal('GOSPLAN-LEDGER-MISSING-PREPARE', 'STATE', '먼저 고스플란 원장을 준비하세요.', {cause: '아직 이 저장소에 고스플란 원장이 없습니다.', next: 'gosplan prepare <지시 폴더>로 원장을 준비한 뒤 dispatch를 다시 실행하세요.'});
  const task = selectTask(ledger);
  if (!task || !['PENDING','PURGED'].includes(task.state)) throw refusal('GOSPLAN-DISPATCH-NO-LEAD', 'STATE', '새 배차를 허용할 선두 태스크가 없습니다.', {cause: '원장에 새로 배차할 수 있는 선두 과업(대기 또는 폐기된 과업)이 없습니다.', next: 'gosplan status로 과업 상태를 확인하세요. 진행 중인 과업은 execute로 이어 가세요.'});
  if (gitText(root, ['rev-parse', ledger.ref]) !== ledger.head) throw refusal('GOSPLAN-DISPATCH-BASE-MOVED', 'STATE', '승인한 기준 커밋이 이동했습니다.', {cause: '승인한 뒤 이 브랜치의 끝이 승인한 기준 커밋에서 움직였습니다.', next: '승인한 기준 커밋으로 브랜치를 되돌리거나, 지금 브랜치 끝에서 같은 지시로 begin부터 다시 시작하세요.'});
  if (gitText(root,['symbolic-ref','HEAD']) !== ledger.ref) throw refusal('GOSPLAN-DISPATCH-BRANCH', 'STATE', '배차할 작업 브랜치가 다릅니다.', {cause: '현재 브랜치가 원장이 발령된 브랜치와 다릅니다.', next: '원장의 브랜치(gosplan status가 보여 줍니다)로 돌아가 dispatch를 다시 실행하세요.'});
  const approved = await approvedPlan(root, ledger);
  if (ledger.ref === approved.releaseRef) throw refusal('GOSPLAN-DISPATCH-RELEASE-BRANCH', 'STATE', '배포 브랜치에서는 생산을 배차할 수 없습니다. 기능 브랜치에서 시작하세요.', {cause: SAME, next: '배포 브랜치가 아닌 기능 브랜치에서 begin부터 다시 시작하세요.'});
  const guard = await settingsGuard(root, ledger, approved.integrationRef);
  if (guard.refuse || guard.stop) throw new Error(guard.refuse ?? guard.stop);
  const settingsAt = settingsCommit(root, ledger);
  if (ledger.dependencies) ledger.active=task.id;
  ledger.plan = approved.binding;
  const source = recordDir(root, ledger.inputRevision);
  const inputs = {};
  for (const [name, digest] of Object.entries(ledger.digests)) {
    inputs[name] = await controlFile(source, name);
    if (hash(inputs[name]) !== digest) throw refusal('GOSPLAN-SEALED-INPUT', 'INTEGRITY', `봉인한 입력이 변경되었습니다 · ${name}`, {cause: '발령 때 봉인한 입력이 지금 저장된 것과 다릅니다.', next: damagedRecordNext(ledger.campaign.slice(0,12))});
  }
  const raw = ledger.intakeSeal ? inputs['original.txt'].subarray(task.rawStart,task.rawEnd) : inputs['orders.md'].subarray(task.start, task.end);
  if (hash(raw) !== task.rawHash) throw refusal('GOSPLAN-SECTION-DIGEST', 'INTEGRITY', '원문 구간이 원장과 다릅니다.', {cause: '과업의 원문 구간 지문이 원장에 적힌 것과 다릅니다.', next: damagedRecordNext(ledger.campaign.slice(0,12))});
  const policy = validateGost(json(inputs['gost.json'], 'gost.json'));
  verifyGoalReferences(policy,path=>baseFile(root,ledger.head,path));
  policy.method_locks = [...new Set([...policy.method_locks,...(ledger.invariants ?? []).map(row=>row.quote)])];
  const originalScope=json(inputs['scope.json'], 'scope.json')[task.id];
  if (task.expandedScope) {
    const expansion=task.expandedScope;
    const data=await controlFile(recordDir(root,expansion.revision),'scope-expansion.json');
    if (hash(data)!==expansion.digest) throw refusal('GOSPLAN-EXPANSION-DIGEST', 'INTEGRITY', '확장 범위 영수증 지문 오류', {cause: '범위 확장 영수증의 지문이 원장의 기록과 다릅니다.', next: damagedRecordNext(ledger.campaign.slice(0,12))});
    const receipt=json(data,'범위 확장');
    if (receipt.task!==task.id || receipt.path!==expansion.path || receipt.originHead!==ledger.originHead) throw refusal('GOSPLAN-EXPANSION-BOUND', 'INTEGRITY', '확장 범위의 원장 결합 오류', {cause: '범위 확장 영수증이 이 원장의 과업·경로·기준 커밋과 맞지 않습니다.', next: damagedRecordNext(ledger.campaign.slice(0,12))});
    originalScope.read=originalScope.read.filter(p=>p!==expansion.path);
    originalScope.write.push(expansion.path);
  }
  const amendments=inputs['amendments.json'] && json(inputs['amendments.json'],'지침·계약 변경')[task.id];
  const isAmendment=path=>amendments?.some(row=>row.path===path);
  const scope = validateScope(originalScope,policy,undefined,isAmendment);
  const basis = json(inputs['basis.json'], 'basis.json');
  const protectedHashes = Object.create(null);
  const tracked=git(root,['ls-tree','-r','-z','--name-only',ledger.head]).toString().split('\0').filter(Boolean);
  for (const pattern of policy.protected_paths) {
    const selected=tracked.filter(path=>protectedPath(pattern,path));
    if (!selected.length && !amendments?.some(({path})=>protectedPath(pattern,path))) throw refusal('GOSPLAN-PROTECTED-MISSING', 'INPUT', `잠글 보호 파일이 없습니다 · ${pattern}`, {cause: 'gost.json의 보호 경로 패턴에 해당하는 추적 파일이 기준 커밋에 없습니다.', next: '지시 폴더의 gost.json protected_paths에서 그 패턴을 고치거나 해당 파일을 기준 커밋에 추가한 뒤 같은 명령을 다시 실행하세요.'});
    for (const path of selected) if (!isAmendment(path)) protectedHashes[path]=hash(baseFile(root,ledger.head,path));
  }
  for (const name of policyFiles.filter(path=>tracked.includes(path))) {
    protectedHashes[name]=hash(inputs['gost.json']);
  }
  for (const path of scope.write) verifyTarget(root, ledger.head, path);
  for (const path of scope.read) baseFile(root, ledger.head, path);
  const fixtures = Object.fromEntries(scope.snapshots.map(path => [path, hash(baseFile(root, ledger.head, path))]));
  const baseline = observe(root, ledger.head, basis, scope,
    hostLimitsOf(json(baseFile(root, settingsAt, 'lubyanka.json'), '기준 설정')));
  const files = { 'raw_order.txt': raw, 'scope.json': JSON.stringify(scope), 'gost.json': JSON.stringify(policy),
    'protected_hashes.json': undefined, 'baseline.json': JSON.stringify({ baseline, fixtures }) };
  let axioms;
  if (ledger.intakeSeal) {
    const last=ledger.tasks.find(t=>t.state==='DONE' && t.merged===ledger.head);
    files['interface-handoff.json']=JSON.stringify(projectInterface(root,last,settingsAt));
    files['worker-limits.json']=JSON.stringify(workerLimits(json(baseFile(root,settingsAt,'lubyanka.json'),'기준 설정'),scope));
    files['orders.md']=inputs['orders.md'].subarray(task.start,task.end);
    axioms=taskAxioms(json(inputs['clarified_axioms.json'],'공리'),task,inputs['original.txt']);
    files['clarified_axioms.json']=JSON.stringify(axioms);
  }
  if (task.priorRecord) {
    const bytes = await controlFile(recordDir(root,task.priorRecord.revision),'anti_priors.json');
    if (hash(bytes) !== task.priorRecord.digest) throw refusal('GOSPLAN-ANTI-PRIORS-DIGEST', 'INTEGRITY', '재시도 금지 조건 지문이 다릅니다.', {cause: '앞 원장이 남긴 재시도 금지 조건 파일의 지문이 기록과 다릅니다.'});
    files['anti_priors.json'] = bytes;
  }
  const warnings = guard.warn ? [guard.warn] : [];
  const channelFor = config => {
    const decided = measurementChannelFor(config);
    if (decided.warning && !warnings.includes(decided.warning)) warnings.push(decided.warning);
    return decided.channel;
  };
  if (inputs['checks.json']) {
    const checks = json(inputs['checks.json'], 'checks.json')[task.id];
    if (!checks || (!checks.image && !policy.verify_commands?.length)) throw refusal('GOSPLAN-CHECKS-MISSING', 'INPUT', '태스크의 독립 검사 설정이 없습니다.', {cause: 'checks.json에 이 과업의 독립 검사가 없습니다.', next: '지시 폴더의 checks.json에 이 과업의 검사를 등록한 뒤 같은 명령을 다시 실행하세요.'});
    if (checks.promote !== undefined && (!Array.isArray(checks.promote) || !checks.promote.every(item=>
      scope.intentional_constraints.includes(item?.quote) && typeof item?.metric === 'string' && Object.hasOwn(checks.oracle?.expected ?? {}, item.metric)))) {
      throw refusal('GOSPLAN-PROMOTION-RULE', 'INPUT', '승격 규칙은 원문 제약과 등록된 독립 관측을 지정해야 합니다.', {cause: 'checks.json의 승격 규칙이 원문 제약과 등록된 독립 관측을 함께 가리키지 않습니다.', next: '지시 폴더의 checks.json에서 승격 규칙이 원문 제약과 등록된 독립 관측을 지정하게 고친 뒤 같은 명령을 다시 실행하세요.'});
    }
    if (checks.gate_rules) {
      if (!policy.protected_paths.some(pattern=>protectedPath(pattern,checks.gate_rules))) throw refusal('GOSPLAN-PROTECT-GATE-RULES', 'INPUT', '검측 규칙 파일을 보호하세요.', {cause: '검측 규칙 파일이 gost.json의 보호 경로에 들어 있지 않습니다.', next: '지시 폴더의 gost.json protected_paths에 검측 규칙 파일을 넣은 뒤 같은 명령을 다시 실행하세요.'});
      files['gate-rules.json'] = JSON.stringify(ruleSet(JSON.parse(baseFile(root,ledger.head,checks.gate_rules))));
    }
    const owner=json(baseFile(root,settingsAt,'lubyanka.json'),'기준 설정');
    files['checks.json'] = JSON.stringify({...checks,image:checks.image && imageId(root,checks.image),measurementChannel:channelFor(owner),verifyTools:owner.verifyTools,checkTimeoutMs:owner.checkTimeoutMs});
  }
  if (policy.verify_commands?.length) {
    const config=json(baseFile(root,settingsAt,'lubyanka.json'),'기준 설정');
    const checks=JSON.parse(files['checks.json'] ?? '{}');
    files['checks.json']=JSON.stringify({...checks,image:checks.image ?? imageId(root,config.image),verifyAdapter:config.verifyAdapter,measurementChannel:channelFor(config),verifyTools:config.verifyTools,checkTimeoutMs:config.checkTimeoutMs});
  }
  if (files['checks.json']) {
    // Which checks the order brought and which the policy registered: a later reader weighs them differently.
    const sealedChecks=JSON.parse(files['checks.json']);
    const origins={};
    for (const key of ['build','oracle','metrics']) if (sealedChecks[key]) origins['checks:'+key]='order';
    if (sealedChecks.visual?.command) origins['visual.command']='order';
    if (sealedChecks.bindings) origins.bindings='order';
    for (const rule of policy.verify_commands ?? []) origins['verify:'+rule.id]='policy';
    files['checks.json']=JSON.stringify({...sealedChecks,origins});
  }
  if (axioms?.actions?.some(action=>action.choice==='check')) {
    const registered=registeredChecks(policy,JSON.parse(files['checks.json'] ?? '{}'));
    for (const action of axioms.actions) {
      if (action.choice==='check' && !Object.hasOwn(registered,action.check))
        throw refusal('GOSPLAN-ACTION-CHECK-UNREGISTERED', 'POLICY', `행위에 묶인 검사가 봉인한 정책·검사에 없습니다 · ${action.id} · ${action.check} · 정책에 검사를 등록하고 새 예심에서 선택하세요.`, {cause: SAME, next: '정책(gost.json)에 그 검사를 등록하고 새 예심에서 선택하세요.'});
    }
  }
  if (policy.ssot_docs) {
    const checks = {...JSON.parse(files['checks.json'] ?? '{}'),verify_commands:policy.verify_commands};
    files['ssot.json'] = JSON.stringify(sealDocuments(root,ledger.head,policy,scope,checks));
  }
  if (inputs['product-documents.json']) {
    const edits=json(inputs['product-documents.json'],'제품 문서')[task.id];
    const docs=edits.map(edit=>{
      verifyTarget(root,ledger.head,edit.path);
      const current=readProductDocument(root,ledger.head,edit.path);
      const approved=editedDocument(current,edit);
      return {path:edit.path,governs:edit.governs,...approved,digest:hash(approved.text),changed:current!==approved.text};
    });
    files['product-documents.json']=JSON.stringify(docs);
    task.documentPaths=docs.map(doc=>doc.path);
  }
  if (inputs['openings.json']) {
    const opened=json(inputs['openings.json'],'열린 경로')[task.id];
    if (opened?.length) files['opened.json']=JSON.stringify(opened.map(row=>row.path));
    // An opened document is not code: the interface handoff of this task leaves it out, as it does the product documents.
    task.openedDocuments=(opened ?? []).filter(row=>row.kind==='document').map(row=>row.path);
  }
  const openedRead=inputs['read-openings.json'] && json(inputs['read-openings.json'],'읽기 열림 경로')[task.id];
  if (openedRead?.length) files['opened-read.json']=JSON.stringify(openedRead.map(row=>row.path));
  if (amendments?.length) {
    const {contract}=json(baseFile(root,settingsAt,'lubyanka.json'),'기준 설정');
    const sealed=amendments.map(({path,text,sha256})=>{
      const kind=amendmentKind(path,contract);
      if (!kind || !scope.write.includes(path) || typeof text!=='string' || hash(text)!==sha256)
        throw refusal('GOSPLAN-AMENDMENT-DIGEST', 'INTEGRITY', `승인한 지침·계약 경로 또는 본문 지문이 다릅니다 · ${path}`, {cause: '승인한 지침·계약 변경의 경로나 본문 지문이 지금의 것과 다릅니다.'});
      const current=readProductDocument(root,ledger.head,path,kind);
      // Intake verified the prior seal. A match reached only after this ledger started is still a no-op.
      const alreadyApplied=text===current && (ledger.head===ledger.originHead ||
        text===readProductDocument(root,ledger.originHead,path,kind));
      validateAmendment(path,kind,current,text,current,alreadyApplied);
      return {path,sha256,text};
    });
    for (const {path,sha256} of sealed)
      if (policy.protected_paths.some(pattern=>protectedPath(pattern,path))) protectedHashes[path]=sha256;
    files['amended.json']=JSON.stringify(sealed);
    task.documentPaths=[...(task.documentPaths ?? []),...sealed.map(row=>row.path)];
  }
  files['protected_hashes.json']=JSON.stringify(protectedHashes);
  if (!basis.contract) files['characterize.json'] = JSON.stringify({ ...basis, image:imageId(root, basis.image) });
  files['retry-budget.json']=JSON.stringify(retryBudget(ledger.retryVersion));
  const lockHashes = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, hash(data)]));
  Object.assign(task, { state: 'IN_PROGRESS', attempt: task.attempt + 1, head: ledger.head, lockHashes,
    token: randomUUID(), lockRevision: ledger.revision + 1, lockHash: hash(JSON.stringify(lockHashes)) });
  const locks = Object.fromEntries(Object.entries(files).map(([name, bytes]) => ['lock/' + task.id + '/' + name, bytes]));
  if (gitText(root, ['rev-parse', ledger.ref]) !== ledger.head) throw refusal('GOSPLAN-OBSERVE-BASE-MOVED', 'STATE', '관측 도중 기준 커밋이 변경되었습니다.', {cause: '관측하는 동안 기준 커밋이 움직였습니다.', next: '같은 명령을 다시 실행하세요. 과업 상태는 바뀌지 않았습니다.'});
  await publish(root, ledger, locks);
  return { id: task.id, state: task.state, attempt: task.attempt, lockHash: task.lockHash, lock: taskLock(root, task), ...(guard.warn ? {warning: guard.warn} : {}), ...(warnings.length ? {warnings} : {}) };
}

export async function gosplan(root, action, control) {
  if ((action === 'prepare' || action === 'replace') && control) {
    const warnings = [];
    const ledger = await prepare(root, control, action === 'replace', warnings);
    return warnings.length ? { ...ledger, warnings } : ledger;
  }
  if (action === 'dispatch' && !control) return dispatch(root);
  if (action === 'status' && !control) {
    const ledger = await latest(root);
    if (!ledger) throw refusal('GOSPLAN-LEDGER-MISSING', 'STATE', '아직 고스플란 원장이 없습니다.', {cause: '이 저장소에 고스플란 원장이 아직 없습니다.', next: 'gosplan prepare <지시 폴더>로 원장을 만든 뒤 다시 실행하세요.'});
    // The close records of other ledgers whose evidence commits this branch holds are named: their commits are accepted on those records.
    const {earlierClosed}=await import('../control/fallback.mjs');
    const earlier=await earlierClosed(root, ledger.campaign).catch(() => []);
    return {...ledger, ...closedOutput(ledger), ...acceptedOutput(earlier), ...(ledger.owed ? await owedOutput(root, ledger) : {})};
  }
  throw refusal('GOSPLAN-USAGE', 'INPUT', 'gosplan <Git 루트> prepare <지시 폴더> | dispatch | status', {cause: SAME, next: '위 사용법대로 인수를 고쳐 같은 명령을 다시 실행하세요.'});
}
