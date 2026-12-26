import {withProjectLock} from '../control/halt.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, git, gitText } from './lab.mjs';
import { readRegularFile, resolveDocument } from './lifecycle.mjs';
import { firstOfRecord, isStamped, kindOfFile, preUpgradeName, read as readFormat, stamp } from './formats.mjs';
import { refusal, SAME, isRefusal } from './refusal.mjs';
const fixConfig = what => `통합 브랜치의 lubyanka.json에서 ${what}를 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.`;

export const configName = 'lubyanka.json';
export const managedMarker = '<!-- lubyanka-managed -->';
export const contractPendingMarker = '<!-- lubyanka-contract-pending -->';
const oldAgentsReport = '보고 전에 직접 수정·재검증한다. `finish`에서 현재 후보의 주장·원본 증거·독립 판정을 확인한다.';
export const managedAgentLines = [
  managedMarker, '## 루비얀카와 샤라시카',
  '모든 지시·질문에서 `lubyanka begin`이 전달한 자아비판문 전문과 정본문서·정답지를 읽는다.',
  '`plan`과 `verify plan`을 통과한 뒤 `execute`로 감찰된 후보를 반영한다. `verify feature`, 병합 전 `verify merge`를 실행한다.',
  '제품 수정은 격리된 샤라시카에서 수행한다. 일반 세션은 독립 검측·감찰을 거친 후보를 반영하고 `finish`에서 보고 근거를 확인한다.',
];
export const managedAgentPreservedLines = [...managedAgentLines,oldAgentsReport];
const defaultConfig = {
  schemaVersion: 1,
  integrationBranch: 'dev',
  image: 'native',
  contract: 'LUBYANKA-CONTRACT.md',
  oracle: 'lubyanka-oracle.json',
  selfCritique: 'LUBYANKA-SELF-CRITIQUE.md',
  pathCritiques: [],
  reviewPlan: [],
  reportReview: [],
  checks: { plan: [], feature: [], merge: [] },
};

export function json(content, label) {
  try {
    return JSON.parse(content);
  } catch {
    throw refusal('PROJECT-JSON', 'INPUT', `${label}을 JSON으로 읽을 수 없습니다.`, { cause: SAME, next: `${label}을 올바른 JSON으로 고치거나 백업에서 되돌린 뒤 같은 명령을 다시 실행하세요.` });
  }
}

export function hash(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function stateDir(root) {
  const actual = gitText(root, ['rev-parse', '--show-toplevel']);
  if (actual !== root) throw refusal('PROJECT-ROOT', 'INPUT', 'Git 저장소의 루트 경로를 지정하세요.', { cause: '지정한 경로가 Git 작업 트리의 최상위 폴더가 아닙니다.', next: 'git rev-parse --show-toplevel이 출력하는 폴더를 <Git 루트>로 지정해 같은 명령을 다시 실행하세요.' });
  return join(gitText(root, ['rev-parse', '--absolute-git-dir']), 'lubyanka');
}

export async function hasWorktreeChanges(root, targetTree) {
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']);
  if (!status.length) return false;
  const entries = status.toString().split('\0').slice(0, -1);
  if (entries.some(row => !row.startsWith('?? '))) return true;
  let receipt;
  try {
    receipt = JSON.parse(await readFile(join(stateDir(root), 'session-workspace.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
  if (receipt.root !== root || receipt.workspace !== root) return true;
  for (const row of entries) {
    const name = row.slice(3);
    const digest = receipt.generated?.[name];
    if (!digest) return true;
    const path = join(root, name);
    if (await realpath(path) !== path || (await lstat(path)).mode & 0o111) return true;
    if (hash((await readRegularFile(path, name)).content) !== digest) return true;
    if (targetTree && git(root, ['ls-tree', '-z', targetTree, '--', name]).length) return true;
  }
  return false;
}

async function create(path, value) {
  try {
    await writeFile(path, value, { flag: 'wx', mode: 0o644 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

async function getDoc(root, name) {
  const file = await resolveDocument(root, name);
  const data = await readRegularFile(file.path, file.name);
  const content = data.content.toString('utf8');
  if (!hasText(content)) throw refusal('PROJECT-DOC-EMPTY', 'INPUT', `${name}이 비어 있습니다.`, { cause: SAME, next: `${name}에 본문을 적은 뒤 같은 명령을 다시 실행하세요.` });
  return { path: file.name, content, sha256: hash(data.content) };
}

async function configFor(root) {
  // Hooks are shared by every branch of a repository. A branch made before the configuration was
  // integrated has no configuration file, and says so in words.
  const file = await getDoc(root, configName).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw refusal('PROJECT-NO-CONFIG', 'STATE', `이 작업 사본에 ${configName}이 없습니다.`, { cause: SAME, next: '설정을 통합 브랜치에 병합하고 받은 뒤 그 브랜치에서 작업하세요. 훅은 install-hooks로 다시 연결합니다.' });
  });
  const config = json(file.content, configName);
  if (config?.schemaVersion !== 1 || !hasText(config.integrationBranch) ||
      config.integrationBranch.startsWith('-') || !Array.isArray(config.pathCritiques) ||
      !config.pathCritiques.every(hasText) || !hasText(config.oracle) || !config.oracle.endsWith('.json') ||
      !hasText(config.contract) || !hasText(config.selfCritique)) {
    throw refusal('PROJECT-CONFIG-SHAPE', 'POLICY', `${configName}의 구조 또는 문서 경로가 유효하지 않습니다.`, { cause: SAME, next: fixConfig('구조와 문서 경로') });
  }
  for (const key of ['reconsiderPhrases','recoveryPhrases']) {
    if (config[key]!==undefined && (!Array.isArray(config[key]) || !config[key].every(hasText))) throw refusal('PROJECT-PHRASES', 'POLICY', `호스트 문구 목록 오류 · ${key}`, { cause: `${key}가 비어 있지 않은 문자열의 배열이 아닙니다.`, next: fixConfig(key) });
  }
  gitText(root, ['check-ref-format', `refs/heads/${config.integrationBranch}`]);
  if (config.releaseBranch !== undefined) {
    if (!hasText(config.releaseBranch) || config.releaseBranch.startsWith('-')) throw refusal('PROJECT-RELEASE-BRANCH', 'POLICY', '배포 브랜치 이름 오류', { cause: 'releaseBranch가 문자열이 아니거나 비었거나 -로 시작합니다.', next: fixConfig('releaseBranch') });
    gitText(root, ['check-ref-format', `refs/heads/${config.releaseBranch}`]);
  }
  return { file, config };
}

async function agents(root) {
  const file = join(root, 'AGENTS.md');
  await create(file, '# 프로젝트 지침\n');
  const { content } = await readRegularFile(file, 'AGENTS.md');
  const original=content.toString('utf8');
  const prior=await readFile(new URL('../../../migrations/agents-0.5.2.txt',import.meta.url),'utf8');
  const pos=original.indexOf(prior);
  let text=pos>=0 && (pos===0 || original[pos-1]==='\n') && original.indexOf(prior,pos+prior.length)<0
    ? original.slice(0,pos)+original.slice(pos+prior.length) : original;
  const previousBlock = managedMarker + '\n## 루비얀카와 샤라시카\n';
  const start = text.indexOf(previousBlock);
  if (start >= 0) {
    const lines = text.slice(start).split('\n');
    if (lines[4] === oldAgentsReport) {
      lines[4] = managedAgentLines[4];
      text = text.slice(0,start) + lines.join('\n');
    }
  }
  const additions = [];
  if (!text.includes(managedMarker)) {
    additions.push('', ...managedAgentLines);
  }
  if (!additions.length && text===original) return;
  const proposed=text+(additions.length ? additions.join('\n')+'\n' : '');
  const temp=join(root,'.lubyanka-agents-'+randomUUID());
  const handle=await open(file,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat=await handle.stat();
    await writeFile(temp,proposed,{flag:'wx',mode:stat.mode & 0o777});
    const before=await readRegularFile(file,'AGENTS.md');
    if (!before.content.equals(content)) throw refusal('PROJECT-AGENTS-CHANGED', 'ENVIRONMENT', '도입 중 AGENTS.md가 변경됐습니다.', { cause: '다른 편집이 도입 중에 AGENTS.md를 바꿨습니다.', next: '그 편집이 끝난 뒤 같은 명령을 다시 실행하세요.' });
    await rename(temp,file);
  } finally {
    await handle.close();
    await rm(temp,{force:true});
  }
}

export async function adopt(root) {
  const dir = stateDir(root);
  return withProjectLock(root,dir, async () => {
    await create(join(root, configName), JSON.stringify(defaultConfig, null, 2) + '\n');
    const {file, config} = await configFor(root);
    // Upgrade the old scaffold defaults on adoption. Custom toolchains require the owner's choice.
    const priorDefaults = JSON.parse(await readFile(new URL('../../../migrations/runtime-defaults.json',import.meta.url),'utf8'));
    if (priorDefaults.includes(config.image)) {
      config.image = 'native';
      const path = join(root, configName);
      const temp = path + '.' + randomUUID();
      try {
        await writeFile(temp, JSON.stringify(config, null, 2) + '\n', {flag:'wx', mode:(await lstat(path)).mode & 0o777});
        if ((await getDoc(root, configName)).sha256 !== file.sha256) throw refusal('PROJECT-CONFIG-CHANGED', 'ENVIRONMENT', '도입 중 실행 설정이 변경됐습니다.', { cause: '다른 편집이 도입 중에 lubyanka.json을 바꿨습니다.', next: '그 편집이 끝난 뒤 같은 명령을 다시 실행하세요.' });
        await rename(temp, path);
      } finally {
        await rm(temp, {force:true});
      }
    }
    const contract = await resolveDocument(root, config.contract);
    await create(contract.path, '# 프로젝트 정본\n\n'+contractPendingMarker+'\n사용자 요구, 보존 범위와 독립 근거를 기입한다.\n');
    const scaffold = new URL('../../../oracle.mjs', import.meta.url);
    const result = command(process.execPath, [
      fileURLToPath(scaffold), 'init', root, '--oracle', config.oracle,
      '--self-critique', config.selfCritique,
    ], root);
    if (result.status !== 0) throw refusal('PROJECT-ORACLE-INIT', 'ENVIRONMENT', `${result.stderr.toString().trim() || 'oracle init 실패'}`, { cause: `oracle.mjs init이 종료 코드 ${result.status}로 끝났습니다.`, next: '위 출력의 원인을 해결한 뒤 같은 명령을 다시 실행하세요.' });
    await agents(root);
    return { status: 'adopted', configuration: configName, authority: 'unverified', pending: '호스트의 요구·검사 기준을 기입하고 Git 검증과 프로젝트 세션을 활성화하세요.' };
  });
}

export function projectOracle(manifest, profile) {
  if (profile === undefined) return manifest;
  const scoped = manifest.executionProfiles?.[profile];
  if (!Object.hasOwn(manifest.executionProfiles ?? {},profile) || !Array.isArray(scoped?.requirements) || !scoped.requirements.length) {
    throw refusal('PROJECT-ORACLE-PROFILE', 'POLICY', '등록된 실행 정답 범위가 필요합니다.', { cause: 'oracleProfile이 가리키는 실행 정답 범위가 정답지의 executionProfiles에 없거나 요구가 비어 있습니다.', next: fixConfig('oracleProfile') });
  }
  return {schemaVersion:manifest.schemaVersion,requirements:scoped.requirements};
}

export async function readProject(root) {
  const { file, config } = await configFor(root);
  const [instructions, contract, oracle, ...critique] = await Promise.all([
    getDoc(root, 'AGENTS.md'), getDoc(root, config.contract), getDoc(root, config.oracle),
    ...[config.selfCritique, ...config.pathCritiques].map(path => getDoc(root, path)),
  ]);
  const policies = await Promise.all([config.methodAudit, config.scenarioInventory]
    .filter(path => path !== undefined).map(path => getDoc(root, path)));
  const all = [file, instructions, contract, oracle, ...critique, ...policies];
  if (new Set(all.map(item => item.path)).size !== all.length) throw refusal('PROJECT-DOCS-DISTINCT', 'POLICY', '필수 문서는 각기 다른 파일이어야 합니다.', { cause: '설정이 가리키는 필수 문서 둘 이상이 같은 경로입니다.', next: fixConfig('문서 경로') });
  if (!instructions.content.includes(managedMarker)) throw refusal('PROJECT-AGENTS-SECTION', 'STATE', 'AGENTS.md의 루비얀카 절차를 복구하세요.', { cause: 'AGENTS.md에 루비얀카 관리 구획(lubyanka-managed 표지)이 없습니다.', next: 'lubyanka adopt <Git 루트>를 다시 실행하면 AGENTS.md에 그 구획이 다시 적힙니다.' });
  return {
    config, instructions, contract, oracle, critique,
    manifest: projectOracle(json(oracle.content, oracle.path), config.oracleProfile),
    hashes: Object.fromEntries(all.map(item => [item.path, item.sha256])),
  };
}

export async function withLock(dir, action) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, 'lock');
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw refusal('PROJECT-LOCK-BUSY', 'STATE', '다른 검증이 진행 중입니다. 중단된 작업의 lock은 소유 프로세스를 확인한 뒤 정리하세요.', { cause: SAME, next: `진행 중인 검증이 끝난 뒤 같은 명령을 다시 실행하세요. 중단돼 남은 lock이면 소유 프로세스가 없는 것을 확인한 뒤 ${lock} 폴더를 지우세요.` });
    throw error;
  }
  try {
    return await action();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

// A task state read from its bytes: an older shape is lifted, a newer writer's is refused by name.
export const readState = (bytes, path = 'task.json') => readFormat('task', json(bytes, '작업 상태'), path).value;

export async function loadState(dir) {
  try {
    return readState(await readFile(join(dir, 'task.json')), join(dir, 'task.json'));
  } catch (error) {
    if (error.code === 'ENOENT') throw refusal('PROJECT-NO-STATE', 'STATE', 'begin으로 자아비판문 전문부터 읽으세요.', { cause: '이 저장소에 작업 상태(task.json)가 없습니다.', next: 'lubyanka begin <Git 루트> <사용자 지시 파일>을 실행해 자아비판문 전문부터 읽으세요.' });
    throw error;
  }
}

// A record written before stamping is kept once, byte for byte, in pre-upgrade/ beside the file that replaces
// it. The package never reads that copy: it is for a person who wants to compare what was read with what was.
async function keepLegacy(dest) {
  let old;
  try { old = await readFile(dest); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const text = old.toString('utf8');
  if (isStamped(text)) return;
  const name = preUpgradeName(dest, text);
  if (!name) return;
  const folder = join(dirname(dest), 'pre-upgrade');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  try { await writeFile(join(folder, basename(name)), old, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}

// Who first wrote the record now at `path`: kept when it is rewritten, so the first writer never changes. It is
// information only; nothing decides on it.
export async function firstOfFile(path, same) {
  try { return firstOfRecord((await readFile(path)).toString('utf8'), same); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

export async function save(dir, name, value) {
  const dest = join(dir, name);
  // Each writer has its own temporary file: two that write the same record at once do not meet on one name.
  const temp = `${dest}.${randomUUID()}.new`;
  const kind = kindOfFile(name);
  // A task state at this path that belongs to another task passes nothing on: `first` follows the task, not the file name.
  const first = kind ? await firstOfFile(dest, kind === 'task' ? record => record.task === value?.task : undefined) : undefined;
  if (kind) await keepLegacy(dest);
  const content = JSON.stringify(kind ? stamp(kind, value, first) : value, null, 2) + '\n';
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, dest);
  return hash(content);
}

// Every permitted update of the integration branch passes the reference hook, which records it here.
// A tip that the hooks never saw was written with the hooks disabled, or by a command that calls no hook:
// a branch copy, the new name of a rename, a file written into the ref store. Each protected branch has
// its own record, so a writer for one never rewrites the other.
const tipRecord = (root, name) => join(gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'lubyanka', name);
async function recordedTips(root, name, label) {
  try { return readFormat('tips', json(await readFile(tipRecord(root, name)), label), tipRecord(root, name)).value; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function recordTips(root, name, record) {
  const path = tipRecord(root, name);
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID();
  const first = await firstOfFile(path);
  await keepLegacy(path);
  await writeFile(temp, JSON.stringify(stamp('tips', record, first)), { mode: 0o600 });
  await rename(temp, path);
}
export const recordIntegrationTips = (root, tips) => recordTips(root, 'integration-tip.json', { tips });
// The accepted-tip record moves only by an `install-hooks --accept-tip` receipt, never by an automatic reconnect.
export const integrationRecord = root => recordedTips(root, 'integration-tip.json', '통합 브랜치 기록');
export const acceptIntegrationTip = (root, tip, acceptance) => recordTips(root, 'integration-tip.json', { tips: [tip], acceptance });
export const recordReleaseTips = (root, branch, tips) => recordTips(root, 'release-tip.json', { branch, tips });
function seen(kind, tips, tip) {
  if (tip && Array.isArray(tips) && !tips.includes(tip)) {
    if (kind === '통합') throw refusal('PROJECT-TIP-UNRECORDED', 'INTEGRITY', `통합 브랜치가 검증 훅을 거치지 않고 갱신됐습니다 · 기록 ${(tips.at(-1) ?? '없음').slice(0, 12)} · 현재 ${tip.slice(0, 12)}. 기준은 사람이 커밋을 지정해야 다시 등록됩니다.`, {
      cause: SAME,
      next: `변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-tip ${tip} --reason "<확인한 내용>"을 실행하세요. 세션과 자동 연결은 이 기준을 옮기지 않습니다.`,
    });
    throw refusal('PROJECT-RELEASE-TIP-UNRECORDED', 'INTEGRITY', `${kind} 브랜치가 검증 훅을 거치지 않고 갱신됐습니다 · 기록 ${tips.at(-1) ?? '없음'} · 현재 ${tip}.`, {
      cause: SAME,
      next: `변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-release-tip ${tip} --reason "<확인한 내용>"을 실행하세요. 그냥 install-hooks는 이 기준을 옮기지 않습니다.`,
    });
  }
}
// Hooks were linked here before when any of these remain. An integration-tip record that is then missing or unreadable
// is a lost record, not a first install: the current tip is not accepted for it.
export async function hookEvidence(root) {
  const dir = commonDir(root);
  for (const name of ['hook-receipt.json', 'hook-origin.json']) {
    try { await readFile(join(dir, name)); return true; } catch (error) { if (error.code !== 'ENOENT') return true; }
  }
  try { return (await readdir(join(dir, 'tip-acceptances'))).length > 0; } catch (error) { return error.code !== 'ENOENT' && error.code !== 'ENOTDIR'; }
}
// An error that another message carries in parentheses. A refusal gives its head only: its next step is not the one of the message around it.
export const wrappedHead = error => isRefusal(error) ? error.head : error.message.split('\n')[0];
const trace = '훅을 연결한 흔적(훅 영수증, 훅 원본 기록, 승인 영수증 중 남은 것)';
export const lostTipRecord = (tip, why) => '통합 브랜치의 기준 기록(integration-tip.json)을 ' + why + ' · ' + trace + '이 남아 있어 첫 설치로 보지 않습니다 · 현재 끝 ' + tip.slice(0, 12) +
  '. 다음: 변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-tip ' + tip + ' --reason "<확인한 내용>"을 실행하세요. 세션과 자동 연결은 이 기준을 옮기지 않습니다.';
// True only when a record exists and holds this tip: the caller needs proof, not the absence of an objection.
export async function integrationTipRecorded(root, tip) {
  const tips = (await recordedTips(root, 'integration-tip.json', '통합 브랜치 기록'))?.tips;
  return Boolean(tip) && Array.isArray(tips) && tips.includes(tip);
}
export async function checkIntegrationTip(root, tip) {
  let record;
  try { record = await recordedTips(root, 'integration-tip.json', '통합 브랜치 기록'); }
  catch (error) {
    if (error.code === 'FORMAT_NEWER' || !tip) throw error;
    throw new Error(lostTipRecord(tip, '읽을 수 없습니다(' + wrappedHead(error) + ')'));
  }
  if (record === null && tip && await hookEvidence(root)) throw new Error(lostTipRecord(tip, '찾을 수 없습니다'));
  seen('통합', record?.tips, tip);
}
export const releaseRecord = root => recordedTips(root, 'release-tip.json', '배포 브랜치 기록');
export const lostReleaseRecord = (branch, tip, why) => '배포 브랜치의 기준 기록(release-tip.json)을 ' + why + ' · ' + trace + '이 남아 있어 첫 설치로 보지 않습니다 · 배포 브랜치 ' + branch +
  '의 현재 끝 ' + tip.slice(0, 12) + '. 다음: 변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-release-tip ' + tip + ' --reason "<확인한 내용>"을 실행하세요. 그냥 install-hooks는 이 기록을 다시 쓰지 않습니다.';
export const lostRemotesRecord = why => '원격 주소의 기록(remotes.json)을 ' + why + ' · ' + trace + '이 남아 있어 첫 설치로 보지 않습니다 · 원격이 가리키는 곳이 통합 브랜치의 신뢰 근거라서 지워진 기록을 말없이 다시 쓰지 않습니다. ' +
  '다음: 원격 주소를 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-remotes --reason "<확인한 내용>"을 실행하세요.';
export const lostHookReceipt = tip => '훅 영수증(hook-receipt.json)이 없는데 기준 기록이 남아 있습니다 · 훅을 다시 연결해도 어느 기록이 믿을 만한지 알 수 없어 그냥 다시 연결하지 않습니다' + (tip ? ' · 통합 브랜치의 현재 끝 ' + tip.slice(0, 12) : '') +
  '. 다음: 변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-tip ' + (tip ?? '<전체 커밋>') + ' --reason "<확인한 내용>"을 실행하세요. 훅 영수증이 다시 쓰입니다.';
// The record names the branch it was taken for. After the release branch is renamed in the configuration,
// the old record says nothing about the new branch.
export async function checkReleaseTip(root, branch, tip) {
  let record;
  try { record = await recordedTips(root, 'release-tip.json', '배포 브랜치 기록'); }
  catch (error) {
    if (error.code === 'FORMAT_NEWER' || !tip) throw error;
    throw new Error(lostReleaseRecord(branch, tip, '읽을 수 없습니다(' + wrappedHead(error) + ')'));
  }
  if (record === null && tip && await hookEvidence(root)) throw new Error(lostReleaseRecord(branch, tip, '찾을 수 없습니다'));
  if (record?.branch === branch) seen('배포', record.tips, tip);
}
// With hooks linked before, a remote record that is missing or unreadable is lost, never a first record.
export async function checkRemotesRecord(root) {
  try {
    if (await recordedRemotes(root) === null && await hookEvidence(root)) throw Object.assign(new Error(lostRemotesRecord('찾을 수 없습니다')), { lost: true });
  } catch (error) {
    if (error.code === 'FORMAT_NEWER' || error.lost) throw error;
    throw new Error(lostRemotesRecord('읽을 수 없습니다(' + wrappedHead(error) + ')'));
  }
}
// The three records install-hooks keeps, those that are on disk whether readable or not.
export async function recordsPresent(root) {
  const dir = commonDir(root);
  const found = [];
  for (const name of ['integration-tip.json', 'release-tip.json', 'remotes.json']) {
    try { await readFile(join(dir, name)); found.push(name); } catch (error) { if (error.code !== 'ENOENT') found.push(name); }
  }
  return found;
}

// The release branch is named by the configuration committed on the integration branch. A working copy
// may hold an edit that is not integrated yet, and a replacement ref may show another commit: the guards
// run with replacement refs off, so every reader of this name does the same. The caller passes the commit
// it has already checked. Without one there is no integration branch here and the default name applies.
export function releaseBranchOf(root, integrationCommit) {
  if (!/^[a-f0-9]{40,64}$/u.test(integrationCommit ?? '')) return 'main';
  const shown = command('git', ['show', `${integrationCommit}:${configName}`], root,
    { env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' } });
  let config = {};
  if (shown.status === 0) { try { config = JSON.parse(shown.stdout.toString()); } catch { config = {}; } }
  return typeof config?.releaseBranch === 'string' && config.releaseBranch.trim() ? config.releaseBranch : 'main';
}

// Tool folders a check may read are objects with one absolute directory. Older configurations listed
// bare paths: they are named here so that an upgrade says so before the first check fails.
export function toolFolderProblems(config) {
  const rows = config?.verifyTools;
  if (rows === undefined) return [];
  const valid = Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && !Array.isArray(row) &&
    ['directory', 'capability,directory'].includes(Object.keys(row).sort().join()) &&
    (row.capability === undefined || row.capability === 'headless-browser') &&
    typeof row.directory === 'string' && row.directory.startsWith('/'));
  return valid ? [] : ['verifyTools의 각 항목은 {"directory": "<절대 경로>"} 형식이어야 합니다. 헤드리스 브라우저만 "capability": "headless-browser"를 더합니다. 통합 브랜치의 ' + configName + '을 고치세요.'];
}

const commonDir = root => join(gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'lubyanka');

// Evidence written inside a linked worktree disappears with that worktree. Keep a copy beside the ledger.
export async function archive(root, task, name, content) {
  const dir = join(commonDir(root), 'archive', task);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, '.' + name + '.' + randomUUID());
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, join(dir, name));
  return join(dir, name);
}

// install-hooks records where each remote pointed. A remote repointed later is not accepted as the same authority.
export function currentRemotes(root) {
  const remotes = {};
  // The address is kept byte for byte: a trailing space names another place.
  for (const name of gitText(root, ['remote']).split('\n').filter(Boolean)) remotes[name] = git(root, ['remote', 'get-url', name]).toString().replace(/\n$/u, '');
  return remotes;
}
export async function recordRemotes(root) {
  const remotes = currentRemotes(root);
  const dir = commonDir(root);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, 'remotes.json.' + randomUUID());
  const first = await firstOfFile(join(dir, 'remotes.json'));
  await keepLegacy(join(dir, 'remotes.json'));
  await writeFile(temp, JSON.stringify(stamp('remotes', remotes, first)), { mode: 0o600 });
  await rename(temp, join(dir, 'remotes.json'));
  return remotes;
}
export async function recordedRemotes(root) {
  try { return readFormat('remotes', json(await readFile(join(commonDir(root), 'remotes.json')), '원격 기록'), join(commonDir(root), 'remotes.json')).value; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
