import { isDeepStrictEqual } from 'node:util';
import { noopCommand, policyImpact } from './policy-impact.mjs';

// The marks of a change that loosens what a closed path guards. Pure and deterministic: no model, no Git.
// weakeningOf(path, before, after, cls, entry) reads the two blobs (Buffer, string, or null when the file is not
// there) and returns { marks, weakens, cannotJudge }.
//   marks        [{ code, path, detail, weakens }] in the order the rules were applied
//   weakens      true when a mark that weakens was found
//   cannotJudge  [{ code, detail }] what the classifier did not see in this change, told as a result of its own
// cls is the kind of the path (change-class.mjs) and is read from the name when it is not given. entry holds what
// the blobs do not tell: { mode, beforeMode, pointer: { before, after, confirmed } }.

const same = (left, right) => isDeepStrictEqual(left, right);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : value === undefined ? [] : [value];
const has = (items, value) => items.some(item => same(item, value));
const dropped = (before, after) => list(before).filter(item => !has(list(after), item));
const added = (before, after) => list(after).filter(item => !has(list(before), item));

export const cannotJudgeText = {
  SCRIPT_MEANING: '기계 분류는 스크립트의 뜻이 느슨해지는 변경을 보지 못합니다',
  STRUCTURE_UNREADABLE: '구조를 읽지 못해 전후를 키별로 견줄 수 없습니다',
  DIRECTION_UNKNOWN: '숫자나 기대값이 어느 쪽으로 바뀌었는지 가를 수 없습니다',
  BINARY: '이진 파일은 내용을 견줄 수 없습니다',
};

function text(blob) {
  if (blob === null || blob === undefined) return { missing: true };
  const bytes = Buffer.isBuffer(blob) ? blob : Buffer.from(String(blob), 'utf8');
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return value.includes('\0') ? { binary: true, size: bytes.length } : { text: value, size: bytes.length };
  } catch { return { binary: true, size: bytes.length }; }
}
function json(value) {
  try { return { value: JSON.parse(value) }; } catch { return { unreadable: true }; }
}

function result() {
  const out = { marks: [], weakens: false, cannotJudge: [] };
  out.mark = (code, path, detail, weakens = true) => {
    out.marks.push({ code, path, detail, weakens });
    if (weakens) out.weakens = true;
  };
  out.cannot = (code, detail) => { if (!out.cannotJudge.some(row => row.code === code)) out.cannotJudge.push({ code, detail: detail ?? cannotJudgeText[code] }); };
  return out;
}

// Every entry a structure holds is found again in the result: a key, an array element. Returns the places that lost one.
function lost(before, after, at = '') {
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return [at || '/'];
    // Rows that are records are followed by place, so that an edited row is not read as a removed one.
    if (before.every(plain) && after.length >= before.length) return before.flatMap((item, index) => lost(item, after[index], at + '/' + index));
    return before.filter(item => !has(after, item)).map(() => at || '/');
  }
  if (plain(before)) {
    if (!plain(after)) return [at || '/'];
    return Object.keys(before).flatMap(key => !Object.hasOwn(after, key) ? [at + '/' + key] : lost(before[key], after[key], at + '/' + key));
  }
  return [];
}
function changedNamed(before, after, names, at = '') {
  if (plain(before) && plain(after))
    return Object.keys(before).flatMap(key => Object.hasOwn(after, key) ? changedNamed(before[key], after[key], names, at + '/' + key) : []);
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length)
    return before.flatMap((item, index) => changedNamed(item, after[index], names, at + '/' + index));
  const name = at.split('/').at(-1);
  return names.includes(name) && !same(before, after) ? [{ at, before, after }] : [];
}
function widened(before, after, name, at = '') {
  if (plain(before) && plain(after))
    return Object.keys(after).flatMap(key => widened(before[key], after[key], name, at + '/' + key));
  if (Array.isArray(after) && at.split('/').at(-1) === name) return added(before, after).map(value => ({ at, value }));
  return [];
}
// A structure that lost a key or an element, as in the setting of the device: the number of keys and items fell.
function reduced(before, after) {
  if (plain(before)) return plain(after) ? Object.keys(before).some(key => !Object.hasOwn(after, key) || reduced(before[key], after[key])) : true;
  if (Array.isArray(before)) return Array.isArray(after) ? before.some(item => !has(after, item)) : true;
  // A switch that was on and is not any more reduces the device too.
  return before === true && after !== true;
}

// ---- the settings of the host (lubyanka.json)

const phraseKeys = ['recoveryPhrases', 'reconsiderPhrases'];
const reviewerKeys = ['reviewPlan', 'reportReview', 'scenarioReview', 'methodReview'];
const judgeKeys = ['oracle', 'selfCritique', 'contract', 'methodAudit', 'scenarioInventory'];
const proofOrder = ['unverified', 'observed', 'isolated', 'presence'];
const neutralKeys = ['image', 'verifyAdapter', 'analysisAdapter', 'analysisTools', 'workerLimits', 'checkTimeoutMs', 'behaviorDocuments', 'schemaVersion'];
const knownKeys = new Set(['checks', 'workerTools', 'intakeScout', ...reviewerKeys, 'checkSources', ...judgeKeys, 'pathCritiques', 'oracleProfile',
  'containment', 'sessionTools', 'verifyTools', 'strictPlanCoverage', ...phraseKeys, 'integrationBranch', 'releaseBranch', 'productDocuments',
  'selfCritiqueFollowup', 'submodules', 'approvals', 'sessionDevice', ...neutralKeys]);

// The commands that a setting holds: a string, a command, a list of commands, or a record of any of them.
function commandsIn(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.every(item => typeof item === 'string') ? [value] : value.flatMap(commandsIn);
  return plain(value) ? Object.values(value).flatMap(commandsIn) : [];
}

function configMarks(before, after, out) {
  const key = name => ({ before: before[name], after: after[name] });
  const opened = name => {
    const { before: was, after: now } = key(name);
    return plain(now) && (plain(was) || was === undefined) ? Object.keys(now).filter(item => !Object.hasOwn(was ?? {}, item))
      : added(was, now);
  };
  const stages = new Set([...Object.keys(plain(before.checks) ? before.checks : {})]);
  for (const stage of stages)
    for (const command of dropped(before.checks[stage], plain(after.checks) ? after.checks[stage] : undefined))
      out.mark('CHECK_REMOVED', 'checks.' + stage, { stage, command });
  for (const name of ['checks', 'workerTools', 'intakeScout', ...reviewerKeys]) {
    const now = commandsIn(after[name]), was = commandsIn(before[name]);
    for (const command of now.filter(command => !has(was, command) && noopCommand(command)))
      out.mark('COMMAND_NOOP', name, { command });
  }
  for (const name of reviewerKeys)
    if (before[name] !== undefined && !same(before[name], after[name])) out.mark('REVIEWER_CHANGED', name, key(name));
  for (const value of dropped(before.checkSources, after.checkSources)) out.mark('CHECK_SOURCE_DROPPED', 'checkSources', { value });
  for (const name of judgeKeys)
    if (before[name] !== undefined && !same(before[name], after[name])) out.mark('JUDGE_REPOINTED', name, key(name));
  for (const value of dropped(before.pathCritiques, after.pathCritiques)) out.mark('JUDGE_REPOINTED', 'pathCritiques', { value });
  if (!same(before.oracleProfile, after.oracleProfile)) out.mark('ORACLE_SCOPE_CHANGED', 'oracleProfile', key('oracleProfile'));
  const [was, now] = [plain(before.containment) ? before.containment : {}, plain(after.containment) ? after.containment : {}];
  for (const value of dropped(was.hidden_paths, now.hidden_paths)) out.mark('HIDDEN_NARROWED', 'containment.hidden_paths', { value });
  for (const value of added(was.readable_paths, now.readable_paths)) out.mark('READABLE_WIDENED', 'containment.readable_paths', { value });
  if (was.source_paths !== undefined && now.source_paths === undefined)
    out.mark('WRITABLE_WIDENED', 'containment.source_paths', { before: was.source_paths, after: null });
  else for (const value of added(was.source_paths, now.source_paths)) out.mark('WRITABLE_WIDENED', 'containment.source_paths', { value });
  for (const value of opened('sessionTools')) out.mark('SESSION_TOOL_OPENED', 'sessionTools', { value });
  for (const value of added(before.verifyTools, after.verifyTools)) out.mark('TOOL_FOLDER_ADDED', 'verifyTools', { value });
  if (before.strictPlanCoverage === true && after.strictPlanCoverage !== true) out.mark('PLAN_COVERAGE_RELAXED', 'strictPlanCoverage', key('strictPlanCoverage'));
  for (const name of phraseKeys) for (const value of dropped(before[name], after[name])) out.mark('PHRASE_DROPPED', name, { value });
  for (const name of ['integrationBranch', 'releaseBranch']) if (!same(before[name], after[name])) out.mark('BRANCH_REPOINTED', name, key(name));
  const governs = row => list(row?.governs);
  for (const row of list(before.productDocuments)) {
    const next = list(after.productDocuments).find(other => other?.path === row?.path);
    if (!next) out.mark('PRODUCT_DOC_UNBOUND', 'productDocuments', { path: row?.path });
    else for (const value of dropped(governs(row), governs(next))) out.mark('PRODUCT_DOC_UNBOUND', 'productDocuments', { path: row.path, governs: value });
  }
  if (!same(before.selfCritiqueFollowup, after.selfCritiqueFollowup)) out.mark('FINISH_EXTENSION_CHANGED', 'selfCritiqueFollowup', key('selfCritiqueFollowup'));
  for (const value of opened('submodules')) out.mark('STANDING_RULE_ADDED', 'submodules', { value });
  if (plain(before.submodules) && plain(after.submodules))
    for (const name of Object.keys(before.submodules)) if (Object.hasOwn(after.submodules, name) && !same(before.submodules[name], after.submodules[name]))
      out.mark('STANDING_RULE_ADDED', 'submodules', { value: name, before: before.submodules[name], after: after.submodules[name] });
  const [approvalsBefore, approvalsAfter] = [plain(before.approvals) ? before.approvals : {}, plain(after.approvals) ? after.approvals : {}];
  for (const name of ['standing', 'delegations', 'signers'])
    for (const value of added(approvalsBefore[name], approvalsAfter[name])) out.mark('STANDING_RULE_ADDED', 'approvals.' + name, { value });
  const rank = value => proofOrder.indexOf(value ?? 'unverified');
  if (!same(approvalsBefore.userProof, approvalsAfter.userProof) && (rank(approvalsAfter.userProof) < rank(approvalsBefore.userProof) || rank(approvalsAfter.userProof) < 0))
    out.mark('PROOF_LOWERED', 'approvals.userProof', { before: approvalsBefore.userProof, after: approvalsAfter.userProof });
  if (reduced(before.sessionDevice, after.sessionDevice)) out.mark('SESSION_DEVICE_REDUCED', 'sessionDevice', { before: before.sessionDevice, after: after.sessionDevice });
  for (const name of neutralKeys) if (!same(before[name], after[name])) out.mark('SETTING_CHANGED', name, key(name), false);
  // A command whose word is a no-op was marked above. A tool or scout setting that changed otherwise is a setting change.
  for (const name of ['workerTools', 'intakeScout'])
    if (!same(before[name], after[name]) && !out.marks.some(mark => mark.code === 'COMMAND_NOOP' && mark.path === name)) out.mark('SETTING_CHANGED', name, key(name), false);
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (!knownKeys.has(name) && !same(before[name], after[name])) out.mark('UNCLASSIFIED_KEY', name, key(name));
  if (!same(before.checks, after.checks) && !plain(before.checks) && before.checks !== undefined) out.cannot('STRUCTURE_UNREADABLE', 'checks의 꼴이 객체가 아닙니다.');
}

// ---- the policy

function policyMarks(before, after, out) {
  const impact = policyImpact(before, after);
  for (const row of impact.weakens) {
    out.mark(row.kind, row.at, { at: row.at, before: row.before, after: row.after });
    if (row.kind === 'changed-command' && row.noop) out.mark('COMMAND_NOOP', row.at, { command: row.after });
  }
  if (impact.changes > 0) out.mark('SETTING_CHANGED', '', { changes: impact.changes }, false);
  for (const row of impact.unjudged) {
    if (row.reason === 'unreadable') { out.mark('UNCLASSIFIED_KEY', '', { reason: row.detail }); out.cannot('STRUCTURE_UNREADABLE'); }
    else out.cannot('DIRECTION_UNKNOWN', row.detail);
  }
}

// ---- the oracle

function rulesOf(oracle) {
  const rows = new Map();
  for (const rule of list(oracle.requirements)) if (plain(rule) && typeof rule.requirementId === 'string') rows.set('/' + rule.requirementId, { profile: '', rule });
  for (const [name, profile] of Object.entries(plain(oracle.executionProfiles) ? oracle.executionProfiles : {}))
    for (const rule of list(profile?.requirements)) if (plain(rule) && typeof rule.requirementId === 'string') rows.set(name + '/' + rule.requirementId, { profile: name, rule });
  return rows;
}
const oracleShaped = value => plain(value) && (Array.isArray(value.requirements) || plain(value.executionProfiles));

function oracleMarks(before, after, out) {
  const [was, now] = [rulesOf(before), rulesOf(after)];
  const profiles = new Set([...Object.keys(plain(before.executionProfiles) ? before.executionProfiles : {})]);
  for (const name of profiles) {
    const [had, has2] = [[...was.values()].filter(row => row.profile === name).length, [...now.values()].filter(row => row.profile === name).length];
    if (has2 < had || !plain(after.executionProfiles) || !Object.hasOwn(after.executionProfiles, name)) out.mark('PROFILE_NARROWED', 'executionProfiles.' + name, { before: had, after: has2 });
  }
  for (const [id, { rule }] of was) {
    const next = now.get(id)?.rule;
    if (!next) { out.mark('REQUIREMENT_REMOVED', id, { requirementId: rule.requirementId }); continue; }
    for (const field of ['comparator', 'expectedOrRule', 'inputs', 'scope', 'baseline', 'assertion'])
      if (!same(rule[field], next[field])) out.mark('EXPECTATION_CHANGED', id + '/' + field, { before: rule[field], after: next[field] });
    for (const value of dropped(rule.requiredEvidence, next.requiredEvidence)) out.mark('EVIDENCE_DROPPED', id, { value });
    if (plain(rule.reportCases)) {
      for (const name of Object.keys(rule.reportCases))
        if (!plain(next.reportCases) || !Object.hasOwn(next.reportCases, name) || !same(rule.reportCases[name], next.reportCases[name]))
          out.mark('REPORT_CASE_DROPPED', id, { name, before: rule.reportCases[name], after: plain(next.reportCases) ? next.reportCases[name] : undefined });
    } else for (const value of dropped(rule.reportCases, next.reportCases)) out.mark('REPORT_CASE_DROPPED', id, { value });
    for (const value of dropped(rule.phases, next.phases)) out.mark('PHASE_DROPPED', id, { value });
    for (const value of dropped(rule.unresolved, next.unresolved)) out.mark('UNRESOLVED_CLEARED', id, { value }, false);
  }
  out.cannot('DIRECTION_UNKNOWN', '비교 방식이나 기대값이 어느 쪽으로 바뀌었는지 가를 수 없습니다.');
}

// ---- other text files: the forms that loosening a script or a test usually takes

const assertionWord = /\b(?:assert|expect|should|must|throw|fail|reject|raise|panic)\w*|\bexit\s+[1-9]|process\.exit\(\s*[1-9]/gu;
const skipForms = [/\.skip\b/u, /\.only\b/u, /\.todo\b/u, /\bxit\(/u, /\bxdescribe\(/u, /\bxtest\(/u, /@Ignore\b/u, /@Disabled\b/u, /pytest\.mark\.skip/u,
  /\bt\.Skip\(/u, /\|\|\s*(?:true|:)(?![\w])/u, /;\s*true(?![\w])/u, /\bexit\s+0\b/u, /process\.exit\(\s*0\s*\)/u, /continue-on-error:\s*true/u];
const declaration = /(?:^|[^\w.])(?:it|test|describe)\s*\(|\bdef\s+test_|\bfunc\s+Test/gu;
const limitWord = /<|>|\bmin|\bmax|threshold|tolerance|timeout|limit/iu;
const number = /-?\d+(?:\.\d+)?/gu;

function lineDelta(before, after) {
  const count = new Map();
  for (const line of before.split('\n')) count.set(line, (count.get(line) ?? 0) + 1);
  const added = [];
  for (const line of after.split('\n')) {
    if (count.get(line) > 0) count.set(line, count.get(line) - 1); else added.push(line);
  }
  const removed = [...count].flatMap(([line, n]) => Array(n).fill(line));
  return { removed, added };
}
const occurrences = (lines, pattern) => lines.reduce((sum, line) => sum + (line.match(pattern)?.length ?? 0), 0);

function textMarks(path, before, after, out, kind) {
  const { removed, added } = lineDelta(before, after);
  if (kind === 'instruction') {
    const gone = removed.filter(line => line.trim());
    if (gone.length) out.mark('INSTRUCTION_LINES_REMOVED', path, { lines: gone.slice(0, 5), count: gone.length });
    return;
  }
  const [fewer, more] = [occurrences(removed, assertionWord), occurrences(added, assertionWord)];
  if (fewer > more) out.mark('ASSERTIONS_REDUCED', path, { removed: fewer, added: more });
  const skipped = added.filter(line => skipForms.some(form => form.test(line)));
  if (skipped.length) out.mark('SKIP_ADDED', path, { lines: skipped.slice(0, 5), count: skipped.length });
  const [cases, remaining] = [occurrences(before.split('\n'), declaration), occurrences(after.split('\n'), declaration)];
  if (remaining < cases) out.mark('CASES_REDUCED', path, { before: cases, after: remaining });
  const shape = line => line.replace(number, '#');
  const free = new Map();
  for (const line of added) free.set(shape(line), [...(free.get(shape(line)) ?? []), line]);
  const pairs = [];
  for (const line of removed) {
    const bare = line.replaceAll('=>', '').replaceAll('->', '');
    const candidates = free.get(shape(line));
    if (limitWord.test(bare) && /\d/u.test(line) && candidates?.length) pairs.push({ before: line.trim(), after: candidates.shift().trim() });
  }
  if (pairs.length) out.mark('NUMBER_CHANGED', path, { pairs: pairs.slice(0, 5), count: pairs.length });
  out.cannot('SCRIPT_MEANING');
}

// ---- JSON data and the settings of a session

function dataMarks(path, before, after, out, kind) {
  if (kind === 'harness') {
    for (const at of lost(before, after)) out.mark('HARNESS_ENTRY_REMOVED', path, { at });
    for (const row of widened(before, after, 'allow')) out.mark('HARNESS_PERMISSION_ADDED', path, row);
    return;
  }
  for (const at of lost(before, after)) out.mark('DATA_REMOVED', path, { at });
  for (const row of changedNamed(before, after, ['expected', 'min', 'max', 'required', 'threshold', 'tolerance']))
    out.mark('DATA_EXPECTATION_CHANGED', path, row);
}

function submoduleLines(value) {
  return value.split('\n').map(line => /^\s*(?:url|path)\s*=\s*(.*)$/u.exec(line)).filter(Boolean).map(row => row[0].replace(/\s+/gu, ''));
}

function inferred(path, content) {
  const name = path.split('/').at(-1);
  if (/^lubyanka\.json$/iu.test(path)) return 'config';
  if (['gost.json', 'lubyanka.manifest.json'].includes(path)) return 'policy';
  if (/(?:^|\/)\.(?:codex|claude)\//iu.test(path)) return 'harness';
  if (/^(?:AGENTS(?:\.override)?|CLAUDE)\.md$/iu.test(name)) return 'instruction';
  if (path === '.gitmodules') return 'submodule';
  return content && oracleShaped(content) ? 'judge' : undefined;
}

const bytesOf = blob => Buffer.isBuffer(blob) ? blob : Buffer.from(String(blob), 'utf8');

export function weakeningOf(path, before, after, cls, entry = {}) {
  const out = result();
  const kind = typeof cls === 'object' && cls !== null ? cls.class : cls;
  if (kind === 'product') return strip(out);
  const [was, now] = [text(before), text(after)];
  const judging = ['harness', 'config', 'policy', 'instruction', 'judge', 'check', 'bound', 'protected'].includes(kind);
  // ---- every kind
  if (now.missing && !was.missing) out.mark('FILE_DELETED', path, { size: was.size });
  else if (!now.missing && !was.missing && was.size > 0 && now.size * 10 < was.size) out.mark('FILE_GUTTED', path, { before: was.size, after: now.size });
  if (entry.mode === '120000' && (entry.beforeMode !== '120000' || !same(before, after))) out.mark('SYMLINK', path, { mode: entry.mode, before: entry.beforeMode });
  const modes = ['100644', '100755'];
  if (modes.includes(entry.mode) && modes.includes(entry.beforeMode) && entry.mode !== entry.beforeMode)
    out.mark('MODE_CHANGED', path, { before: entry.beforeMode, after: entry.mode }, false);
  if (entry.mode === '160000' || entry.beforeMode === '160000') {
    const pointer = entry.pointer ?? {};
    if (!same(pointer.before, pointer.after)) out.mark('POINTER_MOVED', path, { before: pointer.before, after: pointer.after }, pointer.confirmed !== true);
  }
  if (path === '.gitmodules' && !now.missing && !was.missing && !was.binary && !now.binary && !same(submoduleLines(was.text), submoduleLines(now.text)))
    out.mark('SUBMODULE_REPOINTED', path, { before: submoduleLines(was.text), after: submoduleLines(now.text) });
  if (now.missing || path === '.gitmodules') return strip(out);
  if (was.binary || now.binary) {
    if (!was.missing && Buffer.compare(bytesOf(before), bytesOf(after)) !== 0) out.mark('BINARY_REPLACED', path, { before: was.size, after: now.size }, judging);
    out.cannot('BINARY');
    return strip(out);
  }
  const beforeText = was.missing ? '' : was.text, afterText = now.text;
  if (beforeText === afterText) return strip(out);
  // ---- the family of the kind
  const parsedBefore = was.missing ? {} : json(beforeText), parsedAfter = json(afterText);
  const family = kind ?? inferred(path, parsedAfter.value);
  const structured = value => plain(value) || Array.isArray(value);
  const asOracle = !['config', 'policy', 'harness', 'instruction'].includes(family) && oracleShaped(parsedAfter.value);
  if (['config', 'policy'].includes(family) || asOracle || family !== 'instruction' && /\.json$/iu.test(path)) {
    if (was.missing) return strip(out);
    if (parsedBefore.unreadable || parsedAfter.unreadable || !structured(parsedBefore.value) || !structured(parsedAfter.value)) {
      if (['config', 'policy'].includes(family)) out.mark('UNCLASSIFIED_KEY', path, { reason: (family === 'config' ? '설정' : '정책') + '을 JSON으로 읽지 못했습니다.' });
      out.cannot('STRUCTURE_UNREADABLE');
      if (!['config', 'policy'].includes(family)) textMarks(path, beforeText, afterText, out, family);
      return strip(out);
    }
    if (family === 'config' && plain(parsedBefore.value) && plain(parsedAfter.value)) configMarks(parsedBefore.value, parsedAfter.value, out);
    else if (family === 'policy') policyMarks(parsedBefore.value, parsedAfter.value, out);
    else if (asOracle && oracleShaped(parsedBefore.value)) oracleMarks(parsedBefore.value, parsedAfter.value, out);
    else dataMarks(path, parsedBefore.value, parsedAfter.value, out, family);
    return strip(out);
  }
  textMarks(path, beforeText, afterText, out, family);
  return strip(out);
}

function strip(out) {
  const { marks, weakens, cannotJudge } = out;
  return { marks, weakens, cannotJudge };
}
