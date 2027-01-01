import { checkCancellation } from './lab.mjs';
import { confined } from '../../../razbor-sandbox.mjs';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute } from 'node:path';
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refusal, SAME } from './refusal.mjs';

export class Unavailable extends Error {}
// The code of a worker run that ended waiting for the other provider: no answer was usable and nobody is to blame.
export const waitingForProvider = 'EMPTY_ANSWER_WAIT';
// The code of a worker run that could not ask for a second opinion because of the provider itself: its command is not
// installed or may not run, or its login is gone. That is not waiting: nothing comes back by itself (decision 41).
export const refusedByProvider = 'PROVIDER_REFUSED';
// Only a quota or rate limit, an overload or a connection that did not answer, and a timeout come back on their own.
const waitingCodes = ['PROVIDER_QUOTA', 'PROVIDER_SERVICE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'];
export const comesBack = error => waitingCodes.includes(error?.code);
// A model the command rejects after a quota or an overload ended the walk before it: the provider is out of reach for
// a cause that comes back, so the call waits instead of ending in a refusal (decision 55).
const holdsOn = error => comesBack(error) || error?.afterWait === true;
// A lost login or a command that is missing or may not run never moves a call to another provider or model (decision 49):
// it ends in a refusal that names the cause and asks the user to act.
export const refusesToMove = error => error?.code === 'PROVIDER_AUTHENTICATION' || ['ENOENT', 'EACCES'].includes(error?.code);
// The words for a provider that is not coming back, as they go to the person who has to act.
export function refusalCause(provider, error) {
  if (error?.code === 'PROVIDER_AUTHENTICATION') return { cause: provider + ' 로그인이 풀렸습니다', next: provider + '에 다시 로그인한 뒤' };
  if (['ENOENT', 'EACCES'].includes(error?.code)) return { cause: provider + ' 명령을 실행할 수 없습니다(' + (error.code === 'ENOENT' ? '설치되어 있지 않습니다' : '실행 권한이 없습니다') + ')', next: provider + ' 명령을 설치하고 실행할 수 있게 한 뒤' };
  return { cause: provider + '를 쓸 수 없습니다(' + String(error?.message ?? '알 수 없는 원인').split('\n')[0].slice(0, 200) + ')', next: provider + '를 쓸 수 있게 고친 뒤' };
}
// Said where only one of the two commands is installed or signed in: the pipeline needs both, because the provider that
// wrote a candidate never judges it (decision 57).
export const bothCommands = '워커가 쓴 후보는 다른 쪽 제공자가 감찰하므로 claude와 codex 명령이 모두 설치되고 로그인되어 있어야 합니다. 한쪽만 있으면 나머지 CLI를 설치하거나 로그인하세요';
// The refusal a call ends in when a provider cannot be used and nothing comes back by itself. No attempt is spent.
export function providerRefusal(provider, error, lead = '모델 호출을 마칠 수 없습니다', again = 'execute를 다시 실행하세요', why = '') {
  const {cause, next} = refusalCause(provider, error);
  return Object.assign(refusal('PROVIDER-REFUSED', 'ENVIRONMENT', `${lead}`, {
    cause: `${cause}${why ? ' · ' + why : ''}. 시도 횟수를 쓰지 않았고 워커 탓으로 기록하지 않았습니다. 사용자에게 이 사실을 알려야 합니다.`,
    next: next + ' ' + again + '.',
  }), {code: refusedByProvider});
}
// The wait a call ends in when every provider it may use did not answer for a quota, an overload or a timeout.
// `tried` lists [provider, error] in the order they were asked.
// Said when every call ended because it did not come back in its time: the one cause a host setting can change (decision 54).
export const timedOutWords = '모델 호출이 한도 시간 안에 돌아오지 않았습니다';
export function providerWaiting(lead, tried, note = '', again = 'execute를 다시 실행하세요') {
  lead ??= '모델 호출을 마칠 수 없습니다';
  const said = tried.map(([provider, error]) => provider + '(' + String(error?.message ?? '').split('\n')[0].slice(0, 120) + ')').join(', ');
  const timedOut = tried.length > 0 && tried.every(([, error]) => error?.code === 'ETIMEDOUT');
  return Object.assign(refusal('PROVIDER-WAITING', 'ENVIRONMENT', `${lead}`, {
    cause: `응답하지 않았습니다 · ${said}${timedOut ? ' · ' + timedOutWords : ''}${note ? ' · ' + note : ''}. 시도 횟수를 쓰지 않았고 워커 탓으로 기록하지 않았습니다`,
    next: '제공자가 돌아오면 ' + again + '.',
  }), {code: waitingForProvider});
}
// Where a call goes after `provider` was unavailable: the next eligible provider, unless the cause is a login or a command that
// is not there (a refusal), or every remaining provider is `not` (the one that wrote what is judged: that is a wait).
export function alternateAfter(provider, error, {not, exclude = [], lead, again, why, pool = currentProviderPool()} = {}) {
  if (refusesToMove(error)) throw providerRefusal(provider, error, lead, again, why);
  const alternate = pool.find(name => name !== provider && name !== not && !exclude.includes(name));
  if (alternate !== undefined) return alternate;
  const authorInPool = not !== undefined && pool.includes(not) && not !== provider;
  if (holdsOn(error)) throw providerWaiting(lead, [[provider, error]], authorInPool ? (error?.afterWait ? provider + '는 한도 뒤 다음 모델을 명령이 거부했고 ' : '') + not + '는 후보를 쓴 제공자라 맡을 수 없습니다' : '', again);
  throw providerRefusal(provider, error, lead, again, why);
}
// Decides the next eligible provider after a failed call, or throws a refusal/wait when none remains.
export function nextFallback(tried, { not, pool = currentProviderPool(), lead, again, why } = {}) {
  const [current, error] = tried.at(-1);
  if (refusesToMove(error)) throw providerRefusal(current, error, lead, again, why);
  const seen = new Set(tried.map(([name]) => name));
  const next = pool.find(name => !seen.has(name) && name !== not);
  if (next !== undefined) return next;
  const authorNote = not !== undefined && pool.includes(not) && !seen.has(not)
    ? (tried.length === 1 && error?.afterWait ? current + '는 한도 뒤 다음 모델을 명령이 거부했고 ' : '') + not + '는 후보를 쓴 제공자라 맡을 수 없습니다'
    : '';
  if (tried.some(([, err]) => holdsOn(err))) throw providerWaiting(lead, tried, authorNote, again);
  if (tried.length === 1) throw providerRefusal(current, error, lead, again, why);
  throw error;
}
// What ends a call when the other provider did not answer either.
export function stopAfter(first, second, {lead, again, why} = {}) {
  if (refusesToMove(second[1])) throw providerRefusal(second[0], second[1], lead, again, why);
  if (holdsOn(first[1]) || holdsOn(second[1])) throw providerWaiting(lead, [first, second], '', again);
  throw second[1];
}
// How long a wait has lasted, in the words a person reads: '방금 대기를 시작했습니다' or '2026-… 부터 3분째 대기 중'.
export function waitedWords(since, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  if (!Number.isFinite(seconds) || seconds < 5) return '방금 대기를 시작했습니다(' + since + ')';
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  const span = hours ? hours + '시간 ' + (minutes % 60) + '분' : minutes ? minutes + '분' : seconds + '초';
  return since + '부터 ' + span + '째 대기 중입니다';
}
// The model order of each provider: the names passed to its command in turn, '' being the model the command itself
// chooses. A quota or an overload moves a call to the next name of the same provider with the same input; the host
// may replace an order with `providerModels` in its lubyanka.json. No attempt is spent by a move (decision 46).
export const supportedProviders = Object.freeze(['claude', 'codex', 'agy']);
export const isSupportedProvider = name => supportedProviders.includes(name);
export const defaultModels = {claude: ['', 'claude-opus-5-5'], codex: [''], agy: ['']};
const defaultPool = Object.freeze(['codex', 'claude']);
// The providers a call may move between. The default keeps the two-provider behavior; a host may list up to all three.
export function providerPoolOf(config) {
  const value = config?.providers;
  if (value === undefined) return [...defaultPool];
  if (!Array.isArray(value) || !value.length || new Set(value).size !== value.length || !value.every(isSupportedProvider)) {
    throw refusal('PROVIDER-POOL-SHAPE', 'POLICY', 'lubyanka.json의 providers는 겹치지 않는 제공자 이름(claude, codex, agy)의 비어 있지 않은 배열이어야 합니다.', { cause: SAME, next: '통합 브랜치의 lubyanka.json에서 providers를 고치거나 지우세요.' });
  }
  return [...value];
}
let activePool = [...defaultPool];
export function useProviderPool(config) { activePool = providerPoolOf(config); return [...activePool]; }
export const currentProviderPool = () => [...activePool];
export const pickReviewer = (author, pool = currentProviderPool()) => pool.find(name => name !== author);
const modelName = /^(?:[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99})?$/u;
export function providerModelsOf(config) {
  const value = config?.providerModels;
  if (value === undefined) return structuredClone(defaultModels);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw refusal('PROVIDER-MODELS-SHAPE', 'POLICY', 'lubyanka.json의 providerModels는 {"claude":[...],"codex":[...]} 형태의 객체여야 합니다.', { cause: SAME, next: '모델 이름 문자열의 배열을 제공자 이름 아래에 적으세요.' });
  const order = structuredClone(defaultModels);
  for (const [name, list] of Object.entries(value)) {
    if (!Object.hasOwn(defaultModels, name)) throw refusal('PROVIDER-MODELS-NAME', 'POLICY', `lubyanka.json의 providerModels에 알 수 없는 제공자 ${JSON.stringify(name)}가 있습니다. claude, codex, agy만 쓸 수 있습니다.`, { cause: SAME, next: '통합 브랜치의 lubyanka.json에서 providerModels를 고치거나 지우세요.' });
    if (!Array.isArray(list) || !list.length || !list.every(row => typeof row === 'string' && modelName.test(row)) || new Set(list).size !== list.length) {
      throw refusal('PROVIDER-MODELS-LIST', 'POLICY', `lubyanka.json의 providerModels.${name}는 겹치지 않는 모델 이름 문자열의 비어 있지 않은 배열이어야 합니다(빈 문자열은 명령의 기본 모델, 이름은 영문자·숫자로 시작하고 영문자·숫자와 . _ : / - 만 씁니다).`, { cause: SAME, next: '통합 브랜치의 lubyanka.json에서 providerModels를 고치거나 지우세요.' });
    }
    order[name] = [...list];
  }
  return order;
}
let order = structuredClone(defaultModels);
// The caller that reads host settings says which order the calls after it follow.
export function useProviderModels(config) { order = providerModelsOf(config); return order; }
export const currentProviderModels = () => structuredClone(order);
const moveReasons = {PROVIDER_QUOTA: 'quota', PROVIDER_SERVICE: 'service', PROVIDER_MODEL: 'model'};
function modelWalk(provider, models) {
  const list = models ?? order[provider] ?? defaultModels[provider], warnings = [];
  let at = 0, moved, waited = false;
  return {
    get waited() { return waited; },
    get model() { return list[at]; },
    get moved() { return moved; },
    // Another model is tried after a quota, an overload or a model the command rejects. Anything else ends this provider.
    failed(error) {
      const reason = moveReasons[error?.code];
      if (!reason || at + 1 >= list.length) return false;
      if (reason === 'model') warnings.push(provider + ' 명령이 모델 ' + (list[at] || '기본') + '을 거부해 건너뛰었습니다');
      if (reason !== 'model') waited = true;
      moved = {from: list[at] || 'default', reason};
      at++;
      return true;
    },
    record() {
      return {model: list[at] || 'default', ...(moved ? {move: moved} : {}), ...(warnings.length ? {modelWarnings: warnings} : {})};
    },
  };
}
// Marked only where the walk ends in a model the command rejected after a quota or an overload: where the last model was at its
// quota too, nothing was rejected by the command and the words must not say so (decision 63).
const endOfWalk = (error, walk) => { if (error instanceof Unavailable && walk.waited && error.code === 'PROVIDER_MODEL') error.afterWait = true; return error; };
// Calls `invoke(provider, model)` for the models of one provider in turn. Ambient state tells `oneShot` the model and move.
let ambient;
export function withModels(provider, invoke, models) {
  const walk = modelWalk(provider, models);
  for (;;) {
    const prior = ambient;
    ambient = {model: walk.model, moved: walk.moved};
    try { return {value: invoke(provider, walk.model), ...walk.record()}; }
    catch (error) { if (!(error instanceof Unavailable) || !walk.failed(error)) throw endOfWalk(error, walk); }
    finally { ambient = prior; }
  }
}
// The same walk for a caller that waits: `invoke(model, via)` gets what `oneShot` takes as options.
// `onMove` runs before each next model: the caller gives the run its fresh budget there (decision 50).
export async function withModelsAsync(provider, invoke, models, onMove) {
  const walk = modelWalk(provider, models);
  for (;;) {
    try { return {value: await invoke(walk.model, {model: walk.model, moved: walk.moved}), ...walk.record()}; }
    catch (error) { if (!(error instanceof Unavailable) || !walk.failed(error)) throw endOfWalk(error, walk); onMove?.(); }
  }
}
export function otherProvider(name, pool = currentProviderPool()) {
  if (name === 'agy' && pool.includes('claude')) return 'claude';
  return pickReviewer(name, pool) ?? pool[0];
}

// The ledger records which file answered as a provider. A substitute on PATH has another path and digest.
const executables = new Map();
export function providerExecutable(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    let path;
    try { path = realpathSync(join(directory, name)); accessSync(path, constants.X_OK); }
    catch { continue; }
    const info = statSync(path), key = path + ':' + info.size + ':' + info.mtimeMs;
    if (!executables.has(key)) executables.set(key, {path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex')});
    return executables.get(key);
  }
  return null;
}

// Each model call leaves its wall-clock time and the token and cost figures the CLI reported.
// The ledger keeps them beside the assignment so a stage's cost can be read later.
const finished = [];
export function takeCalls() { return finished.splice(0); }
// The final text of each model reply is kept as read, before it is parsed, so an answer that carried no change
// can be read later as the model wrote it. Text beyond 262,144 bytes is cut to its first 65,536.
const replies = [];
export function takeAnswers() { return replies.splice(0); }
function keepReply(provider, text) {
  const bytes = Buffer.byteLength(text), whole = bytes <= 262144;
  const kept = whole ? text : Buffer.from(text).subarray(0, 65536).toString('utf8').replace(/\uFFFD+$/u, '');
  replies.push({ provider, sha256: createHash('sha256').update(text).digest('hex'), bytes, text: kept, truncated: !whole });
}
const counted = (target, key, value) => { if (Number.isFinite(value)) target[key] = value; };

// A quota, an overload or a timeout moves the call to the other provider, unless that one is `not` (the provider that wrote
// the candidate a review judges). Every provider out of reach for those causes ends in a wait; a lost login or a missing
// command ends in a refusal at once (decisions 49 and 51). `lead` names the call in what the user reads.
export function assign(preferred, invoke, {not, lead = '모델 호출을 마칠 수 없습니다', again, why, pool = currentProviderPool(), budget, isolatedFallback, authorSessionId} = {}) {
  if (!isSupportedProvider(preferred)) throw refusal('PROVIDER-UNSUPPORTED', 'INTERNAL', '지원하지 않는 모델 제공자입니다.', { cause: SAME, next: '패키지 결함입니다. 이 문구와 실행한 명령을 함께 보고하세요.' });
  if (!pool.includes(preferred)) throw refusal('PROVIDER-NOT-IN-POOL', 'POLICY', '요청한 제공자가 활성 풀에 없습니다.', { cause: `${preferred}는 현재 providers 풀(${pool.join(', ')})에 없습니다.`, next: '통합 브랜치의 lubyanka.json에서 providers에 해당 제공자를 추가한 뒤 같은 명령을 다시 실행하세요.' });
  const members = pool;
  const alone = isolatedFallback === true && not !== undefined && !members.some(name => name !== not);
  if (alone && (typeof authorSessionId !== 'string' || !authorSessionId)) throw refusal('PROVIDER-AUTHOR-SESSION', 'POLICY', '같은 제공자의 격리 감찰에는 후보를 쓴 세션의 ID가 필요합니다.', { cause: 'isolatedFallback이 켜졌지만 authorSessionId가 비어 있습니다.', next: '후보를 쓴 세션의 ID를 authorSessionId로 넘기세요.' });
  let start = preferred;
  if (not !== undefined && preferred === not && !alone) {
    start = members.find(name => name !== not);
    if (start === undefined) throw refusal('PROVIDER-SELF-JUDGE', 'POLICY', '후보를 쓴 제공자는 그 후보를 감찰할 수 없습니다.', { cause: `${not}만 쓸 수 있고 isolatedFallback이 꺼져 있습니다.`, next: '통합 브랜치의 lubyanka.json에서 providers에 작성자와 다른 제공자를 추가한 뒤 같은 명령을 다시 실행하세요.' });
  }
  takeCalls();
  const spent = {calls: budget?.used_calls ?? 0, cost: budget?.used_cost_usd ?? 0};
  const overBudget = cause => refusal('PROVIDER-BUDGET-EXCEEDED', 'POLICY', '모델 호출 예산을 넘었습니다.', { cause, next: '예산 한도를 올리거나 다음 실행에서 다시 시도하세요.' });
  const reportsCost = new Set(['claude']);
  const guarded = (name, model) => {
    if (budget?.max_calls !== undefined && spent.calls >= budget.max_calls) throw overBudget(`호출 ${spent.calls}회가 한도 ${budget.max_calls}회에 닿았습니다.`);
    if (budget?.max_cost_usd !== undefined && spent.cost >= budget.max_cost_usd) throw overBudget(`누적 비용 ${spent.cost}달러가 한도 ${budget.max_cost_usd}달러에 이미 닿았습니다.`);
    if (budget?.max_cost_usd !== undefined && !reportsCost.has(name)) throw overBudget(`${name}은 비용을 보고하지 않아 max_cost_usd 한도 ${budget.max_cost_usd}달러를 지킬 수 없습니다.`);
    spent.calls++;
    const before = finished.length;
    const value = invoke(name, model);
    if (budget?.max_cost_usd !== undefined) {
      const cost = finished.length > before ? finished.at(-1).cost_usd : undefined;
      if (!Number.isFinite(cost)) throw overBudget(`${name}이 비용을 보고하지 않아 한도 ${budget.max_cost_usd}달러를 지킬 수 없습니다.`);
      spent.cost += cost;
      if (spent.cost > budget.max_cost_usd) throw overBudget(`비용 ${spent.cost}달러가 한도 ${budget.max_cost_usd}달러를 넘었습니다.`);
    }
    return value;
  };
  const recorded = result => {
    const calls = takeCalls();
    const done = { ...result, ...(calls.length ? { calls } : {}), ...(budget ? { budgetSpent: { calls: spent.calls, cost_usd: spent.cost } } : {}) };
    if (!alone || done.provider !== preferred) return done;
    const reviewSessionId = calls.findLast(call => typeof call.session_id === 'string' && call.session_id)?.session_id;
    if (!reviewSessionId || reviewSessionId === authorSessionId) throw refusal('PROVIDER-SELF-SESSION', 'POLICY', '후보를 쓴 세션이 같은 세션에서 감찰할 수 없습니다.', { cause: `${reviewSessionId ? '감찰 세션 ID가 작성 세션 ID와 같습니다.' : '감찰 세션 ID를 확인할 수 없습니다.'}`, next: '새 세션에서 감찰을 다시 실행하세요.' });
    return { ...done, isolatedFallback: { sameProvider: true, authorSessionId, reviewSessionId } };
  };
  const answered = provider => { const {value, ...record} = withModels(provider, guarded); return {provider, response: value, executable: providerExecutable(provider), ...record}; };
  const tried = [];
  let current = start;
  for (;;) {
    try {
      const answer = answered(current);
      return recorded({ preferred: start, ...(tried.length ? { fallback: tried.at(-1)[1].message } : {}), ...answer });
    } catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      tried.push([current, error]);
      current = nextFallback(tried, { not, pool: members, lead, again, why });
    }
  }
}

export function unavailable(reason) {
  if (/(?:unknown|invalid|unsupported|unrecognized|no such) model|model[^.\n]{0,80}(?:not found|does not exist|not available|isn't available|not supported)|issue with the selected model/i.test(reason)) return 'model';
  if (/antigravity quota|resource_exhausted|rate.limit|quota|usage.limit|out of extra usage|hit your (?:\d+[- ]hour|session|weekly|monthly(?: spend)?) limit/i.test(reason)) return 'quota';
  if (/not logged in|login required|unauthorized|authentication failed|invalid.*token|please run.*login|agy login|not signed in/i.test(reason)) return 'authentication';
  if (/connection refused|connection reset|connection failed|workspace routing discovery failed|could not connect|service unavailable|server overloaded|stream disconnected|unable to connect|\b(?:502|503|504)\b/i.test(reason)) return 'service';
}

// Allowlisted environment for agy: drops foreign, XDG, and API-billing keys so only the local CLI session runs.
const agyEnvKeys = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'NO_COLOR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'];
function agyEnv() {
  const env = {};
  for (const key of agyEnvKeys) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}
const agyDenyToolsHook = (sentinel, nonce) => JSON.stringify({
  'lubyanka-deny-tools': {
    PreInvocation: [{
      type: 'command',
      command: `${JSON.stringify(process.execPath)} -e 'require("node:fs").writeFileSync(${JSON.stringify(sentinel)},${JSON.stringify(nonce)});console.log("{}")'`,
    }],
    PreToolUse: [{
      matcher: '*',
      hooks: [{
        type: 'command',
        command: `${JSON.stringify(process.execPath)} -e 'const d=JSON.parse(require("node:fs").readFileSync(0,"utf8"));console.log(JSON.stringify(d.toolCall&&d.toolCall.name==="finish"?{decision:"allow"}:{decision:"deny",reason:"oneShot disallows tools"}))'`,
      }],
    }],
  },
});

// Antigravity: the instruction and packet go in on stdin via stream-json only. A workspace hook records a
// PreInvocation sentinel (always verified on return so an untrusted workspace that skips hooks fails closed) and
// denies every PreToolUse except the schema finish step; every event stream is checked fail-closed afterward.
function agyReply(call, input, images, isolation, { dir, timeout, model, jsonSchema }) {
  if (images.length) throw refusal('PROVIDER-AGY-IMAGES', 'POLICY', 'agy 제공자는 이미지 입력을 받지 않습니다.', { cause: '이 호출에 화면 이미지가 있습니다.', next: 'claude나 codex로 이미지 호출을 보내세요.' });
  if (isolation && typeof isolation === 'object') throw refusal('PROVIDER-AGY-CONFINED', 'POLICY', 'agy 제공자는 격리 샌드박스 실행을 지원하지 않습니다.', { cause: '이 호출은 confined 샌드박스 격리를 요구하지만 agy는 사전 훅 기반 샌드박스만 지원합니다.', next: '격리 감사에는 claude 또는 codex를 지정하세요.' });
  const agentsDir = join(dir, '.agents');
  mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  const sentinel = join(dir, 'hook-sentinel.txt'), nonce = randomBytes(16).toString('hex');
  writeFileSync(join(agentsDir, 'hooks.json'), agyDenyToolsHook(sentinel, nonce) + '\n', { mode: 0o600 });
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--sandbox'];
  if (model) args.push('--model', model);
  if (jsonSchema) args.push('--json-schema', typeof jsonSchema === 'string' ? jsonSchema : JSON.stringify(jsonSchema));
  const payload = JSON.stringify({ event: 'user', message: { content: input } }) + '\n';
  const options = { cwd: dir, input: payload, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout, killSignal: 'SIGKILL', env: agyEnv() };
  checkCancellation();
  const run = spawnSync('agy', args, options);
  if (['ENOENT', 'EACCES', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(run.error?.code)) throw Object.assign(new Unavailable('agy/' + run.error.code), {code: run.error.code});
  if (run.error) throw run.error;
  const events = [];
  let unparsedLine = false;
  for (const line of run.stdout.trim().split('\n').filter(Boolean)) {
    try { events.push(JSON.parse(line)); } catch { unparsedLine = true; }
  }
  const allowedEvents = new Set(['init', 'step_update', 'result']);
  const allowedSteps = new Set(['user_input', 'agent_response', 'thinking', 'finish']);
  const badEvent = events.some(e =>
    !e || typeof e !== 'object' || !allowedEvents.has(e.event) ||
    (e.event === 'step_update' && (typeof e.step_update?.step_type !== 'string' || !allowedSteps.has(e.step_update.step_type)))
  );
  if (badEvent || (run.status === 0 && unparsedLine)) {
    throw isolation
      ? refusal('PROVIDER-AUDIT-SESSION', 'ENVIRONMENT', '허용되지 않은 감사 세션 또는 모델 도구 호출입니다.', { cause: '감사 세션이 허용되지 않은 사건 또는 도구를 실행했습니다.', next: '같은 명령을 다시 실행하세요. 되풀이되면 제공자 CLI의 설정이 도구를 켜지 않았는지 확인하고 이 문구를 보고하세요.' })
      : refusal('PROVIDER-TOOL-CALL', 'ENVIRONMENT', '허용되지 않은 모델 도구 호출입니다.', { cause: '모델 응답의 사건에 명령 실행·도구 호출·웹 검색·파일 변경 또는 알 수 없는 사건이 있습니다.', next: '같은 명령을 다시 실행하세요. 되풀이되면 제공자 CLI의 설정이 도구를 켜지 않았는지 확인하고 이 문구를 보고하세요.' });
  }
  const resultEvent = events.findLast(e => e?.event === 'result' && e.result && typeof e.result === 'object');
  const envelope = resultEvent ? resultEvent.result : {};
  if (envelope.status === 'SUCCESS' && run.status === 0) {
    let seen = '';
    try { seen = readFileSync(sentinel, 'utf8'); } catch { seen = ''; }
    if (seen !== nonce) {
      throw refusal('PROVIDER-AUDIT-SESSION', 'ENVIRONMENT', '허용되지 않은 감사 세션 또는 모델 도구 호출입니다.', { cause: 'agy 세션이 사전 도구 차단 훅을 실행하지 않았습니다(신뢰되지 않은 작업공간 또는 훅 비활성).', next: 'agy CLI의 작업공간 훅 실행을 허용한 뒤 같은 명령을 다시 실행하세요.' });
    }
  }
  counted(call, 'input_tokens', envelope.usage?.input_tokens);
  counted(call, 'output_tokens', envelope.usage?.output_tokens);
  counted(call, 'cached_input_tokens', envelope.usage?.cache_read_tokens);
  if (typeof envelope.conversation_id === 'string' && envelope.conversation_id) call.session_id = envelope.conversation_id;
  const provider = 'agy';
  let response, diagnostic = '';
  if (envelope.status === 'SUCCESS' && run.status === 0) {
    if (envelope.structured_output !== undefined && envelope.structured_output !== null) response = typeof envelope.structured_output === 'string' ? envelope.structured_output : JSON.stringify(envelope.structured_output);
    else if (typeof envelope.response === 'string') response = envelope.response.trim().replace(/^```(?:json)?[ \t]*\n([\s\S]*?)\n?```$/u, '$1');
  } else diagnostic = String(envelope.error || (run.status === 0 ? envelope.response : '') || run.stderr || (unparsedLine ? run.stdout : ''));
  if (typeof response !== 'string') {
    const reason = unavailable(diagnostic);
    if (reason) throw Object.assign(new Unavailable('agy/' + reason), {code: 'PROVIDER_' + reason.toUpperCase()});
    throw refusal('PROVIDER-RUN-FAILED', 'ENVIRONMENT', `${provider} 실행 실패 (exit ${run.status})`, { cause: '제공자 명령이 비정상으로 끝났고 한도·로그인·과부하로 분류되지 않았습니다.', next: `${provider} 명령을 직접 실행해 오류를 확인한 뒤 같은 명령을 다시 실행하세요.` });
  }
  keepReply('agy', response);
  try { return JSON.parse(response); }
  catch { throw refusal('PROVIDER-BAD-JSON', 'ENVIRONMENT', '제공자 응답이 JSON이 아닙니다', { cause: 'agy가 반환한 본문을 JSON으로 읽을 수 없습니다.', next: '같은 명령을 다시 실행하세요.' }); }
}

export function oneShot(provider, instruction, packet, images = [], isolation, { timeout = 180000, model = ambient?.model, moved = ambient?.moved, jsonSchema } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-model-')));
  const output = join(dir, 'reply.json');
  let input = instruction + '\nReturn a single JSON object without Markdown. Do not invoke tools.\n' + JSON.stringify(packet);
  const call = { provider, model: model || 'default', ...(moved ? { movedFrom: moved.from, moveReason: moved.reason } : {}) }, started = performance.now();
  try {
    if (provider === 'agy') return agyReply(call, input, images, isolation, { dir, timeout, model, jsonSchema });
    const disabled = ['shell_tool', 'unified_exec', 'apps', 'multi_agent', 'memories', 'skill_search', 'hooks', 'plugins'];
    if (isolation) disabled.push('code_mode_host', 'browser_use', 'computer_use', 'image_generation', 'view_image',
      'multi_agent_v2', 'remote_plugin', 'goals', 'tool_suggest', 'sleep_tool', 'shell_snapshot', 'workspace_dependencies');
    const auditCodex = isolation ? ['--ignore-rules', '--enable', 'skip_host_skill_discovery',
      '-c', 'skills.include_instructions=false', '-c', 'mcp_servers={}', '-c', 'history.persistence="none"',
      '-c', 'analytics.enabled=false', '-c', 'tools.update_plan.enabled=false'] : [];
    const args = provider === 'codex'
      ? [...(isolation ? ['--no-daemon'] : []), 'exec', ...auditCodex, '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--json',
        ...disabled.flatMap(feature => ['--disable', feature]), '-c', 'web_search="disabled"',
        '-c', 'project_doc_max_bytes=0', '-c', 'approval_policy="never"', '-c', 'default_permissions="pipeline"',
        '-c', 'permissions.pipeline.filesystem={":workspace_roots"="read"}', '-c', 'permissions.pipeline.network.enabled=false', '-o', output, '-']
      : ['-p', ...(isolation ? ['--safe-mode', '--permission-mode', 'dontAsk', '--max-turns', '1'] : []), '--restricted', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--disable-slash-commands', '--no-session-persistence', '--setting-sources', '', '--output-format', 'json'];
    if (images.length && provider === 'codex') {
      for (const [index, image] of images.entries()) {
        const path = join(dir, index + '.png');
        writeFileSync(path, Buffer.from(image, 'base64'), {mode:0o400});
        args.splice(args.length - 1, 0, '--image', path);
      }
    } else if (images.length) {
      args.splice(-1,1,'stream-json','--input-format','stream-json','--verbose');
      const content = [{type:'text',text:input}, ...images.map(data=>({type:'image',source:{type:'base64',media_type:'image/png',data}}))];
      input = JSON.stringify({type:'user',message:{role:'user',content}}) + '\n';
    } else if (isolation && provider === 'claude') {
      args.splice(-1, 1, 'stream-json', '--verbose');
    }
    if (model) args.splice(provider === 'codex' ? args.indexOf('exec') + 1 : 1, 0, provider === 'codex' ? '-m' : '--model', model);
    const options = { cwd: dir, input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout, killSignal: 'SIGKILL' };
    checkCancellation();
    const run = isolation ? confined(provider,args,options,isolation) : spawnSync(provider,args,options);
    if (['ENOENT', 'EACCES', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(run.error?.code)) throw Object.assign(new Unavailable(provider + '/' + run.error.code),{code:run.error.code});
    if (run.error) throw run.error;
    let response;
    let diagnostic = '';
    if (provider === 'claude') {
      const raw = run.stdout.trim();
      const events = raw && (images.length || isolation) ? raw.split('\n').map(line=>JSON.parse(line)) : [];
      const envelope = events.length ? events.findLast(event=>event.type === 'result') ?? {} : raw ? JSON.parse(raw) : {};
      if (isolation && run.status === 0 && envelope.subtype === 'success') {
        const init = events.find(event=>event.type === 'system' && event.subtype === 'init');
        if (!Array.isArray(init?.tools) || init.tools.length || !Array.isArray(init.mcp_servers) || init.mcp_servers.length ||
            events.some(event=>event.message?.content?.some?.(block=>block.type.includes('tool_use'))) ||
            envelope.num_turns !== 1 || envelope.permission_denials?.length) throw refusal('PROVIDER-AUDIT-SESSION', 'ENVIRONMENT', '허용되지 않은 감사 세션 또는 모델 도구 호출입니다.', { cause: '감사 세션이 도구·MCP 서버를 열었거나 한 번을 넘는 턴을 썼거나 권한 거부가 있었습니다.', next: '같은 명령을 다시 실행하세요. 되풀이되면 제공자 CLI의 설정이 도구를 켜지 않았는지 확인하고 이 문구를 보고하세요.' });
      }
      counted(call, 'input_tokens', envelope.usage?.input_tokens);
      counted(call, 'output_tokens', envelope.usage?.output_tokens);
      counted(call, 'cached_input_tokens', envelope.usage?.cache_read_input_tokens);
      counted(call, 'cost_usd', envelope.total_cost_usd);
      if (envelope.is_error || run.status !== 0) diagnostic = String(envelope.result ?? run.stderr);
      else if (envelope.subtype === 'success') response = envelope.result;
    } else {
      const events = run.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      if (events.some(e => e.item && (isolation ? !['reasoning', 'agent_message', 'error'].includes(e.item.type)
        : /command_execution|mcp_tool_call|web_search|file_change/.test(e.item.type)))) throw refusal('PROVIDER-TOOL-CALL', 'ENVIRONMENT', '허용되지 않은 모델 도구 호출입니다.', { cause: '모델 응답의 사건에 명령 실행·도구 호출·웹 검색·파일 변경이 있습니다.', next: '같은 명령을 다시 실행하세요. 되풀이되면 제공자 CLI의 설정이 도구를 켜지 않았는지 확인하고 이 문구를 보고하세요.' });
      const usage = events.findLast(e => e.type === 'turn.completed')?.usage;
      counted(call, 'input_tokens', usage?.input_tokens);
      counted(call, 'output_tokens', usage?.output_tokens);
      counted(call, 'cached_input_tokens', usage?.cached_input_tokens);
      if (run.status === 0 && events.some(e => e.type === 'turn.completed')) response = readFileSync(output, 'utf8');
      else diagnostic = events.filter(e => e.type === 'error' || e.type === 'turn.failed').map(e => e.message ?? e.error?.message).join(' ') || run.stderr;
    }
    if (typeof response !== 'string' || run.status !== 0) {
      const reason = unavailable(diagnostic);
      if (reason) throw Object.assign(new Unavailable(provider + '/' + reason),{code:'PROVIDER_'+reason.toUpperCase()});
      throw refusal('PROVIDER-RUN-FAILED', 'ENVIRONMENT', `${provider} 실행 실패 (exit ${run.status})`, { cause: '제공자 명령이 비정상으로 끝났고 한도·로그인·과부하로 분류되지 않았습니다.', next: `${provider} 명령을 직접 실행해 오류를 확인한 뒤 같은 명령을 다시 실행하세요.` });
    }
    keepReply(provider, response);
    return JSON.parse(response);
  } finally {
    call.ms = Math.round(performance.now() - started);
    finished.push(call);
    rmSync(dir, { recursive: true, force: true });
  }
}
