import {createHash} from 'node:crypto';
import {packageVersion} from './version.mjs';
import {floorShapes,identityUpgrade,legacyShapes} from './formats-0.14.mjs';
import {refusal,SAME} from './refusal.mjs';
const reportDefect = '패키지 결함입니다. 이 문구와 실행한 명령을 함께 보고하세요.';

// The one place that knows how a record on disk is shaped. Every JSON record the package writes carries
// {kind, v, by}: what it is, which format of it, and the package version that wrote it. Reading goes
// through read(), writing through stamp(). A record from an unknown or newer writer is refused with the
// writer named; a record from before stamping (0.14.0 through 0.14.7) is told from its fields.

// The format number of each kind this package writes now.
export const kinds = Object.freeze({
  task: 1, ledger: 1, evidence: 1, report: 1, 'draft-recheck': 1,
  'hook-receipt': 1, 'hook-origin': 1, tips: 1, remotes: 1, cancel: 1,
  // No released version wrote these three: they have no unstamped form to recognise.
  'policy-pin': 1, 'policy-pin-pending': 1, 'tip-acceptance': 1, 'legacy-inventory': 1,
});

// The oldest version whose unfinished state this version continues (rule 6).
export const floor = '0.14.0';

// kind -> [{from: legacy shape name or format number, to, since, fn}]. Applied in order on read; the
// bytes on disk are never changed.
export const upgrades = Object.freeze(Object.fromEntries(Object.keys(kinds).map(kind => [kind,
  Object.freeze([{from: kind === 'ledger' ? 'ledger/L4' : kind + '/L1', to: 1, since: '0.14.0', fn: identityUpgrade}])])));

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStamp = format => isObject(format) && typeof format.kind === 'string' && Number.isSafeInteger(format.v) &&
  format.v >= 1 && typeof format.by === 'string' && format.by.length > 0 && (format.first === undefined || (typeof format.first === 'string' && format.first.length > 0));
const stripped = value => { const {stamp, ...rest} = value; return rest; };

export class FormatError extends Error {
  constructor(message, code, detail) { super(message); this.code = code; this.format = detail; }
}

// Where each value read came from. Spreading a value into a new object starts it afresh: a copy that is
// written out is written in the current format.
const origins = new WeakMap();
export const originOf = value => (value && typeof value === 'object' ? origins.get(value) : undefined);

// `first` is the version that first wrote the record. It is information for a person reading the file and decides
// nothing: whether a task or a ledger is older than the stamps is told by the inventory of legacy state (below).
export const preStamp = 'pre-stamp';
export function stamp(kind, value, first) {
  if (!Object.hasOwn(kinds, kind)) throw refusal('FORMATS-STAMP-KIND', 'INTERNAL', `알 수 없는 기록 종류입니다 · ${kind}`, { cause: SAME, next: reportDefect });
  if (!isObject(value)) throw refusal('FORMATS-STAMP-OBJECT', 'INTERNAL', `형식 표지는 객체 기록에만 적습니다 · ${kind}`, { cause: SAME, next: reportDefect });
  const {stamp, ...rest} = value;
  return {stamp: {kind, v: kinds[kind], by: packageVersion, first: first ?? packageVersion}, ...rest};
}

// What an existing record's bytes say about who first wrote it: preStamp for an unstamped record, its own `first`
// for a stamped one, the writer's version for a stamp that predates `first`. Undefined when there is nothing to read,
// and when `same` is given and refuses the record: a record of another task or campaign passes nothing on.
export function firstOfRecord(content, same) {
  let value;
  try { value = JSON.parse(content); } catch { return undefined; }
  if (!isObject(value)) return undefined;
  if (same && !same(value)) return undefined;
  if (!isStamp(value.stamp)) return preStamp;
  return value.stamp.first ?? value.stamp.by;
}

// The legacy inventory (decision 35 and 42): the tasks and ledger campaigns that stood in the repository when this
// code first ran in it. `inventory` is what loadInventory returns, or null when the file is missing or cannot be read.
// Each listed task carries what a task that continues it must show again: the digest of its instruction, its branch and
// its review record path. A task or ledger is older than this code only when it is listed: a field missing from any other
// record is damage, whatever the record says about itself.
export const instructionDigest = text => createHash('sha256').update(String(text).trim()).digest('hex');
export const inventoryOf = value => {
  if (!isObject(value) || !Array.isArray(value.tasks) || !Array.isArray(value.ledgers)) return null;
  const tasks = new Map();
  for (const row of value.tasks) if (typeof row?.task === 'string') {
    const text = key => typeof row[key] === 'string' && row[key] ? row[key] : undefined;
    tasks.set(row.task, {task: row.task, instruction: text('instruction'), branch: text('branch'), reviewPath: text('reviewPath'), where: text('where')});
  }
  return {tasks, ledgers: new Set(value.ledgers.map(row => row?.campaign).filter(id => typeof id === 'string'))};
};
// The listed task a task is: its own entry, or the one entry whose instruction, branch and review record it shows again
// (what `begin --resume` hands on). A task that records its start is not an old one, and what matches no entry or more
// than one is not either.
export const legacyEntryOf = (state, inventory) => {
  if (!inventory || !isObject(state)) return undefined;
  if (typeof state.task === 'string' && inventory.tasks.has(state.task)) return inventory.tasks.get(state.task);
  if (state.base || typeof state.instruction !== 'string' || typeof state.branch !== 'string' || typeof state.reviewPath !== 'string') return undefined;
  const digest = instructionDigest(state.instruction);
  const found = [...inventory.tasks.values()].filter(entry => entry.instruction === digest && entry.branch === state.branch && entry.reviewPath === state.reviewPath);
  return found.length === 1 ? found[0] : undefined;
};
export const legacyTaskId = (state, inventory) => legacyEntryOf(state, inventory)?.task;
// A task a released version wrote after this code was installed here, or one whose list is gone: no stamp, no start record,
// not listed. `begin --resume` takes it over as a task of this code (decision 48): the new rules apply (a start recorded
// now, the settings of the integration baseline) and no old-task grace. A record this code stamped without its start
// is damaged, not this.
export const takenOverTask = (state, inventory) => Boolean(state?.kind === 'development' && state.baseline && !legacyTask(state, inventory) &&
  (state.base === undefined || state.base === null) && originOf(state)?.v === 0);
export const legacyTask = (state, inventory) => legacyEntryOf(state, inventory) !== undefined;
export const legacyLedger = (ledger, inventory) => Boolean(inventory) && isObject(ledger) && typeof ledger.campaign === 'string' && inventory.ledgers.has(ledger.campaign);
const inventoryName = 'legacy-inventory.json';
// The words for an inventory that is gone after this code has run here (decision 42): never taken again, and no old task is excused.
export const inventoryLost = '옛 과업 목록이 없어졌습니다. 0.14.7로 시작한 과업은 통합 끝에서 새 과업으로 다시 시작하세요';
// A task with no start record: told apart by who wrote it. A record without a format stamp is one 0.14.7 or earlier writes.
export const damagedTask = (state, inventory, where) => {
  if (!(state?.kind === 'development' && state.baseline && !legacyTask(state, inventory) && (state.base === undefined || state.base === null))) return undefined;
  const head = '이 과업의 상태(task.json)에 시작 기준(base)이 없습니다 · 원인: ';
  const unwritten = originOf(state)?.v === 0;
  if (unwritten && !inventory) return head + '이 과업의 기록에는 형식 표지가 없어 0.14.7 이하가 쓴 것인데, 이 판이 이 저장소에서 이미 돌았고 옛 과업 목록(' + inventoryName + ')이 없거나 읽을 수 없어 옛 과업으로 인정할 수 없습니다(표지와 base를 지운 훼손된 기록일 수도 있습니다). ' + inventoryLost +
    '. 기록은 바꾸지 않았습니다. 다음: 같은 지시 파일로 begin --resume을 실행하면 이 과업을 새 판의 과업으로 이어받습니다(옛 과업 유예 없이 새 규칙으로 시작 기준을 새로 기록합니다). 통합 브랜치의 끝에서 새 브랜치를 만들고 지시 원문으로 새 과업을 begin해도 됩니다. 목록은 다시 만들지 않습니다.';
  if (unwritten) return head + '이 과업의 기록에는 형식 표지가 없고 옛 과업 목록(' + inventoryName + ')에도 없습니다. 새 판이 설치된 뒤 0.14.7이 시작하거나 재개한 과업이거나(섞인 판의 다른 작업 사본), 표지와 base를 지운 훼손된 기록입니다. 기록은 바꾸지 않았습니다. 다음: ' +
    (where ? '0.14.7이 도는 작업 사본이면 그 사본(' + where + ')의 패키지를 이 판으로 올린 뒤, ' : '이 과업을 0.14.7이 시작했다면 그 작업 사본의 패키지를 이 판으로 올린 뒤, ') + '같은 지시 파일로 begin --resume을 실행하면 이 과업을 새 판의 과업으로 이어받고(옛 과업 유예 없이 새 규칙으로 시작 기준을 새로 기록합니다), 통합 브랜치의 끝에서 새 브랜치를 만들어 새 과업을 begin해도 됩니다. 이 과업을 옛 과업으로 받아들이는 길은 없습니다.';
  return head + '이 과업은 이 판이 시작한 것이라 base가 있어야 하는데 없습니다(기록이 훼손됨). 이 판이 처음 돌 때 있던 옛 과업의 목록(' + inventoryName + ')에도 이 과업이 없습니다' +
    (inventory ? '' : '(그 목록이 없거나 읽을 수 없습니다. ' + inventoryLost + ')') + '. 기록은 바꾸지 않았습니다. 다음: 같은 지시로 새 과업을 begin하세요(--resume 없이). begin이 같은 지시의 미해결 검증 기록 때문에 --resume을 요구하면, --resume은 이 훼손을 다시 거부하므로 지시 원문을 한 줄이라도 바꾼 새 지시 파일로 begin하세요.';
};
export const damagedLedger = (ledger, inventory) => ledger && !ledger.settings && !legacyLedger(ledger, inventory)
  ? '이 원장에는 설정 봉인(settings)이 없습니다 · 원인: ' + (originOf(ledger)?.v !== 0 && originOf(ledger)?.first !== preStamp ? '이 원장은 이 판이 발령한 것이라 settings가 있어야 하는데 없고(원장이 훼손됨), ' : '이 원장에는 형식 표지가 없어 0.14.7 이하가 발령한 것으로 보이지만 ') + '이 판이 처음 돌 때 있던 옛 원장의 목록(' + inventoryName + ')에도 없어 옛 원장으로 인정할 수 없습니다' +
    (inventory ? '' : '(그 목록이 없거나 읽을 수 없습니다. ' + inventoryLost + ')') + '. 원장은 바꾸지 않았습니다. 다음: 같은 브랜치·같은 기준 커밋에서는 같은 원문으로 begin·예심·계획을 다시 마치고 gosplan replace <지시 폴더>를 실행하세요. 통합 브랜치의 끝에서 새 브랜치를 만들었으면 같은 원문으로 begin·예심·계획을 마치고 gosplan prepare <지시 폴더>를 실행하세요. 어느 쪽이든 이 원장을 대신하는 새 원장이 발령됩니다.' : undefined;

export function legacyShape(kind, value) {
  return legacyShapes[kind]?.(value);
}

const newerRefusal = (where, kind, format) =>
  new FormatError('이 기록은 이 설치본보다 새 판이 썼습니다 · ' + where + ' · 기록 ' + kind + ' 형식 ' + format.v + '(쓴 판 ' + format.by + ') · 이 설치본 ' +
    packageVersion + '은 형식 ' + kinds[kind] + '까지 읽습니다. 기록은 바꾸지 않았습니다. 다음: 이 작업 사본의 패키지를 ' + format.by +
    ' 이상으로 맞춘 뒤 같은 명령을 다시 실행하세요. 설치 절차는 managed.md의 판 올림 절을 따르세요.',
  'FORMAT_NEWER', {path: where, kind, v: format.v, by: format.by});

const unknownRefusal = (where, kind, reason) =>
  new FormatError('이 기록의 형식을 알 수 없습니다 · ' + where + ' · ' + kind + ' 기록 ' + reason +
    ' 기록은 바꾸지 않았습니다. 다음: 이 기록의 경로와 종류를 패키지 저장소에 보고하세요. ' +
    ({task: '이 작업 사본의 과업은 같은 지시로 begin --resume 하면 새로 착수됩니다. 원장과 승인 기록은 그대로 남습니다.',
      ledger: '이 원장의 지시는 닫히지 않았습니다. 그 지시의 원문으로 다시 발령하면 이어집니다.'}[kind] ??
      '이 기록을 읽지 않는 명령은 계속 동작합니다.'),
  'FORMAT_UNKNOWN', {path: where, kind});

// Returns {value, origin: {v, shape, by}}. The value has no `stamp` key: readers see the shape they always saw.
export function read(kind, value, where = kind) {
  if (!Object.hasOwn(kinds, kind)) throw refusal('FORMATS-READ-KIND', 'INTERNAL', `알 수 없는 기록 종류입니다 · ${kind}`, { cause: SAME, next: reportDefect });
  const format = isObject(value) ? value.stamp : undefined;
  if (isStamp(format)) {
    if (format.kind !== kind) {
      throw new FormatError('이 기록의 종류가 다릅니다 · ' + where + ' · 기대 ' + kind + ' · 기록 ' + format.kind + '. 기록은 바꾸지 않았습니다. 다음: 기록 파일의 이름과 내용이 맞는지 확인하고, 다른 기록이 이 자리에 복사된 것이면 원래 기록을 되돌려 같은 명령을 다시 실행하세요.',
        'FORMAT_KIND', {path: where, kind: format.kind, v: format.v, by: format.by});
    }
    if (format.v > kinds[kind]) throw newerRefusal(where, kind, format);
    let result = stripped(value);
    for (const step of upgrades[kind]) if (step.from === format.v && Number.isInteger(step.from)) result = step.fn(result);
    origins.set(result, {v: format.v, shape: kind + '/v' + format.v, by: format.by, first: format.first ?? format.by});
    return {value: result, origin: origins.get(result)};
  }
  const shape = legacyShape(kind, value);
  if (!shape) {
    throw unknownRefusal(where, kind, '에 형식 표지가 없고 이 판이 아는 옛 형식 어느 것과도 맞지 않습니다.');
  }
  let result = value;
  for (const step of upgrades[kind]) if (step.from === shape) result = step.fn(result);
  if (result === value) result = {...value};
  origins.set(result, {v: 0, shape, by: null});
  return {value: result, origin: origins.get(result)};
}

// Like read(), for the commands that only report: a record that cannot be read is named, not thrown.
export function peek(kind, value, where = kind) {
  try { return read(kind, value, where); }
  catch (error) { if (error instanceof FormatError) return {unreadable: {path: where, kind, ...(error.format ?? {})}}; throw error; }
}

export function parse(kind, content, where) {
  let value;
  try { value = JSON.parse(content); }
  catch { throw refusal('FORMATS-JSON', 'INTEGRITY', `${where}을 JSON으로 읽을 수 없습니다.`, { cause: '기록 파일이 잘렸거나 손상됐습니다. 기록은 바꾸지 않았습니다.', next: '다른 복제본이나 백업에서 그 파일을 되돌린 뒤 같은 명령을 다시 실행하세요.' }); }
  return read(kind, value, where).value;
}

// A record written before stamping is kept once, byte for byte, beside the file that replaces it.
export const preUpgradeName = (name, content) => {
  let shape;
  try { shape = legacyShape(kindOfFile(name), JSON.parse(content)); } catch { return undefined; }
  return name + '.' + (shape ? shape.replace('/', '-') : 'unrecognized');
};
export function kindOfFile(name) {
  const base = name.split('/').at(-1);
  if (base === 'task.json') return 'task';
  if (base === 'hook-receipt.json') return 'hook-receipt';
  if (base === 'hook-origin.json') return 'hook-origin';
  if (base === 'integration-tip.json' || base === 'release-tip.json') return 'tips';
  if (base === 'legacy-inventory.json') return 'legacy-inventory';
  if (base === 'remotes.json') return 'remotes';
  if (base === 'policy-pin.json') return 'policy-pin';
  if (base === 'policy-pin.pending.json') return 'policy-pin-pending';
  if (name.split('/').at(-2) === 'tip-acceptances' && base.endsWith('.json')) return 'tip-acceptance';
  if (/^evidence-.+\.json$/u.test(base)) return 'evidence';
  if (/^report-.+\.json$/u.test(base)) return 'report';
  if (/^draft-recheck-.+\.json$/u.test(base)) return 'draft-recheck';
  if (/^cancel-.+\.json$/u.test(base)) return 'cancel';
  return undefined;
}
export function isStamped(content) {
  try { return isStamp(JSON.parse(content)?.stamp); } catch { return false; }
}

// --- the floor (rule 6) ---------------------------------------------------------------------------------
export function floorProblem(ledger) {
  if (!isObject(ledger)) return undefined;
  const found = originOf(ledger)?.shape ?? legacyShape('ledger', ledger);
  if (found === 'ledger/L0') return ledger.portProtocol === undefined ? 'portProtocol 없음' : 'portProtocol ' + ledger.portProtocol;
  if (isStamp(ledger.stamp) || floorShapes.includes(found) || found === undefined) return undefined;
  return undefined;
}
export const floorRefusal = (problem, where = '원장') =>
  new FormatError('0.14.0보다 앞선 판이 남긴 끝나지 않은 원장입니다 · ' + where + ' · 근거: ' + problem + ' · 이 판은 이 형식을 이력으로만 읽고 이어서 실행하지 않습니다. ' +
    '지시는 닫히지 않았습니다. 다음: 통합 브랜치의 끝에서 만든 브랜치에서 같은 원문으로 begin 한 뒤 gosplan prepare <지시 폴더>를 실행하세요. 새 원장에 reissued와 supersedes가 남습니다.',
  'FORMAT_FLOOR', {path: where, problem});

// --- calculation methods belong to the record's format (rules 7 and 9) -----------------------------------
// name -> [{name, fromV}]: the method for a record is the last entry whose fromV is not above the record's
// format number. A record written before stamping has number 0. A change to how a value is calculated adds an
// entry here and a function under the new name; the old function stays, because sealed records are checked
// with the method that sealed them.
export const algorithms = Object.freeze({
  haltProof: Object.freeze([{name: 'A0', fromV: 0}]),
  select(name, origin, table = algorithms) {
    const v = origin?.v ?? kinds.ledger;
    const rows = table[name];
    if (!rows?.length) throw refusal('FORMATS-ALGORITHM', 'INTERNAL', `알 수 없는 계산법입니다 · ${name}`, { cause: SAME, next: reportDefect });
    return rows.filter(row => row.fromV <= v).at(-1).name;
  },
});

// --- released runtime fingerprints (rule 8) --------------------------------------------------------------
// The runner fingerprint binds the package files that start a check, with the operating system, Node, the
// sandbox runner and /bin/sh. The files change with every release that touches them; a fingerprint sealed by
// a released version is still the one that version made. Each row is the SHA-256 of those files, in the
// order the fingerprint binds them, for a range of released versions. A row is added when a release changes
// one of the files; rows are never edited.
export const runtimeSeals = Object.freeze([
  Object.freeze({
    since: '0.13.9', through: '0.14.7',
    // The first input is the platform's entry file; the others follow in the order of the fingerprint.
    entry: Object.freeze({
      macos: Object.freeze({path: 'macos/verify', sha256: '96b4485555f173ddd79b2872f29f39038ee464b3c8890151a48369445c67f470'}),
      native: Object.freeze({path: 'native/harness', sha256: 'c63a86e94cd62ffb70d292781bdc7386b5888d6b0e4ba5f26e7b14040c7e6e53'}),
    }),
    files: Object.freeze([
      ['native-runtime', 'ba839afecb762f48e4a97106108e9d8f82e9062a1409ff0c645c6607be61f2d3'],
      ['snapshot', '2c45876eb99b3bb9ca5498e17772a2c6632c2299c2e416115ecb77f459d59f51'],
      ['lab', '40797560727a60f4da3772cf43ea16bbbd274d9f4e1768fc87aa4f6de93c2cdd'],
      ['razbor-sandbox', '2b65f4b8d554f1cbe9356bb736e71f157d7e2899e5bce3cf1a7d17cddeebdbfa'],
      ['provider', 'cd8186338978ba7b50c8d6a581dbeae43d806f5272b4264288980d257af997e2'],
      ['verify-adapter', '44353a54a9801db50dc231e2cfb333e7eb90ae5e008e6c1e413a790a179f4e9f'],
      ['worker-processes', '044b58fc74e8d9fe8e14d835777d769c5d5f0daef21aa80f88f3f3ea06f696db'],
      ['macos/razbor', '0055f3de1f4ae41d71005f94f9a124efb92cd39e9184bbe0a0915dd4a9366bfe'],
      ['native/verify', '2bbd9286fba2ac4bdb6b530b2e42a8d16f86f480ecf84411003b03c843b05385'],
      ['native/target', 'c9ec380ad6d42705c50e1817544732d824736ca161695de6a75edbcd9cc8e9c6'],
    ]),
  }),
  Object.freeze({
    since: '0.14.8', through: '0.14.8',
    entry: Object.freeze({
      macos: Object.freeze({path: 'macos/verify', sha256: '96b4485555f173ddd79b2872f29f39038ee464b3c8890151a48369445c67f470'}),
      native: Object.freeze({path: 'native/harness', sha256: 'c63a86e94cd62ffb70d292781bdc7386b5888d6b0e4ba5f26e7b14040c7e6e53'}),
    }),
    files: Object.freeze([
      ['native-runtime', 'a352dd06ab294002b0d7affc18c042b576004a2a56987ec53f1eb792db69ed2b'],
      ['snapshot', '2c45876eb99b3bb9ca5498e17772a2c6632c2299c2e416115ecb77f459d59f51'],
      ['lab', '8c10244c444d6813d9e3fe7b5b77a7663f7948ec46ded0d6cd840b6f309f16b2'],
      ['razbor-sandbox', '2b65f4b8d554f1cbe9356bb736e71f157d7e2899e5bce3cf1a7d17cddeebdbfa'],
      ['provider', '2440bf618347e7592108cd7c4f56e756f59bebeabcf7da4befff7ad4dcb90f74'],
      ['verify-adapter', '556dea5efcce876d507bf7c55fbd10925ae15db18bb95ed0cf7239ee74ffc503'],
      ['worker-processes', '044b58fc74e8d9fe8e14d835777d769c5d5f0daef21aa80f88f3f3ea06f696db'],
      ['macos/razbor', '0055f3de1f4ae41d71005f94f9a124efb92cd39e9184bbe0a0915dd4a9366bfe'],
      ['native/verify', '658d9660caa64f3f4dcfd4f73bf2397d168f25d4cad913cb61c7c1bf5cc52bb2'],
      ['native/target', '7e0588e7a8a9d7f2a363fb81b405539f485253dd1b3716e94ebbc05c00811718'],
    ]),
  }),
  Object.freeze({
    since: '0.14.9', through: '0.14.9',
    entry: Object.freeze({
      macos: Object.freeze({path: 'macos/verify', sha256: 'e488ed247f5ceedb1a9211ba3579cf26efc00b1261382494ce3b44d1125556c0'}),
      native: Object.freeze({path: 'native/harness', sha256: '8c6e0496b811aa4a88995679d1b18e1183622a0d6618f35c46ee7c9672569609'}),
    }),
    files: Object.freeze([
      ['native-runtime', 'fd916f365f8f0f60de2155d85484a321f9a760ab13eca554b33f59e70997f530'],
      ['snapshot', '2811b535420aca44dca1df94d375e7d3ae12a2f00235b71125fc7cb927c79336'],
      ['lab', '5288eb459d9c09db4de3b5b7519e7955606757bda3ccc10d14cb29ec9b6415b4'],
      ['razbor-sandbox', '2b65f4b8d554f1cbe9356bb736e71f157d7e2899e5bce3cf1a7d17cddeebdbfa'],
      ['provider', '9e54c7f6e3ede2f5100e44d24ab9fe8519f0b9fff8815df7c3627e4b07c80143'],
      ['verify-adapter', '545764c00ec7d1aeb0af07e9ac208ea770fa90e422eba779e1ed4ac1031ca355'],
      ['worker-processes', '044b58fc74e8d9fe8e14d835777d769c5d5f0daef21aa80f88f3f3ea06f696db'],
      ['macos/razbor', '42be82f4f3ab0caa2f6d5f54cbbfbaa52d9e40e9d79b56536ab1966cda1b95f1'],
      ['native/verify', '31ce11ee1f319acf4be25aafe9838588ee979ec0687a17976a975432b33b24c5'],
      ['native/target', '7e0588e7a8a9d7f2a363fb81b405539f485253dd1b3716e94ebbc05c00811718'],
    ]),
  }),
]);

// Recompute the fingerprint a released version would have sealed on this host. `host` holds the digests
// of the Node executable, the sandbox runner and /bin/sh (Buffers), in that order.
export function releasedRuntimeId(row, {platform, arch, release, host}) {
  const entry = platform === 'macos' ? row.entry.macos : row.entry.native;
  const hash = createHash('sha256').update(JSON.stringify([platform === 'macos' ? 'macos' : 'native', arch, release]));
  for (const [, sha256] of [[entry.path, entry.sha256], ...row.files]) hash.update(Buffer.from(sha256, 'hex'));
  for (const digest of host) hash.update(digest);
  return 'sha256:' + hash.digest('hex');
}

// A sealed fingerprint that differs from the current one is accepted when a released version's files,
// on this host, give exactly that value. Returns {sealed, sealedBy, ran} or undefined.
export function acceptedRuntimeSeal(sealed, ran, host, seals = runtimeSeals) {
  for (const row of seals) {
    if (releasedRuntimeId(row, host) === sealed) return {sealed, sealedBy: row.since + '–' + row.through, ran};
  }
  return undefined;
}
