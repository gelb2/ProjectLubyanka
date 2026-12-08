import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { refusal, SAME } from '../shared/refusal.mjs';

// The session port: the event an adapter hands in and the decision the core hands back.
// The core names no product. Each product is an adapter folder that translates in both directions.
export const PORT = 1;
export const kinds = ['instruction', 'tool-before', 'tool-after', 'stop', 'session-start', 'config-change', 'probe'];
export const verdicts = ['pass', 'deny', 'ask-user', 'hold'];
export const profiles = ['managed'];
export const toolClasses = ['shell', 'edit', 'read', 'search', 'package', 'ask-user', 'agent', 'message', 'schedule', 'web', 'other'];

const malformed = (field) => refusal('SESSION-EVENT-MALFORMED', 'INPUT', `세션 사건 형식 오류 · ${field}`, {
  cause: SAME, next: '어댑터가 넘긴 사건의 ' + field + ' 항목을 고친 뒤 같은 입력을 다시 보내세요.',
});

// An event the core takes: the field names and kinds of P-2. A violation is refused by the field.
export function checkEvent(event) {
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(event)) throw malformed('event');
  if (event.port !== PORT) throw malformed('port');
  if (!kinds.includes(event.kind)) throw malformed('kind');
  if (typeof event.product !== 'string' || !event.product) throw malformed('product');
  if (!object(event.session) || !/^[a-f0-9]{64}$/u.test(event.session.id ?? '')) throw malformed('session.id');
  if (typeof event.cwd !== 'string' || !event.cwd) throw malformed('cwd');
  if (event.roots !== undefined && (!Array.isArray(event.roots) || event.roots.some(root => typeof root !== 'string'))) throw malformed('roots');
  if (event.workspace !== undefined && event.workspace !== null && typeof event.workspace !== 'string') throw malformed('workspace');
  if (!profiles.includes(event.profile)) throw malformed('profile');
  if (event.kind === 'instruction' && !object(event.instruction)) throw malformed('instruction');
  if (event.kind === 'tool-before' || event.kind === 'tool-after') {
    if (!object(event.tool)) throw malformed('tool');
    if (!toolClasses.includes(event.tool.class)) throw malformed('tool.class');
  }
  return event;
}

// The decision the core returns (P-3). `pass` is "the device does not stop this".
export function decision(verdict, rule, { reason = null, context = null, notice = null } = {}) {
  return { port: PORT, verdict, rule, reason, context, notice };
}
export const pass = (rule, extra) => decision('pass', rule, extra);
export const deny = (rule, reason, extra) => decision('deny', rule, { ...extra, reason });
export const hold = (reason, rule, extra) => decision('hold', rule, { ...extra, reason });
export const askUser = (rule, reason, extra) => decision('ask-user', rule, { ...extra, reason });

export function checkDecision(value) {
  if (!value || typeof value !== 'object' || value.port !== PORT || !verdicts.includes(value.verdict))
    throw malformed('decision');
  if (['deny', 'hold', 'ask-user'].includes(value.verdict) && (typeof value.reason !== 'string' || !value.reason))
    throw malformed('decision.reason');
  return value;
}

const nothingToTheUser = ' 사용자가 이 세션에 직접 지시하면 실행할 수 있습니다. 사용자에게 위 내용을 그대로 보여 주세요.';
// The product cannot show a permission prompt: the core's question becomes a refusal that tells the user how to proceed.
export function lower(value, declaration, event) {
  if (value.verdict !== 'ask-user') return value;
  const modes = declaration.askUser?.modes;
  if (Array.isArray(modes) && modes.includes(event?.mode?.permission)) return value;
  return { ...value, verdict: 'deny', reason: value.reason + nothingToTheUser };
}

// An adapter is a folder under `adapters/` with a session.json declaration (P-4). The scan reads the declarations only.
export function declaredAdapters(packageDir) {
  const base = join(packageDir, 'adapters');
  const found = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let declaration;
    try { declaration = JSON.parse(readFileSync(join(base, entry.name, 'session.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (declaration.sessionPort !== PORT || declaration.id !== entry.name)
      throw refusal('SESSION-ADAPTER-DECLARATION', 'INTEGRITY', `세션 어댑터 선언이 다릅니다 · ${entry.name}`, {
        cause: SAME, next: 'adapters/' + entry.name + '/session.json의 sessionPort와 id(폴더 이름)를 고치세요.',
      });
    found.push({ id: declaration.id, dir: join(base, entry.name), entry: join(base, entry.name, 'session.mjs'), declaration });
  }
  return found.sort((a, b) => a.id.localeCompare(b.id));
}

// The adapter the registrations written up to 0.14.7 call through the old entry point.
export function legacyAdapter(packageDir) {
  const legacy = declaredAdapters(packageDir).filter(({ declaration }) => declaration.legacyEntry === true);
  if (legacy.length !== 1) throw refusal('SESSION-LEGACY-ADAPTER', 'INTEGRITY', '옛 세션 입구를 맡은 어댑터가 하나가 아닙니다.', {
    cause: SAME, next: 'adapters 아래 session.json 가운데 legacyEntry가 true인 것이 하나만 남게 고치세요.',
  });
  return legacy[0];
}

// One adapter command is one process: JSON in on the standard input, the adapter's last line out.
export function runAdapter(adapter, args, input, { signals = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [adapter.entry, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.once('error', reject);
    const forward = (signal) => () => child.kill(signal);
    const handlers = signals ? [['SIGINT', forward('SIGINT')], ['SIGTERM', forward('SIGTERM')]] : [];
    for (const [signal, handler] of handlers) process.once(signal, handler);
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
    child.once('close', (code, signal) => {
      for (const [name, handler] of handlers) process.removeListener(name, handler);
      const stdout = Buffer.concat(out).toString(), stderr = Buffer.concat(err).toString();
      const detail = stderr.trim() || stdout.trim() || String(signal ?? code);
      if (code !== 0) return reject(refusal('SESSION-ADAPTER-RUN', 'ENVIRONMENT', '세션 어댑터 실행 실패', { cause: detail }));
      resolve({ stdout, stderr });
    });
  });
}
