import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir, withLock } from './src/core/shared/project.mjs';
import { existing, replace } from './src/core/session/records.mjs';
import { declaredAdapters, legacyAdapter, runAdapter } from './src/core/session/port.mjs';
import { refusal, SAME } from './src/core/shared/refusal.mjs';

// The order of an install: the checks every product shares, the lock, the adapter that writes its own
// registration, then the receipt of what was written.
// `host` (an adapter id, or `{ host }`) names the adapter to install; without it the legacy adapter installs.
export async function installSession(root, sessionWorkspace, allowWorkflow = false, options) {
  const host = typeof options === 'string' ? options : options?.host;
  const workspace = sessionWorkspace ? await realpath(sessionWorkspace) : root;
  if (workspace === homedir() || workspace === dirname(workspace)) {
    throw Error('사용자 전역 설정과 분리된 프로젝트 세션 폴더를 지정하세요.');
  }
  const child = relative(workspace, root);
  if (isAbsolute(child) || child === '..' || child.startsWith('../'))
    throw Error('대상 저장소를 포함하는 프로젝트 세션 폴더를 지정하세요.');
  const packageDir = dirname(fileURLToPath(import.meta.url));
  const legacy = legacyAdapter(packageDir);
  const adapter = host === undefined ? legacy : declaredAdapters(packageDir).find(({ id }) => id === host);
  if (!adapter) throw refusal('SESSION-HOST-UNKNOWN', 'INPUT', '선언되지 않은 세션 어댑터입니다', { cause: `${String(host)}는 선언된 세션 어댑터가 아닙니다.`, next: 'adapters 아래 session.json이 있는 폴더 이름 가운데 하나를 host로 넘기세요.' });
  return withLock(join(stateDir(root), 'session-install'), async () => {
    const registration = join(stateDir(root), adapter.id === legacy.id ? 'session-workspace.json' : `session-workspace-${adapter.id}.json`);
    const saved = await existing(registration);
    const receipt = saved.text ? JSON.parse(saved.text) : {};
    const { stdout } = await runAdapter(adapter, ['install'], JSON.stringify({ roots: [root], workspace, allowWorkflow, receipt }));
    const done = JSON.parse(stdout.trim().split('\n').at(-1));
    await replace(registration, saved, JSON.stringify({ root, workspace, generated: done.generated }));
    return { status: done.status, host: done.product, workspace, root, activation: done.activation };
  });
}
