#!/usr/bin/env node
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existing, replace } from '../../src/core/session/records.mjs';
import { refusal, SAME } from '../../src/core/shared/refusal.mjs';
import { classify, isEntry, main, readDeclaration, sha256 } from '../session-kit.mjs';

// The Antigravity adapter of the session device: its camelCase protojson hook input, the `.agents/hooks.json`
// registration under the `lubyanka` key and the shape of the answers it understands.
const here = dirname(fileURLToPath(import.meta.url));
export const declaration = readDeclaration(here);
const self = fileURLToPath(import.meta.url);
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const kinds = { PreInvocation: 'instruction', PreToolUse: 'tool-before', Stop: 'stop' };
const eventName = (raw) => raw.hookEventName ?? raw.hook_event_name;

export function toEvent(raw, registration = {}) {
  const native = raw.conversationId ?? raw.session_id;
  if (!native) throw refusal('SESSION-EVENT-ANONYMOUS', 'INPUT', '세션 식별자가 없습니다.', { cause: SAME, next: '훅 입력에 conversationId를 넣어 다시 보내세요.' });
  const kind = kinds[eventName(raw)];
  if (!kind || declaration.events[kind] !== true)
    throw refusal('SESSION-EVENT-UNSUPPORTED', 'INPUT', '지원하지 않는 세션 이벤트입니다.', { cause: SAME, next: 'PreInvocation, PreToolUse, Stop 가운데 하나만 등록하세요.' });
  const agentId = raw.agentId ?? raw.agent_id ?? raw.parentConversationId;
  const baseCwd = raw.cwd ?? registration.workspace ?? registration.root;
  let effectiveCwd = baseCwd;
  let shellCwd;
  if (kind === 'tool-before' && raw.toolCall?.name === 'run_command') {
    const rawCwd = raw.toolCall?.args?.Cwd;
    if (rawCwd !== undefined && rawCwd !== '') {
      if (typeof rawCwd !== 'string' || !rawCwd.trim() || rawCwd.includes('\0'))
        throw refusal('SESSION-TOOL-CWD', 'INPUT', '도구 실행 작업 폴더(Cwd) 형식이 올바르지 않습니다.', { cause: SAME, next: 'run_command의 Cwd에 유효한 폴더 경로를 지정하세요.' });
      shellCwd = isAbsolute(rawCwd) ? resolve(rawCwd) : baseCwd ? resolve(baseCwd, rawCwd) : undefined;
      if (!shellCwd)
        throw refusal('SESSION-TOOL-CWD', 'INPUT', '도구 실행 작업 폴더(Cwd) 형식이 올바르지 않습니다.', { cause: SAME, next: 'run_command의 Cwd에 절대 경로를 지정하거나 훅 입력에 cwd를 포함하세요.' });
      effectiveCwd = shellCwd;
    }
  }
  const event = {
    port: 1, product: declaration.id, kind,
    session: { id: sha256(native), native, agent: agentId ? { id: String(agentId), type: raw.agentType ?? raw.agent_type ?? null } : null },
    turn: { native: raw.invocationId ?? null },
    cwd: effectiveCwd, workspace: registration.workspace ?? null, roots: registration.root ? [registration.root] : [],
    profile: 'managed', mode: { permission: raw.permissionMode ?? null },
  };
  // Antigravity PreInvocation fires before every model call and does not carry a verified human-vs-subagent marker,
  // so instructions are reported conservatively as 'notice' rather than claiming direct human prompt authority.
  if (kind === 'instruction')
    event.instruction = { text: raw.lastUserInput, origin: 'notice', evidence: { basis: agentId ? 'agent-event' : 'invocation-event' } };
  if (kind === 'tool-before') {
    const name = raw.toolCall?.name, args = raw.toolCall?.args;
    const input = name === 'run_command'
      ? { command: args?.CommandLine }
      : ['read_file', 'write_file', 'edit_file'].includes(name) && args && typeof args === 'object'
        ? { ...args, ...(typeof args.Path === 'string' ? { path: args.Path, file_path: args.Path } : {}) }
        : args;
    const classified = classify(declaration, name, input);
    if (shellCwd && classified.shell) classified.shell = { ...classified.shell, cwd: shellCwd };
    event.tool = { ...classified, call: raw.toolCall?.id ?? null };
  }
  if (kind === 'stop')
    event.stop = { continued: raw.continuationActive === true, lastMessage: raw.lastAssistantMessage ?? null, pending: { background: raw.fullyIdle === false ? 1 : 0, scheduled: 0 } };
  return event;
}

export function fromDecision(decision, raw) {
  const { verdict, reason } = decision;
  switch (eventName(raw)) {
    case 'PreInvocation':
      if (verdict === 'deny' || verdict === 'hold')
        return { injectSteps: [{ errorMessage: { userMessage: reason } }], terminationBehavior: 'terminate' };
      if (verdict === 'pass' && decision.context) return { injectSteps: [{ systemMessage: { systemMessage: decision.context } }] };
      return {};
    case 'PreToolUse':
      if (verdict === 'deny' || verdict === 'hold') return { decision: 'deny', reason };
      if (verdict === 'ask-user') return { decision: 'ask', reason };
      return {};
    case 'Stop':
      return verdict === 'hold' || verdict === 'deny' ? { decision: 'continue', reason } : {};
    default:
      return {};
  }
}

async function projectDir(workspace) {
  const dir = join(workspace, '.agents');
  const globals = [join(homedir(), '.gemini'), join(homedir(), '.agents')].map((path) => resolve(path));
  const refuse = () => refusal('SESSION-INSTALL-GLOBAL', 'INPUT', '사용자 전역 설정과 분리된 프로젝트 세션 폴더를 지정하세요.', {
    cause: SAME, next: '프로젝트 세션 폴더를 홈 폴더가 아닌 곳으로 고친 뒤 같은 명령을 다시 실행하세요.',
  });
  if (globals.includes(resolve(dir))) throw refuse();
  await mkdir(dir, { recursive: true });
  if (!(await lstat(dir)).isDirectory())
    throw refusal('SESSION-INSTALL-DIRECTORY', 'INPUT', '세션 설정 디렉터리를 확인하세요.', { cause: SAME, next: `${dir}가 폴더인지 확인하세요.` });
  const real = await realpath(dir);
  for (const path of globals) if (real === await realpath(path).catch(() => path)) throw refuse();
  return dir;
}

function render(root, workspace, prior) {
  let body = {};
  if (prior.text) {
    try { body = JSON.parse(prior.text); }
    catch (error) { throw refusal('SESSION-INSTALL-CONFIG', 'INPUT', '세션 설정을 읽을 수 없습니다', { cause: `.agents/hooks.json: ${error.message}`, next: '.agents/hooks.json의 JSON 문법을 고친 뒤 같은 명령을 다시 실행하세요.' }); }
  }
  const local = relative(workspace, self);
  const projectInstall = workspace === root && !isAbsolute(local) && !local.startsWith('../');
  const program = projectInstall ? '"$(git rev-parse --show-toplevel)"/' + quote(local) : quote(self);
  const command = 'node ' + program + (workspace === root ? ' hook' : ' hook ' + quote(root) + ' ' + quote(workspace)) + ' || exit 2';
  const mine = (body.lubyanka ??= {});
  for (const event of Object.keys(kinds)) {
    const rows = (mine[event] ??= []);
    if (event === 'PreToolUse') {
      if (rows.some((row) => row.hooks?.some((hook) => hook.command === command))) continue;
      if (rows.some((row) => row.hooks?.some((hook) => typeof hook.command === 'string' && hook.command.includes('adapters/antigravity/session.mjs'))))
        throw refusal('SESSION-INSTALL-CONFLICT', 'INPUT', '기존 세션 등록 경로가 다릅니다.', { cause: SAME, next: '.agents/hooks.json의 lubyanka 항목을 지운 뒤 같은 명령을 다시 실행하세요.' });
      rows.push({ matcher: '*', hooks: [{ type: 'command', command }] });
    } else {
      if (rows.some((row) => row.command === command)) continue;
      if (rows.some((row) => typeof row.command === 'string' && row.command.includes('adapters/antigravity/session.mjs')))
        throw refusal('SESSION-INSTALL-CONFLICT', 'INPUT', '기존 세션 등록 경로가 다릅니다.', { cause: SAME, next: '.agents/hooks.json의 lubyanka 항목을 지운 뒤 같은 명령을 다시 실행하세요.' });
      rows.push({ type: 'command', command });
    }
  }
  return JSON.stringify(body, null, 2) + '\n';
}

// Registers the hooks under the `lubyanka` key of the session folder's `.agents/hooks.json`, keeping what is there.
export async function install({ roots: [root], workspace, allowWorkflow = false, receipt = {} }) {
  if (allowWorkflow)
    throw refusal('SESSION-INSTALL-WORKFLOW', 'POLICY', 'antigravity 어댑터는 --allow-workflow를 지원하지 않습니다.', { cause: SAME, next: '--allow-workflow 없이 --host antigravity로 다시 실행하세요.' });
  const dir = await projectDir(workspace);
  const path = join(dir, 'hooks.json');
  const prior = await existing(path);
  const next = render(root, workspace, prior);
  const key = declaration.configPaths[0];
  const generated = prior.missing || receipt.generated?.[key] === sha256(prior.text) ? { [key]: sha256(next) } : {};
  await replace(path, prior, next);
  return {
    status: 'configured', product: declaration.id,
    files: [{ path: key, created: prior.missing === true, sha256: sha256(next) }],
    generated,
    activation: '현재 프로젝트의 Antigravity에서 훅 등록과 신뢰 상태를 확인하세요.',
  };
}

if (isEntry(import.meta.url)) await main({ declaration, toEvent, fromDecision, install }, process.argv.slice(2));
