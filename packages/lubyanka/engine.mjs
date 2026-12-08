import { isDeepStrictEqual } from 'node:util';
import { SAME, refusal } from './src/core/shared/refusal.mjs';

const fixOracle = '정답지(lubyanka-oracle.json)를 고친 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.';

const comparators = ['exact', 'range', 'invariant', 'relation', 'manual'];
const requiredText = ['requirementId', 'source', 'scope', 'inputs', 'expectedOrRule'];

function nonEmptyText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTextList(value) {
  return Array.isArray(value) && value.every(nonEmptyText);
}

export function findUnresolved(manifest) {
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.requirements)) {
    throw refusal('ORACLE-SCHEMA', 'POLICY', 'schemaVersion은 1, requirements는 배열이어야 합니다.', { cause: SAME, next: fixOracle });
  }
  if (manifest.requirements.length === 0) return ['요구 항목이 없습니다.'];

  const issues = [];
  const ids = new Set();
  for (const [index, rule] of manifest.requirements.entries()) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw refusal('ORACLE-REQUIREMENT-SHAPE', 'POLICY', `${index + 1}번째 요구 항목은 객체여야 합니다.`, { cause: SAME, next: fixOracle });
    }
    const id = nonEmptyText(rule.requirementId) ? rule.requirementId.trim() : null;
    const label = id ?? `${index + 1}번째 항목`;
    if (id !== null && ids.has(id)) throw refusal('ORACLE-DUPLICATE-ID', 'POLICY', `중복 요구 ID ${id}`, { cause: SAME, next: `정답지에서 requirementId ${id}가 한 요구에만 있게 고친 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.` });
    if (id !== null) ids.add(id);

    const missing = requiredText.filter(field => !nonEmptyText(rule[field]));
    if (!comparators.includes(rule.comparator)) missing.push('comparator');
    if (!isTextList(rule.requiredEvidence) || rule.requiredEvidence.length === 0) {
      missing.push('requiredEvidence');
    }
    if (!isTextList(rule.unresolved)) {
      throw refusal('ORACLE-UNRESOLVED-SHAPE', 'POLICY', `${label}의 unresolved는 빈 문자열이 없는 배열이어야 합니다.`, { cause: SAME, next: fixOracle });
    }
    if (rule.baseline !== undefined && typeof rule.baseline !== 'string') {
      throw refusal('ORACLE-BASELINE-SHAPE', 'POLICY', `${label}의 baseline은 문자열이어야 합니다.`, { cause: SAME, next: fixOracle });
    }
    if (missing.length > 0) issues.push(`${label} 필수 항목 미기입 또는 미지원 ${missing.join(', ')}`);
    if (rule.unresolved.length > 0) {
      issues.push(`${label} 해결할 항목 ${rule.unresolved.length}개`);
    }
  }
  return issues;
}

export const phases = ['plan', 'feature', 'merge'];

function hasOwn(record, key) {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function validateAssertion(rule) {
  const { assertion, comparator, requirementId: id } = rule;
  const object = assertion !== null && typeof assertion === 'object' && !Array.isArray(assertion);
  const bounds = object && [assertion.min, assertion.max].some(Number.isFinite) &&
    [assertion.min, assertion.max].every(value => value === undefined || Number.isFinite(value)) &&
    (assertion.min ?? -Infinity) <= (assertion.max ?? Infinity);
  const valid = comparator === 'invariant' || comparator === 'manual' ||
    (comparator === 'exact' && object && hasOwn(assertion, 'expected')) ||
    (comparator === 'range' && bounds) ||
    (comparator === 'relation' && object && ['eq', 'lte', 'gte', 'lt', 'gt'].includes(assertion.operator));
  if (!valid) throw refusal('ORACLE-ASSERTION', 'POLICY', `${id} 실행 가능한 판정 규칙이 필요합니다.`, {
    cause: SAME, next: `정답지에서 ${id}의 comparator에 맞는 assertion(exact는 expected, range는 min·max, relation은 operator)을 적은 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.`,
  });
}

export function rulesForPhase(manifest, phase) {
  if (!phases.includes(phase)) throw refusal('ORACLE-PHASE', 'INPUT', '시험 단계는 plan, feature, merge 중 하나여야 합니다.', { cause: SAME, next: '단계를 plan, feature, merge 중 하나로 고쳐 같은 명령을 다시 실행하세요.' });
  const unresolved = findUnresolved(manifest);
  if (unresolved.length > 0) throw refusal('ORACLE-UNRESOLVED', 'POLICY', `${unresolved.join('\n')}`, {
    cause: SAME, next: fixOracle,
  });

  const seen = new Set();
  const selected = [];
  for (const rule of manifest.requirements) {
    const id = rule.requirementId;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id) || seen.has(id)) {
      throw refusal('ORACLE-REQUIREMENT-ID', 'POLICY', `실행에 사용할 요구 ID가 유효하지 않습니다 · ${id}`, {
        cause: SAME, next: '정답지의 requirementId를 영문·숫자로 시작하는 64자 이하의 영문·숫자·_.- 이름으로, 서로 겹치지 않게 고친 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.',
      });
    }
    seen.add(id);
    const applies = rule.phases ?? ['feature', 'merge'];
    if (!Array.isArray(applies) || applies.length === 0 || !applies.every(p => phases.includes(p)) ||
        new Set(applies).size !== applies.length) {
      throw refusal('ORACLE-PHASES', 'POLICY', `${id}의 phases가 유효하지 않습니다.`, {
        cause: SAME, next: `정답지에서 ${id}의 phases를 plan, feature, merge 가운데 겹치지 않는 값의 비지 않은 배열로 고친 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.`,
      });
    }
    if (!applies.includes(phase)) continue;
    validateAssertion(rule);
    selected.push(rule);
  }
  if (selected.length === 0) throw refusal('ORACLE-PHASE-EMPTY', 'POLICY', `${phase} 단계에 연결한 요구가 없습니다.`, {
    cause: SAME, next: `정답지에서 ${phase} 단계에 쓸 요구의 phases에 ${phase}를 넣거나(없으면 feature, merge에만 적용됩니다) 요구를 더한 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.`,
  });
  return selected;
}

function holds(rule, actual) {
  const { comparator, assertion } = rule;
  switch (comparator) {
    case 'exact':
      return isDeepStrictEqual(actual, assertion.expected);
    case 'range':
      return Number.isFinite(actual) && (assertion.min ?? -Infinity) <= actual && actual <= (assertion.max ?? Infinity);
    case 'invariant':
      return actual === true;
    case 'relation': {
      if (!Array.isArray(actual) || actual.length !== 2) return false;
      const [left, right] = actual;
      if (assertion.operator === 'eq') return isDeepStrictEqual(left, right);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
      switch (assertion.operator) {
        case 'lte': return left <= right;
        case 'gte': return left >= right;
        case 'lt': return left < right;
        case 'gt': return left > right;
      }
    }
  }
  return false;
}

export function evaluateOracle(manifest, phase, observations) {
  if (!observations || typeof observations !== 'object' || Array.isArray(observations)) {
    throw refusal('ORACLE-OBSERVATIONS-SHAPE', 'INPUT', '실측은 요구 ID를 키로 가진 JSON 객체여야 합니다.', { cause: SAME, next: '실측 JSON을 {"요구ID": 관측값} 형태의 객체로 고친 뒤 같은 명령을 다시 실행하세요.' });
  }
  const rules = rulesForPhase(manifest, phase);
  const expectedIds = new Set(rules.map(rule => rule.requirementId));
  const unexpected = Object.keys(observations).filter(id => !expectedIds.has(id));
  if (unexpected.length > 0) throw refusal('ORACLE-OBSERVATION-UNEXPECTED', 'INPUT', `이번 단계에 등록하지 않은 실측 · ${unexpected.join(', ')}`, {
    cause: SAME, next: `실측 JSON에서 ${unexpected.join(', ')}를 빼거나 정답지에서 그 요구의 phases에 ${phase}를 넣은 뒤 같은 명령을 다시 실행하세요.`,
  });

  const results = rules.map(rule => {
    const id = rule.requirementId;
    if (rule.comparator === 'manual') return { id, status: 'pending', reason: '사람의 판정이 필요합니다.' };
    if (!hasOwn(observations, id)) return { id, status: 'pending', reason: '실제 관측이 없습니다.' };
    return { id, status: holds(rule, observations[id]) ? 'pass' : 'fail', observed: observations[id] };
  });
  const status = results.some(result => result.status === 'fail') ? 'fail' :
    results.some(result => result.status === 'pending') ? 'pending' : 'pass';
  return { phase, status, results };
}
