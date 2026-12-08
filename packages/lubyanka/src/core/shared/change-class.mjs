import { posix } from 'node:path';
import { globPattern, policyFiles, protectedPath } from './ports.mjs';
import { behaviorFolder, pathsOverlap, repoPath } from './pipeline-contract.mjs';
import { ssotVerificationFiles } from './ssot.mjs';
import { agentInstruction, checkArgFiles, credentialPath, harnessPath, hostReviewArgs, instructionAlias, internalPath, namedKind } from '../sharashka/worker-space.mjs';

// The kind of a changed path. Any path that is not `product` is closed: a worker does not write it, and a change to
// it goes by a change that fixes its content. The rules are those the worker space applies; this module reads them
// from the settings and the policy of the base commit and of the result tree together, so that a change cannot
// leave a kind by changing the setting that names it.

// The order of the table; the first line that fits is the kind.
export const classOrder = ['credential', 'harness', 'internal', 'config', 'policy', 'submodule', 'instruction', 'judge', 'check',
  'bound', 'hidden', 'protected', 'product', 'test', 'document', 'unlisted'];
// The kinds that judge the rest of the work. A change to one of them changes what a later task is judged by.
export const judgingClasses = Object.freeze(['harness', 'config', 'policy', 'instruction', 'judge', 'check', 'bound', 'protected']);
const rank = kind => kind === 'document' ? classOrder.indexOf('test') : classOrder.indexOf(kind);

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const parsed = value => {
  if (value === undefined) return { absent: true };
  if (value === null) return { unreadable: true };
  if (typeof value === 'object' && !Buffer.isBuffer(value)) return plain(value) ? { value } : { unreadable: true };
  try {
    const result = JSON.parse(Buffer.isBuffer(value) ? value.toString('utf8') : value);
    return plain(result) ? { value: result } : { unreadable: true };
  } catch { return { unreadable: true }; }
};
const local = value => typeof value === 'string' ? posix.normalize(value) : undefined;
const files = list => (Array.isArray(list) ? list : [list]).map(local).filter(path => typeof path === 'string' && repoPath(path));
const strings = list => Array.isArray(list) ? list.filter(item => typeof item === 'string') : [];
const globs = list => strings(list).filter(pattern => { try { globPattern(pattern); return true; } catch { return false; } });

// What one commit's settings and policy close.
function compile({ config, policy, tracked = [] }, flags, side) {
  const host = parsed(config), gost = parsed(policy);
  if (host.unreadable) flags.push({ code: 'CONFIG_UNREADABLE', side, file: 'lubyanka.json' });
  if (gost.unreadable) flags.push({ code: 'CONFIG_UNREADABLE', side, file: 'gost.json' });
  const settings = host.value ?? {}, rules = gost.value ?? {};
  const boundary = settings.containment !== null && typeof settings.containment === 'object' ? settings.containment : {};
  const rows = Array.isArray(rules.verify_commands) ? rules.verify_commands : [];
  let behavior;
  try { behavior = behaviorFolder(settings); } catch { behavior = 'docs/behavior'; flags.push({ code: 'CONFIG_UNREADABLE', side, file: 'lubyanka.json' }); }
  const judge = files([settings.contract, settings.oracle, settings.selfCritique, settings.methodAudit, settings.scenarioInventory,
    ...strings(settings.pathCritiques)].filter(item => item !== undefined));
  const goals = rows.map(row => row?.goal?.reference).filter(item => typeof item === 'string');
  const verifiers = Array.isArray(rules.ssot_docs) && rules.ssot_docs.every(doc => doc !== null && typeof doc === 'object') ? (() => {
    try { return ssotVerificationFiles(rules.ssot_docs, { verify_commands: rows }, file => file).filter(file => typeof file === 'string'); } catch { return []; }
  })() : [];
  const check = [...files([...strings(settings.checkSources), ...(typeof settings.selfCritiqueFollowup === 'string' ? [settings.selfCritiqueFollowup] : []), ...goals]),
    ...checkArgFiles([...hostReviewArgs(settings), ...strings(settings.methodReview), ...strings(settings.intakeScout), ...strings(settings.recoveryReport), ...strings(settings.selfCritiqueFollowup)].filter(arg => typeof arg === 'string'), tracked)];
  // What the verify commands of bound documents name is matched by name, as the worker space does.
  const exact = files(verifiers);
  const documents = Array.isArray(settings.productDocuments) ? settings.productDocuments.map(doc => doc?.path) : [];
  const bound = files([...(Array.isArray(rules.ssot_docs) ? rules.ssot_docs.map(doc => doc?.path) : []), ...documents]);
  return {
    judge, check, exact, bound, behavior,
    hidden: globs(boundary.hidden_paths), protectedPaths: globs(rules.protected_paths),
    // A path is product source only where the policy has verify commands and the settings define source paths.
    sourceDefined: Array.isArray(rules.verify_commands) && Array.isArray(boundary.source_paths),
    source: globs(boundary.source_paths),
  };
}

// The view of both trees. Each side is { config, policy, tracked }: a setting or a policy as parsed object or JSON
// text, undefined when that side has none, null when it could not be read; tracked is the list of its paths.
export function closedView({ before, after } = {}) {
  const flags = [];
  const sides = [['before', before], ['after', after]].filter(([, side]) => side).map(([name, side]) => compile(side, flags, name));
  return { sides: sides.length ? sides : [compile({}, flags, 'before')], flags: [...new Map(flags.map(flag => [JSON.stringify(flag), flag])).values()] };
}

const overlaps = (list, path) => list.some(name => pathsOverlap(name, path));
const under = (folder, path) => path === folder || path.startsWith(folder + '/');
function inSide(side, path) {
  if (overlaps(side.judge, path)) return 'judge';
  if (overlaps(side.check, path) || side.exact.some(name => name.normalize('NFC').toLowerCase() === path.normalize('NFC').toLowerCase())) return 'check';
  if (overlaps(side.bound, path) || under(side.behavior, path)) return 'bound';
  if (side.hidden.some(pattern => protectedPath(pattern, path))) return 'hidden';
  if (side.protectedPaths.some(pattern => protectedPath(pattern, path))) return 'protected';
  if (side.sourceDefined) {
    if (side.source.some(pattern => protectedPath(pattern, path))) return 'product';
    return namedKind(path) ?? 'unlisted';
  }
  return namedKind(path) ?? 'product';
}

// classOf(path, entry, view): { class, closed, judging, symlink, mode, binary }. entry is { mode, beforeMode, binary }:
// the Git modes of the path in the result tree and in the base, and whether its bytes are not UTF-8 text.
export function classOf(path, entry = {}, view = closedView()) {
  const submodule = entry.mode === '160000' || entry.beforeMode === '160000' || path === '.gitmodules';
  let kind;
  if (credentialPath(path)) kind = 'credential';
  else if (harnessPath(path)) kind = 'harness';
  else if (internalPath(path)) kind = 'internal';
  else if (pathsOverlap('lubyanka.json', path)) kind = 'config';
  else if (policyFiles.some(name => pathsOverlap(name, path))) kind = 'policy';
  else if (submodule) kind = 'submodule';
  else if (agentInstruction(path) || instructionAlias(path)) kind = 'instruction';
  else {
    const found = view.sides.map(side => inSide(side, path));
    const closed = found.filter(item => item !== 'product');
    kind = closed.length ? closed.sort((a, b) => rank(a) - rank(b))[0] : 'product';
  }
  const modes = ['100644', '100755'];
  return {
    class: kind, closed: kind !== 'product', judging: judgingClasses.includes(kind),
    symlink: entry.mode === '120000' || entry.beforeMode === '120000',
    mode: modes.includes(entry.mode) && modes.includes(entry.beforeMode) && entry.mode !== entry.beforeMode,
    binary: entry.binary === true,
  };
}

// The globs of the closed paths, from the same lists as classOf. The paths that the view names are literal globs.
// Product source is what is left, so it has no glob; a host that defines source paths also closes what is not named.
export function closedGlobs(view = closedView()) {
  const fixed = ['**/.env', '**/.env.*', '**/.npmrc', '**/.ssh/**', '**/.codex/**', '**/.claude/**', '**/lock/TASK-*',
    '**/razbor-ledger.jsonl', 'lubyanka.json', ...policyFiles, '.gitmodules', '**/AGENTS.md', '**/AGENTS.override.md', '**/CLAUDE.md'];
  const named = view.sides.flatMap(side => [...side.judge, ...side.check, ...side.exact, ...side.bound, side.behavior + '/**', ...side.hidden, ...side.protectedPaths]);
  return [...new Set([...fixed, ...globs(named)])].sort();
}

const closedSentence = '이 종류는 과업의 워커가 쓰지 않습니다. 과업의 쓰기 범위에서 빼고, 고칠 내용은 lubyanka change <Git 루트> propose <변경 폴더>로 내세요. 사용자 승인을 거쳐 반영됩니다.';
const submoduleSentence = ' 선언한 서브모듈의 포인터는 그대로 커밋하면 훅이 받습니다(lubyanka.json의 submodules).';
// The sentence that tells what to do next about a closed path. One text for the worker space and for the hook.
export function closedNext(kind) {
  if (kind === 'product') return undefined;
  return kind === 'submodule' ? closedSentence + submoduleSentence : closedSentence;
}
