#!/usr/bin/env node
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existing, replace } from '../../src/core/session/records.mjs';
import { refusal, SAME } from '../../src/core/shared/refusal.mjs';
import { classify, isEntry, main, readDeclaration, sha256 } from '../session-kit.mjs';

// The Claude Code adapter of the session device: its event names, the fields of its hook input, the
// `.claude/settings.local.json` and `.mcp.json` registration and the shape of the answers it understands.
const here = dirname(fileURLToPath(import.meta.url));
export const declaration = readDeclaration(here);
const self = fileURLToPath(import.meta.url);
// The tool server is the package's own entry point; the hooks call this adapter.
const serverEntry = fileURLToPath(new URL('../../session.mjs', import.meta.url));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const kinds = { UserPromptSubmit: 'instruction', PreToolUse: 'tool-before', Stop: 'stop' };
const marker = 'Lubyanka session';

export function toEvent(raw, registration = {}) {
  if (!raw.session_id) throw refusal('SESSION-EVENT-ANONYMOUS', 'INPUT', '세션 식별자가 없습니다.', { cause: SAME, next: '훅 입력에 session_id를 넣어 다시 보내세요.' });
  const kind = kinds[raw.hook_event_name];
  if (!kind || declaration.events[kind] !== true)
    throw refusal('SESSION-EVENT-UNSUPPORTED', 'INPUT', '지원하지 않는 세션 이벤트입니다.', { cause: SAME, next: 'UserPromptSubmit, PreToolUse, Stop 가운데 하나만 등록하세요.' });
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

// The core's decision in the answers Claude Code reads. A pass is an empty object, a notice for the user excepted.
export function fromDecision(decision, raw) {
  const event = raw.hook_event_name;
  const { verdict, reason } = decision;
  if (event === 'PreToolUse') {
    const permission = verdict === 'ask-user' ? 'ask' : verdict === 'deny' || verdict === 'hold' ? 'deny' : null;
    if (permission) return { hookSpecificOutput: { hookEventName: event, permissionDecision: permission, permissionDecisionReason: reason } };
  } else if (verdict === 'hold' || verdict === 'deny') {
    return { decision: 'block', reason };
  }
  if (event === 'UserPromptSubmit' && verdict === 'pass' && decision.context)
    return { hookSpecificOutput: { hookEventName: event, additionalContext: decision.context } };
  return decision.notice ? { systemMessage: decision.notice } : {};
}

async function projectDir(workspace) {
  const dir = join(workspace, '.claude');
  const globals = [join(homedir(), '.claude'), process.env.CLAUDE_CONFIG_DIR].filter(Boolean).map((path) => resolve(path));
  const refuse = () => refusal('SESSION-INSTALL-GLOBAL', 'INPUT', '사용자 전역 설정과 분리된 프로젝트 세션 폴더를 지정하세요.', {
    cause: SAME, next: '프로젝트 세션 폴더를 홈 폴더나 CLAUDE_CONFIG_DIR이 아닌 곳으로 고친 뒤 같은 명령을 다시 실행하세요.',
  });
  if (globals.includes(resolve(dir))) throw refuse();
  await mkdir(dir, { recursive: true });
  if (!(await lstat(dir)).isDirectory())
    throw refusal('SESSION-INSTALL-DIRECTORY', 'INPUT', '세션 설정 디렉터리를 확인하세요.', { cause: SAME, next: `${dir}가 폴더인지 확인하세요.` });
  const real = await realpath(dir);
  for (const path of globals) if (real === await realpath(path).catch(() => path)) throw refuse();
  return dir;
}

const parse = (file, text) => {
  if (!text) return {};
  try { return JSON.parse(text); }
  catch (error) { throw refusal('SESSION-INSTALL-CONFIG', 'INPUT', '세션 설정을 읽을 수 없습니다', { cause: `${file}: ${error.message}`, next: `${file}의 JSON 문법을 고친 뒤 같은 명령을 다시 실행하세요.` }); }
};
const conflict = (cause, next) => refusal('SESSION-INSTALL-CONFLICT', 'INPUT', '기존 세션 등록 경로가 다릅니다.', { cause, next });

function render(root, workspace, allowWorkflow, settingsFile, mcpFile) {
  const local = relative(workspace, self);
  const projectInstall = workspace === root && !isAbsolute(local) && !local.startsWith('../');
  const program = (path, rel) => (projectInstall ? '"$(git rev-parse --show-toplevel)"/' + quote(rel) : quote(path));
  const hookCommand = 'node ' + program(self, local) + (workspace === root ? ' hook' : ' hook ' + quote(root) + ' ' + quote(workspace)) + ' || exit 2';
  const serveCommand = 'exec node ' + program(serverEntry, relative(workspace, serverEntry)) + (workspace === root ? ' serve' : ' serve ' + quote(root));
  const settings = parse('.claude/settings.local.json', settingsFile.text);
  settings.hooks ??= {};
  for (const event of Object.keys(kinds)) {
    const rows = (settings.hooks[event] ??= []);
    if (rows.some((row) => row.hooks?.some((hook) => hook.command === hookCommand))) continue;
    if (rows.some((row) => row.hooks?.some((hook) => hook.statusMessage === marker)))
      throw conflict('기존 세션 등록 경로가 다릅니다.', '.claude/settings.local.json에서 statusMessage가 "' + marker + '"인 항목을 지운 뒤 다시 실행하세요.');
    rows.push({ ...(event === 'PreToolUse' ? { matcher: '*' } : {}), hooks: [{ type: 'command', command: hookCommand, statusMessage: marker }] });
  }
  if (allowWorkflow) {
    if (settings.permissions !== undefined && (!settings.permissions || typeof settings.permissions !== 'object' || Array.isArray(settings.permissions)))
      throw refusal('SESSION-INSTALL-CONFIG', 'INPUT', '세션 설정을 읽을 수 없습니다', { cause: '.claude/settings.local.json의 permissions가 객체가 아닙니다.', next: '.claude/settings.local.json의 permissions를 객체로 고친 뒤 같은 명령을 다시 실행하세요.' });
    const permissions = (settings.permissions ??= {});
    if (permissions.deny !== undefined && !Array.isArray(permissions.deny))
      throw refusal('SESSION-INSTALL-CONFIG', 'INPUT', '세션 설정을 읽을 수 없습니다', { cause: '.claude/settings.local.json의 permissions.deny가 배열이 아닙니다.', next: '.claude/settings.local.json의 permissions.deny를 배열로 고친 뒤 같은 명령을 다시 실행하세요.' });
    if (permissions.deny?.some((entry) => entry === 'mcp__lubyanka__workflow' || entry === 'mcp__lubyanka__*'))
      throw conflict('프로젝트가 지정한 기존 workflow 거부 정책과 충돌합니다.', '.claude/settings.local.json의 permissions.deny에서 mcp__lubyanka__workflow 항목을 확인하세요.');
    if (permissions.allow !== undefined && !Array.isArray(permissions.allow))
      throw refusal('SESSION-INSTALL-CONFIG', 'INPUT', '세션 설정을 읽을 수 없습니다', { cause: '.claude/settings.local.json의 permissions.allow가 배열이 아닙니다.', next: '.claude/settings.local.json의 permissions.allow를 배열로 고친 뒤 같은 명령을 다시 실행하세요.' });
    const allow = (permissions.allow ??= []);
    if (!allow.includes('mcp__lubyanka__workflow')) allow.push('mcp__lubyanka__workflow');
  }
  const mcp = parse('.mcp.json', mcpFile.text);
  mcp.mcpServers ??= {};
  const server = { command: '/bin/sh', args: ['-c', serveCommand] };
  if (mcp.mcpServers.lubyanka && JSON.stringify(mcp.mcpServers.lubyanka) !== JSON.stringify(server))
    throw conflict('기존 lubyanka MCP 설정의 실행 경로가 다릅니다.', '.mcp.json의 mcpServers.lubyanka를 지운 뒤 같은 명령을 다시 실행하세요.');
  mcp.mcpServers.lubyanka = server;
  return [JSON.stringify(settings, null, 2) + '\n', JSON.stringify(mcp, null, 2) + '\n'];
}

// Registers the hooks in the session folder's `.claude/settings.local.json` and the tool server in its `.mcp.json`,
// keeping what is there. `receipt` is what the package kept from an earlier install.
export async function install({ roots: [root], workspace, allowWorkflow = false, receipt = {} }) {
  const dir = await projectDir(workspace);
  const settingsPath = join(dir, 'settings.local.json');
  const mcpPath = join(workspace, '.mcp.json');
  const [settings, mcp] = [await existing(settingsPath), await existing(mcpPath)];
  const contents = render(root, workspace, allowWorkflow, settings, mcp);
  const paths = declaration.configPaths.slice().sort();
  const previous = [settings, mcp];
  const generated = {};
  for (const [i, path] of paths.entries())
    if (previous[i].missing || receipt.generated?.[path] === sha256(previous[i].text)) generated[path] = sha256(contents[i]);
  await replace(settingsPath, settings, contents[0]);
  await replace(mcpPath, mcp, contents[1]);
  return {
    status: 'configured', product: declaration.id,
    files: paths.map((path, i) => ({ path, created: previous[i].missing === true, sha256: sha256(contents[i]) })),
    generated,
    activation: '현재 프로젝트의 Claude Code에서 MCP 서버와 훅 신뢰 상태를 확인하세요.',
  };
}

if (isEntry(import.meta.url)) await main({ declaration, toEvent, fromDecision, install }, process.argv.slice(2));
