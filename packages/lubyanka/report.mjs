import { isDeepStrictEqual } from 'node:util';
import {fileURLToPath} from 'node:url';
import { rulesForPhase } from './engine.mjs';
import { command, git, gitText, runLab } from './src/core/shared/lab.mjs';
import { changedEntries } from './src/core/shared/tree-delta.mjs';
import { SAME, isRefusal, refusal } from './src/core/shared/refusal.mjs';
import { invalidReview, readRegularFile, resolveDocument } from './src/core/shared/lifecycle.mjs';
import { configName, hasText, hash, json, projectOracle } from './src/core/shared/project.mjs';


const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const maxAttachments = 14 * 1024 * 1024;
const integrate = '통합 브랜치(lubyanka.json의 integrationBranch)에 반영한 뒤 그 끝에서 같은 지시를 lubyanka gosplan <Git 루트> prepare <지시 폴더>로 다시 발령하세요.';

function reportCases(manifest, phase) {
  return rulesForPhase(manifest, phase).flatMap(rule => {
    const entries = Object.entries(rule.reportCases ?? {});
    if (!entries.length || Array.isArray(rule.reportCases) ||
        entries.some(([name, required]) => !namePattern.test(name) || !Array.isArray(required) ||
          !required.length || new Set(required).size !== required.length || !required.every(kind => hasText(kind)))) {
      throw refusal('REPORT-CASES-MISSING', 'POLICY', `${rule.requirementId}의 reportCases에 반드시 검사할 동선·조건과 증거 종류를 지정하세요.`, {
        cause: SAME, next: `정답지에서 ${rule.requirementId}의 reportCases를 {"동선 이름": ["증거 종류", …]} 형태로 지정한 뒤 lubyanka-oracle check <프로젝트>로 확인하고 같은 명령을 다시 실행하세요.`,
      });
    }
    return entries.map(([name, required]) => ({ id: rule.requirementId, name, required }));
  });
}

export function reportPolicy(root, docs, baseline, phase) {
  const baselineConfig = json(git(root, ['show', `${baseline}:${configName}`]), configName);
  const verifier = baselineConfig.reportReview;
  if (!Array.isArray(verifier) || !verifier.length || !verifier.every(hasText) ||
      !isDeepStrictEqual(verifier, docs.config.reportReview) || baselineConfig.image !== docs.config.image) {
    throw refusal('REPORT-REVIEWER-UNREGISTERED', 'POLICY', '통합 브랜치에 독립 종료 검토 명령을 먼저 등록하세요. 후보에서 검토기를 교체할 수 없습니다.', {
      cause: SAME, next: `통합 브랜치의 lubyanka.json에 reportReview(검토 명령 배열)를 등록하고 후보의 reportReview와 image를 그 값과 같게 맞추세요. ${integrate}`,
    });
  }
  const checks = docs.config.checks?.[phase];
  if (!Array.isArray(checks) ||
      !baselineConfig.checks?.[phase]?.every(args => checks.some(candidate => isDeepStrictEqual(args, candidate)))) {
    throw refusal('REPORT-CHECKS-DROPPED', 'POLICY', `통합 기준의 시험 명령을 후보에서 누락할 수 없습니다 · ${phase}`, {
      cause: SAME, next: `후보의 lubyanka.json checks.${phase}에 통합 기준의 시험 명령을 모두 되돌려 넣으세요. 명령을 바꾸려면 ${integrate}`,
    });
  }
  const checkSources = baselineConfig.checkSources ?? [];
  if (!Array.isArray(checkSources) || !checkSources.every(hasText) ||
      !isDeepStrictEqual(checkSources, docs.config.checkSources ?? [])) {
    throw refusal('REPORT-CHECK-SOURCES-CHANGED', 'POLICY', '후보에서 통합 기준의 독립 시험 소스 목록을 바꿀 수 없습니다.', {
      cause: SAME, next: `후보의 lubyanka.json checkSources를 통합 기준의 값으로 되돌리세요. 목록을 바꾸려면 ${integrate}`,
    });
  }
  const followup=docs.config.selfCritiqueFollowup;
  if (!isDeepStrictEqual(followup,baselineConfig.selfCritiqueFollowup) || (followup !== undefined &&
      !(typeof followup==='string' && checkSources.includes(followup)) &&
      !(Array.isArray(followup) && followup.length && followup.every(hasText)))) {
    throw refusal('REPORT-FOLLOWUP-UNREGISTERED', 'POLICY', '통합 기준의 종료 확장 모듈과 검사 소스를 등록하세요.', {
      cause: SAME, next: `selfCritiqueFollowup을 통합 브랜치의 lubyanka.json에 등록하고(모듈 경로는 checkSources에도 넣으세요) 후보의 값을 그것과 같게 맞추세요. ${integrate}`,
    });
  }
  if (baselineConfig.oracleProfile !== docs.config.oracleProfile) {
    throw refusal('REPORT-ORACLE-PROFILE-CHANGED', 'POLICY', '후보에서 실행 정답 범위를 교체할 수 없습니다.', {
      cause: SAME, next: `후보의 lubyanka.json oracleProfile을 통합 기준의 값으로 되돌리세요. 바꾸려면 ${integrate}`,
    });
  }
  const baselineManifest = projectOracle(json(git(root, ['show', `${baseline}:${baselineConfig.oracle}`]), '통합 브랜치 정답지'), baselineConfig.oracleProfile);
  const cases = reportCases(docs.manifest, phase);
  for (const previous of reportCases(baselineManifest, phase)) {
    const current = cases.find(item => item.id === previous.id && item.name === previous.name);
    if (!current || !previous.required.every(kind => current.required.includes(kind))) {
      throw refusal('REPORT-CASES-DROPPED', 'POLICY', `통합 기준의 요구·증거를 후보에서 누락할 수 없습니다 · ${previous.id}/${previous.name}`, {
        cause: SAME, next: `후보의 정답지에서 ${previous.id}의 reportCases ${previous.name}와 그 증거 종류를 되돌려 넣으세요. 바꾸려면 ${integrate}`,
      });
    }
  }
  // Tool directories and the check time limit come from the integration baseline, as the reviewers do.
  // A value changed in the candidate takes effect after it is merged.
  const checkTimeout = baselineConfig.checkTimeoutMs;
  if (checkTimeout !== undefined && (!Number.isSafeInteger(checkTimeout) || checkTimeout < 1000 || checkTimeout > 3600000)) {
    throw refusal('REPORT-CHECK-TIMEOUT', 'POLICY', 'checkTimeoutMs는 1000 이상 3600000 이하의 정수입니다.', {
      cause: SAME, next: `통합 브랜치의 lubyanka.json에서 checkTimeoutMs를 1000 이상 3600000 이하의 정수로 고쳐 반영한 뒤 ${integrate}`,
    });
  }
  return { verifier, cases, checkSources, verifyTools: baselineConfig.verifyTools, checkTimeout };
}

function source(root, tree, path) {
  const entry = gitText(root, ['ls-tree', tree, '--', `:(literal)${path}`]);
  if (!/^100(?:644|755) blob [a-f0-9]+\t/.test(entry)) {
    throw rejectedClaim(`후보 트리의 일반 소스 파일을 지정하세요 · ${path}`);
  }
  return git(root, ['show', `${tree}:${path}`]);
}

export function checkHarness(root, docs, baseline, phase, tree) {
  const policy = reportPolicy(root, docs, baseline, phase);
  const { checkSources } = policy;
  for (const path of checkSources) {
    if (!source(root, baseline, path).equals(source(root, tree, path))) {
      throw refusal('REPORT-CHECK-SOURCE-CHANGED', 'TREE', `후보에서 등록된 독립 시험 소스를 바꿀 수 없습니다 · ${path}`, {
        cause: SAME, next: `후보에서 ${path}의 변경을 통합 기준(${baseline.slice(0, 8)})의 내용으로 되돌리세요. 시험 소스를 바꾸려면 ${integrate}`,
      });
    }
  }
  return policy;
}

// An executed host check can reject a submission. Launcher, signal and
// runtime failures keep the original input available for recovery.
function commandFailure(label, code, detail) {
  const message = label+' · '+code+' · '+detail.trim().slice(-800);
  return Number.isInteger(code) && code > 0 && code < 125 ? rejectedClaim(message) : refusal('REPORT-COMMAND-FAILED', 'ENVIRONMENT', `${message}`, {
    cause: SAME, next: '검토 명령이 시작하지 못했거나 신호로 끝났습니다. 위 출력의 원인(실행 파일·권한·시간 한도)을 해결한 뒤 같은 finish를 다시 제출하세요. 제출한 원본은 그대로 남아 있습니다.',
  });
}

function reviewOutput(bytes,label) {
  try { return json(bytes,label); }
  catch (error) { throw rejectedClaim(isRefusal(error) ? error.head : error.message); }
}

export async function checkFinishExtension(root, directory, docs, state, review, phase, tree) {
  const entry = docs.config.selfCritiqueFollowup;
  if (entry === undefined) return undefined;
  const { checkSources, verifyTools } = reportPolicy(root, docs, state.baseline, phase);
  for (const path of checkSources) {
    const content = source(root, tree, path);
    await attachment(root, tree, { kind: 'source', path, sha256: hash(content) });
  }
  if (Array.isArray(entry)) {
    const result=runLab(root,state.baseline,docs.config.image,entry,undefined,{
      verifyTools,reportInput:{task:state.task,phase,tree,review},
    });
    if (result.exitCode!==0) throw commandFailure('호스트 종료 검증 실패',result.exitCode,result.stderr);
    return reviewOutput(result.stdout,'호스트 종료 검증 결과');
  }
  const module=await resolveDocument(root,entry);
  const adapter=fileURLToPath(new URL('./adapters/followup-0.8.0.mjs',import.meta.url));
  const child=command(process.execPath,[adapter],root,{
    input:JSON.stringify({entry:module.path,root,state,review,docs,directory}),
    stdio:['pipe','pipe','pipe','pipe'],timeout:120000,
  });
  if (child.status!==0) throw commandFailure('기존 종료 확장 실패',child.status,child.stderr.toString());
  const receipt=reviewOutput(child.output[3],'기존 종료 확장 결과');
  return receipt.value;
}

// A rejected claim keeps its code (INVALID_CLAIM), which finish compares to close the pending request.
function rejectedClaim(message) {
  return invalidReview(message);
}

async function attachment(root, tree, item) {
  if (!hasText(item?.kind) || !/^[a-f0-9]{64}$/.test(item?.sha256 ?? '') ||
      !hasText(item.path) || item.path.split('/').some(part => part.toLowerCase()==='.git')) {
    throw rejectedClaim('근거마다 종류, 저장소 내부 경로와 기록 당시 SHA-256이 필요합니다.');
  }
  let file,content;
  try {
    file=await resolveDocument(root,item.path);
    ({content}=await readRegularFile(file.path,item.path));
  } catch(error) {
    if (!error.code || ['ENOENT','ENOTDIR','ELOOP'].includes(error.code)) throw rejectedClaim(isRefusal(error) ? error.head : error.message);
    throw error;
  }
  if (file.name !== item.path) throw rejectedClaim(`증거 경로가 바뀌었습니다 · ${item.path}`);
  if (!content.length || hash(content) !== item.sha256 ||
      (item.kind === 'source' && !content.equals(source(root, tree, item.path)))) {
    throw rejectedClaim(`최종 후보에서 증거가 비어 있거나 바뀌었습니다 · ${item.path}`);
  }
  return content;
}

export async function verifyReport(root, docs, state, review, receipt, { failed = false, manual = false } = {}) {
  const { phase, tree, image, verdict } = receipt;
  const baseline = state.baseline;
  const policy = reportPolicy(root, docs, baseline, phase);
  const rules = rulesForPhase(docs.manifest, phase);
  const ids = new Set(rules.filter(rule => !manual || rule.comparator === 'manual').map(rule => rule.requirementId));
  const cases = policy.cases.filter(item => ids.has(item.id));
  const claims = review.claims;
  if (!cases.length || !isDeepStrictEqual(review.target, { task: state.task, phase, tree }) ||
      !Array.isArray(claims) || claims.length !== cases.length) {
    throw rejectedClaim('현재 작업·단계·후보 지문과 정답지 전체의 종료 주장이 필요합니다.');
  }
  const validated = [];
  const files = new Map();
  let size = 0;
  for (const { id, name, required } of cases) {
    const matches = claims.filter(item => item?.id === id && item.case === name);
    const claim = matches[0];
    if (matches.length !== 1 || ![claim?.statement, claim?.target].every(hasText) ||
        !Array.isArray(claim.evidence) || !claim.evidence.length ||
        (failed ? !['verified', 'failed', 'blocked'].includes(claim.outcome) : claim.outcome !== 'verified')) {
      throw rejectedClaim(`현재 후보의 주장·대상·판정·원본 증거가 필요합니다 · ${id}/${name}`);
    }
    if (!required.every(kind => claim.evidence.some(item => item?.kind === kind))) {
      throw rejectedClaim(`이 주장을 입증하는 증거 종류가 빠졌습니다 · ${id}/${name}`);
    }
    const paths = new Set();
    for (const item of claim.evidence) {
      if (paths.has(item?.path)) throw rejectedClaim(`한 파일로 이 사례의 여러 종류를 대신할 수 없습니다 · ${id}/${name}`);
      const content = await attachment(root, tree, item);
      paths.add(item.path);
      const existing = files.get(item.path);
      if (existing && (existing.kind !== item.kind || existing.sha256 !== item.sha256)) {
        throw rejectedClaim(`같은 파일을 서로 다른 근거 종류나 판본으로 쓰고 있습니다 · ${item.path}`);
      }
      if (!existing) {
        size += content.length;
        if (size > maxAttachments) throw rejectedClaim('종료 검토 증거 원본이 14 MiB를 넘습니다.');
        files.set(item.path, { ...item, content });
      }
    }
    validated.push(claim);
  }
  const recovery = review.recovery;
  if (failed && (claims.every(claim => claim.outcome === 'verified') || !hasText(recovery?.blocker))) {
    throw rejectedClaim('실패 보고는 미충족 조건과 실제로 진행을 막는 제약을 기록해야 합니다.');
  }
  if (!manual && (failed || state.recoveryRequired || review.selfCritique?.status === 'updated')) {
    if (![recovery?.reason, recovery?.technicalCause, recovery?.action].every(hasText) ||
        recovery.reason.trim() === recovery.technicalCause.trim() ||
        review.selfCritique?.status !== 'updated' ||
        ![recovery.reason, recovery.technicalCause].every(value => docs.critique[0].content.includes(value.trim())) ||
        !claims.some(claim => claim.evidence.some(item => item.kind === 'recovery'))) {
      throw rejectedClaim('자아비판문에 이유와 기술 원인을 기록하고 직접 실행한 교정·재시험 또는 제약 증거를 연결하세요.');
    }
    if (!failed && state.kind === 'development' &&
        (!hasText(recovery.path) || Object.hasOwn(docs.hashes, recovery.path) ||
          !claims.some(claim => claim.evidence.some(item => item.kind === 'source' && item.path === recovery.path)) ||
          !changedEntries(root, state.head, tree).some(entry => entry.path === recovery.path || entry.path.startsWith(recovery.path + '/')))) {
      throw rejectedClaim('교정 후 정본과 별개의 실제 변경 소스를 현재 후보에서 다시 검사하세요.');
    }
  }
  const reportInput = {
    mode: manual ? 'manual' : 'finish', task: state.task, instruction: state.instruction, phase, tree, failed, verdict,
    rules, claims: validated, recovery,
    files: Object.fromEntries([...files].map(([path, file]) => [path, file.content.toString('base64')])),
  };
  const result = runLab(root, baseline, image, policy.verifier, undefined, { reportInput, verifyTools: policy.verifyTools });
  if (result.exitCode !== 0) throw commandFailure('독립 종료 검토 실패',result.exitCode,result.stderr);
  const decisions = reviewOutput(result.stdout, '독립 종료 검토 결과');
  if (!Array.isArray(decisions) || decisions.length !== cases.length || cases.some(({ id, name }) => {
    const matches = decisions.filter(item => item?.id === id && item.case === name);
    return matches.length !== 1 || matches[0].accepted !== true || !hasText(matches[0].reason);
  })) {
    throw rejectedClaim('독립 검토가 실제 결과, 범위 또는 근거를 승인하지 않았습니다.');
  }
  for (const file of files.values()) await attachment(root, tree, file);
  return { claims: validated, decisions, recovery, verifierCommit: baseline };
}
