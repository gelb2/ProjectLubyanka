import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findClaims } from './src/core/session-guard/claims.mjs';
import { guardInstall } from './src/core/session-guard/install.mjs';
import { onEvent } from './src/core/session-guard/guard.mjs';
import { readTurn } from './src/core/session-guard/transcript.mjs';

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });

const now = Date.UTC(2026, 11, 20, 12);
const made = [];
let counter = 0;
after(async () => { for (const path of made) await rm(path, { recursive: true, force: true }); });

async function temp() {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'sg-')));
  made.push(path);
  return path;
}

function git(cwd, ...args) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
}

// A repository on develop with a bare origin.
async function repo({ config } = {}) {
  const base = await temp(), root = join(base, 'repo'), origin = join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'init', '-q', '-b', 'develop', root);
  await writeFile(join(root, 'a.txt'), 'a\n');
  if (config) await writeFile(join(root, 'lubyanka.json'), JSON.stringify(config));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', '-u', 'origin', 'develop');
  git(root, 'branch', 'main');
  const recorded = join(root, '.git', 'lubyanka', 'session-guard');
  await mkdir(recorded, { recursive: true });
  await writeFile(join(recorded, 'config.json'), JSON.stringify({ integrationBranch: 'develop', releaseBranch: 'main' }));
  return { base, root, origin };
}

const user = text => ({ type: 'user', isSidechain: false, message: { role: 'user', content: text } });
const say = text => ({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text }] } });
function tool(name, input, { error = false, output = 'ok' } = {}) {
  const id = 'toolu_' + (++counter);
  return [{ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, ...(error ? { is_error: true } : {}) }] } }];
}
const bash = (command, options) => tool('Bash', { command }, options);

async function transcript(dir, records, extraLines = []) {
  const path = join(dir, `t${++counter}.jsonl`);
  await writeFile(path, [...records.flat().map(record => JSON.stringify(record)), ...extraLines].join('\n') + '\n');
  return path;
}

async function stop(root, records, session = 's' + ++counter, active = false, cwd = root) {
  const path = await transcript(await temp(), records);
  return onEvent({ session_id: session, transcript_path: path, cwd, hook_event_name: 'Stop', stop_hook_active: active }, root, { now });
}

test('a progress claim without any tool run is blocked and quotes the sentence; a status check passes', async () => {
  const { root } = await repo();
  const answer = await stop(root, [user('배포 상태는?'), say('Vercel에 배포되는 중입니다.')]);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /^세션 감시:/u);
  assert.ok(answer.reason.includes('Vercel에 배포되는 중입니다.'));
  assert.match(answer.reason, /확인 명령을 실행하거나 문장을 실제 상태로 고친 뒤 끝내라\.$/u);
  assert.deepEqual(await stop(root, [user('배포 상태는?'), bash('vercel inspect https://x.vercel.app'), say('Vercel에 배포되는 중입니다.')]), {});
});

test('a commit-and-push claim needs both a commit and a push in the same turn', async () => {
  const { root } = await repo();
  const said = say('전부 커밋해서 GitHub에 올렸습니다.');
  const blocked = await stop(root, [user('올려'), said]);
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /커밋/u);
  assert.match(blocked.reason, /원격 반영/u);
  assert.deepEqual(await stop(root, [user('올려'), bash('git commit -m x'), bash('git push origin develop'), said]), {});
  const failed = await stop(root, [user('올려'), bash('git commit -m x'), bash('git push origin develop', { error: true }), said]);
  assert.equal(failed.decision, 'block');
  assert.match(failed.reason, /원격 반영/u);
  assert.doesNotMatch(failed.reason, /\(커밋\)/u);
});

test('an absence claim needs a search or open tool in the turn', async () => {
  const { root } = await repo();
  const said = say('내려받기 단추가 없습니다.');
  assert.equal((await stop(root, [user('확인'), said])).decision, 'block');
  assert.deepEqual(await stop(root, [user('확인'), tool('WebFetch', { url: 'https://example.com' }), said]), {});
  assert.deepEqual(await stop(root, [user('확인'), say('도구가 오류: no such file 을 냈다. 그 파일은 없습니다.')]), {});
});

test('plans, questions, negations, conditions and quoted words are not claims', async () => {
  const { root } = await repo();
  for (const text of ['배포할까요?', '커밋하겠습니다.', '아직 병합하지 않았습니다.', '"배포했다"고 하셨는데 확인하겠습니다.', '시험이 통과하면 병합한다.',
    'I will deploy it.', 'Tests did not pass yet.']) {
    assert.deepEqual(findClaims(text), [], text);
    assert.deepEqual(await stop(root, [user('x'), say(text)]), {}, text);
  }
  assert.deepEqual(findClaims('배포했다. 또 배포했다.').map(claim => claim.kind), ['deploy']);
  assert.deepEqual(findClaims('```\n배포했다\n```').map(claim => claim.kind), []);
});

test('evidence of an earlier turn does not count', async () => {
  const { root } = await repo();
  const answer = await stop(root, [user('먼저'), bash('git push origin develop'), say('끝.'), user('이번'), say('GitHub에 올렸습니다.')]);
  assert.equal(answer.decision, 'block');
  assert.deepEqual(await stop(root, [user('먼저'), say('끝.'), user('이번'), bash('git push origin develop'), say('GitHub에 올렸습니다.')]), {});
});

test('the turn ignores meta, sidechain, system-tag and tool-result user records and reads a large file from its end', async () => {
  const dir = await temp();
  const old = Array.from({ length: 3000 }, (_, i) => say('옛 기록 ' + i + ' '.repeat(400)));
  const path = await transcript(dir, [user('옛 질문'), ...old, user('진짜 질문'),
    { type: 'user', isMeta: true, message: { content: '메타' } },
    { type: 'user', message: { content: '<system-reminder>알림</system-reminder>' } },
    { type: 'attachment', attachment: {} },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: '곁가지' }] } },
    bash('git status'), say('첫째'), say('둘째')], ['{깨진 줄', '']);
  const turn = readTurn(path);
  assert.equal(turn.userText, '진짜 질문');
  assert.equal(turn.finalText, '둘째');
  assert.deepEqual(turn.assistantTexts, ['첫째', '둘째']);
  assert.equal(turn.toolCount, 1);
  assert.deepEqual(turn.toolUses[0].result, { isError: false, text: 'ok' });
  assert.equal(readTurn(join(dir, 'none.jsonl')), null);
});

test('a missing transcript or broken lines never throw', async () => {
  const { root } = await repo();
  assert.deepEqual(onEvent({ session_id: 'a', hook_event_name: 'Stop', cwd: root }, root), {});
  assert.deepEqual(onEvent({ session_id: 'a', transcript_path: '/nonexistent/x.jsonl', hook_event_name: 'Stop' }, root), {});
  assert.deepEqual(onEvent({ hook_event_name: 'UserPromptSubmit' }, root), {});
  const path = join(await temp(), 'broken.jsonl');
  await writeFile(path, '{깨짐\n' + JSON.stringify(user('x')) + '\n{또 깨짐\n' + JSON.stringify(say('GitHub에 올렸습니다.')) + '\n{끝');
  assert.equal(onEvent({ session_id: 'b', transcript_path: path, hook_event_name: 'Stop' }, root).decision, 'block');
  assert.deepEqual(onEvent({ session_id: 'c', transcript_path: path, hook_event_name: 'Stop' }, '/nonexistent/repo'), {});
});

test('hygiene: a worktree left after a push blocks until removed or explained', async () => {
  const { base, root } = await repo();
  const wt = join(base, 'wt');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/x', wt);
  await writeFile(join(wt, 'b.txt'), 'b\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'b');
  git(root, 'merge', '-q', '--ff-only', 'feat/x');
  git(root, 'push', '-q', 'origin', 'develop');
  const turn = [user('올려'), bash('git push origin develop'), say('완료.')];
  const blocked = await stop(root, turn);
  assert.equal(blocked.decision, 'block');
  assert.ok(blocked.reason.includes(wt));
  assert.match(blocked.reason, /leftovers\.json/u);
  const common = join(root, '.git');
  const record = reason => writeFile(join(common, 'lubyanka', 'leftovers.json'),
    JSON.stringify({ items: [{ kind: 'worktree', id: wt, reason, removeWhen: 'develop에 병합된 뒤', removeBy: '2026-12-31' }] }));
  await mkdir(join(common, 'lubyanka'), { recursive: true });
  await record('');
  assert.equal((await stop(root, turn)).decision, 'block');
  await record('다음 작업에 쓴다');
  assert.deepEqual(await stop(root, turn), {});
  await rm(join(common, 'lubyanka', 'leftovers.json'));
  git(root, 'worktree', 'remove', wt);
  assert.deepEqual(await stop(root, turn), {});
});

test('hygiene: a stash blocks after a push; without a push, merge or deploy it is not looked at', async () => {
  const { root } = await repo();
  await writeFile(join(root, 'a.txt'), 'changed\n');
  git(root, 'stash', 'push', '-q', '-m', '임시');
  const blocked = await stop(root, [user('x'), bash('git push origin develop'), say('완료.')]);
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /stash@\{0\}/u);
  assert.deepEqual(await stop(root, [user('x'), bash('git status'), say('완료.')]), {});
  assert.equal((await stop(root, [user('x'), bash('git push origin develop', { error: true }), say('완료.')])).decision, undefined);
});

test('hygiene: dirty files, unpushed commits and a behind branch are listed', async () => {
  const { base, root, origin } = await repo();
  const other = join(base, 'other');
  git(base, 'clone', '-q', '-b', 'develop', origin, other);
  await writeFile(join(other, 'c.txt'), 'c\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'c');
  git(other, 'push', '-q', 'origin', 'develop');
  git(root, 'fetch', '-q');
  git(root, 'checkout', '-q', '-b', 'topic');
  await writeFile(join(root, 'd.txt'), 'd\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'd');
  await writeFile(join(root, 'e.txt'), 'e\n');
  const answer = await stop(root, [user('x'), bash('gh pr merge 1'), say('완료.')]);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /dirty/u);
  assert.match(answer.reason, /unpushed: topic/u);
});

test('a turn is released at its third consecutive block whatever the reasons; the next turn counts from zero and a pass clears the count', async () => {
  const { root } = await repo();
  const claim = text => [user('x'), say(text)];
  const sessions = 'one';
  assert.equal((await stop(root, claim('GitHub에 올렸습니다.'), sessions, false)).decision, 'block');
  assert.equal((await stop(root, claim('시험을 통과했습니다.'), sessions, true)).decision, 'block');
  assert.deepEqual(await stop(root, claim('커밋했습니다.'), sessions, true), {});
  const directory = join(root, '.git', 'lubyanka', 'session-guard');
  const files = readdirSync(directory).filter(name => name !== 'config.json');
  assert.equal(files.length, 1);
  assert.match(files[0], /^[a-f0-9]{16}\.json$/u);
  const state = JSON.parse(await readFile(join(directory, files[0]), 'utf8'));
  assert.equal(state.released.length, 1);
  assert.match(state.released[0].reason, /커밋/u);
  // The next turn starts again: the same unsupported claim is blocked, and so is its repeat.
  assert.equal((await stop(root, claim('GitHub에 올렸습니다.'), sessions, false)).decision, 'block');
  assert.equal((await stop(root, claim('GitHub에 올렸습니다.'), sessions, true)).decision, 'block');
  // A pass clears the count: two more blocks are needed again before a release.
  assert.deepEqual(await stop(root, [user('x'), say('끝.')], sessions, true), {});
  assert.equal((await stop(root, claim('GitHub에 올렸습니다.'), sessions, true)).decision, 'block');
  assert.equal((await stop(root, claim('GitHub에 올렸습니다.'), sessions, true)).decision, 'block');
  assert.deepEqual(await stop(root, claim('GitHub에 올렸습니다.'), sessions, true), {});
  assert.equal(JSON.parse(await readFile(join(directory, files[0]), 'utf8')).released.length, 2);
  // Without a session id the transcript path names the session.
  const path = await transcript(await temp(), claim('GitHub에 올렸습니다.'));
  const bare = { transcript_path: path, cwd: root, hook_event_name: 'Stop', stop_hook_active: true };
  assert.equal(onEvent(bare, root).decision, 'block');
  assert.equal(onEvent(bare, root).decision, 'block');
  assert.deepEqual(onEvent(bare, root), {});
});

test('a host rule on the integration branch replaces the default evidence for that kind', async () => {
  const claims = [{ kind: 'deploy', evidence: ['ship\\.sh'], need: '배포 스크립트 실행이 없다.', run: 'bash ship.sh' }, { kind: 'bogus', evidence: ['x'] }, 'bad'];
  const { root } = await repo({ config: { sessionGuard: { claims } } });
  const turn = [user('x'), bash('bash ship.sh'), say('운영에 배포했습니다.')];
  assert.deepEqual(await stop(root, turn), {});
  const none = await stop(root, [user('x'), say('운영에 배포했습니다.')]);
  assert.equal(none.decision, 'block');
  assert.match(none.reason, /배포 스크립트 실행이 없다\./u);
  assert.match(none.reason, /bash ship\.sh/u);
  // A change in the working copy is not read.
  await writeFile(join(root, 'lubyanka.json'), '{}');
  assert.deepEqual((await stop(root, turn)).decision, 'block', 'the only block is the changed file the deploy left');
  assert.match((await stop(root, turn)).reason, /dirty/u);
  git(root, 'checkout', 'lubyanka.json');
  assert.deepEqual(await stop(root, turn), {});
  const plain = await repo();
  assert.equal((await stop(plain.root, turn)).decision, 'block');
});

test('guard-install writes the local settings by default, the shared ones with --shared, keeps other settings, and updates a moved command', async () => {
  const { root } = await repo();
  await mkdir(join(root, '.claude'));
  const file = join(root, '.claude', 'settings.local.json');
  await writeFile(file, JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo other' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [] }] } }));
  const first = await guardInstall(root);
  assert.equal(first.status, 'installed');
  assert.equal(first.file, file);
  assert.ok(first.command.includes(`hook '${root}'`) && first.command.includes('guard.mjs'));
  const settings = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(settings.model, 'x');
  assert.equal(settings.hooks.Stop.length, 2);
  assert.equal(settings.hooks.Stop[0].hooks[0].command, 'echo other');
  assert.equal(settings.hooks.PreToolUse[0].matcher, 'Bash');
  assert.equal((await guardInstall(root)).status, 'unchanged');
  assert.equal(existsSync(join(root, '.claude', 'settings.json')), false);
  const old = JSON.parse(await readFile(file, 'utf8'));
  old.hooks.Stop[1].hooks[0].command = old.hooks.Stop[1].hooks[0].command.replace(/ hook .*/u, " hook '/elsewhere'");
  await writeFile(file, JSON.stringify(old));
  assert.equal((await guardInstall(root)).status, 'updated');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).hooks.Stop.length, 2);
  const shared = await guardInstall(root, { shared: true });
  assert.equal(shared.status, 'installed');
  assert.equal(shared.file, join(root, '.claude', 'settings.json'));
  await assert.rejects(guardInstall(join(root, '.git')), /Git 루트/u);
  await mkdir(join(root, 'sub'));
  await assert.rejects(guardInstall(join(root, 'sub')), /Git 루트/u);
});

test('the entry point answers a Stop event on standard input, and the command registers the hook', async () => {
  const { root } = await repo();
  const path = await transcript(await temp(), [user('x'), say('GitHub에 올렸습니다.')]);
  const run = spawnSync(process.execPath, [new URL('./guard.mjs', import.meta.url).pathname, 'hook'], {
    input: JSON.stringify({ session_id: 'e', transcript_path: path, cwd: root, hook_event_name: 'Stop' }), encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(JSON.parse(run.stdout).decision, 'block');
  const bad = spawnSync(process.execPath, [new URL('./guard.mjs', import.meta.url).pathname, 'hook'], { input: '깨짐', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout.trim(), '{}');
  const install = spawnSync(process.execPath, [new URL('./managed.mjs', import.meta.url).pathname, 'guard-install', root], { encoding: 'utf8' });
  assert.equal(install.status, 0, install.stderr);
  assert.equal(JSON.parse(install.stdout).status, 'installed');
  assert.ok(existsSync(join(root, '.claude', 'settings.local.json')));
  const shared = spawnSync(process.execPath, [new URL('./managed.mjs', import.meta.url).pathname, 'guard-install', root, '--shared'], { encoding: 'utf8' });
  assert.equal(JSON.parse(shared.stdout).file, join(root, '.claude', 'settings.json'));
});

test('a progress claim needs a deploy command or a deploy status command; an unrelated curl is not one', async () => {
  const { root } = await repo();
  const said = say('배포되는 중입니다.');
  assert.equal((await stop(root, [user('x'), bash('curl -s https://example.com/health'), said])).decision, 'block');
  for (const command of ['vercel inspect https://x.vercel.app', 'gh run view 123', 'gh run watch', 'gh api repos/o/r/deployments']) {
    assert.deepEqual(await stop(root, [user('x'), bash(command), said]), {}, command);
  }
  // Hygiene runs after a deploy command: the clean repository passes.
  assert.deepEqual(await stop(root, [user('x'), bash('bash ship.sh'), said]), {});
  // A finished deploy needs the command and a status check; a fetch of a URL is a status check there.
  const done = say('운영에 배포했습니다.');
  assert.equal((await stop(root, [user('x'), bash('bash ship.sh'), done])).decision, 'block');
  assert.deepEqual(await stop(root, [user('x'), bash('bash ship.sh'), bash('curl -sI https://example.com'), done]), {});
  assert.deepEqual(await stop(root, [user('x'), bash('npm run deploy'), bash('gh run view 1'), done]), {});
  assert.equal((await stop(root, [user('x'), bash('echo ship.sh'), bash('gh run view 1'), done])).decision, 'block');
});

test('only real, finished commands of this repository are evidence', async () => {
  const { root, base } = await repo();
  const other = join(base, 'other');
  git(base, 'init', '-q', '-b', 'develop', other);
  const spaced = join(base, 'a b');
  git(base, 'init', '-q', '-b', 'develop', spaced);
  await writeFile(join(spaced, 'f.txt'), 'f');
  git(spaced, 'add', '-A');
  git(spaced, 'commit', '-q', '-m', 'f');
  const pushed = say('GitHub에 올렸습니다.');
  const blocked = [
    "echo 'git push origin develop'",
    'printf "git push" | cat',
    'git push --dry-run origin develop',
    'git push -n origin develop',
    `git -C ${other} push origin develop`,
    `cd ${other} && git push origin develop`,
    'git push origin develop || true',
    'git merge-base develop main',
    'cat docs/git-push.md',
  ];
  for (const command of blocked) assert.equal((await stop(root, [user('x'), bash(command), pushed])).decision, 'block', command);
  assert.equal((await stop(root, [user('x'), bash('git push origin develop', { output: '! [rejected] develop -> develop' }), pushed])).decision, 'block');
  assert.equal((await stop(root, [user('x'), bash('git push origin develop', { output: 'fatal: unable to access' }), pushed])).decision, 'block');
  for (const command of ['git push origin develop', 'git -C . push origin develop', `git -C ${root} push origin develop`, 'git --no-pager push', `cd ${root} && git push origin develop`, 'git ls-remote origin']) {
    assert.deepEqual(await stop(root, [user('x'), bash(command), pushed]), {}, command);
  }
  // A quoted path of the same repository counts, including a path with a space (here the repository itself).
  assert.deepEqual(await stop(spaced, [user('x'), bash(`git -C "${spaced}" status`), bash(`git -C "${spaced}" worktree list`), bash(`git -C "${spaced}" stash list`), say('작업 트리를 정리했습니다.')], 's' + ++counter, false, spaced), {});
  // Tests: || hides a failure; cat and a bare word are no test run.
  const tested = say('시험을 통과했습니다.');
  for (const command of ['npm test || true', 'cat node_modules/.bin/vitest', 'echo npm test', 'node --test || echo failed']) assert.equal((await stop(root, [user('x'), bash(command), tested])).decision, 'block', command);
  for (const command of ['npm test', 'npm run test -- --watch=false', 'node --test a.test.mjs', 'CI=1 npm test', 'cd . && pytest -q']) assert.deepEqual(await stop(root, [user('x'), bash(command), tested]), {}, command);
  // A merge of a branch counts; abort and merge-base do not.
  const merged = say('병합했습니다.');
  assert.equal((await stop(root, [user('x'), bash('git merge --abort'), merged])).decision, 'block');
  assert.equal((await stop(root, [user('x'), bash('git merge-base a b'), merged])).decision, 'block');
  // A cleanup claim needs the worktree list, the status and the stash list.
  const clean = say('작업 트리를 정리했습니다.');
  assert.equal((await stop(root, [user('x'), bash('git worktree list'), bash('git status --short'), clean])).decision, 'block');
  assert.deepEqual(await stop(root, [user('x'), bash('git worktree list'), bash('git status --short'), bash('git stash list'), clean]), {});
  // An absence claim needs only that something was searched or opened, or any command ran.
  assert.deepEqual(await stop(root, [user('x'), bash('ls'), say('내려받기 단추가 없습니다.')]), {});
  assert.deepEqual(await stop(root, [user('x'), tool('Read', { file_path: '/x' }), say('내려받기 단추가 없습니다.')]), {});
});

test('the hygiene check runs only for a real push, merge or deploy command', async () => {
  const { root } = await repo();
  await writeFile(join(root, 'x.txt'), 'dirty');
  for (const command of ['cat docs/release-notes.md', 'gh release view v1', 'git push --dry-run', 'git merge --abort', 'git merge-base a b', 'echo git push', 'git log --grep=release']) {
    assert.deepEqual(await stop(root, [user('x'), bash(command), say('끝.')]), {}, command);
  }
  for (const command of ['git push origin develop', 'gh pr merge 5 --squash', 'git merge feat/x', 'bash scripts/deploy.sh', 'npm run release', 'gh release create v1']) {
    assert.equal((await stop(root, [user('x'), bash(command), say('끝.')])).decision, 'block', command);
  }
});

test('claims are read by clause: negation, future, reported speech, quotes and code stay out', () => {
  const kinds = text => findClaims(text).map(claim => claim.kind);
  const none = ['배포하지 않았다.', '병합은 실패했다.', '오류가 나서 푸시를 중단했다.', '푸시했는데 실패했다.', 'The push failed.', 'It was never deployed.', 'Tests did not pass yet.',
    '배포했다고 말했다.', '그가 병합했다고 한다.', 'He said it was pushed.', 'According to the log it was deployed.',
    '> 배포했습니다.', '    git commit 했다', '```\n배포했다\n```', '~~~\n올렸습니다 GitHub\n~~~', '변경이 없습니다.', '문제가 없습니다.', '오류가 없습니다.', '차이가 없습니다.', '아직 커밋하지 못했다.'];
  for (const text of none) assert.deepEqual(kinds(text), [], text);
  assert.deepEqual(kinds('배포는 안 했고, 커밋했다.'), ['commit']);
  assert.deepEqual(kinds('커밋했고 GitHub에 올렸다.'), ['commit', 'push']);
  assert.deepEqual(kinds('Merged the branch but did not push.'), ['merge']);
  assert.deepEqual(kinds('시험은 통과했지만 배포는 아직 안 했다'), ['test']);
  assert.deepEqual(kinds('배포를 마쳤습니다.'), ['deploy']);
  assert.deepEqual(kinds('병합까지 끝났습니다.'), ['merge']);
  assert.deepEqual(kinds('작업 트리 정리를 완료했습니다.'), ['cleanup']);
  for (const text of ['코드를 정리했습니다.', '함수를 정리함.', '배포 완료 여부를 확인했습니다.', '배포 완료 상태를 봤습니다.']) assert.deepEqual(kinds(text), [], text);
  assert.deepEqual(kinds('커밋과 푸시를 다 했습니다.').sort(), ['commit', 'push']);
  assert.deepEqual(kinds('원격에 반영했습니다.'), ['push']);
  assert.deepEqual(kinds('운영에 반영했습니다.'), ['deploy']);
  assert.deepEqual(kinds('시험이 모두 통과했습니다.'), ['test']);
  assert.deepEqual(kinds('전부 통과했습니다.'), ['test']);
  assert.deepEqual(kinds('남은 것 없습니다.'), ['cleanup']);
  assert.deepEqual(kinds('내려받기 버튼이 없습니다.'), ['absence']);
  assert.deepEqual(kinds('그 자료는 존재하지 않습니다.'), ['absence']);
  assert.deepEqual(kinds('The file does not exist.'), ['absence']);
  assert.deepEqual(kinds('Page not found.'), ['absence']);
  // A progress claim and a finished one are both kept; several answers are all read.
  assert.deepEqual(findClaims(['배포되는 중입니다.', '운영에 배포했습니다.']).map(claim => [claim.kind, claim.progressive === true]), [['deploy', true], ['deploy', false]]);
});

test('a worktree of an unmerged branch is not a leftover, even dirty, when a feature branch is pushed', async () => {
  const { base, root } = await repo();
  const wt = join(base, 'wip');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/other', wt);
  await writeFile(join(wt, 'w.txt'), 'w');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'w');
  await writeFile(join(wt, 'dirty.txt'), 'dirty');
  git(root, 'checkout', '-q', '-b', 'feat/mine');
  await writeFile(join(root, 'm.txt'), 'm');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'm');
  git(root, 'push', '-q', 'origin', 'feat/mine');
  assert.deepEqual(await stop(root, [user('x'), bash('git push origin feat/mine'), say('끝.')]), {});
  // The branch of the main folder is still checked for what it did not push.
  await writeFile(join(root, 'm2.txt'), 'm2');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'm2');
  const blocked = await stop(root, [user('x'), bash('git push origin feat/mine'), say('끝.')]);
  assert.match(blocked.reason, /unpushed: feat\/mine/u);
});

test('a stash is named by its commit, so a shifted number still matches; a record past its date does not', async () => {
  const { root } = await repo();
  const stash = async text => { await writeFile(join(root, 'a.txt'), text); git(root, 'stash', 'push', '-q', '-m', text); return git(root, 'rev-parse', 'stash@{0}'); };
  const first = await stash('one');
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  const common = join(root, '.git', 'lubyanka');
  await mkdir(common, { recursive: true });
  const record = removeBy => writeFile(join(common, 'leftovers.json'), JSON.stringify({ items: [{ kind: 'stash', id: first, reason: '나중에 쓴다', removeWhen: '기능 병합 뒤', removeBy }] }));
  await record('2027-01-31');
  assert.deepEqual(await stop(root, turn), {});
  const second = await stash('two');
  assert.notEqual(first, second);
  const blocked = await stop(root, turn);
  assert.equal(blocked.decision, 'block');
  assert.ok(blocked.reason.includes(second) && !blocked.reason.includes(`남은 stash: ${first}`));
  assert.match(blocked.reason, /git branch 'keep\/stash-[0-9a-f]{8}' [0-9a-f]{40}/u);
  await record('2028-01-01');
  assert.match((await stop(root, turn)).reason, /기한이 너무 먼 기록/u);
  await record('2026-02-30');
  assert.match((await stop(root, turn)).reason, /ISO 날짜가 아닌/u);
  await record('2000-01-01');
  const expired = await stop(root, turn);
  assert.match(expired.reason, /기한이 지난 기록/u);
  assert.ok(expired.reason.includes(first));
  await record('내일쯤');
  assert.match((await stop(root, turn)).reason, /ISO 날짜가 아닌/u);
});

test('the integration branch the host names is used, not develop; a behind branch is found against its upstream', async () => {
  const base = await temp(), root = join(base, 'repo'), origin = join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'init', '-q', '-b', 'dev', root);
  await writeFile(join(root, 'lubyanka.json'), JSON.stringify({ schemaVersion: 1, integrationBranch: 'dev', releaseBranch: 'prod', sessionGuard: { claims: [{ kind: 'deploy', evidence: ['ship\\.sh'] }] } }));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'branch', 'prod');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', '-u', 'origin', 'dev', 'prod');
  const installed = await guardInstall(root);
  assert.equal(installed.integrationBranch, 'dev');
  assert.equal(installed.releaseBranch, 'prod');
  // The host rule is read from dev.
  assert.deepEqual(await stop(root, [user('x'), bash('bash ship.sh'), say('운영에 배포했습니다.')]), {});
  // Another clone moves origin/dev and origin/prod; this repository fetches and is behind on both.
  const other = join(base, 'other');
  git(base, 'clone', '-q', '-b', 'dev', origin, other);
  await writeFile(join(other, 'n.txt'), 'n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'n');
  git(other, 'push', '-q', 'origin', 'dev');
  git(other, 'push', '-q', 'origin', 'dev:prod');
  git(root, 'fetch', '-q');
  const blocked = await stop(root, [user('x'), bash('git push origin dev'), say('끝.')]);
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /behind: dev/u);
  assert.match(blocked.reason, /behind: prod/u);
  assert.ok(blocked.reason.includes(`git -C '${root}' merge --ff-only 'refs/remotes/origin/dev'`), 'a branch checked out in a worktree is merged there');
  assert.ok(blocked.reason.includes("git fetch 'origin' 'prod:prod'"), 'a branch checked out nowhere is fetched into itself');
  git(root, 'merge', '-q', '--ff-only', 'origin/dev');
  git(root, 'branch', '-f', 'prod', 'origin/prod');
  assert.deepEqual(await stop(root, [user('x'), bash('git push origin dev'), say('끝.')]), {});
});

test('a merged worktree with uncommitted files is listed with its dirty files; a merged branch checked out on the main folder is not a worktree leftover', async () => {
  const { base, root } = await repo();
  const wt = join(base, 'done');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/done', wt);
  await writeFile(join(wt, 'c.txt'), 'c');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'c');
  git(root, 'merge', '-q', '--ff-only', 'feat/done');
  git(root, 'push', '-q', 'origin', 'develop');
  await writeFile(join(wt, 'x.txt'), 'x');
  const blocked = await stop(root, [user('x'), bash('git push origin develop'), say('끝.')]);
  assert.match(blocked.reason, /worktree: /u);
  assert.match(blocked.reason, /dirty: /u);
  assert.ok(blocked.reason.includes(`git worktree remove '${wt}' && git branch -d 'feat/done'`));
  assert.ok(blocked.reason.includes(`git -C '${wt}' status --short`));
});

test('the turn starts at the last human input: human origin, a queued message, a slash command; not summaries or notifications', async () => {
  const dir = await temp();
  const a = text => say(text);
  const turnOf = async records => readTurn(await transcript(dir, records));
  const human = text => ({ ...user(text), origin: { kind: 'human' } });
  assert.equal((await turnOf([user('옛 말'), a('답'), human('새 말'), a('끝')])).userText, '새 말');
  assert.equal((await turnOf([human('옛 말'), a('답'), { ...user('<task-notification>끝남</task-notification> 계속'), origin: { kind: 'task-notification' } }, a('끝')])).userText, '옛 말');
  const queued = { type: 'attachment', attachment: { type: 'queued_command', prompt: '끼어든 말', origin: { kind: 'human' } } };
  const turn = await turnOf([human('옛 말'), a('앞 답'), ...bash('git push'), queued, a('뒷 답')]);
  assert.equal(turn.userText, '끼어든 말');
  assert.deepEqual(turn.assistantTexts, ['뒷 답']);
  assert.equal(turn.toolCount, 0);
  const notice = { type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification>x</task-notification>', origin: { kind: 'task-notification' } } };
  assert.equal((await turnOf([human('옛 말'), a('답'), notice, a('끝')])).userText, '옛 말');
  const summary = { ...user('This session is being continued from a previous conversation'), isCompactSummary: true };
  assert.equal((await turnOf([human('옛 말'), a('답'), summary, a('끝')])).userText, '옛 말');
  const slash = user('<command-name>/model</command-name>\n<command-args></command-args>');
  assert.equal((await turnOf([human('옛 말'), a('답'), slash, { ...user('<local-command-stdout>Set model</local-command-stdout>') }, a('끝')])).userText.startsWith('<command-name>'), true);
});

test('a host pattern over 200 characters is ignored with a warning', async () => {
  const { root } = await repo({ config: { sessionGuard: { claims: [{ kind: 'deploy', evidence: ['x'.repeat(201)] }] } } });
  const blocked = await stop(root, [user('x'), bash('bash ship.sh'), say('운영에 배포했습니다.')]);
  assert.match(blocked.reason, /배포 명령과 배포 상태 확인/u);
});

test('a new worktree without commits is not a merged leftover; after a commit and a merge it is', async () => {
  const { base, root } = await repo();
  const wt = join(base, 'fresh');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/fresh', wt);
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  assert.deepEqual(await stop(root, turn), {});
  await writeFile(join(wt, 'f.txt'), 'f');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'f');
  git(root, 'merge', '-q', '--ff-only', 'feat/fresh');
  git(root, 'push', '-q', 'origin', 'develop');
  const blocked = await stop(root, turn);
  assert.equal(blocked.decision, 'block');
  assert.ok(blocked.reason.includes(wt));
});

test('a test run is evidence only as the last command; a trailing tail needs a passing summary in the output', async () => {
  const { root } = await repo();
  const said = say('시험을 통과했습니다.');
  const result = async (command, output = 'ok') => (await stop(root, [user('x'), bash(command, { output }), said])).decision;
  assert.equal(await result('npm test 2>&1 | tail -20'), 'block');
  assert.equal(await result('npm test 2>&1 | tail -20', '# tests 5\n# fail 0'), undefined);
  assert.equal(await result('npm test | tail -5', '1 failed, 4 passed'), 'block');
  assert.equal(await result('npm test | head -5', 'Tests:  5 passed, 5 total'), undefined);
  assert.equal(await result('npm test | grep ok', 'test result: ok. 3 passed'), undefined);
  assert.equal(await result('npm test | tail -5 | wc -l', 'ok'), 'block');
  // The output decides when it shows a summary, wherever the command stands.
  const shape = 'cd . && node --test a.test.mjs b.test.mjs 2>&1 | grep -E "^# (tests|pass|fail)"; T=$(ls); /usr/bin/time -p sh -c true';
  assert.equal(await result(shape, '# tests 48\n# pass 48\n# fail 0'), undefined);
  assert.equal(await result(shape, '# tests 48\n# pass 46\n# fail 2'), 'block');
  assert.equal(await result('npm test; echo done', 'ok'), 'block');
  assert.equal(await result('echo "# fail 0"; npm test', '# fail 1'), 'block');
  assert.equal(await result('npm test; npm run lint', '# fail 0\n1 failing'), 'block');
  assert.equal(await result('npm test; echo done'), 'block');
  assert.equal(await result('npm test &'), 'block');
  assert.equal(await result('npm test && echo done'), 'block');
  assert.equal(await result('npm test\n'), undefined);
  assert.equal(await result('timeout 600 npm test'), undefined);
  assert.equal(await result('nohup nice -n 5 npm test'), undefined);
  assert.equal(await result('CI=1 npm test'), undefined);
});

test('here-document bodies and comments are not commands', async () => {
  const { root } = await repo();
  const tested = say('시험을 통과했습니다.'), pushed = say('GitHub에 올렸습니다.');
  for (const command of ["cat <<'EOF'\nnpm test\nEOF", 'cat <<EOF\nnpm test\nEOF', 'cat <<-"END"\n\tnpm test\n\tEND', 'ls # ; npm test', 'echo hi # && npm test']) {
    assert.equal((await stop(root, [user('x'), bash(command), tested])).decision, 'block', command);
  }
  assert.equal((await stop(root, [user('x'), bash("cat > f.sh <<'EOF'\ngit push origin develop\nEOF"), pushed])).decision, 'block');
  assert.deepEqual(await stop(root, [user('x'), bash('cat <<EOF > /dev/null\nnote\nEOF\nnpm test'), tested]), {});
  assert.deepEqual(await stop(root, [user('x'), bash('git push origin develop # now'), pushed]), {});
});

test('a deploy word counts as the program or the script a runner starts, not as the argument of ls, rm, head or an editor', async () => {
  const { root } = await repo();
  await writeFile(join(root, 'dirty.txt'), 'x');
  const said = say('끝.');
  for (const command of ['ls release', 'mkdir -p release', 'head -5 deploy.sh', 'rm -rf release', 'code deploy.sh', 'git log --grep deploy', 'cat deploy.sh']) {
    assert.deepEqual(await stop(root, [user('x'), bash(command), said]), {}, command);
    assert.equal((await stop(root, [user('x'), bash(command), bash('curl -sI https://example.com'), say('운영에 배포했습니다.')])).decision, 'block', command);
  }
  for (const command of ['./deploy.sh', 'bash scripts/deploy.sh', 'sh release.sh', 'node scripts/deploy.mjs', 'npm run deploy', 'pnpm deploy', 'yarn release', 'make deploy', 'vercel --prod', 'fly deploy', 'gh release create v1']) {
    assert.equal((await stop(root, [user('x'), bash(command), said])).decision, 'block', command);
  }
});

test('claims belong to the verb of their clause', () => {
  const kinds = text => findClaims(text).map(claim => claim.kind).sort();
  assert.deepEqual(kinds('커밋하고 푸시했습니다.'), ['commit', 'push']);
  assert.deepEqual(kinds('전부 커밋하고 푸시까지 끝냈습니다.'), ['commit', 'push']);
  assert.deepEqual(kinds('커밋하고 푸시하겠습니다.'), []);
  assert.deepEqual(kinds('안 쓰는 브랜치를 정리했습니다.'), ['cleanup']);
  assert.deepEqual(kinds('잘못 커밋된 파일을 정리했습니다.'), []);
  assert.deepEqual(kinds('실패하던 테스트를 고쳐 모두 통과했습니다.'), ['test']);
  assert.deepEqual(kinds('못 찾던 버그를 고치고 커밋했습니다.'), ['commit']);
  assert.deepEqual(kinds('배포했습니다 — 아직 확인 중입니다.'), ['deploy']);
  assert.deepEqual(kinds('불가능한 줄 알았지만 배포했습니다.'), ['deploy']);
  assert.deepEqual(kinds('배포했다; 시험은 안 했다.'), ['deploy']);
  for (const text of ['Nothing was deployed.', '배포 설정을 수정했습니다.', '병합 충돌을 해결했습니다.', '정리할 목록을 작성했습니다.', '병합 함수를 만들었다.',
    '하위 에이전트가 배포했다고 보고했습니다.', '배포는 안 됐다.', '커밋을 못 했습니다.', '아직 푸시를 하지 않았다.', 'It was not merged.', "We haven't deployed."]) {
    assert.deepEqual(kinds(text), [], text);
  }
  assert.deepEqual(kinds('배포됨.'), ['deploy']);
  assert.deepEqual(kinds('main에 머지됨.'), ['merge']);
  assert.deepEqual(kinds('커밋함.'), ['commit']);
  assert.deepEqual(kinds('커밋 완료.'), ['commit']);
});

test('a worktree that was only fast-forwarded, detached at develop or reset holds no merged work; a committed and merged one does', async () => {
  const { base, root } = await repo();
  const m1 = join(base, 'm1'), m2 = join(base, 'm2'), m3 = join(base, 'm3');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/m1', m1);
  git(root, 'worktree', 'add', '-q', '-b', 'feat/m3', m3);
  await writeFile(join(m3, 'k.txt'), 'k');
  git(m3, 'add', '-A');
  git(m3, 'commit', '-q', '-m', 'k');
  await writeFile(join(root, 'n.txt'), 'n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'n');
  git(root, 'push', '-q', 'origin', 'develop');
  git(m1, 'merge', '-q', '--ff-only', 'develop');
  git(root, 'worktree', 'add', '-q', '--detach', m2, 'develop');
  git(m3, 'reset', '-q', '--hard', 'develop');
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  assert.deepEqual(await stop(root, turn), {});
  // Work done in a detached tree and merged is a leftover.
  await writeFile(join(m2, 'd.txt'), 'd');
  git(m2, 'add', '-A');
  git(m2, 'commit', '-q', '-m', 'd');
  git(root, 'merge', '-q', '--ff-only', git(m2, 'rev-parse', 'HEAD'));
  git(root, 'push', '-q', 'origin', 'develop');
  const blocked = await stop(root, turn);
  assert.ok(blocked.reason.includes(m2));
  assert.ok(!blocked.reason.includes(m1));
});

test('the working copy cannot name another integration branch: only the recorded names and that branch\'s own rules count', async () => {
  const { root } = await repo({ config: { integrationBranch: 'develop' } });
  git(root, 'checkout', '-q', '-b', 'loose');
  await writeFile(join(root, 'lubyanka.json'), JSON.stringify({ integrationBranch: 'develop', sessionGuard: { claims: [{ kind: 'deploy', evidence: ['echo'] }] } }));
  git(root, 'commit', '-q', '-am', 'loose');
  git(root, 'checkout', '-q', 'develop');
  await writeFile(join(root, 'lubyanka.json'), JSON.stringify({ integrationBranch: 'loose' }));
  git(root, 'checkout', '-q', 'lubyanka.json');
  await writeFile(join(root, 'lubyanka.json'), JSON.stringify({ integrationBranch: 'loose' }));
  const installed = await guardInstall(root);
  assert.equal(installed.integrationBranch, 'develop');
  const answer = await stop(root, [user('x'), bash('echo done'), say('운영에 배포했습니다.')]);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /배포 명령과 배포 상태 확인/u);
  const record = JSON.parse(await readFile(join(root, '.git', 'lubyanka', 'session-guard', 'config.json'), 'utf8'));
  assert.deepEqual([record.integrationBranch, record.releaseBranch], ['develop', 'main']);
  assert.ok(record.recordedAt);
});

test('guard-install keeps other commands that only look like its own, and keeps the local settings out of git status', async () => {
  const home = await temp(), saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  Object.assign(process.env, { HOME: home, XDG_CONFIG_HOME: join(home, 'xdg') });
  try {
    const { root } = await repo();
    await mkdir(join(root, '.claude'));
    const file = join(root, '.claude', 'settings.local.json');
    await writeFile(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: "node '/opt/tools/my-guard.mjs' hook --strict" }, { type: 'command', command: "node '/old/lubyanka-oracle-scaffold/guard.mjs' hook '/old/root'" }] }] } }));
    const first = await guardInstall(root);
    assert.equal(first.status, 'updated');
    const commands = JSON.parse(await readFile(file, 'utf8')).hooks.Stop[0].hooks.map(hook => hook.command);
    assert.equal(commands[0], "node '/opt/tools/my-guard.mjs' hook --strict");
    assert.equal(commands[1], first.command);
    const exclude = join(root, '.git', 'info', 'exclude');
    assert.equal(first.excluded, exclude);
    assert.ok((await readFile(exclude, 'utf8')).split('\n').includes('/.claude/settings.local.json'));
    await guardInstall(root);
    assert.equal((await readFile(exclude, 'utf8')).split('/.claude/settings.local.json').length, 2);
    assert.deepEqual(await stop(root, [user('x'), bash('git push origin develop'), say('끝.')]), {});
    const shared = await guardInstall(root, { shared: true });
    assert.equal(shared.excluded, undefined);
  } finally {
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test('gh commands naming another repository are no evidence and do not start the hygiene check; remote: lines are not a push failure', async () => {
  const { root, origin } = await repo();
  await writeFile(join(root, 'dirty.txt'), 'x');
  const name = origin.replace(/\.git$/u, '').split('/').slice(-2).join('/');
  assert.deepEqual(await stop(root, [user('x'), bash('gh pr merge 5 -R other/repo'), say('끝.')]), {});
  assert.equal((await stop(root, [user('x'), bash('gh pr merge 5 -R other/repo'), say('병합했습니다.')])).decision, 'block');
  assert.equal((await stop(root, [user('x'), bash(`gh pr merge 5 --repo ${name}`), say('끝.')])).decision, 'block');
  assert.equal((await stop(root, [user('x'), bash('gh run view 1 --repo other/repo'), say('배포되는 중입니다.')])).decision, 'block');
  const clean = (await repo()).root;
  const ok = [user('x'), bash('git push origin develop', { output: 'remote: error: GH006 note\nTo origin' }), say('GitHub에 올렸습니다.')];
  assert.deepEqual(await stop(clean, ok), {});
  assert.equal((await stop(clean, [user('x'), bash('git push origin develop', { output: 'error: failed to push' }), say('GitHub에 올렸습니다.')])).decision, 'block');
});

test('the branch of the worktree the hook runs in is checked for unpushed commits', async () => {
  const { base, root } = await repo();
  const wt = join(base, 'wip');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/wip', wt);
  await writeFile(join(wt, 'w.txt'), 'w');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'w');
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  assert.deepEqual(await stop(root, turn), {});
  const blocked = await stop(root, turn, 's' + ++counter, false, wt);
  assert.match(blocked.reason, /unpushed: feat\/wip/u);
  assert.ok(blocked.reason.includes("git push origin 'feat/wip'"));
});

test('a worktree rebased onto develop and fast-forward merged is a leftover; one that only rebased without its own commit is not', async () => {
  const { base, root } = await repo();
  const mine = join(base, 'mine'), idle = join(base, 'idle');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/mine', mine);
  git(root, 'worktree', 'add', '-q', '-b', 'feat/idle', idle);
  await writeFile(join(mine, 'm.txt'), 'm');
  git(mine, 'add', '-A');
  git(mine, 'commit', '-q', '-m', 'm');
  await writeFile(join(root, 'n.txt'), 'n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'n');
  git(mine, 'rebase', '-q', 'develop');
  git(idle, 'rebase', '-q', 'develop');
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  git(root, 'push', '-q', 'origin', 'develop');
  assert.deepEqual(await stop(root, turn), {});
  git(root, 'merge', '-q', '--ff-only', 'feat/mine');
  git(root, 'push', '-q', 'origin', 'develop');
  const blocked = await stop(root, turn);
  assert.ok(blocked.reason.includes(mine));
  assert.ok(!blocked.reason.includes(idle));
});

test('guard-install finds the branches of a repository without a configuration and the hook uses them', async () => {
  const { base, root } = await repo();
  const installed = await guardInstall(root);
  assert.deepEqual([installed.integrationBranch, installed.releaseBranch, installed.warnings], ['develop', 'main', undefined]);
  const wt = join(base, 'done');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/done', wt);
  await writeFile(join(wt, 'c.txt'), 'c');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'c');
  git(root, 'merge', '-q', '--ff-only', 'feat/done');
  git(root, 'push', '-q', 'origin', 'develop');
  assert.ok((await stop(root, [user('x'), bash('git push origin develop'), say('끝.')])).reason.includes(wt));
  // A name that is not there is refused with a warning and nothing is recorded; a name given by hand is recorded.
  const warned = await guardInstall(root, { integration: 'nowhere', release: 'main' });
  assert.equal(warned.integrationBranch, undefined);
  assert.match(warned.warnings[0], /nowhere/u);
  const handed = await guardInstall(root, { integration: 'develop', release: 'develop' });
  assert.deepEqual([handed.integrationBranch, handed.releaseBranch], ['develop', 'develop']);
  // A committed configuration naming a missing branch falls back to the usual names.
  const other = await repo({ config: { integrationBranch: 'dev', releaseBranch: 'prod' } });
  const found = await guardInstall(other.root);
  assert.deepEqual([found.integrationBranch, found.releaseBranch], ['develop', 'main']);
  // Nothing found: no record and a warning.
  const lone = await temp();
  git(lone, 'init', '-q', '-b', 'topic');
  await writeFile(join(lone, 'a.txt'), 'a');
  git(lone, 'add', '-A');
  git(lone, 'commit', '-q', '-m', 'a');
  const none = await guardInstall(lone);
  assert.equal(none.warnings.length, 2);
  assert.equal(existsSync(join(lone, '.git', 'lubyanka', 'session-guard', 'config.json')), false);
});

test('a failure is a summary line with a number above zero; the word in a test name is not one; long results keep both ends', async () => {
  const { root } = await repo();
  const said = say('시험을 통과했습니다.');
  const result = async (output, command = 'node --test a.test.mjs; echo done') => (await stop(root, [user('x'), bash(command, { output }), said])).decision;
  assert.equal(await result('ok 1 - handles failed uploads\n# tests 1\n# pass 1\n# fail 0'), undefined);
  assert.equal(await result('# pass 1\n# fail 1'), 'block');
  assert.equal(await result('3 passed, 2 failed'), 'block');
  assert.equal(await result('Tests: 1 failed, 4 passed, 5 total'), 'block');
  assert.equal(await result('test result: FAILED. 0 passed'), 'block');
  const path = await transcript(await temp(), [user('x'), bash('npm test', { output: 'a'.repeat(5000) + '#MIDDLE#' + 'b'.repeat(5000) + '\n# fail 0' })]);
  const text = readTurn(path).toolUses[0].result.text;
  assert.ok(text.length < 8100 && text.startsWith('aaa') && text.endsWith('# fail 0') && !text.includes('#MIDDLE#') && text.includes('가운데 생략'));
});

test('a test run is told by its shape: a strong shape is evidence as the last command, a weak one only with a passing summary', async () => {
  const { root } = await repo();
  const said = say('시험을 통과했습니다.');
  const decide = async (command, output = 'ok') => (await stop(root, [user('x'), bash(command, { output }), said])).decision;
  // Strong: the command alone is enough.
  for (const command of ['npm test', 'pnpm test', 'yarn run test', 'node --test a.test.mjs', 'pytest -q', 'python -m pytest', 'go test ./...', 'cargo test', 'swift test', 'xcodebuild test -scheme X', 'make test']) {
    assert.equal(await decide(command), undefined, command);
  }
  // Weak: the arguments only hint at tests, so the output must show a passing summary.
  for (const command of ['npx vitest run', 'npx playwright test', 'bash scripts/run-tests.sh']) {
    assert.equal(await decide(command), 'block', command + ' without a summary');
    assert.equal(await decide(command, '5 passed'), undefined, command + ' with one');
  }
  assert.equal(await decide('go build ./... && go vet ./...', 'ok\tpkg\t0.1s'), 'block');
  assert.equal(await decide('npx vitest run', 'ok  \tpkg\t0.1s'), undefined);
  assert.equal(await decide('xcodebuild -scheme X build-for-testing', '** TEST SUCCEEDED **'), undefined);
  assert.equal(await decide('npx vitest run', '** TEST FAILED **'), 'block');
  assert.equal(await decide('npx vitest run', 'FAIL\tpkg\t0.1s\n0 failures'), 'block');
  // None: commands that only mention tests or tools.
  for (const command of ['test -f package.json', 'which pytest', 'type pytest', 'man test', 'pip install pytest', 'npm install -D vitest', 'npm ls vitest', 'npm view vitest version', 'export TESTING=1',
    'jq .scripts.test package.json', 'sqlite3 test.db .tables', 'docker run test-image', 'python -c "print(1)" test', 'ls test', 'cat tests/a.js', 'grep test README', 'mkdir tests', 'git log --grep test',
    'curl https://example.com/test', 'npm run build', 'echo test']) {
    assert.equal(await decide(command), 'block', command);
  }
});

test('a deploy word is a program, a script a program runs, the script after run, or the one word of make; not a file tool\'s name or a checked script', async () => {
  const { root } = await repo();
  await writeFile(join(root, 'dirty.txt'), 'x');
  const said = say('끝.');
  for (const command of ['shellcheck deploy.sh', 'test -f deploy.sh', 'pushd release', 'scp ship.sh host:/tmp', 'rmdir release', 'realpath deploy.sh', 'bat deploy.sh', 'nl deploy.sh', 'bash -n deploy.sh', 'sh -c "echo deploy.sh"']) {
    assert.deepEqual(await stop(root, [user('x'), bash(command), said]), {}, command);
  }
  for (const command of ['bash ship.sh', 'npm run deploy', 'make release', './deploy.sh', 'vercel --prod']) {
    assert.equal((await stop(root, [user('x'), bash(command), said])).decision, 'block', command);
  }
});

test('refusal text preserves work and never recommends a destructive command, and tells the agent not to repeat its answer', async () => {
  const { base, root } = await repo();
  const wt = join(base, 'done');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/done', wt);
  await writeFile(join(wt, 'c.txt'), 'c');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'c');
  git(root, 'merge', '-q', '--ff-only', 'feat/done');
  git(root, 'push', '-q', 'origin', 'develop');
  await writeFile(join(wt, 'x.txt'), 'x');
  await writeFile(join(root, 'a.txt'), 'changed');
  git(root, 'stash', 'push', '-q', '-m', 'keep');
  const blocked = await stop(root, [user('x'), bash('git push origin develop'), say('GitHub에 올렸습니다.')]);
  const advice = blocked.reason.split('\n').filter(line => line.startsWith('남은 '));
  assert.equal(advice.length, 3);
  for (const line of advice) assert.doesNotMatch(line, /drop|--force|-D\b|되돌린다|reset --hard|checkout -- |clean/u, line);
  assert.ok(advice.some(line => line.includes(`git -C '${wt}' status --short --ignored 로 무시 대상 파일까지 보고 남길 것은 옮긴 뒤 git worktree remove '${wt}' && git branch -d 'feat/done'`)));
  assert.ok(advice.some(line => /status --short 로 본다\. 이 세션이 만든 변경이면 그 작업의 브랜치\(통합·배포 브랜치가 아닌 것\)에 파일을 골라 커밋해 올리고, 다른 세션의 작업이거나 정할 수 없으면 leftovers\.json에 남길 이유를 적는다\. 비밀 파일은 커밋하지 않고, 폴더의 브랜치를 바꾸지 않는다/u.test(line)));
  assert.ok(advice.some(line => /내용에 비밀 파일이 있으면 올리지 말고 leftovers\.json에 적는다\. 남길 변경이면 git branch 'keep\/stash-[0-9a-f]{8}' [0-9a-f]{40} && git push -u origin 'keep\/stash-[0-9a-f]{8}'/u.test(line)));
  assert.match(blocked.reason, /지우기 전에 미커밋 변경과 stash를 커밋으로 보존한다\..*&& 로 잇는다\./u);
  const lines = blocked.reason.split('\n');
  assert.equal(lines.at(-1), '확인 명령을 실행하거나 문장을 실제 상태로 고친 뒤 끝내라.');
  assert.equal(lines.at(-2), '사용자에게 앞의 답을 다시 쓰지 말고, 실행한 확인과 바뀐 문장만 짧게 덧붙인다.');
  const claim = await stop(root, [user('x'), say('GitHub에 올렸습니다.')]);
  assert.equal(claim.reason.split('\n').at(-2), '사용자에게 앞의 답을 다시 쓰지 말고, 실행한 확인과 바뀐 문장만 짧게 덧붙인다.');
});

test('a stash pushed to the remote as a branch is kept; a local branch alone is not; ignored files and shared branches get their own advice', async () => {
  const { base, root } = await repo();
  await writeFile(join(root, 'a.txt'), 'changed');
  git(root, 'stash', 'push', '-q', '-m', 'keep');
  const sha = git(root, 'rev-parse', 'stash@{0}');
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  const keep = 'keep/stash-' + sha.slice(0, 8);
  git(root, 'branch', keep, sha);
  assert.match((await stop(root, turn)).reason, new RegExp('남은 stash: ' + sha, 'u'));
  git(root, 'push', '-q', '-u', 'origin', keep);
  assert.deepEqual(await stop(root, turn), {});
  // Ignored files in a merged worktree are counted and named in the advice.
  await writeFile(join(root, '.gitignore'), '.env\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'ignore');
  git(root, 'push', '-q', 'origin', 'develop');
  const wt = join(base, 'done');
  git(root, 'worktree', 'add', '-q', '-b', 'feat/done', wt);
  await writeFile(join(wt, 'c.txt'), 'c');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'c');
  git(root, 'merge', '-q', '--ff-only', 'feat/done');
  git(root, 'push', '-q', 'origin', 'develop');
  await writeFile(join(wt, '.env'), 'SECRET');
  const withEnv = (await stop(root, turn)).reason;
  assert.match(withEnv, /무시 대상 항목 1개/u);
  assert.ok(withEnv.includes(`git -C '${wt}' status --short --ignored 로 무시 대상 파일까지 보고 남길 것은 옮긴 뒤`));
  assert.ok(!withEnv.includes('SECRET'));
  // Uncommitted changes in a folder on the integration branch go to a new branch; on another branch they are committed there.
  await writeFile(join(root, 'dirty.txt'), 'x');
  const guidance = /status --short 로 본다\. 이 세션이 만든 변경이면 .*비밀 파일은 커밋하지 않고, 폴더의 브랜치를 바꾸지 않는다/u;
  const dirtyLine = async () => (await stop(root, turn)).reason.split('\n').find(line => line.startsWith('남은 dirty: ' + root));
  for (const line of [await dirtyLine(), (git(root, 'checkout', '-q', '-b', 'topic'), await dirtyLine())]) {
    assert.match(line, guidance);
    assert.doesNotMatch(line, /switch|add -A|push|commit -|keep\/dirty/u);
  }
});

test('a stash with untracked files is never offered for the remote; the ordinary one keeps its advice; deploy advice only checks', async () => {
  const { root } = await repo();
  const turn = [user('x'), bash('git push origin develop'), say('끝.')];
  await writeFile(join(root, 'a.txt'), 'changed');
  await writeFile(join(root, 'credentials.json'), '{}');
  git(root, 'stash', 'push', '-q', '-u', '-m', 'with new');
  const withNew = (await stop(root, turn)).reason.split('\n').find(line => line.startsWith('남은 stash'));
  assert.ok(withNew.includes("git stash show -p --include-untracked 'stash@{0}'"));
  assert.ok(withNew.includes('추적되지 않은 파일 포함') && withNew.includes('leftovers.json에 남길 이유를 적는다'));
  assert.doesNotMatch(withNew, /git push|git branch/u);
  git(root, 'stash', 'drop', '-q');
  await writeFile(join(root, 'a.txt'), 'changed again');
  git(root, 'stash', 'push', '-q', '-m', 'plain');
  const plain = (await stop(root, turn)).reason.split('\n').find(line => line.startsWith('남은 stash'));
  assert.ok(plain.includes("git stash show -p --include-untracked 'stash@{0}'") && /git branch 'keep\/stash-[0-9a-f]{8}' [0-9a-f]{40} && git push -u origin/u.test(plain));
  assert.ok(!plain.includes('추적되지 않은 파일 포함'));
  const deploy = (await stop(root, [user('x'), say('운영에 배포했습니다.')])).reason;
  assert.doesNotMatch(deploy, /ship\.sh|deploy\.sh/u);
  assert.match(deploy, /배포 상태 확인 명령\(배포 도구의 상태·기록 조회, 운영 주소 curl -sI\)을 실행한다/u);
});

test('lubyanka schema, delivery, and receipt CLI verify committed blobs and refuse dirty or tampered files', async () => {
  const { createHash } = await import('node:crypto');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cli = fileURLToPath(new URL('./managed.mjs', import.meta.url));
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  const sha = text => createHash('sha256').update(text).digest('hex');
  const { root } = await repo();
  await writeFile(join(root, 'item.txt'), 'committed-v1\n');
  await writeFile(join(root, 'asset.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x01]));
  git(root, 'add', 'item.txt', 'asset.bin');
  git(root, 'commit', '-qm', 'add item and binary');
  const intakeObj = {
    version: 1, id: 'CLI-1', revision: 1, original_sha256: sha('order'),
    allowed_changes: ['item.txt', 'asset.bin'], forbidden: ['docs'], fixed_baselines: [],
    completion_criteria: ['item exists'], capability_requirements: ['edit'],
  };
  const intakePath = join(root, 'intake.json');
  await writeFile(intakePath, JSON.stringify(intakeObj));
  assert.equal(run(['schema', 'order-intake', intakePath]).status, 0);
  const manifestPath = join(root, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify({
    project: 'cli-test', intake_file: 'intake.json',
    producer: { provider: 'fixture', model: 'fixture-1', session_id: 's1' },
    qa: { measurements: [], reviews: [] }, paths: ['item.txt', 'asset.bin'],
  }));
  const deliveryPath = join(root, 'delivery.json');
  const okDel = run(['delivery', root, manifestPath, deliveryPath]);
  assert.equal(okDel.status, 0, okDel.stderr);
  assert.equal(run(['schema', 'task-delivery', deliveryPath]).status, 0);
  const receiptPath = join(root, 'receipt.json');
  const okRec = run(['receipt', root, deliveryPath, 'consumer', receiptPath]);
  assert.equal(okRec.status, 0, okRec.stderr);
  assert.equal(run(['schema', 'handoff-receipt', receiptPath]).status, 0);
  // Dirty working tree file mismatches committed HEAD blob -> both delivery and receipt refuse.
  await writeFile(join(root, 'item.txt'), 'dirty-uncommitted\n');
  const dirtyDel = run(['delivery', root, manifestPath, deliveryPath]);
  assert.notEqual(dirtyDel.status, 0);
  assert.match(dirtyDel.stderr, /미커밋 변경/u);
  const dirtyRec = run(['receipt', root, deliveryPath, 'consumer']);
  assert.notEqual(dirtyRec.status, 0);
  // Restoring committed bytes lets receipt pass again.
  await writeFile(join(root, 'item.txt'), 'committed-v1\n');
  assert.equal(run(['receipt', root, deliveryPath, 'consumer']).status, 0);
  // With git clean filter (core.autocrlf=true), CRLF working copy of LF-committed text file still matches HEAD via --path.
  git(root, 'config', 'core.autocrlf', 'true');
  await writeFile(join(root, 'item.txt'), 'committed-v1\r\n');
  const crlfDel = run(['delivery', root, manifestPath, deliveryPath]);
  assert.equal(crlfDel.status, 0, crlfDel.stderr);
  assert.equal(run(['receipt', root, deliveryPath, 'consumer']).status, 0);
});
