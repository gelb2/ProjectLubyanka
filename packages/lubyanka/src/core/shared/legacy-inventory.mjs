import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { link, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { gitText } from './lab.mjs';
import { damagedLedger, damagedTask, instructionDigest, inventoryOf, legacyLedger, legacyTask, legacyTaskId, read as readFormat, stamp, takenOverTask } from './formats.mjs';
import { packageVersion } from './version.mjs';

// The inventory of what stood in a repository when this code first ran in it (decision 35 and 42). A task or a ledger
// is older than the format stamps only when it is listed here; the file is written once and never again, and a
// repository where this code has run and that has no inventory has lost it: it is not taken again.
const commonDir = root => gitText(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
export const inventoryPath = root => join(commonDir(root), 'lubyanka', 'legacy-inventory.json');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const idOf = (bytes, field) => { try { const value = JSON.parse(bytes)?.[field]; return typeof value === 'string' ? value : null; } catch { return null; } };
const parsed = bytes => { try { const value = JSON.parse(bytes); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };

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
    if (bytes) {
      const state = parsed(bytes);
      // What a task that continues this one shows again: its instruction (digest), branch and review record.
      tasks.push({ task: idOf(bytes, 'task'), where: relative(common, gitDir) || '.', sha256: sha256(bytes),
        instruction: typeof state.instruction === 'string' ? instructionDigest(state.instruction) : null,
        branch: typeof state.branch === 'string' ? state.branch : null, reviewPath: typeof state.reviewPath === 'string' ? state.reviewPath : null });
    }
  }
  const controller = join(common, 'lubyanka', 'gosplan');
  const names = await readdir(controller).catch(() => []);
  for (const name of names.filter(row => /^\d{12}$/u.test(row)).sort()) {
    const bytes = await present(join(controller, name, 'ledger.json'));
    if (bytes) ledgers.push({ campaign: idOf(bytes, 'campaign'), revision: Number(name), sha256: sha256(bytes) });
  }
  return { snapshot: { version: packageVersion, at: new Date().toISOString() }, tasks, ledgers };
}

// Whether this code has written anything in the repository: a record with a format stamp, or a hook receipt of format 2.
// Released versions up to 0.14.7 stamp nothing.
const stamped = value => typeof value?.stamp?.kind === 'string' && Number.isSafeInteger(value.stamp.v);
async function newCodeHasRun(root) {
  const common = commonDir(root);
  const folders = [join(common, 'lubyanka')];
  for (const field of gitText(root, ['worktree', 'list', '--porcelain', '-z']).split('\0')) {
    if (!field.startsWith('worktree ') || !existsSync(field.slice(9))) continue;
    try { folders.push(join(gitText(field.slice(9), ['rev-parse', '--absolute-git-dir']), 'lubyanka')); } catch { /* a working tree Git cannot read */ }
  }
  const seen = new Set();
  for (const folder of folders) {
    if (seen.has(folder)) continue;
    seen.add(folder);
    // The results a task leaves (evidence, reports, drafts, reviews) are bound to their bytes and say nothing of who ran here.
    for (const name of (await readdir(folder).catch(() => [])).filter(row => row.endsWith('.json') && !/^(?:evidence|report|draft-recheck|review)-/u.test(row))) {
      const value = parsed(await present(join(folder, name)));
      if (stamped(value) || (name === 'hook-receipt.json' && value.format === 2)) return true;
    }
  }
  for (const name of (await readdir(join(common, 'lubyanka', 'gosplan')).catch(() => [])).filter(row => /^\d{12}$/u.test(row))) {
    if (stamped(parsed(await present(join(common, 'lubyanka', 'gosplan', name, 'ledger.json'))))) return true;
  }
  return false;
}

// Writes the inventory when the file is not there and this code has never run here; an existing one is never touched. The first command of this code
// in a repository, or the first hook it runs, calls this before any task logic. A repository with no earlier state
// gets an empty inventory. Returns true when this call wrote it.
export async function ensureInventory(root) {
  let path;
  try { path = inventoryPath(root); } catch { return false; } // not a Git working tree: no state of ours to list
  if (existsSync(path)) return false;
  // This code has already run here: the list is gone, not yet to be taken. What it would list now is what the
  // new code left, and a task that lost its start record would be taken for an old one.
  if (await newCodeHasRun(root)) return false;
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
export const isTakenOverTask = (root, state) => takenOverTask(state, loadInventory(root));
export const taskDamage = (root, state) => damagedTask(state, loadInventory(root), root);
export const ledgerDamage = (root, ledger) => damagedLedger(ledger, loadInventory(root));
// The seal a ledger carries when this code opens it for a task the inventory lists (decision 36): it names the listed
// task and the hash of the inventory it was taken from.
export const graceFor = (root, state) => {
  const inventory = loadInventory(root), task = legacyTaskId(state, inventory);
  return task === undefined ? undefined : { task, inventoryHash: inventory.hash };
};
// The test of that seal (decision 42): the inventory is the one it names, it lists the task, and the ledger's own order and
// branch (`identity`: the digest of its original instruction and its ref) are those the listing records.
export const graceHolds = (root, ledger, identity) => {
  const grace = ledger?.legacyGrace, inventory = loadInventory(root);
  const entry = typeof grace?.task === 'string' ? inventory?.tasks.get(grace.task) : undefined;
  return Boolean(entry) && grace.inventoryHash === inventory.hash && Boolean(entry.instruction) && entry.instruction === identity?.instruction &&
    Boolean(entry.branch) && 'refs/heads/' + entry.branch === identity?.ref;
};
// The words every use of the legacy path adds to the command output.
export const legacyWarning = where => '경고 · 이전 판(0.14.7 이하)이 시작한 과업이라 이어 갑니다 · ' + where + ' · 이 과업은 시작 기준(base)과 설정 봉인이 없어 그 검사는 경고로 낮춥니다. 다음: 가능하면 통합 브랜치의 끝에서 새 과업을 begin하세요.';
// The way out of a task that cannot be merged from its branch: a new branch at the integration tip, and the same order resumed there.
export const restartFromTip = integration => '다음: git switch -c <새 브랜치 이름> ' + (integration ?? '<통합 브랜치>') + ' 으로 통합 브랜치 끝에서 새 브랜치를 만들고, 그 브랜치에서 같은 지시 파일로 lubyanka begin <Git 루트> <지시 파일> --resume 을 실행한 뒤 예심 승인과 계획을 마치고 execute를 실행하세요.';
// A ledger with no settings seal that the inventory lists: the record a revision written for it carries.
export const ledgerGrace = (root, ledger) => {
  if (!ledger || ledger.settings || ledger.legacyGrace) return undefined;
  const inventory = loadInventory(root);
  return legacyLedger(ledger, inventory) ? { campaign: ledger.campaign, inventoryHash: inventory.hash } : undefined;
};
