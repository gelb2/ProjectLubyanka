#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { lstat, mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existing, replace } from '../../src/core/session/records.mjs';
import { classify, isEntry, main, readDeclaration, sha256 } from '../session-kit.mjs';

// The Codex adapter of the session device: its event names, the fields of its hook input, the `.codex`
// registration and the shape of the answers it understands. The rules are the core's.
const here = dirname(fileURLToPath(import.meta.url));
export const declaration = readDeclaration(here);
// The registrations written up to 0.14.7 call the package's old entry point, which hands the hook to this file.
const entry = fileURLToPath(new URL('../../session.mjs', import.meta.url));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const kinds = {
  UserPromptSubmit: 'instruction', PreToolUse: 'tool-before', PostToolUse: 'tool-after', Stop: 'stop', SessionStart: 'session-start',
};

// The product's hook input as a port event. `registration` is what the registered command line carries.
export function toEvent(raw, registration = {}) {
  if (!raw.session_id) throw Error('세션 식별자가 없습니다.');
  const kind = kinds[raw.hook_event_name];
  if (!kind || declaration.events[kind] !== true) throw Error('지원하지 않는 세션 이벤트입니다.');
  const event = {
    port: 1, product: declaration.id, kind,
    session: { id: sha256(raw.session_id), native: raw.session_id, agent: raw.agent_id ? { id: raw.agent_id, type: raw.agent_type ?? null } : null },
    turn: { native: raw.turn_id ?? null },
    cwd: raw.cwd, workspace: registration.workspace ?? null, roots: registration.root ? [registration.root] : [],
    profile: 'managed', mode: { permission: raw.permission_mode ?? null },
  };
  if (kind === 'instruction')
    event.instruction = { text: raw.prompt, origin: raw.agent_id ? 'notice' : 'human', evidence: { basis: raw.agent_id ? 'agent-event' : 'prompt-event' } };
  if (kind === 'tool-before') event.tool = { ...classify(declaration, raw.tool_name, raw.tool_input), call: raw.tool_use_id ?? null };
  if (kind === 'stop')
    event.stop = { continued: raw.stop_hook_active === true, lastMessage: raw.last_assistant_message ?? null, pending: { background: 0, scheduled: 0 } };
  return event;
}

// The core's decision in the answers Codex reads. A pass is no decision: an empty object, a notice for the user excepted.
export function fromDecision(decision, raw) {
  const event = raw.hook_event_name;
  if (decision.verdict === 'hold') return { decision: 'block', reason: decision.reason };
  if (event === 'UserPromptSubmit') {
    if (decision.verdict === 'deny') return { decision: 'block', reason: decision.reason };
    if (decision.context) return { hookSpecificOutput: { hookEventName: event, additionalContext: decision.context } };
  }
  if (event === 'PreToolUse' && decision.verdict === 'deny')
    return { hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: decision.reason } };
  return decision.notice ? { systemMessage: decision.notice } : {};
}

function render(root, workspace, allowWorkflow, prior, previousHooks) {
  // A project-installed copy follows the repository when it is moved or cloned.
  const local = relative(root, entry);
  const projectInstall = workspace === root && !isAbsolute(local) && !local.startsWith('../');
  const program = projectInstall ? '"$(git rev-parse --show-toplevel)"/' + quote(local) : quote(entry);
  const invoke = 'node ' + program;
  const serve = workspace === root ? ' serve' : ' serve ' + quote(root);
  const hookArgs = workspace === root ? ' hook' : ' hook ' + quote(root) + ' ' + quote(workspace);
  const block = [
    '[mcp_servers.lubyanka]',
    'command = "/bin/sh"',
    'args = ' + JSON.stringify(['-c', 'exec ' + invoke + serve]),
    'tool_timeout_sec = 3600',
    'required = true',
  ].join('\n');
  const profile = 'default_permissions = ":read-only"';
  const topLevel = prior.text.split(/^\s*\[/mu, 1)[0];
  if (
    /^\s*(?:default_permissions|sandbox_mode)\s*=/mu.test(topLevel) &&
    !topLevel.split('\n').some((line) => line.trim() === profile)
  ) {
    throw Error('프로젝트의 기존 실행 권한 설정과 세션 읽기 전용 설정이 충돌합니다.');
  }
  const registered = /^\s*\[mcp_servers\.lubyanka\]\s*$/mu.test(prior.text);
  if (registered && !prior.text.includes(block))
    throw Error('기존 lubyanka MCP 설정의 실행 경로가 다릅니다.');
  const body = previousHooks.text ? JSON.parse(previousHooks.text) : {};
  body.hooks ??= {};
  const command = invoke + hookArgs + ' || exit 2';
  for (const event of ['UserPromptSubmit', 'PreToolUse', 'Stop']) {
    const rows = (body.hooks[event] ??= []);
    if (rows.some((row) => row.hooks?.some((hook) => hook.command === command))) continue;
    if (rows.some((row) => row.hooks?.some((hook) => hook.statusMessage === 'Lubyanka session')))
      throw Error('기존 세션 등록 경로가 다릅니다.');
    rows.push({ hooks: [{ type: 'command', command, statusMessage: 'Lubyanka session' }] });
  }
  let next = registered ? prior.text : prior.text + '\n' + block + '\n';
  if (!topLevel.split('\n').some((line) => line.trim() === profile)) next = profile + '\n' + next;
  if (allowWorkflow) {
    const section = '[mcp_servers.lubyanka.tools.workflow]';
    const permission = section + '\napproval_mode = "approve"';
    if (prior.text.includes(section) && !prior.text.includes(permission))
      throw Error('프로젝트가 지정한 기존 workflow 승인 정책을 확인하세요.');
    if (!next.includes(permission)) next += '\n' + permission + '\n';
  }
  return [next, JSON.stringify(body, null, 2) + '\n'];
}

// Registers the hooks and the tool server in the session folder's `.codex`. `receipt` is the registration
// the package kept from an earlier install; the files a person did not touch since stay replaceable.
export async function install({ roots: [root], workspace, allowWorkflow = false, receipt = {} }) {
  if (process.env.CODEX_HOME && join(workspace, '.codex') === resolve(process.env.CODEX_HOME))
    throw Error('사용자 전역 설정과 분리된 프로젝트 세션 폴더를 지정하세요.');
  const dir = join(workspace, '.codex');
  await mkdir(dir, { recursive: true });
  if (!(await lstat(dir)).isDirectory()) throw Error('세션 설정 디렉터리를 확인하세요.');
  const config = join(dir, 'config.toml');
  const hooks = join(dir, 'hooks.json');
  const prior = await existing(config);
  const previousHooks = await existing(hooks);
  const paths = declaration.configPaths.slice().sort();
  const previous = [prior, previousHooks];
  const contents = render(root, workspace, allowWorkflow, prior, previousHooks);
  const sameRoot = receipt.root === root && receipt.workspace === workspace;
  const empty = { text: '' };
  const defaults = [false, true].map(allow => render(root, workspace, allow, empty, empty));
  const generated = {};
  for (const [i, path] of paths.entries()) {
    const old = previous[i];
    const known = sameRoot && (receipt.generated
      ? receipt.generated[path] === sha256(old.text)
      : defaults.some(pair => pair[i] === old.text));
    if (workspace === root && (old.missing || known) && defaults.some(pair => pair[i] === contents[i])) {
      generated[path] = sha256(contents[i]);
    }
  }
  await replace(config, prior, contents[0]);
  await replace(hooks, previousHooks, contents[1]);
  return {
    status: 'configured', product: declaration.id,
    files: paths.map((path, i) => ({ path, created: previous[i].missing === true, sha256: sha256(contents[i]) })),
    generated,
    activation: '현재 프로젝트의 Codex에서 MCP 연결 및 훅 신뢰 상태를 확인하세요.',
  };
}

// Runs the headless client on one order and reports the thread it opened. `args` are the session folder and,
// to continue a thread, its id. Nothing but the thread, the exit code and the signal leaves this process.
const identifier = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
export async function run([workspace, resume], order) {
  const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--json', ...(resume ? ['resume', resume] : []), '-'];
  const child = spawn(declaration.programs[0], args, { cwd: workspace, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
  // Consume spawn errors even when stdout closes first.
  closed.catch(() => {});
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  let inputError;
  child.stdin.on('error', error => { inputError = error; });
  child.stdin.end(order);
  let thread;
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      let row;
      try { row = JSON.parse(line); } catch { throw Error('클라이언트의 JSON 이벤트를 읽을 수 없습니다.'); }
      if (row.type !== 'thread.started') continue;
      if (thread && thread !== row.thread_id || !identifier.test(row.thread_id)) throw Error('세션 식별 기록 오류');
      thread = row.thread_id;
    }
    const { code, signal } = await closed;
    if (inputError) throw Error('지시를 클라이언트에 전달할 수 없습니다.');
    if (!thread || resume && resume !== thread) throw Error('클라이언트 세션 결합 오류');
    return { session: thread, code, signal };
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill('SIGTERM');
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  }
}

if (isEntry(import.meta.url)) await main({ declaration, toEvent, fromDecision, install, run }, process.argv.slice(2));
