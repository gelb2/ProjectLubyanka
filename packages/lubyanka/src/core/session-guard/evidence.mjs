import { hostConfig } from './config.mjs';
import { isDeploy, isDeployStatus, isFetch, isGit, isMerge, isPush, isTest, turnActions } from './shell.mjs';

const kinds = ['deploy', 'merge', 'push', 'commit', 'test', 'cleanup', 'absence'];
const searchNames = new Set(['Grep', 'Glob', 'Read', 'WebFetch', 'WebSearch']);
const longestPattern = 200;

const guidance = {
  deploy: ['같은 턴에 배포 명령과 배포 상태 확인(성공한 Bash)이 없다.', '배포 상태 확인 명령(배포 도구의 상태·기록 조회, 운영 주소 curl -sI)을 실행한다'],
  deployProgress: ['같은 턴에 배포 명령이나 배포 상태를 보는 명령(vercel inspect, gh run view 따위)이 없다.', 'vercel inspect <배포 주소> 또는 gh run view'],
  merge: ['같은 턴에 병합 명령이나 병합 확인(성공한 Bash)이 없다.', 'git branch --merged <통합 브랜치>'],
  push: ['같은 턴에 이 저장소의 git push 성공이나 원격 끝 확인이 없다.', 'git ls-remote origin'],
  commit: ['같은 턴에 이 저장소의 git commit 성공이나 커밋 확인이 없다.', 'git log -1 --stat'],
  test: ['같은 턴에 시험 명령 성공이 없다(|| 로 실패를 덮은 시험은 세지 않는다).', '이 프로젝트의 시험 명령을 실행하고 통과 요약이 보이게 하라'],
  cleanup: ['같은 턴에 git worktree list, git status, git stash list 실행이 셋 다 없다.', 'git worktree list && git status --short && git stash list'],
  absence: ['같은 턴에 검색·열기 도구나 명령 실행이 없다.', 'grep -rn <대상> . 또는 Read·WebFetch로 직접 확인'],
};

// The host's rules from the integration branch. A malformed entry is ignored with a warning.
export function loadPolicy(root) {
  const policy = { claims: new Map(), warnings: [] };
  const list = hostConfig(root).config.sessionGuard?.claims;
  if (list === undefined) return policy;
  if (!Array.isArray(list)) { policy.warnings.push('sessionGuard.claims는 배열이어야 한다.'); return policy; }
  list.forEach((entry, index) => {
    const ignored = () => { policy.warnings.push(`sessionGuard.claims[${index}] 형식이 틀렸거나 정규식이 ${longestPattern}자를 넘어 무시한다.`); };
    if (!entry || !kinds.includes(entry.kind) || !Array.isArray(entry.evidence) || !entry.evidence.length ||
        entry.evidence.some(source => typeof source !== 'string' || !source || source.length > longestPattern) ||
        (entry.need !== undefined && typeof entry.need !== 'string') || (entry.run !== undefined && typeof entry.run !== 'string')) return ignored();
    try {
      policy.claims.set(entry.kind, { evidence: entry.evidence.map(source => new RegExp(source, 'i')),
        need: entry.need ?? `호스트 규칙 ${entry.kind}에 맞는 명령 성공이 없다.`, run: entry.run ?? '호스트 규칙의 증거 명령' });
    } catch { ignored(); }
  });
  return policy;
}

// ctx: { root, cwd, trees } tells which commands ran in this repository. -> { ok, need, run }
export function evidenceFor(kind, toolUses, policy, claim = {}, ctx) {
  const done = turnActions(toolUses, ctx);
  const any = test => done.some(test);
  const host = policy?.claims?.get(kind);
  if (host) {
    const ok = any(action => !action.inert && !action.orFollowed && host.evidence.some(pattern => pattern.test(action.raw)));
    return ok ? { ok } : { ok, need: host.need, run: host.run };
  }
  let ok, key = kind;
  if (kind === 'deploy') {
    const run = any(action => isDeploy(action, ctx)), status = any(action => isDeployStatus(action, ctx));
    if (claim.progressive) { key = 'deployProgress'; ok = run || status; }
    else ok = run && (status || any(isFetch));
  } else if (kind === 'merge') {
    ok = any(action => isMerge(action, ctx)) || any(action => (action.program === 'gh' && action.words[1] === 'pr' && action.words[2] === 'view' && action.words.some(word => /merged|state/u.test(word)) && !action.words.some((word, i) => ['-R', '--repo'].includes(word) && ctx?.repoName && action.words[i + 1]?.toLowerCase() !== ctx.repoName.toLowerCase())) ||
      (isGit(action, 'log', ctx) && action.args.includes('--merges')) || (isGit(action, 'branch', ctx) && action.args.includes('--merged')));
  } else if (kind === 'push') {
    ok = any(action => isPush(action, ctx)) || any(action => isGit(action, 'ls-remote', ctx) ||
      ((isGit(action, 'log', ctx) || isGit(action, 'rev-list', ctx)) && action.args.some(arg => /(?:^|\.\.|\s)origin\//u.test(arg))));
  } else if (kind === 'commit') {
    ok = any(action => isGit(action, 'commit', ctx) && !action.args.includes('--dry-run')) || any(action => isGit(action, 'log', ctx) || isGit(action, 'show', ctx));
  } else if (kind === 'test') ok = any(isTest);
  else if (kind === 'cleanup') {
    ok = any(action => isGit(action, 'worktree', ctx) && action.args[0] === 'list') && any(action => isGit(action, 'status', ctx)) &&
      any(action => isGit(action, 'stash', ctx) && action.args[0] === 'list');
  } else if (kind === 'absence') {
    ok = (toolUses ?? []).some(use => searchNames.has(use.name) || use.name === 'Bash');
  } else ok = true;
  return ok ? { ok } : { ok, need: guidance[key]?.[0], run: guidance[key]?.[1] };
}
