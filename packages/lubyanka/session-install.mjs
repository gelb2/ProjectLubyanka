import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, stateDir, withLock } from './src/core/shared/project.mjs';

const entry = fileURLToPath(new URL('./session.mjs', import.meta.url));
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

async function existing(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) throw Error('세션 설정은 일반 파일이어야 합니다 · ' + path);
    return { text: await readFile(path, 'utf8'), mode: stat.mode & 0o777 };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { missing: true, text: '', mode: 0o600 };
  }
}

async function replace(path, prior, next) {
  if (prior.text === next) return;
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, next, { flag: 'wx', mode: prior.mode });
    if ((await existing(path)).text !== prior.text) throw Error('설치 중 세션 설정이 바뀌었습니다.');
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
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

export async function installSession(root, sessionWorkspace, allowWorkflow = false) {
  const workspace = sessionWorkspace ? await realpath(sessionWorkspace) : root;
  if (workspace === homedir() || workspace === dirname(workspace) ||
      process.env.CODEX_HOME && join(workspace,'.codex') === resolve(process.env.CODEX_HOME)) {
    throw Error('사용자 전역 설정과 분리된 프로젝트 세션 폴더를 지정하세요.');
  }
  const child = relative(workspace, root);
  if (isAbsolute(child) || child === '..' || child.startsWith('../'))
    throw Error('대상 저장소를 포함하는 프로젝트 세션 폴더를 지정하세요.');
  return withLock(join(stateDir(root), 'session-install'), async () => {
    const dir = join(workspace, '.codex');
    await mkdir(dir, { recursive: true });
    if (!(await lstat(dir)).isDirectory()) throw Error('세션 설정 디렉터리를 확인하세요.');
    const config = join(dir, 'config.toml');
    const hooks = join(dir, 'hooks.json');
    const prior = await existing(config);
    const previousHooks = await existing(hooks);
    const paths = ['.codex/config.toml', '.codex/hooks.json'];
    const previous = [prior, previousHooks];
    const contents = render(root, workspace, allowWorkflow, prior, previousHooks);
    const registration = join(stateDir(root), 'session-workspace.json');
    const saved = await existing(registration);
    const receipt = saved.text ? JSON.parse(saved.text) : {};
    const sameRoot = receipt.root === root && receipt.workspace === workspace;
    const empty = { text: '' };
    const defaults = [false, true].map(allow => render(root, workspace, allow, empty, empty));
    const generated = {};
    for (const [i, path] of paths.entries()) {
      const old = previous[i];
      const known = sameRoot && (receipt.generated
        ? receipt.generated[path] === hash(old.text)
        : defaults.some(pair => pair[i] === old.text));
      if (workspace === root && (old.missing || known) && defaults.some(pair => pair[i] === contents[i])) {
        generated[path] = hash(contents[i]);
      }
    }
    await replace(config, prior, contents[0]);
    await replace(hooks, previousHooks, contents[1]);
    await replace(registration, saved, JSON.stringify({root, workspace, generated}));
    return {
      status: 'configured',
      host: 'codex',
      workspace,
      root,
      activation: '현재 프로젝트의 Codex에서 MCP 연결 및 훅 신뢰 상태를 확인하세요.',
    };
  });
}
