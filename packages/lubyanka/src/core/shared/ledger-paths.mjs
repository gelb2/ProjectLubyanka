import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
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
  try { value = JSON.parse(bytes); } catch {
    throw new Error('ledger.json을 JSON으로 읽을 수 없습니다 · 원인: 원장 파일(' + path + ')이 잘렸거나 손상됐습니다. 기록은 바꾸지 않았습니다. 다음: 다른 복제본이나 백업에서 그 파일을 되돌리세요. 되돌릴 수 없고 그 폴더(' + directory +
      ')가 gosplan 폴더에서 가장 큰 번호의 판본이면, 그 폴더를 ' + join(dirname(dirname(directory)), 'gosplan-moved-aside') + ' 폴더(없으면 만드세요)로 옮겨 치우세요. 옮긴 폴더가 그 자리에 남아 무엇을 치웠는지 보입니다. 그러면 직전 판본이 최신이 되어 execute가 그 단계부터 다시 이어 가고, 직전 판본이 없으면 처음부터 begin과 gosplan prepare를 합니다. 새 브랜치에서 begin을 다시 해도 같은 파일을 읽어 이 문구로 돌아오므로 옮겨 치우기 전에는 하지 마세요.');
  }
  return read('ledger', value, path).value;
}
