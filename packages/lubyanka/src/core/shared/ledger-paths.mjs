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
  try { value = JSON.parse(bytes); } catch { throw new Error('ledger.json을 JSON으로 읽을 수 없습니다.'); }
  return read('ledger', value, path).value;
}
