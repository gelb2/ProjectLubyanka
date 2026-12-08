import {withProjectLock} from './src/core/control/halt.mjs';
import { constants, existsSync } from 'node:fs';
import { access, chmod, mkdir, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, gitText } from './src/core/shared/lab.mjs';
import { read as readFormat, stamp } from './src/core/shared/formats.mjs';
import { acceptIntegrationTip, checkIntegrationTip, checkRemotesRecord, configName, currentRemotes, hash, hookEvidence, integrationRecord, json, lostHookReceipt, lostReleaseRecord, lostRemotesRecord, lostTipRecord, readProject, recordedRemotes, recordReleaseTips, recordRemotes, recordsPresent, releaseBranchOf, releaseRecord, save, stateDir, toolFolderProblems } from './src/core/shared/project.mjs';
import { readRegularFile } from './src/core/shared/lifecycle.mjs';
import { behaviorFolder } from './src/core/shared/pipeline-contract.mjs';
import { policyFiles, protectedPath } from './src/core/shared/ports.mjs';
import { ensureInventory } from './src/core/shared/legacy-inventory.mjs';
import { SAME, refusal } from './src/core/shared/refusal.mjs';

// Splits a message written as "머리말 · 원인: … · 다음: …" (or closed by ". 다음: …") into the parts refusal() takes,
// so the strings other files share (lostHookReceipt, lostHookOrigin, ...) keep their text as the head and the next step.
export function messageParts(text, fallbackNext = '위 안내를 따른 뒤 같은 명령을 다시 실행하세요.') {
  const split = /(?: · |\. )다음: /u.exec(text);
  const body = split ? text.slice(0, split.index) : text;
  const next = split ? text.slice(split.index + split[0].length) : fallbackNext;
  const why = / · 원인: /u.exec(body);
  return why ? { head: body.slice(0, why.index), cause: body.slice(why.index + why[0].length), next } : { head: body, cause: SAME, next };
}

const required = ['pre-commit', 'reference-transaction'];
// Installed from 0.13.4. A clone connected by an earlier version has no pre-push receipt.
const guarded = [...required, 'pre-push'];

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function executable(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

const sharedDirectory = root => join(gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'lubyanka');

async function atomicWrite(path, content, mode) {
  const temp = `${path}.${randomUUID()}`;
  await writeFile(temp, content, { mode });
  if (mode === 0o755) await chmod(temp, mode);
  await rename(temp, path);
}

// A wrapper is a pure function of these fields, so two processes that write it write the same bytes.
const wrapperHead = '#!/bin/sh\n# lubyanka-hook 2 · install-hooks가 쓴 파일입니다. 고치지 말고 lubyanka install-hooks <Git 루트>로 다시 쓰세요.\n';
// A wrapper this package wrote (either format), told from the host's own hooks.
// Told by the marker the wrapper carries (a line that starts with it, or the exec line of format 1), not by exact content: a copy
// with a line added is still a wrapper. The shell fallback of the wrapper tells them the same way.
const isWrapperText = text => /^# lubyanka-hook/mu.test(text) || /^exec '.*' '_hook' '/mu.test(text) || parseWrapper(text) !== null;
// How many wrapper entries may sit inside each other (a host hook that calls the package's hook again, and so on).
// Past it the hook refuses; it never skips the package checks (decision 43).
export const hookDepthLimit = 8;
export const hookDepthVariable = 'LUBYANKA_HOOK_DEPTH';
export const hookLoopMessage = previous => 'lubyanka: 훅이 서로를 부르고 있습니다 · 앞선 훅 ' + previous + ' · 호스트 훅이 패키지 훅을 부르지 않게 하세요';
// The depth after one more entry, or undefined when that is past the limit. A value that is no number counts as past it.
export function nextHookDepth(value) {
  const seen = value === undefined || value === '' ? 0 : /^[0-9]{1,6}$/u.test(String(value)) ? Number(value) : Infinity;
  return seen + 1 > hookDepthLimit ? undefined : seen + 1;
}
// Whether the file a wrapper is about to call as the previous hook is a wrapper of this package (or the wrapper
// itself, reached through a link). Called at run time, so a chain that leads back to a wrapper ends at that call
// and the package check of every nested Git call still runs.
export async function isPackageHook(path) {
  try { return isWrapperText((await readFile(await realpath(path))).toString()); } catch { return false; }
}
// The previous hook is not called when it is gone, not executable, or a wrapper of this package.
export async function previousHookSkipped(path) {
  return !path || !await executable(path) || await isPackageHook(path);
}
function renderWrapper({ name, branch, prior, node, entry, entryRelative, mainRoot }) {
  const nodeMissing = 'lubyanka: 이 저장소의 Git 훅을 실행할 수 없습니다 · 원인: Node 실행 파일이 없습니다(설치 때의 경로 ' + node +
    ', PATH에도 없음) · 다음: Node 20 이상을 PATH에 두고 lubyanka install-hooks <Git 루트>를 실행하세요. 그때까지 커밋과 브랜치를 건드리는 명령은 거부됩니다. 태그와 패키지 내부 참조는 막지 않습니다.';
  return wrapperHead + [
    `name=${quote(name)}`, `branch=${quote(branch)}`, `prior=${quote(prior)}`, `node_recorded=${quote(node)}`,
    `entry_recorded=${quote(entry)}`, `entry_relative=${quote(entryRelative)}`, `main_root=${quote(mainRoot)}`,
    // The previous hook is called only when it is neither this wrapper nor another one this package wrote.
    `callable() { [ -x "$1" ] && ! [ "$1" -ef "$0" ] && ! grep -q -e '^# lubyanka-hook' -e "^exec '.*' '_hook' '" "$1" 2>/dev/null; }`,
    'if [ "$name" = reference-transaction ] && [ -z "$prior" ]; then',
    '  [ "$1" = prepared ] || exit 0',
    '  input=$(cat) || exit 1',
    "  case \"$input\" in *' refs/heads/'*) ;; *) exit 0 ;; esac",
    'fi',
    'top=$(git rev-parse --show-toplevel 2>/dev/null) || top=$main_root',
    '[ -d "$main_root" ] || { common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) && case "$common" in */.git) main_root=${common%/.git} ;; esac; }',
    'node=$node_recorded',
    '[ -x "$node" ] || node=$(command -v node 2>/dev/null) || node=',
    'entry=',
    'try() { [ -z "$entry" ] && [ -n "$1" ] && [ -f "$1" ] && entry=$1; return 0; }',
    '[ -n "$entry_relative" ] && try "$top/$entry_relative"',
    '[ -n "$entry_relative" ] && try "$main_root/$entry_relative"',
    'try "$entry_recorded"',
    'if [ -z "$node" ] || [ -z "$entry" ]; then',
    // The package process counts its own entries; this branch counts the ones that never reach it.
    '  depth=${LUBYANKA_HOOK_DEPTH:-0}',
    '  case "$depth" in *[!0-9]*) depth=99 ;; esac',
    '  depth=$((depth + 1))',
    `  [ "$depth" -le ${hookDepthLimit} ] || { echo "${hookLoopMessage('$prior')}" >&2; exit 1; }`,
    '  export LUBYANKA_HOOK_DEPTH=$depth',
    '  if [ "$name" = reference-transaction ]; then',
    '    [ -n "${input+x}" ] || input=$(cat) || exit 1',
    `    case "$1:$input" in prepared:*' refs/heads/'*) ;; *) callable "$prior" || exit 0; printf '%s\\n' "$input" | "$prior" "$@"; exit $? ;; esac`,
    '  fi',
    `  if [ -z "$node" ]; then echo ${quote(nodeMissing)} >&2; else echo "lubyanka: 이 저장소의 Git 훅을 실행할 수 없습니다 · 원인: 패키지를 찾지 못했습니다(찾아본 곳: $top/$entry_relative, $main_root/$entry_relative, $entry_recorded) · 다음: 저장소에 패키지를 다시 설치한 뒤 그 설치본으로 lubyanka install-hooks <Git 루트>를 실행하세요. 그때까지 커밋과 브랜치를 건드리는 명령은 거부됩니다." >&2; fi`,
    '  [ "$name" = post-checkout ] || exit 1',
    '  callable "$prior" || exit 0',
    '  exec "$prior" "$@"',
    'fi',
    'if [ -n "${input+x}" ]; then printf \'%s\\n\' "$input" | "$node" "$entry" _hook "$top" "$name" "$branch" "$prior" "$@"; exit $?; fi',
    'exec "$node" "$entry" _hook "$top" "$name" "$branch" "$prior" "$@"',
  ].join('\n') + '\n';
}

const unquote = text => text.slice(1, -1).replaceAll("'\\''", "'");
// Reads back what renderWrapper wrote (format 2) or the two-line form of 0.14.0 to 0.14.7 (format 1).
function parseWrapper(text) {
  if (text.startsWith('#!/bin/sh\n# lubyanka-hook 2')) {
    const field = key => {
      const match = text.match(new RegExp(`^${key}=('(?:[^']|'\\\\'')*')$`, 'mu'));
      return match ? unquote(match[1]) : undefined;
    };
    const fields = { name: field('name'), branch: field('branch'), prior: field('prior'), node: field('node_recorded'), entry: field('entry_recorded'), entryRelative: field('entry_relative'), mainRoot: field('main_root') };
    return Object.values(fields).includes(undefined) ? null : { format: 2, ...fields };
  }
  const old = text.match(/^#!\/bin\/sh\nexec ((?:'(?:[^']|'\\'')*' ?)+) "\$@"\n$/u);
  if (!old) return null;
  const tokens = old[1].match(/'(?:[^']|'\\'')*'/gu).map(unquote);
  if (tokens.length !== 7 || tokens[2] !== '_hook') return null;
  return { format: 1, name: tokens[4], branch: tokens[5], prior: tokens[6], node: tokens[0], entry: tokens[1] };
}

function worktreesOf(root) {
  const rows = [];
  for (const field of gitText(root, ['worktree', 'list', '--porcelain', '-z']).split('\0')) {
    if (field.startsWith('worktree ')) rows.push({ path: field.slice(9), branch: null, bare: false });
    else if (field.startsWith('branch ') && rows.length) rows.at(-1).branch = field.slice(7).replace(/^refs\/heads\//u, '');
    else if (field === 'bare' && rows.length) rows.at(-1).bare = true;
  }
  return rows;
}

function mainRootOf(root) {
  const first = worktreesOf(root)[0];
  return first && !first.bare ? first.path : root;
}

// Names the working tree a hook runs for from the GIT_DIR Git passed, not from the root a wrapper recorded.
export async function hookWorktree(root) {
  if (!process.env.GIT_DIR) return root;
  try {
    const dir = command('git', ['rev-parse', '--absolute-git-dir'], process.cwd());
    const common = command('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], process.cwd());
    if (dir.status !== 0 || common.status !== 0) return root;
    const gitDir = dir.stdout.toString().trim(), commonDir = common.stdout.toString().trim();
    if (gitDir === commonDir) return commonDir.endsWith('/.git') ? await realpath(dirname(commonDir)) : root;
    if (dirname(gitDir) !== join(commonDir, 'worktrees')) return root;
    const pointer = (await readFile(join(gitDir, 'gitdir'), 'utf8')).trim();
    return await realpath(dirname(pointer));
  } catch {
    return root;
  }
}

async function receiptMatches(folder) {
  const where = join(folder, '..', 'hook-receipt.json');
  const receipt = readFormat('hook-receipt', json(await readFile(where), 'Git 훅'), where).value;
  for (const name of guarded.filter(name => required.includes(name) || receipt[name])) {
    const path = join(folder, name);
    if (!(await executable(path)) || hash((await readRegularFile(path, name)).content) !== receipt[name]) return path;
  }
  return undefined;
}

export async function requireHooks(root, directory) {
  const shared = sharedDirectory(root);
  const configured = command('git', ['config', '--path', '--get', 'core.hooksPath'], root);
  const raw = configured.status === 0 ? configured.stdout.toString().trim() : '';
  // A relative path is read from this working tree, as Git reads it.
  const value = raw && !isAbsolute(raw) ? resolve(root, raw) : raw;
  // The shared folder guards every working tree. A folder of this working tree alone is the host's own hook path
  // (H-1 4 라) or the connection an earlier version made per working tree.
  for (const owner of new Set([shared, directory])) {
    if (!value || value !== join(owner, 'hooks')) continue;
    let changed;
    try {
      changed = await receiptMatches(join(owner, 'hooks'));
      if (changed === undefined) return;
    } catch (error) {
      if (error.code === 'FORMAT_NEWER') throw error;
      if (error.code === 'ENOENT' && !await hookReceiptExists(root)) {
        const lost = messageParts(lostHookReceipt());
        throw refusal('HOOKS-RECEIPT-LOST', 'STATE', `${lost.head}`, { cause: lost.cause, next: lost.next });
      }
    }
    throw refusal('HOOKS-NOT-CONNECTED', 'STATE', 'install-hooks로 현재 복제본의 커밋·참조 검사를 연결하세요.', {
      cause: `훅 파일 ${changed ?? join(owner, 'hooks')}가 설치 때의 내용과 다르거나 실행할 수 없습니다`,
      next: 'lubyanka install-hooks <Git 루트>를 실행해 훅 파일을 다시 씁니다.',
    });
  }
  throw refusal('HOOKS-NOT-CONNECTED', 'STATE', 'install-hooks로 현재 복제본의 커밋·참조 검사를 연결하세요.', {
    cause: `이 작업 트리(${root})의 훅 경로가 ${raw || '없음'}입니다. 패키지의 훅 폴더는 ${join(shared, 'hooks')}입니다`,
    next: 'lubyanka install-hooks <Git 루트>를 실행하세요. 저장소의 모든 작업 트리가 함께 연결됩니다. 이 명령은 첫 설치가 아니면 통합 끝·원격 주소의 기록을 쓰지 않고, 배포 끝의 기록은 배포 브랜치가 아직 없거나 설정의 배포 브랜치 이름이 바뀐 때에만 새로 씁니다. 기록이 없거나 달라졌으면 그 기록을 사유와 함께 받아들이는 --accept-tip, --accept-release-tip, --accept-remotes 중 하나를 안내합니다.',
  });
}

// What is said when git cannot tell the hook path of a scope: the cause, and what to do.
export const hooksPathFailure = (scope, result) => '기존 Git 훅 경로를 확인할 수 없습니다 · 원인: git config ' + scope + ' core.hooksPath가 종료 코드 ' + result.status + '로 끝났습니다(' +
  String(result.stderr ?? '').split('\n')[0].slice(0, 200) + '). 다음: git 설정 파일이 읽히는지 확인한 뒤 lubyanka install-hooks <Git 루트>를 다시 실행하세요.';

function configValue(root, scope) {
  const result = command('git', ['config', scope, '--path', '--get', 'core.hooksPath'], root);
  if (![0, 1].includes(result.status)) {
    const failure = messageParts(hooksPathFailure(scope, result));
    throw refusal('HOOKS-PATH-UNREADABLE', 'ENVIRONMENT', `${failure.head}`, { cause: failure.cause, next: failure.next });
  }
  return result.status === 0 ? result.stdout.toString().trim() : null;
}

function entryPaths(root) {
  const entry = fileURLToPath(new URL('./managed.mjs', import.meta.url));
  const mainRoot = mainRootOf(root);
  const inside = [mainRoot, root].map(base => relative(base, entry)).find(path => path && !path.startsWith('..') && !isAbsolute(path)) ?? '';
  return { entry, mainRoot, entryRelative: inside };
}

async function wrappersFor(root, folder, previous, branch) {
  await mkdir(folder, { recursive: true });
  // core.hooksPath may name a file such as /dev/null. Such a clone has no previous hooks.
  const files = !previous ? [] : await readdir(previous).catch(error => {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    return [];
  });
  const where = entryPaths(root);
  const receipt = {};
  for (const name of new Set([...guarded, ...files])) {
    if (!/^[a-z][a-z-]+$/.test(name)) continue;
    const prior = join(previous, name);
    // A file this package wrote is never the previous hook: calling it would start the wrapper again.
    const hasPrior = await executable(prior) && !isWrapperText((await readFile(prior).catch(() => Buffer.alloc(0))).toString());
    const text = guarded.includes(name) ? renderWrapper({ name, branch, prior: hasPrior ? prior : '', node: process.execPath, ...where }) :
      hasPrior ? `#!/bin/sh\nexec ${quote(prior)} "$@"\n` : '';
    if (!text) continue;
    await atomicWrite(join(folder, name), text, 0o755);
    if (guarded.includes(name)) receipt[name] = hash(text);
  }
  return { ...receipt, format: 2 };
}

// True for the shared wrapper folder, the wrapper folder of any working tree, and any folder holding a wrapper this package wrote.
async function packageHooks(root, folder) {
  if (!folder) return false;
  const own = new Set([join(sharedDirectory(root), 'hooks')]);
  for (const row of worktreesOf(root)) {
    if (row.bare || !existsSync(row.path)) continue;
    try { own.add(join(gitText(row.path, ['rev-parse', '--absolute-git-dir']), 'lubyanka', 'hooks')); } catch { /* a working tree Git cannot read has no wrapper folder to name */ }
  }
  if (own.has(resolve(folder))) return true;
  for (const name of guarded) {
    try { if (isWrapperText((await readFile(join(folder, name))).toString())) return true; } catch { /* no such hook */ }
  }
  return false;
}

// What the wrappers on disk say the host's previous hooks were: the folder their previous-hook paths sit in ('' when
// every wrapper names none). Undefined when the folder holds no wrapper of this package.
async function originFromWrappers(folder) {
  const names = await readdir(folder).catch(() => []);
  let found = false, previous = '';
  for (const name of names) {
    let text;
    try { text = (await readFile(join(folder, name))).toString(); } catch { continue; }
    const parsed = parseWrapper(text);
    if (parsed && guarded.includes(parsed.name) && parsed.name === name) {
      found = true;
      if (parsed.prior && isAbsolute(parsed.prior)) previous = previous || dirname(parsed.prior);
      continue;
    }
    // A hook the package passes through to the host's own (`exec '<previous>' "$@"`).
    const passed = text.match(/^#!\/bin\/sh\nexec ('(?:[^']|'\\'')*') "\$@"\n$/u);
    if (passed && isAbsolute(unquote(passed[1]))) previous = previous || dirname(unquote(passed[1]));
  }
  return found ? previous : undefined;
}
export const lostHookOrigin = why => '훅 원본 기록(hook-origin.json)을 ' + why + '. 훅을 연결한 흔적(훅 영수증, 승인 영수증 중 남은 것)이 있는데 패키지가 쓴 훅 래퍼도 없어 호스트가 쓰던 앞선 훅을 알 수 없습니다 · 앞선 훅을 비운 채 다시 연결하지 않습니다. ' +
  '다음: 호스트의 훅 폴더(.git/hooks 또는 core.hooksPath가 가리키던 폴더)가 어디인지 확인한 뒤, 그 폴더를 core.hooksPath로 지정하고 lubyanka install-hooks <Git 루트>를 실행하세요. 호스트의 훅이 원래 없었다면 빈 폴더를 core.hooksPath로 지정한 뒤 같은 명령을 실행하세요.';

// Connects every working tree of the repository: the shared configuration reaches those that exist now and those made later.
async function connectHooks(root, branch) {
  const shared = sharedDirectory(root);
  const target = join(shared, 'hooks');
  const main = mainRootOf(root);
  const base = raw => isAbsolute(raw) ? raw : resolve(main, raw);
  const local = configValue(root, '--local');
  // The host's own hooks are named by the origin record. A record that is gone or cannot be read is rebuilt from the
  // previous-hook path the wrappers on disk hold; with no wrapper either, the state is lost and nothing is guessed.
  let rebuilt = false;
  let recorded = await readFile(join(shared, 'hook-origin.json')).then(text => readFormat('hook-origin', json(text, 'hook-origin.json'), join(shared, 'hook-origin.json')).value.previous, error => {
    if (error.code !== 'ENOENT') throw error;
  }).catch(error => { if (error.code === 'FORMAT_NEWER') throw error; return null; });
  if (recorded === undefined || recorded === null) {
    const why = recorded === null ? '읽을 수 없습니다' : '찾을 수 없습니다';
    recorded = await originFromWrappers(target);
    // A hooks path the host set itself names its hooks, so nothing is lost.
    if (recorded === undefined && !(local && base(local) !== target) && await hookEvidence(root)) {
      const lost = messageParts(lostHookOrigin(why));
      throw refusal('HOOKS-ORIGIN-LOST', 'STATE', `${lost.head}`, { cause: lost.cause, next: lost.next });
    }
    rebuilt = recorded !== undefined;
  }
  const outer = configValue(root, '--global') ?? configValue(root, '--system');
  const own = local ? base(local) : null;
  let previous = own && own !== target ? own : typeof recorded === 'string' && recorded !== target && isAbsolute(recorded) ? recorded :
    outer ? base(outer) : gitText(root, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
  // The folders of this package's own wrappers are never a previous hook: with no record of the host's hooks, there is none.
  if (await packageHooks(root, previous)) previous = '';
  await mkdir(shared, { recursive: true, mode: 0o700 });
  await save(shared, 'hook-origin.json', { previous });
  const receipt = await wrappersFor(root, target, previous, branch);
  // A relative path to the package's own folder is written as the absolute one, so every working tree reads the same place.
  if (own !== target || (local && !isAbsolute(local))) gitText(root, ['config', '--local', 'core.hooksPath', target]);
  await save(shared, 'hook-receipt.json', receipt);

  const perWorktree = command('git', ['config', '--bool', '--get', 'extensions.worktreeConfig'], root);
  const scoped = perWorktree.status === 0 && perWorktree.stdout.toString().trim() === 'true';
  const worktrees = [], skipped = [];
  for (const row of worktreesOf(root)) {
    if (row.bare) continue;
    if (!existsSync(row.path)) { skipped.push({ path: row.path, reason: '작업 트리 폴더가 없습니다' }); continue; }
    const entry = { path: row.path, branch: row.branch, hooks: 'shared', changed: false };
    if (scoped) try {
      const found = command('git', ['-C', row.path, 'config', '--worktree', '--path', '--get', 'core.hooksPath'], row.path);
      const value = found.status === 0 ? found.stdout.toString().trim() : null;
      if (value) {
        const dir = gitText(row.path, ['rev-parse', '--absolute-git-dir']);
        const folder = join(dir, 'lubyanka', 'hooks');
        let keep = null;
        if (value === target) keep = null; // an earlier version set the shared folder for this working tree alone
        else if (value === folder) {
          const origin = await readFile(join(dir, 'lubyanka', 'hook-origin.json')).then(text => readFormat('hook-origin', json(text, 'hook-origin.json'), join(dir, 'lubyanka', 'hook-origin.json')).value.previous, () => null);
          if (typeof origin === 'string' && isAbsolute(origin) && origin !== previous) keep = origin;
        } else keep = value;
        if (keep === null) {
          gitText(row.path, ['config', '--worktree', '--unset', 'core.hooksPath']);
        } else {
          // The host set a hook path for this working tree alone: keep it as the previous hook of a wrapper of its own.
          const ownDir = join(dir, 'lubyanka');
          await mkdir(ownDir, { recursive: true, mode: 0o700 });
          await save(ownDir, 'hook-origin.json', { previous: keep });
          await save(ownDir, 'hook-receipt.json', await wrappersFor(root, folder, keep, branch));
          gitText(row.path, ['config', '--worktree', 'core.hooksPath', folder]);
          entry.hooks = 'own';
        }
        entry.changed = true;
      }
    } catch (error) {
      // One working tree that cannot be reconnected does not stop the others: it stays unguarded and is reported as such.
      entry.hooks = 'unchanged';
      entry.error = error.message.split('\n')[0];
    }
    worktrees.push(entry);
  }
  return { target, previous, worktrees, skipped, ...(rebuilt ? { rebuilt } : {}) };
}

async function tipReceipt(shared, kind, fields) {
  const dir = join(shared, 'tip-acceptances');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const at = new Date().toISOString();
  const what = fields.record ?? 'integration';
  const name = `${at.replace(/[:.]/gu, '-')}-${kind === 'bootstrap' ? 'bootstrap' : what === 'remotes' ? 'remotes' : fields.accepted.slice(0, 12)}.json`;
  const { record, ...rest } = fields;
  await atomicWrite(join(dir, name), JSON.stringify(stamp('tip-acceptance', { kind: what, ...rest, entry: kind === 'bootstrap' ? 'bootstrap' : 'cli', user: userInfo().username, pid: process.pid, at }), null, 2) + '\n', 0o600);
  return name;
}

// The receipt of the shared wrapper folder, or the one a working tree keeps for its own (an earlier version wrote it there).
async function hookReceiptExists(root) {
  const places = [join(sharedDirectory(root), 'hook-receipt.json')];
  for (const row of worktreesOf(root)) {
    if (row.bare || !existsSync(row.path)) continue;
    try { places.push(join(gitText(row.path, ['rev-parse', '--absolute-git-dir']), 'lubyanka', 'hook-receipt.json')); } catch { /* not a readable working tree */ }
  }
  return places.some(place => existsSync(place));
}

// Records on disk without any hook receipt: the receipt was lost, and a command that relies on the hooks stops.
export async function requireHookReceipt(root) {
  if ((await recordsPresent(root)).length && !await hookReceiptExists(root)) {
    const lost = messageParts(lostHookReceipt());
    throw refusal('HOOKS-RECEIPT-LOST', 'STATE', `${lost.head}`, { cause: lost.cause, next: lost.next });
  }
}

const fullHash = /^[a-f0-9]{40,64}$/u;
export async function installHooks(root, options = {}) {
  const directory = stateDir(root);
  const { acceptTip, acceptReleaseTip, acceptRemotes, reason, strict } = options;
  const accepting = acceptTip !== undefined || acceptReleaseTip !== undefined || acceptRemotes === true;
  if (acceptTip !== undefined && !fullHash.test(acceptTip)) throw refusal('HOOKS-ACCEPT-TIP-HASH', 'INPUT', '--accept-tip에는 전체 커밋 해시를 지정하세요.', { cause: SAME, next: 'git rev-parse <통합 브랜치>로 전체 커밋 해시(40자 이상)를 확인해 --accept-tip에 지정하고 다시 실행하세요.' });
  if (acceptReleaseTip !== undefined && !fullHash.test(acceptReleaseTip)) throw refusal('HOOKS-ACCEPT-RELEASE-HASH', 'INPUT', '--accept-release-tip에는 전체 커밋 해시를 지정하세요.', { cause: SAME, next: 'git rev-parse <배포 브랜치>로 전체 커밋 해시(40자 이상)를 확인해 --accept-release-tip에 지정하고 다시 실행하세요.' });
  if (accepting && !String(reason ?? '').trim()) throw refusal('HOOKS-REASON-REQUIRED', 'INPUT', '--accept-tip, --accept-release-tip, --accept-remotes에는 --reason으로 확인한 내용을 한 줄 적어야 합니다.', { cause: SAME, next: '변경 내용을 확인한 뒤 --reason "<확인한 내용>"을 더해 같은 명령을 다시 실행하세요.' });
  if (!accepting && reason !== undefined) throw refusal('HOOKS-REASON-ALONE', 'INPUT', '--reason은 --accept-tip, --accept-release-tip, --accept-remotes와 함께만 씁니다.', { cause: SAME, next: '--reason을 빼거나 받아들일 기록에 맞는 --accept-tip, --accept-release-tip, --accept-remotes 하나를 더해 다시 실행하세요.' });
  await ensureInventory(root);
  return withProjectLock(root,directory, async () => {
    const { config } = await readProject(root);
    const tip=gitText(root, ['rev-parse', '--verify', `refs/heads/${config.integrationBranch}^{commit}`]);
    const warnings=baselineWarnings(root,tip);
    // Read before connecting: connecting writes the receipt this test looks for.
    const hadHooks = await hookEvidence(root);
    const present = await recordsPresent(root);
    // Records on disk without a hook receipt: the receipt was lost. Only a person naming the tip writes it again.
    const receiptLost = present.length > 0 && !await hookReceiptExists(root);
    if (receiptLost && acceptTip === undefined) {
      const message = lostHookReceipt(tip);
      if (strict) {
        const lost = messageParts(message);
        throw refusal('HOOKS-RECEIPT-LOST', 'STATE', `${lost.head}`, { cause: lost.cause, next: lost.next });
      }
      return { status: 'pending', reason: message, pendingRecords: [{ record: 'hook-receipt', current: tip }] };
    }
    const connected = await connectHooks(root, config.integrationBranch);
    if (connected.rebuilt) warnings.push('훅 원본 기록(hook-origin.json)이 없거나 읽을 수 없어, 이미 쓰여 있던 훅 래퍼가 가리키는 호스트의 앞선 훅 폴더로 다시 적었습니다. 호스트의 훅은 그대로 이어서 실행됩니다.');
    await requireHooks(root, directory);
    const shared = sharedDirectory(root);
    const unguarded = await unguardedWorktrees(root);
    const result = { status: 'installed', hooks: connected.target, preserved: true, worktrees: connected.worktrees, ...(connected.skipped.length ? { skipped: connected.skipped } : {}), ...(unguarded.length ? { unguarded } : {}), ...(warnings.length ? { warnings } : {}) };
    // The accepted-tip record moves only here: by a first install, or by a person naming the commit.
    let record = null, lost = null;
    try { record = await integrationRecord(root); }
    catch (error) { if (error.code === 'FORMAT_NEWER') throw error; lost = error.message.split('\n')[0]; }
    const known = Array.isArray(record?.tips) ? record.tips : null;
    // A first install has no hook receipt and none of the three records. Anything less is a lost record.
    const first = !known && !lost && !hadHooks && present.length === 0;
    const pending = [];
    const refuse = message => {
      if (strict) {
        const records = messageParts(message);
        throw refusal('HOOKS-RECORDS-PENDING', 'STATE', `${records.head}`, { cause: records.cause, next: records.next });
      }
      return { ...result, status: 'pending', reason: message, ...(pending.length ? { pendingRecords: pending } : {}) };
    };
    // Check what a person named before anything is written.
    const release = releaseBranchOf(root, tip);
    const releaseNow = release === config.integrationBranch ? null : command('git', ['show-ref', '--verify', '--hash', `refs/heads/${release}`], root);
    const releaseTip = releaseNow?.status === 0 ? releaseNow.stdout.toString().trim() : null;
    if (acceptReleaseTip !== undefined && acceptReleaseTip !== releaseTip) {
      throw refusal('HOOKS-ACCEPT-RELEASE-TIP', 'INPUT', `--accept-release-tip의 커밋이 배포 브랜치(${release})의 지금 끝(${releaseTip ?? '없음'})이 아닙니다.`, {
        cause: SAME, next: `git rev-parse ${release}로 지금 끝을 확인하고, 변경 내용을 본 뒤 그 전체 커밋을 지정해 다시 실행하세요.`,
      });
    }
    if (acceptTip !== undefined && acceptTip !== tip) {
      throw refusal('HOOKS-ACCEPT-TIP', 'INPUT', `--accept-tip의 커밋이 통합 브랜치의 지금 끝(${tip})이 아닙니다.`, {
        cause: SAME, next: `git rev-parse ${config.integrationBranch}로 지금 끝을 확인하고, 변경 내용을 본 뒤 그 전체 커밋을 지정해 다시 실행하세요.`,
      });
    }
    let tipMessage = null;
    if (first) {
      await tipReceipt(shared, 'bootstrap', { branch: config.integrationBranch, previous: [], accepted: tip, commits: [], reason: 'first install' });
      await acceptIntegrationTip(root, tip, undefined);
    } else if (acceptTip !== undefined) {
      if (!known?.includes(tip) || receiptLost) {
        const range = known ? command('git', ['log', '--format=%H%x09%s', '-n', '200', `${known.at(-1)}..${tip}`], root) : { status: 1 };
        const commits = range.status === 0 ? range.stdout.toString().split('\n').filter(Boolean).map(row => ({ commit: row.split('\t')[0], subject: row.split('\t').slice(1).join('\t') })) : [];
        const receipt = await tipReceipt(shared, 'accept', { branch: config.integrationBranch, previous: known ?? [], accepted: tip, commits, reason: reason.trim() });
        await acceptIntegrationTip(root, tip, receipt);
        result.tipAcceptance = { accepted: tip, receipt, reason: reason.trim() };
      }
    } else if (!known) {
      tipMessage = lostTipRecord(tip, lost ? '읽을 수 없습니다(' + lost + ')' : '찾을 수 없습니다');
    } else if (!known.includes(tip)) {
      tipMessage = '통합 브랜치가 검증 훅을 거치지 않고 갱신됐습니다 · 기록 ' + (known.at(-1) ?? '없음').slice(0, 12) + ' · 현재 ' + tip.slice(0, 12) +
        '. 기준은 사람이 커밋을 지정해야 다시 등록됩니다. 변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-tip ' + tip +
        ' --reason "<확인한 내용>"을 실행하세요. 세션과 자동 연결은 이 기준을 옮기지 않습니다.';
    }
    if (tipMessage) pending.push({ record: 'integration-tip', recorded: known?.at(-1) ?? null, current: tip });
    // The release tip and the remote addresses move only by a person naming them, like the integration tip (5-19).
    // Only a first install writes a record that is not there: with hooks linked before, a missing or unreadable record is lost.
    const messages = [];
    if (release !== config.integrationBranch) {
      let held = null, heldLost = null;
      try { held = await releaseRecord(root); }
      catch (error) { if (error.code === 'FORMAT_NEWER') throw error; heldLost = error.message.split('\n')[0]; }
      if (first || (held && held.branch !== release) || (!held && !releaseTip)) await recordReleaseTips(root, release, releaseTip ? [releaseTip] : []);
      else if (!held) {
        if (acceptReleaseTip === releaseTip) {
          const receipt = await tipReceipt(shared, 'accept', { record: 'release', branch: release, previous: [], accepted: releaseTip, commits: [], reason: reason.trim() });
          await recordReleaseTips(root, release, [releaseTip]);
          result.releaseTipAcceptance = { accepted: releaseTip, receipt, reason: reason.trim() };
        } else {
          pending.push({ record: 'release-tip', branch: release, recorded: null, current: releaseTip });
          messages.push(lostReleaseRecord(release, releaseTip, heldLost ? '읽을 수 없습니다(' + heldLost + ')' : '찾을 수 없습니다'));
        }
      } else if (releaseTip && !held.tips.includes(releaseTip)) {
        if (acceptReleaseTip === releaseTip) {
          const receipt = await tipReceipt(shared, 'accept', { record: 'release', branch: release, previous: held.tips, accepted: releaseTip, commits: [], reason: reason.trim() });
          await recordReleaseTips(root, release, [releaseTip]);
          result.releaseTipAcceptance = { accepted: releaseTip, receipt, reason: reason.trim() };
        } else {
          pending.push({ record: 'release-tip', branch: release, recorded: held.tips.at(-1) ?? null, current: releaseTip });
          messages.push('배포 브랜치(' + release + ')가 검증 훅을 거치지 않고 갱신됐습니다 · 기록 ' + (held.tips.at(-1) ?? '없음').slice(0, 12) + ' · 현재 ' + releaseTip.slice(0, 12) +
            '. 변경 내용을 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-release-tip ' + releaseTip + ' --reason "<확인한 내용>"을 실행하세요.');
        }
      }
    }
    const remotesNow = currentRemotes(root);
    let remotesHeld = null, remotesLost = null;
    try { remotesHeld = await recordedRemotes(root); }
    catch (error) { if (error.code === 'FORMAT_NEWER') throw error; remotesLost = error.message.split('\n')[0]; }
    const differs = remotesHeld && [...new Set([...Object.keys(remotesHeld), ...Object.keys(remotesNow)])].filter(name => remotesHeld[name] !== remotesNow[name]);
    if (first) await recordRemotes(root);
    else if (!remotesHeld) {
      if (acceptRemotes === true) {
        const receipt = await tipReceipt(shared, 'accept', { record: 'remotes', previous: {}, accepted: remotesNow, commits: [], reason: reason.trim() });
        await recordRemotes(root);
        result.remotesAcceptance = { receipt, reason: reason.trim(), changed: Object.keys(remotesNow) };
      } else {
        pending.push({ record: 'remotes', changed: Object.keys(remotesNow).map(name => ({ remote: name, recorded: null, current: remotesNow[name] })) });
        messages.push(lostRemotesRecord(remotesLost ? '읽을 수 없습니다(' + remotesLost + ')' : '찾을 수 없습니다'));
      }
    } else if (differs.length) {
      if (acceptRemotes === true) {
        const receipt = await tipReceipt(shared, 'accept', { record: 'remotes', previous: remotesHeld, accepted: remotesNow, commits: [], reason: reason.trim() });
        await recordRemotes(root);
        result.remotesAcceptance = { receipt, reason: reason.trim(), changed: differs };
      } else {
        pending.push({ record: 'remotes', changed: differs.map(name => ({ remote: name, recorded: remotesHeld[name] ?? null, current: remotesNow[name] ?? null })) });
        messages.push('원격 주소가 설치 때의 기록과 다릅니다 · ' + differs.join(', ') + '. 원격이 가리키는 곳이 통합 브랜치의 신뢰 근거라서 사람이 확인해야 옮겨집니다. 주소를 확인한 뒤 터미널에서 lubyanka install-hooks <Git 루트> --accept-remotes --reason "<확인한 내용>"을 실행하세요.');
      }
    }
    if (tipMessage) messages.unshift(tipMessage);
    if (messages.length) return refuse(messages.join('\n'));
    return result;
  });
}

// H-4: before any other command, repair what 0.14.7 left and connect working trees it did not reach.
// It writes hook files and Git settings only. It never writes the accepted-tip record, remote addresses or task state.
export async function ensureConnected(root, { strict = false } = {}) {
  await ensureInventory(root);
  try {
    const shared = sharedDirectory(root);
    if (!existsSync(join(shared, 'integration-tip.json'))) return [];
    // A lost receipt is not written again by a reconnect: only install-hooks --accept-tip does that.
    if (!await hookReceiptExists(root)) {
      const lost = messageParts(lostHookReceipt(gitText(root, ['rev-parse', '--verify', 'refs/heads/' + (await readProject(root)).config.integrationBranch + '^{commit}'])));
      throw refusal('HOOKS-RECEIPT-LOST', 'STATE', `${lost.head}`, { cause: lost.cause, next: lost.next });
    }
    const target = join(shared, 'hooks');
    const configured = command('git', ['config', '--path', '--get', 'core.hooksPath'], root);
    const value = configured.status === 0 ? configured.stdout.toString().trim() : '';
    const directory = stateDir(root);
    for (const folder of new Set([value === join(directory, 'hooks') ? value : null, target].filter(Boolean))) await repairWrappers(root, folder);
    const local = configValue(root, '--local');
    const complete = existsSync(join(shared, 'hook-receipt.json')) && existsSync(join(target, 'pre-commit'));
    // A host that sets a hook path for one working tree after installation takes that tree out of the guard.
    const stray = (await unguardedWorktrees(root)).length > 0;
    if ((local ? resolve(mainRootOf(root), local) : null) !== target || !complete || stray) {
      const { config } = await readProject(root);
      await withProjectLock(root, directory, () => connectHooks(root, config.integrationBranch));
    }
    return await unguardedWorktrees(root);
  } catch (error) {
    if (strict) throw error;
    console.error('lubyanka: 훅 자동 연결을 건너뜁니다 · 원인: ' + error.message.split('\n')[0]);
    return [];
  }
}

// Working trees whose effective hooks path is neither the shared wrapper folder nor the wrapper folder of that
// working tree itself. A commit or a branch update made there reaches no judging hook.
export async function unguardedWorktrees(root) {
  const target = join(sharedDirectory(root), 'hooks');
  const rows = [];
  for (const row of worktreesOf(root)) {
    if (row.bare || !existsSync(row.path)) continue;
    const found = command('git', ['-C', row.path, 'config', '--path', '--get', 'core.hooksPath'], row.path);
    const raw = found.status === 0 ? found.stdout.toString().trim() : '';
    const value = raw ? (isAbsolute(raw) ? raw : resolve(row.path, raw)) : '';
    if (value === target) continue;
    const own = join(gitText(row.path, ['rev-parse', '--absolute-git-dir']), 'lubyanka', 'hooks');
    if (value === own) {
      try { await receiptMatches(own); continue; } catch { /* a wrapper that no longer matches its receipt guards nothing */ }
    }
    rows.push({ path: row.path, branch: row.branch, reason: value ? '훅 경로가 ' + value + '입니다. 패키지의 훅 폴더가 아닙니다' : '훅 경로가 설정되지 않았습니다' });
  }
  return rows;
}

// Rewrites a format 1 wrapper, or a format 2 wrapper whose recorded Node is gone, with the Node and entry running now.
// A file that no longer matches its receipt was edited by hand: only install-hooks rewrites it.
async function repairWrappers(root, folder) {
  const receiptPath = join(folder, '..', 'hook-receipt.json');
  let receipt;
  try { receipt = readFormat('hook-receipt', json(await readFile(receiptPath), 'Git 훅'), receiptPath).value; }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const where = entryPaths(root);
  let changed = false;
  for (const name of guarded) {
    if (!receipt[name]) continue;
    let text;
    try { text = (await readRegularFile(join(folder, name), name)).content.toString(); }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) continue; throw error; }
    if (hash(text) !== receipt[name]) continue;
    const found = parseWrapper(text);
    if (!found || found.name !== name || (found.format === 2 && await executable(found.node))) continue;
    const next = renderWrapper({ name, branch: found.branch, prior: found.prior, node: process.execPath, ...where });
    await atomicWrite(join(folder, name), next, 0o755);
    receipt[name] = hash(next);
    changed = true;
  }
  if (changed) await save(dirname(receiptPath), 'hook-receipt.json', { ...receipt, format: 2 });
}

// A session reconnects what it finds and reports a tip it does not recognise. It writes no record.
export async function sessionHooks(root) {
  const directory = stateDir(root);
  const { config } = await readProject(root);
  if (!existsSync(join(sharedDirectory(root), 'integration-tip.json'))) await installHooks(root, { strict: true });
  else {
    await ensureConnected(root, { strict: true });
    await checkIntegrationTip(root, gitText(root, ['rev-parse', '--verify', `refs/heads/${config.integrationBranch}^{commit}`]));
    await checkRemotesRecord(root);
  }
  await requireHooks(root, directory);
}

// The warnings use the configuration and policies committed on the integration branch.
function baselineWarnings(root,tip) {
  const committed = name => {
    const shown=command('git',['show',`${tip}:${name}`],root,{env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1'}});
    if (shown.status===0) {
      try { return JSON.parse(shown.stdout); } catch { return undefined; }
    }
  };
  const baseline=committed(configName) ?? {};
  const warnings=toolFolderProblems(baseline);
  const folder=behaviorFolder(baseline);
  // The hash probe can match only wildcards, so a matching pattern blocks all generated names.
  const generated=folder+'/'+ '\0'.repeat(20)+'.md';
  const blocked=[baseline.containment?.hidden_paths,...policyFiles.map(name=>committed(name)?.protected_paths)];
  if (blocked.some(patterns=>Array.isArray(patterns) && patterns.some(pattern=>{
    try { return protectedPath(pattern,generated); } catch { return false; }
  }))) warnings.push('동작 문서 폴더 '+folder+'가 보호·숨김 경로와 겹칩니다. 관할 제품 문서가 없는 파일을 쓰는 과업은 예심에서 거부됩니다. behaviorDocuments에 다른 폴더를 지정하거나 productDocuments[].governs에 해당 파일을 등록하세요.');
  return warnings;
}
