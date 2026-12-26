import { appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command as run, gitText } from '../shared/lab.mjs';
import { discoverBranches, recordFile } from './config.mjs';
import { SAME, refusal } from '../shared/refusal.mjs';

const quote = text => `'${String(text).replaceAll("'", `'\\''`)}'`;
// A hook this package wrote ends in its own guard.mjs and one root argument; any other command stays as it is.
const ours = /(?:lubyanka-oracle-scaffold|\/packages\/lubyanka)\/guard\.mjs' hook(?: '(?:[^']|'\\'')*')?$/u;

// Adds the Stop hook that runs guard.mjs to .claude/settings.local.json (this machine's absolute paths), or to
// .claude/settings.json with `shared`, and records the integration and release branch names the hook will use
// (found, or given with `integration` and `release`).
// Nothing is committed. -> { status, file, command, integrationBranch, releaseBranch, excluded? }
export async function guardInstall(root, { shared = false, integration, release } = {}) {
  let top;
  try { top = await realpath(gitText(root, ['rev-parse', '--show-toplevel'])); } catch { top = undefined; }
  if (top === undefined || top !== await realpath(root)) throw refusal('GUARD-INSTALL-ROOT', 'INPUT', `Git 루트를 지정하세요 · ${root}`, { cause: SAME, next: 'git rev-parse --show-toplevel이 알려 주는 저장소 루트를 지정해 lubyanka guard-install <Git 루트>를 다시 실행하세요.' });
  const file = join(root, '.claude', shared ? 'settings.json' : 'settings.local.json');
  const guard = fileURLToPath(new URL('../../../guard.mjs', import.meta.url));
  const node = /^[\w./+-]+$/u.test(process.execPath) ? process.execPath : quote(process.execPath);
  const command = `${node} ${quote(guard)} hook ${quote(root)}`;
  let settings = {};
  try { settings = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw refusal('GUARD-INSTALL-SETTINGS-READ', 'INPUT', `${file}을 읽을 수 없습니다 · ${error.message}`, { cause: SAME, name: file }); }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw refusal('GUARD-INSTALL-SETTINGS-OBJECT', 'INPUT', `${file}이 객체가 아닙니다.`, { cause: SAME, name: file });
  if (settings.hooks === undefined) settings.hooks = {};
  if (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) throw refusal('GUARD-INSTALL-HOOKS-OBJECT', 'INPUT', `${file}의 hooks가 객체가 아닙니다.`, { cause: SAME, name: file });
  if (settings.hooks.Stop === undefined) settings.hooks.Stop = [];
  if (!Array.isArray(settings.hooks.Stop)) throw refusal('GUARD-INSTALL-STOP-ARRAY', 'INPUT', `${file}의 hooks.Stop이 배열이 아닙니다.`, { cause: SAME, name: file });
  let status = 'installed';
  for (const entry of settings.hooks.Stop) {
    for (const hook of Array.isArray(entry?.hooks) ? entry.hooks : []) {
      if (hook?.type !== 'command' || typeof hook.command !== 'string' || !ours.test(hook.command)) continue;
      status = hook.command === command ? (status === 'installed' ? 'unchanged' : status) : 'updated';
      hook.command = command;
    }
  }
  if (status === 'installed') settings.hooks.Stop.push({ hooks: [{ type: 'command', command }] });
  if (status !== 'unchanged') {
    await mkdir(join(root, '.claude'), { recursive: true });
    await writeFile(file, JSON.stringify(settings, null, 2) + '\n');
  }
  const { warnings, ...branches } = discoverBranches(root, { integration, release });
  const names = Object.fromEntries(Object.entries(branches).filter(([, name]) => name));
  if (Object.keys(names).length) {
    const record = recordFile(root);
    await mkdir(dirname(record), { recursive: true });
    await writeFile(record, JSON.stringify({ ...names, recordedAt: new Date().toISOString() }, null, 2) + '\n');
  }
  const result = { status, file, command, ...names, ...(warnings.length ? { warnings } : {}) };
  // The local settings hold this machine's paths: keep them out of `git status` when nothing ignores them.
  if (!shared && run('git', ['check-ignore', '-q', file], root).status !== 0) {
    const exclude = resolve(root, gitText(root, ['rev-parse', '--git-common-dir']), 'info', 'exclude');
    const line = '/.claude/settings.local.json';
    let text = '';
    try { text = await readFile(exclude, 'utf8'); } catch { text = ''; }
    if (!text.split('\n').includes(line)) {
      await mkdir(dirname(exclude), { recursive: true });
      await appendFile(exclude, (text && !text.endsWith('\n') ? '\n' : '') + line + '\n');
    }
    result.excluded = exclude;
  }
  return result;
}
