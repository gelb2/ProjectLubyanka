import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gitText} from './lab.mjs';
import {read} from './formats.mjs';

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

// Every read of a published ledger goes through the format reader: an older shape is lifted, a newer one is
// refused with the writer named. The bytes on disk are not changed.
export async function readLedgerFile(directory) {
  const path = join(directory, 'ledger.json');
  const bytes = await readFile(path);
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('ledger.json을 JSON으로 읽을 수 없습니다 · 원인: 원장 파일(' + path + ')이 잘렸거나 손상됐습니다. 기록은 바꾸지 않았습니다. 다음: 다른 복제본이나 백업에서 그 파일을 되돌리세요. 되돌릴 수 없으면 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 시작하세요.'); }
  return read('ledger', value, path).value;
}
