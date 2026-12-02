import {join} from 'node:path';
import {gitText} from './lab.mjs';

export function controllerDir(root) {
  if (gitText(root, ['rev-parse', '--show-toplevel']) !== root) throw new Error('Git 작업 루트를 지정하세요.');
  const common = gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return join(common, 'lubyanka', 'gosplan');
}

export function revision(number) {
  return String(number).padStart(12, '0');
}

export function recordDir(root, rev) {
  if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('원장 판본 번호가 유효하지 않습니다.');
  return join(controllerDir(root), revision(rev));
}

export function taskLock(root, task) {
  return join(recordDir(root, task.lockRevision), 'lock', task.id);
}
