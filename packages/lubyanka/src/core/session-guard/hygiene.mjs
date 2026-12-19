import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitText } from '../shared/lab.mjs';
import { runGit } from '../shared/git.mjs';
import { hostConfig } from './config.mjs';
import { isDeploy, isMerge, isPush, turnActions } from './shell.mjs';

// A push, merge or deploy of this repository that went through in this turn.
export function changedRemote(toolUses, ctx) {
  return turnActions(toolUses, ctx).some(action => isPush(action, ctx) || isMerge(action, ctx) || isDeploy(action, ctx));
}

export function commonDir(root) {
  return resolve(root, gitText(root, ['rev-parse', '--git-common-dir']));
}

// A failed Git call is skipped with one line on stderr; a missing ref is no failure.
function attempt(action, label) {
  try { return action(); } catch (error) {
    if (label) process.stderr.write(`세션 감시 경고: ${label}을 읽지 못해 건너뛴다 · ${String(error?.message ?? error).split('\n')[0]}\n`);
    return undefined;
  }
}

export function worktrees(root) {
  const text = attempt(() => gitText(root, ['worktree', 'list', '--porcelain']), '작업 트리 목록') ?? '';
  return text.split(/\n\n+/u).filter(Boolean).map(block => {
    const lines = block.split('\n');
    const path = lines.find(line => line.startsWith('worktree '))?.slice(9);
    const branch = lines.find(line => line.startsWith('branch '))?.slice(7);
    const head = lines.find(line => line.startsWith('HEAD '))?.slice(5);
    return { path, ref: branch, branch: branch?.replace(/^refs\/heads\//u, '') ?? (lines.includes('bare') ? '(bare)' : '(분리된 HEAD)'), head };
  }).filter(entry => entry.path);
}

function stashes(root) {
  const file = attempt(() => join(commonDir(root), 'logs', 'refs', 'stash'), '공용 Git 폴더');
  if (!file || !existsSync(file)) return [];
  const lines = attempt(() => readFileSync(file, 'utf8').split('\n').filter(Boolean), '스태시 기록') ?? [];
  return lines.map((line, index) => ({ sha: line.split(' ')[1], number: lines.length - 1 - index, detail: line.split('\t').slice(1).join('\t') })).reverse();
}

const resolveRef = (root, ref) => attempt(() => gitText(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]));
const contains = (root, ancestor, tip) => attempt(() => runGit(root, ['merge-base', '--is-ancestor', ancestor, tip]).status) === 0;

// Whether this commit is already part of the integration or the release branch.
function merged(root, commit, names) {
  if (!commit) return false;
  return names.some(name => [`refs/heads/${name}`, `refs/remotes/origin/${name}`].some(ref => {
    const tip = resolveRef(root, ref);
    return tip && contains(root, commit, tip);
  }));
}

const shq = text => `'${String(text).replaceAll("'", `'\\''`)}'`;

// The commits a reflog records as made on this branch or HEAD (messages starting with `commit`), as their new SHAs.
function committed(file) {
  const lines = attempt(() => readFileSync(file, 'utf8').split('\n').filter(Boolean));
  if (!lines) return undefined;
  const message = line => line.split('\t')[1] ?? '';
  const own = lines.some(line => /^commit/u.test(message(line)));
  // A rebase or cherry-pick rewrites the branch's own commits: they count once the branch has made any.
  const kept = own ? /^(?:commit|rebase|cherry-pick)/u : /^commit/u;
  return { count: lines.length, shas: lines.filter(line => kept.test(message(line))).map(line => line.split(' ')[1]) };
}

// A worktree counts as merged when its tip is in the integration or release branch and a commit made on it is too.
// A branch that was only created, fast-forwarded or reset to them holds no work of its own. Without a reflog the tip decides.
function workMerged(root, tree, names) {
  const tip = tree.head ?? resolveRef(tree.path, 'HEAD');
  if (!merged(root, tip, names)) return false;
  let file;
  if (tree.ref) file = attempt(() => join(commonDir(root), 'logs', 'refs', 'heads', ...tree.branch.split('/')));
  else {
    const pointer = attempt(() => readFileSync(join(tree.path, '.git'), 'utf8').match(/^gitdir:\s*(.+)$/mu)?.[1]);
    file = pointer && join(resolve(tree.path, pointer.trim()), 'logs', 'HEAD');
  }
  if (!file || !existsSync(file)) return true;
  const log = committed(file);
  if (!log || (!tree.ref && log.count < 2)) return !log;
  return log.shas.some(sha => merged(root, sha, names));
}

function behindRemote(root, name) {
  const local = resolveRef(root, `refs/heads/${name}`);
  if (!local) return undefined;
  let remotes = [];
  const upstream = resolveRef(root, `refs/heads/${name}@{upstream}`);
  const upstreamName = upstream && attempt(() => gitText(root, ['rev-parse', '--symbolic-full-name', `refs/heads/${name}@{upstream}`]));
  if (upstream && upstreamName) remotes = [{ ref: upstreamName, tip: upstream }];
  else {
    const refs = attempt(() => gitText(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes']), '원격 참조') ?? '';
    remotes = refs.split('\n').filter(ref => ref.endsWith('/' + name) && ref.split('/').length === 4).map(ref => ({ ref, tip: resolveRef(root, ref) })).filter(entry => entry.tip);
  }
  for (const remote of remotes) if (remote.tip !== local && !contains(root, remote.tip, local)) return remote.ref;
  return undefined;
}

// -> [{ kind, id, detail, command }]
export function leftovers(root, { cwd } = {}) {
  const found = [], trees = worktrees(root), { integrationBranch, releaseBranch } = hostConfig(root);
  const names = [...new Set([integrationBranch, releaseBranch])];
  const [main, ...others] = trees;
  const tidy = [];
  for (const tree of others) {
    if (names.includes(tree.branch)) continue;
    if (!workMerged(root, tree, names)) continue;
    tidy.push(tree);
    const ignored = attempt(() => gitText(tree.path, ['status', '--porcelain=v1', '--ignored']), `${tree.path}의 무시 대상`);
    const hidden = ignored ? ignored.split('\n').filter(line => line.startsWith('!! ')).length : 0;
    const remove = tree.ref ? `git worktree remove ${shq(tree.path)} && git branch -d ${shq(tree.branch)}` : `git worktree remove ${shq(tree.path)}`;
    found.push({ kind: 'worktree', id: tree.path, detail: `병합된 브랜치 ${tree.branch}의 작업 트리${hidden ? ` · 무시 대상 항목 ${hidden}개` : ''}`,
      command: `git -C ${shq(tree.path)} status --short --ignored 로 무시 대상 파일까지 보고 남길 것은 옮긴 뒤 ${remove}` });
  }
  for (const tree of [main, ...tidy].filter(Boolean)) {
    const status = attempt(() => gitText(tree.path, ['status', '--porcelain=v1', '--untracked-files=all']), `${tree.path}의 상태`);
    const count = status ? status.split('\n').filter(Boolean).length : 0;
    if (!count) continue;
    found.push({ kind: 'dirty', id: tree.path, detail: `미커밋 ${count}줄`,
      command: `git -C ${shq(tree.path)} status --short 로 본다. 이 세션이 만든 변경이면 그 작업의 브랜치(통합·배포 브랜치가 아닌 것)에 파일을 골라 커밋해 올리고, 다른 세션의 작업이거나 정할 수 없으면 leftovers.json에 남길 이유를 적는다. 비밀 파일은 커밋하지 않고, 폴더의 브랜치를 바꾸지 않는다` });
  }
  for (const stash of stashes(root)) {
    // A stash commit that a remote-tracking branch reaches is kept on the remote.
    if (attempt(() => gitText(root, ['for-each-ref', '--contains', stash.sha, '--format=%(refname)', 'refs/remotes']), `${stash.sha.slice(0, 8)}의 원격 보존 여부`)) continue;
    const keep = shq('keep/stash-' + stash.sha.slice(0, 8)), at = `'stash@{${stash.number}}'`;
    const withNew = Boolean(attempt(() => gitText(root, ['rev-parse', '--verify', '-q', `${stash.sha}^3`])));
    found.push({ kind: 'stash', id: stash.sha, detail: `stash@{${stash.number}} ${stash.detail}${withNew ? ' · 추적되지 않은 파일 포함' : ''}`,
      command: withNew
        ? `git stash show -p --include-untracked ${at} 로 보고, 추적되지 않은 파일이 든 stash는 원격에 올리지 말고 leftovers.json에 남길 이유를 적는다 (SHA ${stash.sha})`
        : `git stash show -p --include-untracked ${at} 로 보고, 내용에 비밀 파일이 있으면 올리지 말고 leftovers.json에 적는다. 남길 변경이면 git branch ${keep} ${stash.sha} && git push -u origin ${keep} 로 보존하거나 leftovers.json에 적는다 (SHA ${stash.sha})` });
  }
  if (attempt(() => gitText(root, ['remote']), '원격 목록')) {
    const checked = new Set(names.map(name => `refs/heads/${name}`));
    if (main?.ref) checked.add(main.ref);
    for (const tree of tidy) if (tree.ref) checked.add(tree.ref);
    const here = cwd && trees.filter(tree => cwd === tree.path || cwd.startsWith(tree.path + '/')).sort((a, b) => b.path.length - a.path.length)[0];
    if (here?.ref) checked.add(here.ref);
    for (const ref of checked) {
      if (!resolveRef(root, ref)) continue;
      const count = Number(attempt(() => gitText(root, ['rev-list', '--count', ref, '--not', '--remotes']), `${ref}의 원격 대조`) ?? 0);
      const branch = ref.replace(/^refs\/heads\//u, '');
      if (count) found.push({ kind: 'unpushed', id: branch, detail: `원격에 없는 커밋 ${count}개`, command: `git push origin ${shq(branch)}` });
    }
  }
  for (const name of names) {
    const remote = behindRemote(root, name);
    if (!remote) continue;
    const short = remote.replace(/^refs\/remotes\//u, ''), out = trees.find(tree => tree.branch === name);
    const command = out ? `git fetch 뒤 git -C ${shq(out.path)} merge --ff-only ${shq(remote)}`
      : `git fetch ${shq(short.split('/')[0])} ${shq(`${name}:${name}`)}`;
    found.push({ kind: 'behind', id: name, detail: `로컬 ${name}이 ${short}의 끝을 포함하지 않음`, command });
  }
  return found;
}

const filled = value => typeof value === 'string' && value.trim() !== '';
const furthest = 180 * 86_400_000;

// The time a record promises to remove its leftover by; NaN when it is no real ISO date.
// A date alone runs to 23:59:59 of that local day.
export function deadline(value) {
  if (!filled(value)) return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/u.exec(value.trim());
  if (!match) return NaN;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return NaN;
  if (match[4] === undefined) return new Date(year, month - 1, day, 23, 59, 59).getTime();
  return Date.parse(value.trim());
}

function records(root) {
  const file = attempt(() => join(commonDir(root), 'lubyanka', 'leftovers.json'));
  if (!file || !existsSync(file)) return [];
  const parsed = attempt(() => JSON.parse(readFileSync(file, 'utf8')), 'leftovers.json');
  return Array.isArray(parsed?.items) ? parsed.items.filter(item => item && filled(item.kind) && filled(item.id) && filled(item.reason) && filled(item.removeWhen) && filled(item.removeBy)) : [];
}

// The leftovers with no valid record. A record with a past, too distant (over 180 days) or unreal date does not count and is named so.
export function unexplained(root, { now = Date.now(), cwd } = {}) {
  const items = records(root), open = [];
  for (const item of leftovers(root, { cwd })) {
    const matching = items.filter(entry => entry.kind === item.kind && entry.id === item.id);
    const times = matching.map(entry => deadline(entry.removeBy));
    if (times.some(time => time > now && time - now <= furthest)) continue;
    if (!matching.length) { open.push(item); continue; }
    const why = times.some(time => time - now > furthest) ? '기한이 너무 먼 기록' : times.some(time => time <= now) ? '기한이 지난 기록' : 'removeBy가 ISO 날짜가 아닌 기록';
    open.push({ ...item, detail: `${item.detail} · ${why}` });
  }
  return open;
}
