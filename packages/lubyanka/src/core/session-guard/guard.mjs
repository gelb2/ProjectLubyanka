import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitText } from '../shared/lab.mjs';
import { findClaims } from './claims.mjs';
import { evidenceFor, loadPolicy } from './evidence.mjs';
import { changedRemote, commonDir, unexplained, worktrees } from './hygiene.mjs';
import { readTurn } from './transcript.mjs';

const labels = { deploy: '배포', merge: '병합', push: '원격 반영', commit: '커밋', test: '시험 통과', cleanup: '정리', absence: '부재' };
const keptReleases = 20;

const real = path => { try { return realpathSync(path); } catch { return path; } };

// Where the commands of the turn ran: the session's folder and every working tree of the repository.
function contextOf(event, root) {
  const trees = new Set([real(root)]);
  try { for (const tree of worktrees(root)) trees.add(real(tree.path)); } catch { /* the main folder alone */ }
  let repoName;
  try { repoName = /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/u.exec(gitText(root, ['remote', 'get-url', 'origin']))?.[1]; } catch { repoName = undefined; }
  return { root: real(root), cwd: real(event.cwd ?? root), trees: [...trees], repoName };
}

function problems(event, root, now) {
  const turn = readTurn(event.transcript_path);
  if (!turn) return [];
  const lines = [], policy = loadPolicy(root), ctx = contextOf(event, root);
  for (const warning of policy.warnings) process.stderr.write(`세션 감시 경고: ${warning}\n`);
  for (const claim of findClaims(turn.assistantTexts)) {
    const verdict = evidenceFor(claim.kind, turn.toolUses, policy, claim, ctx);
    if (!verdict.ok) lines.push(`근거 없는 주장(${labels[claim.kind]}): "${claim.sentence}" · 필요한 증거: ${verdict.need} · 실행: ${verdict.run}`);
  }
  if (changedRemote(turn.toolUses, ctx)) {
    const left = unexplained(root, { now, cwd: ctx.cwd });
    if (left.length) {
      lines.push(`병합·원격 반영·배포 뒤에 남은 것 ${left.length}건:`);
      for (const item of left) lines.push(`남은 ${item.kind}: ${item.id} (${item.detail}) · 정리: ${item.command}`);
      lines.push('남기려면 <git 공용 폴더>/lubyanka/leftovers.json 의 {"items":[{"kind","id","reason","removeWhen","removeBy"}]}에 남길 이유, 지울 조건, 지울 시점(ISO 날짜, 지나지 않았고 지금부터 180일 안인 것)을 적는다. stash의 id는 커밋 SHA다.');
      lines.push('지우기 전에 미커밋 변경과 stash를 커밋으로 보존한다. --force, git branch -D, git stash drop, git checkout -- ., git reset --hard, git clean은 쓰지 않는다. 명령을 ; 로 잇지 말고 && 로 잇는다.');
    }
  }
  return lines;
}

function reasonOf(lines) {
  const claims = lines.some(line => line.startsWith('근거 없는 주장')), left = lines.some(line => line.startsWith('병합·원격'));
  const head = claims && left ? '근거 없는 주장과 정리하지 않은 남은 것이 있다.' : left ? '정리하지 않은 남은 것이 있다.' : '근거 없는 주장이 있다.';
  return ['세션 감시: ' + head, ...lines, '사용자에게 앞의 답을 다시 쓰지 말고, 실행한 확인과 바뀐 문장만 짧게 덧붙인다.', '확인 명령을 실행하거나 문장을 실제 상태로 고친 뒤 끝내라.'].join('\n');
}

function stateFile(root, event) {
  const key = event.session_id ?? (event.transcript_path ? 'transcript:' + event.transcript_path : undefined);
  if (!key) return undefined;
  return join(commonDir(root), 'lubyanka', 'session-guard', createHash('sha256').update(String(key)).digest('hex').slice(0, 16) + '.json');
}

function save(file, state) {
  mkdirSync(join(file, '..'), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(state, null, 2) + '\n');
  renameSync(temp, file);
}

function load(file) {
  try { const state = JSON.parse(readFileSync(file, 'utf8')); return state && typeof state === 'object' ? state : {}; } catch { return {}; }
}

// Counts the blocks of one turn: a new turn (stop_hook_active false) starts at zero, a pass clears the count,
// and the third block of a turn is released and recorded. -> true when this block is released.
function release(root, event, reason) {
  const file = stateFile(root, event);
  if (!file) return false;
  const state = load(file), released = Array.isArray(state.released) ? state.released : [];
  const before = event.stop_hook_active === true && Number.isSafeInteger(state.count) ? state.count : 0;
  if (before >= 2) {
    save(file, { count: 0, released: [...released, { at: new Date().toISOString(), reason }].slice(-keptReleases) });
    return true;
  }
  save(file, { count: before + 1, released: released.slice(-keptReleases) });
  return false;
}

function clear(root, event) {
  const file = stateFile(root, event);
  if (!file) return;
  const state = load(file);
  if (state.count) save(file, { count: 0, released: Array.isArray(state.released) ? state.released : [] });
}

// The answer to Claude Code's Stop hook: block with the reason, or {}.
export function onStop(event, root, { now = Date.now() } = {}) {
  try {
    const lines = problems(event ?? {}, root, now);
    if (!lines.length) { clear(root, event); return {}; }
    const reason = reasonOf(lines);
    return release(root, event, reason) ? {} : { decision: 'block', reason };
  } catch (error) {
    process.stderr.write(`세션 감시 오류로 막지 않는다: ${String(error?.message ?? error).split('\n')[0]}\n`);
    return {};
  }
}

export function onEvent(event, root, options) {
  return event?.hook_event_name === 'Stop' ? onStop(event, root, options) : {};
}
