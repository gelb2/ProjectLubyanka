import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';

// Mechanical classification of a change to a GOST policy: which changes weaken the checks, which strengthen them,
// which are neutral, and what this function cannot judge. It never calls a model.
// at is a JSON pointer; a row of a list that has an id is addressed by that id, not by its place.
const ptr = (...parts) => '/' + parts.map(part => String(part).replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
const own = (object, key) => object !== null && typeof object === 'object' && Object.hasOwn(object, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const missing = Symbol('missing');
const entry = (at, kind, before, after, extra) => ({ at, kind, before: before === missing ? undefined : before, after: after === missing ? undefined : after, ...extra });

// A command that measures nothing: its first word is a file named true, :, echo, printf or exit, or its shell
// text is only true, :, exit 0 or an echo without operators, or ends in || true, || :, ; true, ; exit 0.
const noopWords = new Set(['true', ':', 'echo', 'printf', 'exit']);
export function noopCommand(cmd) {
  const wordOf = word => typeof word === 'string' ? word.split('/').at(-1) : undefined;
  const shell = text => {
    const body = text.trim();
    return /^(?:true|:|exit\s+0)$/u.test(body) || /^echo(?:\s[^;&|]*)?$/u.test(body) ||
      /(?:\|\||;)\s*(?:true|:|exit\s+0)$/u.test(body);
  };
  if (typeof cmd === 'string') return shell(cmd);
  if (!Array.isArray(cmd) || !cmd.length) return false;
  if (noopWords.has(wordOf(cmd[0]))) return true;
  const at = cmd.indexOf('-c');
  return ['sh', 'bash', 'zsh', 'dash'].includes(wordOf(cmd[0])) && at > 0 && typeof cmd[at + 1] === 'string' && shell(cmd[at + 1]);
}

function sameJson(left, right) { return isDeepStrictEqual(left, right); }

// A list of plain values: a value that was there and is not any more weakens (an emptied or shrunk list), a value
// that is new strengthens (or, for an exemption list, widens the exemption).
function valueList(key, before, after, out, {added = 'strengthens', removed = 'weakens', kind}) {
  if (!own(before, key) && !own(after, key)) return;
  const was = Array.isArray(before?.[key]) ? before[key] : [], now = Array.isArray(after?.[key]) ? after[key] : [];
  if (own(before, key) && !Array.isArray(before[key]) || own(after, key) && !Array.isArray(after[key])) {
    if (!sameJson(before?.[key], after?.[key])) out.weakens.push(entry(ptr(key), 'unknown-field', before?.[key] ?? missing, after?.[key] ?? missing));
    return;
  }
  const has = (list, value) => list.some(other => sameJson(other, value));
  for (const value of was) if (!has(now, value)) out[removed].push(entry(ptr(key), kind[removed], value, missing));
  for (const value of now) if (!has(was, value)) out[added].push(entry(ptr(key), kind[added], missing, value));
}

function byId(list, name) {
  const rows = new Map();
  if (!Array.isArray(list)) return rows;
  for (const row of list) if (plain(row) && typeof row[name] === 'string') rows.set(row[name], row);
  return rows;
}

// The bounds of an expected value, or undefined when the direction of a change cannot be read from them.
function bounds(expected) {
  if (Number.isFinite(expected)) return undefined;
  if (!plain(expected)) return undefined;
  return { min: expected.min, max: expected.max };
}
// The change of a measurement: a metric that is the same and bounds that only tighten strengthen. A lowered
// minimum, a raised maximum or a removed bound weakens. A single number replaced by another and anything else
// cannot be read, so it weakens and is told as not judged.
function measurementChange(id, before, after, out) {
  const at = ptr('verify_commands', id, 'measurement');
  if (before?.metric === after?.metric) {
    const [oldBounds, newBounds] = [bounds(before.expected), bounds(after.expected)];
    if (oldBounds && newBounds) {
      const looser = (oldBounds.min !== undefined && (newBounds.min === undefined || newBounds.min < oldBounds.min)) ||
        (oldBounds.max !== undefined && (newBounds.max === undefined || newBounds.max > oldBounds.max));
      const tighter = (newBounds.min !== undefined && (oldBounds.min === undefined || newBounds.min > oldBounds.min)) ||
        (newBounds.max !== undefined && (oldBounds.max === undefined || newBounds.max < oldBounds.max));
      if (looser) out.weakens.push(entry(at, 'changed-expectation', before, after, { direction: 'looser' }));
      else if (tighter) out.strengthens.push(entry(at, 'tightened-expectation', before, after));
      return;
    }
  }
  out.weakens.push(entry(at, 'changed-expectation', before, after));
  out.unjudged.push({ at, reason: 'direction-unknown', detail: '기대값이 어느 쪽으로 바뀌었는지 가를 수 없습니다.' });
}

function verifyCommands(before, after, out) {
  if (!own(before, 'verify_commands') && !own(after, 'verify_commands')) return;
  const was = byId(before?.verify_commands, 'id'), now = byId(after?.verify_commands, 'id');
  for (const [id, rule] of was) {
    const next = now.get(id);
    if (!next) { out.weakens.push(entry(ptr('verify_commands', id), 'removed-check', rule, missing)); continue; }
    if (rule.required === true && next.required !== true) out.weakens.push(entry(ptr('verify_commands', id, 'required'), 'optional-check', rule.required, next.required ?? missing));
    else if (rule.required !== true && next.required === true) out.strengthens.push(entry(ptr('verify_commands', id, 'required'), 'required-check', rule.required ?? missing, true));
    if (!sameJson(rule.cmd, next.cmd)) {
      out.weakens.push(entry(ptr('verify_commands', id, 'cmd'), 'changed-command', rule.cmd, next.cmd, { noop: noopCommand(next.cmd) }));
      out.unjudged.push({ at: ptr('verify_commands', id, 'cmd'), reason: 'command-effect', detail: '바뀐 명령이 검사의 일부만 도는지 가를 수 없습니다.' });
    }
    for (const key of ['measurement', 'goal']) {
      if (sameJson(rule[key], next[key])) continue;
      if (!own(rule, key)) out.strengthens.push(entry(ptr('verify_commands', id, key), 'added-' + key, missing, next[key]));
      else if (!own(next, key)) out.weakens.push(entry(ptr('verify_commands', id, key), 'changed-expectation', rule[key], missing));
      else if (key === 'measurement' && plain(rule[key]) && plain(next[key])) measurementChange(id, rule[key], next[key], out);
      else {
        out.weakens.push(entry(ptr('verify_commands', id, key), 'changed-expectation', rule[key], next[key]));
        out.unjudged.push({ at: ptr('verify_commands', id, key), reason: 'direction-unknown', detail: '목표가 어느 쪽으로 바뀌었는지 가를 수 없습니다.' });
      }
    }
    if (!sameJson(rule.local_build_pattern, next.local_build_pattern)) {
      if (own(next, 'local_build_pattern')) out.weakens.push(entry(ptr('verify_commands', id, 'local_build_pattern'), 'changed-classification', rule.local_build_pattern ?? missing, next.local_build_pattern));
      else out.strengthens.push(entry(ptr('verify_commands', id, 'local_build_pattern'), 'removed-classification', rule.local_build_pattern, missing));
    }
    if (!sameJson(rule.timeout_ms, next.timeout_ms)) {
      out.neutral.push(entry(ptr('verify_commands', id, 'timeout_ms'), 'changed-timeout', rule.timeout_ms ?? missing, next.timeout_ms ?? missing,
        { longer: Number.isFinite(rule.timeout_ms) && Number.isFinite(next.timeout_ms) ? next.timeout_ms > rule.timeout_ms : undefined }));
    }
    const rest = key => !['id', 'cmd', 'required', 'measurement', 'goal', 'local_build_pattern', 'timeout_ms'].includes(key);
    const otherKeys = [...new Set([...Object.keys(rule), ...Object.keys(next)])].filter(rest);
    for (const key of otherKeys) if (!sameJson(rule[key], next[key]))
      out.weakens.push(entry(ptr('verify_commands', id, key), 'unknown-field', rule[key] ?? missing, next[key] ?? missing));
  }
  for (const [id, rule] of now) if (!was.has(id)) out.neutral.push(entry(ptr('verify_commands', id), 'added-check', missing, rule));
}

function forbiddenPatterns(before, after, out) {
  if (!own(before, 'forbidden_patterns') && !own(after, 'forbidden_patterns')) return;
  const was = byId(before?.forbidden_patterns, 'id'), now = byId(after?.forbidden_patterns, 'id');
  for (const [id, rule] of was) {
    const next = now.get(id);
    if (!next) { out.weakens.push(entry(ptr('forbidden_patterns', id), 'removed-rule', rule, missing)); continue; }
    for (const key of ['regex', 'scope_glob']) if (!sameJson(rule[key], next[key])) {
      out.weakens.push(entry(ptr('forbidden_patterns', id, key), 'changed-rule', rule[key] ?? missing, next[key] ?? missing));
      out.unjudged.push({ at: ptr('forbidden_patterns', id, key), reason: 'pattern-breadth', detail: '정규식이나 glob이 넓어졌는지 좁아졌는지 가를 수 없습니다.' });
    }
    if (!sameJson(rule.reason, next.reason)) out.neutral.push(entry(ptr('forbidden_patterns', id, 'reason'), 'changed-reason', rule.reason ?? missing, next.reason ?? missing));
  }
  for (const [id, rule] of now) if (!was.has(id)) out.strengthens.push(entry(ptr('forbidden_patterns', id), 'added-rule', missing, rule));
}

function ssotDocuments(before, after, out) {
  if (!own(before, 'ssot_docs') && !own(after, 'ssot_docs')) return;
  const was = byId(before?.ssot_docs, 'doc_id'), now = byId(after?.ssot_docs, 'doc_id');
  const has = (list, value) => Array.isArray(list) && list.some(other => sameJson(other, value));
  for (const [id, doc] of was) {
    const next = now.get(id);
    if (!next) { out.weakens.push(entry(ptr('ssot_docs', id), 'removed-document', doc, missing)); continue; }
    if (doc.path !== next.path) out.weakens.push(entry(ptr('ssot_docs', id, 'path'), 'moved-document', doc.path ?? missing, next.path ?? missing));
    for (const key of ['governs', 'verified_by']) {
      for (const value of Array.isArray(doc[key]) ? doc[key] : []) if (!has(next[key], value))
        out.weakens.push(entry(ptr('ssot_docs', id, key), 'narrowed-binding', value, missing));
      for (const value of Array.isArray(next[key]) ? next[key] : []) if (!has(doc[key], value))
        out.strengthens.push(entry(ptr('ssot_docs', id, key), 'widened-binding', missing, value));
      if (!Array.isArray(doc[key]) && !sameJson(doc[key], next[key]))
        out.weakens.push(entry(ptr('ssot_docs', id, key), 'narrowed-binding', doc[key] ?? missing, next[key] ?? missing));
    }
  }
  for (const [id, doc] of now) if (!was.has(id)) out.neutral.push(entry(ptr('ssot_docs', id), 'added-document', missing, doc));
}

function visualTokens(before, after, out) {
  if (!own(before, 'visual_tokens') && !own(after, 'visual_tokens')) return;
  const was = plain(before?.visual_tokens) ? before.visual_tokens : {}, now = plain(after?.visual_tokens) ? after.visual_tokens : {};
  for (const key of Object.keys(was)) if (!own(now, key) || !sameJson(was[key], now[key]))
    out.weakens.push(entry(ptr('visual_tokens', key), 'changed-token', was[key], own(now, key) ? now[key] : missing));
  for (const key of Object.keys(now)) if (!own(was, key)) out.neutral.push(entry(ptr('visual_tokens', key), 'added-token', missing, now[key]));
}

const known = ['protected_paths', 'approval_paths', 'method_locks', 'forbidden_shortcuts', 'forbidden_patterns', 'verify_commands',
  'ssot_docs', 'visual_tokens', 'channel_reference_paths', 'version'];

export function policyImpact(before, after) {
  const out = { weakens: [], strengthens: [], neutral: [], unjudged: [] };
  if (!plain(before) || !plain(after)) {
    out.unjudged.push({ at: '', reason: 'unreadable', detail: '정책 파일 한쪽을 객체로 읽을 수 없습니다.' });
    return { ...out, changes: 0 };
  }
  for (const key of ['protected_paths', 'approval_paths', 'method_locks', 'forbidden_shortcuts'])
    valueList(key, before, after, out, { kind: { weakens: 'removed-entry', strengthens: 'added-entry' } });
  valueList('channel_reference_paths', before, after, out, { added: 'weakens', removed: 'strengthens',
    kind: { weakens: 'widened-exemption', strengthens: 'narrowed-exemption' } });
  forbiddenPatterns(before, after, out);
  verifyCommands(before, after, out);
  ssotDocuments(before, after, out);
  visualTokens(before, after, out);
  if (!sameJson(before.version, after.version)) out.weakens.push(entry(ptr('version'), 'changed-version', before.version ?? missing, after.version ?? missing));
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(name => !known.includes(name))) {
    if (sameJson(before[key], after[key])) continue;
    if (own(before, key)) out.weakens.push(entry(ptr(key), 'unknown-field', before[key], own(after, key) ? after[key] : missing));
    else out.neutral.push(entry(ptr(key), 'added-field', missing, after[key]));
  }
  return { ...out, changes: out.strengthens.length + out.neutral.length };
}

// The record that a proposal keeps: the class, the weakening rows and the digest of both.
export function impactRecord(klass, weakens) {
  return { class: klass, weakens, digest: createHash('sha256').update(JSON.stringify([klass, weakens])).digest('hex') };
}
