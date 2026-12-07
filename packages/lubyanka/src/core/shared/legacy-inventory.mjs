import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { gitText } from './lab.mjs';
import { damagedLedger, damagedTask, inventoryOf, legacyLedger, legacyTask, legacyTaskId, read as readFormat, stamp } from './formats.mjs';
import { packageVersion } from './version.mjs';

// The inventory of what stood in a repository when this code first ran in it (decision 35). A task or a ledger
// is older than the format stamps only when it is listed here; the file is written once and never again.
const commonDir = root => gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
export const inventoryPath = root => join(commonDir(root), 'lubyanka', 'legacy-inventory.json');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const idOf = (bytes, field) => { try { const value = JSON.parse(bytes)?.[field]; return typeof value === 'string' ? value : null; } catch { return null; } };

async function present(path) {
  try { return await readFile(path); } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null; throw error; }
}

async function snapshot(root) {
  const common = commonDir(root);
  const tasks = [], ledgers = [];
  const places = [];
  for (const field of gitText(root, ['worktree', 'list', '--porcelain', '-z']).split('\0')) {
    if (field.startsWith('worktree ')) places.push({ path: field.slice(9), bare: false });
    else if (field === 'bare' && places.length) places.at(-1).bare = true;
  }
  for (const place of places) {
    if (place.bare || !existsSync(place.path)) continue;
    let gitDir;
    try { gitDir = gitText(place.path, ['rev-parse', '--absolute-git-dir']); } catch { continue; }
    const bytes = await present(join(gitDir, 'lubyanka', 'task.json'));
    if (bytes) tasks.push({ task: idOf(bytes, 'task'), where: relative(common, gitDir) || '.', sha256: sha256(bytes) });
  }
  const controller = join(common, 'lubyanka', 'gosplan');
  const names = await readdir(controller).catch(() => []);
  for (const name of names.filter(row => /^\d{12}$/u.test(row)).sort()) {
    const bytes = await present(join(controller, name, 'ledger.json'));
    if (bytes) ledgers.push({ campaign: idOf(bytes, 'campaign'), revision: Number(name), sha256: sha256(bytes) });
  }
  return { snapshot: { version: packageVersion, at: new Date().toISOString() }, tasks, ledgers };
}

// Writes the inventory when the file is not there; an existing one is never touched. The first command of this code
// in a repository, or the first hook it runs, calls this before any task logic. A repository with no earlier state
// gets an empty inventory. Returns true when this call wrote it.
export async function ensureInventory(root) {
  let path;
  try { path = inventoryPath(root); } catch { return false; } // not a Git working tree: no state of ours to list
  if (existsSync(path)) return false;
  const record = await snapshot(root);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(stamp('legacy-inventory', record), null, 2) + '\n', { mode: 0o600 });
  try { await link(temp, path); return true; }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
  finally { await rm(temp, { force: true }); }
}

// The inventory as the readers use it: {tasks, ledgers, hash}, or null when the file is missing or cannot be read.
// A null inventory makes no task and no ledger older: nothing is excused by a list that cannot be trusted.
export function loadInventory(root) {
  try {
    const path = inventoryPath(root);
    const bytes = readFileSync(path);
    const found = inventoryOf(readFormat('legacy-inventory', JSON.parse(bytes), path).value);
    return found ? { ...found, hash: sha256(bytes) } : null;
  } catch { return null; }
}

// The readers' entry points: a record is judged against the inventory of the repository it lives in.
export const isLegacyTask = (root, state) => legacyTask(state, loadInventory(root));
export const legacyTaskOf = (root, state) => legacyTaskId(state, loadInventory(root));
export const isLegacyLedger = (root, ledger) => legacyLedger(ledger, loadInventory(root));
export const taskDamage = (root, state) => damagedTask(state, loadInventory(root));
export const ledgerDamage = (root, ledger) => damagedLedger(ledger, loadInventory(root));
// The seal a ledger carries when this code opens it for a task the inventory lists (decision 36), and the test of
// that seal: it names a listed task and the hash of the inventory it was taken from.
export const graceFor = (root, state) => {
  const inventory = loadInventory(root), task = legacyTaskId(state, inventory);
  return task === undefined ? undefined : { task, inventoryHash: inventory.hash };
};
export const graceHolds = (root, ledger) => {
  const grace = ledger?.legacyGrace, inventory = loadInventory(root);
  return Boolean(inventory) && typeof grace?.task === 'string' && grace.inventoryHash === inventory.hash && inventory.tasks.has(grace.task);
};
// The words every use of the legacy path adds to the command output.
export const legacyWarning = where => '경고 · 이전 판(0.14.7 이하)이 시작한 과업이라 이어 갑니다 · ' + where + ' · 이 과업은 시작 기준(base)과 설정 봉인이 없어 그 검사는 경고로 낮춥니다. 다음: 가능하면 통합 브랜치의 끝에서 새 과업을 begin하세요.';
// A ledger with no settings seal that the inventory lists: the record a revision written for it carries.
export const ledgerGrace = (root, ledger) => {
  if (!ledger || ledger.settings || ledger.legacyGrace) return undefined;
  const inventory = loadInventory(root);
  return legacyLedger(ledger, inventory) ? { campaign: ledger.campaign, inventoryHash: inventory.hash } : undefined;
};
