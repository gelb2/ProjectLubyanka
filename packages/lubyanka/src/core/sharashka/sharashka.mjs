import { isDeepStrictEqual } from 'node:util';
import { git, runLab } from '../shared/lab.mjs';
import { readRegularFile } from '../shared/lifecycle.mjs';
import { configName, hasText, json } from '../shared/project.mjs';
import { refusal, SAME } from '../shared/refusal.mjs';

const key = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;

export function registeredDocument(root, docs, baseline, field) {
  const config = json(git(root, ['show', `${baseline}:${configName}`]), configName);
  const path = config[field];
  if (docs.config[field] !== path) throw refusal('SCENARIO-REGISTERED-SCOPE', 'STATE', `통합 기준에 등록한 검증 범위를 후보에서 바꿀 수 없습니다 · ${field}`, {cause: '후보의 시나리오 설정이 통합 기준에 등록한 값과 다릅니다.', next: '지시 폴더가 아니라 통합 브랜치에 등록한 시나리오 원장을 고쳐야 합니다. 통합 브랜치의 시나리오 원장·검증 설정을 확인하세요.'});
  if (path === undefined) return null;
  if (!hasText(path)) throw refusal('SCENARIO-DOCUMENT-PATH', 'POLICY', `검증 문서 경로가 필요합니다 · ${field}`, {cause: '통합 기준 설정의 해당 검증 문서 경로가 문자열이 아닙니다.', next: '통합 브랜치의 lubyanka.json에서 그 필드에 검증 문서의 저장소 경로를 적어 반영한 뒤 lubyanka preflight <루트>로 확인하세요.'});
  const bytes = git(root, ['show', `${baseline}:${path}`]);
  return { path, bytes, config, value: json(bytes, path) };
}

function contracts(matrix) {
  if (matrix?.version !== 1 || !Array.isArray(matrix.scenarios) || matrix.scenarios.length === 0) {
    throw refusal('SCENARIO-LEDGER-EMPTY', 'POLICY', '샤라시카 원장에는 실행할 시나리오가 있어야 합니다.', {cause: '시나리오 원장의 version이 1이 아니거나 scenarios 배열이 비었습니다.', next: '통합 브랜치의 시나리오 원장에 version 1과 시나리오를 적어 반영한 뒤 같은 명령을 다시 실행하세요.'});
  }
  const expected = new Map();
  for (const item of matrix.scenarios) {
    const { id, mode, target, input, assertions } = item;
    if (!key.test(id ?? '') || expected.has(id) || !hasText(mode) || !hasText(target) || !hasText(input) ||
        !Array.isArray(assertions) || assertions.length === 0) throw refusal('SCENARIO-CONTRACT', 'POLICY', `시나리오 계약 오류 · ${id}`, {cause: '시나리오의 id·mode·target·input·assertions 중 형식에 맞지 않는 것이 있거나 id가 겹칩니다.', next: '통합 브랜치의 시나리오 원장에서 그 시나리오를 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.'});
    const keys = new Set();
    for (const check of assertions) {
      if (!key.test(check.metric ?? '') || keys.has(check.metric) ||
          !['eq', 'gte', 'lte'].includes(check.operator) || !Object.hasOwn(check, 'expected') ||
          (check.operator !== 'eq' && !Number.isFinite(check.expected))) {
        throw refusal('SCENARIO-ASSERTION', 'POLICY', `시나리오 관측 기준 오류 · ${id}/${check.metric}`, {cause: '시나리오의 관측 기준(metric·operator·expected)이 형식에 맞지 않거나 metric이 겹칩니다.', next: '통합 브랜치의 시나리오 원장에서 그 관측 기준을 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.'});
      }
      keys.add(check.metric);
    }
    expected.set(id, item);
  }
  return expected;
}

export function judgeScenarios(matrix, run, target) {
  const expected = contracts(matrix);
  if (!isDeepStrictEqual(run?.target, target) || !Array.isArray(run?.observations)) {
    throw refusal('SCENARIO-RAW-TARGET', 'INPUT', '현재 작업·단계·Git 후보에 해당하는 시나리오 원본이 필요합니다.', {cause: '시나리오 원본의 target이 지금의 과업·단계·트리와 다르거나 observations가 없습니다.', next: '--scenario-file의 원본을 지금 후보에서 다시 실측해 target을 현재 값으로 맞춘 뒤 같은 명령을 다시 실행하세요.'});
  }
  const rows = new Map();
  for (const row of run.observations) {
    if (!expected.has(row?.id) || rows.has(row.id)) throw refusal('SCENARIO-RAW-ROW', 'INPUT', `원장에 없거나 중복된 시나리오 · ${row?.id}`, {cause: '시나리오 원본의 관측 행이 원장에 없는 id이거나 같은 id가 두 번 있습니다.', next: '--scenario-file의 관측 행을 원장의 시나리오 id마다 한 번씩만 두도록 고친 뒤 같은 명령을 다시 실행하세요.'});
    rows.set(row.id, row);
  }
  const results = Array.from(expected, ([id, item]) => {
    const row = rows.get(id);
    if (!row || row.blocked !== undefined) {
      if (row && (!hasText(row.blocked) || !hasText(row.attempt))) throw refusal('SCENARIO-RAW-BLOCKED', 'INPUT', `제약의 실제 시도를 기록하세요 · ${id}`, {cause: '막혔다고 적은 관측 행에 blocked 사유나 실제 시도(attempt)가 없습니다.', next: '--scenario-file의 그 행에 blocked 사유와 실제로 시도한 내용을 적은 뒤 같은 명령을 다시 실행하세요.'});
      return { id, status: 'pending', reason: row?.blocked ?? '실행 관측 누락', attempt: row?.attempt };
    }
    if (row.mode !== item.mode || row.target !== item.target || !hasText(row.entry) ||
        !Array.isArray(row.actions) || !row.actions.length || !row.actions.every(hasText) ||
        !hasText(row.result) || !row.measurements || typeof row.measurements !== 'object' || Array.isArray(row.measurements)) {
      return { id, status: 'fail', reason: '실제 환경·진입·조작·결과·관측 기록 누락' };
    }
    const checks = item.assertions.map(({ metric, operator, expected }) => {
      const actual = row.measurements[metric];
      const equal = operator === 'eq' ? isDeepStrictEqual(actual, expected) :
        Number.isFinite(actual) && (operator === 'gte' ? actual >= expected : actual <= expected);
      return { metric, operator, expected, actual, ok: Object.hasOwn(row.measurements, metric) && equal };
    });
    return { id, status: checks.every(check => check.ok) ? 'pass' : 'fail', checks };
  });
  return {
    status: results.some(row => row.status === 'fail') ? 'fail' :
      results.some(row => row.status === 'pending') ? 'pending' : 'pass',
    results, observations: Array.from(rows.values()),
  };
}

export function scenarioContract(root, docs, state, tree) {
  const contract = registeredDocument(root, docs, state.baseline, 'scenarioInventory');
  if (!contract) return null;
  if (!contract.bytes.equals(git(root, ['show', `${tree}:${contract.path}`]))) {
    throw refusal('SCENARIO-LEDGER-CHANGED', 'STATE', '후보에서 샤라시카 시나리오 원장을 바꿀 수 없습니다.', {cause: '후보가 통합 기준에 등록한 시나리오 원장 파일을 바꿨습니다.', next: '후보에서 시나리오 원장 파일의 변경을 되돌린 뒤 같은 명령을 다시 실행하세요. 원장을 바꾸려면 통합 브랜치에 반영하세요.'});
  }
  contracts(contract.value);
  return contract.value;
}

export async function executeScenarioGate(root, docs, state, phase, tree, image, file, matrix = scenarioContract(root, docs, state, tree), submitted) {
  if (!matrix && !file && submitted === undefined) return undefined;
  if (!matrix) throw refusal('SCENARIO-LEDGER-UNREGISTERED', 'POLICY', '통합 브랜치에 시나리오 원장을 먼저 등록하세요.', {cause: '시나리오 원본을 냈지만 통합 기준 설정에 시나리오 원장(scenarioInventory)이 없습니다.', next: '통합 브랜치의 lubyanka.json에 scenarioInventory를 등록해 반영한 뒤 같은 명령을 다시 실행하세요.'});
  if (phase === 'plan' && !file && submitted === undefined) return { status: 'planned', cases: matrix.scenarios.map(row => row.id) };
  if (!file && submitted === undefined) throw refusal('SCENARIO-RAW-MISSING', 'INPUT', '실제 시나리오 검증 원본을 --scenario-file로 제공하세요.', {cause: '시나리오 원장이 있는데 실측 원본을 내지 않았습니다.', next: '--scenario-file <실측.json>으로 실측 원본을 줘 같은 명령을 다시 실행하세요.'});
  const run = file ? json((await readRegularFile(file, '샤라시카 원본')).content, '샤라시카 원본') : submitted;
  const verdict = judgeScenarios(matrix, run, { task: state.task, phase, tree });
  const config = json(git(root, ['show', `${state.baseline}:${configName}`]), configName);
  if (!Array.isArray(config.scenarioReview) || !config.scenarioReview.length || !config.scenarioReview.every(hasText) ||
      !isDeepStrictEqual(config.scenarioReview, docs.config.scenarioReview)) {
    throw refusal('SCENARIO-REVIEWER-UNREGISTERED', 'POLICY', '통합 브랜치에 실제 시나리오 원본의 독립 검토기를 연결하세요.', {cause: '통합 기준 설정의 scenarioReview가 없거나 후보의 값과 다릅니다.', next: '통합 브랜치의 lubyanka.json에 scenarioReview 명령을 등록해 반영한 뒤 같은 명령을 다시 실행하세요.'});
  }
  const result = runLab(root, state.baseline, image, config.scenarioReview, undefined, {reportInput: {matrix, run}, verifyTools: config.verifyTools});
  if (result.exitCode !== 0) throw refusal('SCENARIO-REVIEW-FAILED', 'ENVIRONMENT', '독립 시나리오 검토 명령이 실패했습니다.', {cause: '독립 시나리오 검토 명령이 0이 아닌 값으로 끝났습니다.', next: '통합 브랜치에 등록한 scenarioReview 명령을 직접 실행해 실패 원인을 고친 뒤 같은 명령을 다시 실행하세요.'});
  const review = json(result.stdout, '독립 시나리오 검토 결과');
  if (review?.accepted !== true || !Array.isArray(review.reasons) || !review.reasons.length || !review.reasons.every(hasText)) {
    throw refusal('SCENARIO-REVIEW-REJECTED', 'INPUT', `시나리오 원본과 보고한 관측이 일치하지 않습니다 · ${review?.reasons?.join(', ') ?? '근거 없음'}`, {cause: SAME, next: '--scenario-file의 원본과 관측을 실제 실측과 맞게 고친 뒤 같은 명령을 다시 실행하세요.'});
  }
  return { ...verdict, review };
}
