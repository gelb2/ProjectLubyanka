import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir, withLock } from './src/core/shared/project.mjs';
import { existing, replace } from './src/core/session/records.mjs';
import { legacyAdapter, runAdapter } from './src/core/session/port.mjs';

// The order of an install: the checks every product shares, the lock, the adapter that writes its own
// registration, then the receipt of what was written.
export async function installSession(root, sessionWorkspace, allowWorkflow = false) {
  const workspace = sessionWorkspace ? await realpath(sessionWorkspace) : root;
  if (workspace === homedir() || workspace === dirname(workspace)) {
    throw Error('사용자 전역 설정과 분리된 프로젝트 세션 폴더를 지정하세요.');
  }
  const child = relative(workspace, root);
  if (isAbsolute(child) || child === '..' || child.startsWith('../'))
    throw Error('대상 저장소를 포함하는 프로젝트 세션 폴더를 지정하세요.');
  const adapter = legacyAdapter(dirname(fileURLToPath(import.meta.url)));
  return withLock(join(stateDir(root), 'session-install'), async () => {
    const registration = join(stateDir(root), 'session-workspace.json');
    const saved = await existing(registration);
    const receipt = saved.text ? JSON.parse(saved.text) : {};
    const { stdout } = await runAdapter(adapter, ['install'], JSON.stringify({ roots: [root], workspace, allowWorkflow, receipt }));
    const done = JSON.parse(stdout.trim().split('\n').at(-1));
    await replace(registration, saved, JSON.stringify({ root, workspace, generated: done.generated }));
    return { status: done.status, host: done.product, workspace, root, activation: done.activation };
  });
}
