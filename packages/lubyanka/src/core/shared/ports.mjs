import {createHash} from 'node:crypto';
// The host owns the rule text, command and file selectors. This module owns their contracts.
import {Script} from 'node:vm';
import {refusal} from './refusal.mjs';
// These keys are keys of the policy file, not of lubyanka.json: the one tracked at the host root, or for a v1 or v2 policy the order folder's.
const policyFile='정책 파일(호스트 루트에 추적한 gost.json 또는 lubyanka.manifest.json';
const fixPolicy=key=>`${policyFile}, v1·v2에서 호스트 루트에 없으면 지시 폴더의 gost.json)에서 ${key}를 고친 뒤 같은 명령을 다시 실행하세요. 호스트 루트의 파일은 통합 브랜치에 반영해야 합니다.`;

// The generation of the rules that judge the rest of a ledger's tasks. 5 is the first number written under a format
// stamp. A ledger issued as 4 (0.12.0 through 0.14.7) is continued, not refused: its judging is the same.
export const portProtocol = 5;
export const continuedProtocols = Object.freeze([4, 5]);
export const acceptsProtocol = protocol => continuedProtocols.includes(protocol);
export const policyFiles = ['gost.json', 'lubyanka.manifest.json'];

const nonempty=value=>typeof value==='string' && value.trim().length>0;
const id=value=>nonempty(value) && /^[\w.-]{1,128}$/u.test(value);
export function globPattern(pattern) {
  if (!nonempty(pattern) || /[\\:\x00-\x1f\x7f[\]{}!]/u.test(pattern) ||
      pattern.split('/').some(p=>!p || p==='.' || p==='..' || p.toLowerCase()==='.git')) throw refusal('PORTS-GLOB', 'POLICY', '파일 glob 오류', { cause: '경로 패턴이 비었거나 허용되지 않는 문자·.·..·.git 조각을 담고 있습니다.', next: fixPolicy('protected_paths·approval_paths·governs의 경로 패턴') });
  const tokens=pattern.normalize('NFC').match(/\*\*\/|\*\*|\*|\?|[^*?]/gu);
  return new RegExp('^'+tokens.map(p=>({
    '**/':'(?:.*/)?','**':'.*','*':'[^/]*','?':'[^/]'
  })[p] ?? p.replace(/[.*+?^$(){}|[\]\\]/gu,'\\$&')).join('')+'$','u');
}
export const pathMatches=(pattern,path)=>globPattern(pattern).test(path.normalize('NFC'));
export function protectedPath(pattern,path) {
  const matches=globPattern(pattern.toLowerCase());
  const parts=path.normalize('NFC').toLowerCase().split('/');
  return parts.some((_,i)=>matches.test(parts.slice(0,i+1).join('/')));
}

export function requiresApproval(checks,policy,scope) {
  return checks?.risk==='high' || (policy.approval_paths ?? []).some(pattern=>
    scope.write.some(path=>protectedPath(pattern,path)));
}

function records(rows,fields,check,optional=[]) {
  if (!Array.isArray(rows)) throw refusal('PORTS-ARRAY', 'POLICY', '호스트 정책 배열이 필요합니다.', { cause: '호스트 정책 항목 목록이 배열이 아닙니다.', next: fixPolicy('항목 목록') });
  const ids=new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).filter(key=>!optional.includes(key)).sort().join()!==fields || !id(row.id) || ids.has(row.id) || !check(row)) throw refusal('PORTS-RECORD', 'POLICY', `호스트 정책 형식 또는 중복 ID 오류 · ${row?.id}`, { cause: '항목의 필드가 빠졌거나 틀렸거나 id가 올바르지 않거나 겹칩니다.', next: fixPolicy('그 항목') });
    ids.add(row.id);
  }
}
export function commandArgs(cmd) {
  return typeof cmd==='string' ? ['/bin/sh','-c',cmd] : cmd;
}

export function validateCheckOwnership(policy, checks) {
  if (policy.version === 1 || policy.version === 2) return;
  for (const key of ['build','oracle','metrics']) {
    if (Object.hasOwn(checks,key)) throw refusal('PORTS-OWNERSHIP', 'POLICY', `${key} · 이 검사를 GOST verify_commands에 등록하세요.`, { cause: '이 정책 판본은 checks에 적은 검사를 받지 않습니다.', next: `지시 폴더의 checks.json에서 build·oracle·metrics를 빼고, 필요한 검사는 ${policyFile})의 verify_commands에 등록해 통합 브랜치에 반영한 뒤 같은 명령을 다시 실행하세요.` });
  }
}

export function registeredChecks(policy,checks) {
  checks ??= {};
  const entries=(policy.verify_commands ?? []).map(({id,cmd})=>['verify:'+id,cmd]);
  if ([1,2].includes(policy.version)) {
    for (const key of ['build','oracle','metrics']) {
      const command=key==='build' ? checks.build : checks[key]?.command;
      if (Array.isArray(command) && typeof command[0]==='string' && command[0] && !command[0].startsWith('-') &&
          command.every(arg=>typeof arg==='string' && !arg.includes('\0')))
        entries.push(['checks:'+key,command]);
    }
  }
  return Object.fromEntries(entries);
}

function validMeasurement(rule) {
  if (!rule || Object.keys(rule).sort().join()!=='expected,metric' || !id(rule.metric)) return false;
  const target=rule.expected;
  if (Number.isFinite(target)) return true;
  return target && typeof target==='object' && Object.keys(target).length>0 &&
    Object.entries(target).every(([key,value])=>['min','max'].includes(key) && Number.isFinite(value)) &&
    (target.min ?? -Infinity)<=(target.max ?? Infinity);
}

export function validatePorts(policy) {
  records(policy.forbidden_patterns === undefined ? [] : policy.forbidden_patterns,'id,reason,regex,scope_glob',rule=>{
    if (!nonempty(rule.regex) || rule.regex.length>1024 || !nonempty(rule.reason)) return false;
    new RegExp(rule.regex,'u');
    globPattern(rule.scope_glob);
    return true;
  });
  records(policy.verify_commands === undefined ? [] : policy.verify_commands,'cmd,id,required,timeout_ms',rule=>{
    if (rule.goal!==undefined) {
      const goal=rule.goal;
      if (!goal || !['environment,reference,sha256','capture,environment,reference,sha256'].includes(Object.keys(goal).sort().join()) ||
          !nonempty(goal.environment) || !nonempty(goal.reference) || !/^[a-f0-9]{64}$/u.test(goal.sha256) ||
          !policy.protected_paths.some(glob=>protectedPath(glob,goal.reference)) ||
          !(rule.measurement || goal.capture) || !rule.required) return false;
      if (goal.capture!==undefined && !(Array.isArray(goal.capture) && goal.capture.length && goal.capture.every(nonempty))) return false;
    }
    if (rule.measurement!==undefined && !validMeasurement(rule.measurement)) return false;
    if (rule.local_build_pattern!==undefined) {
      if (!nonempty(rule.local_build_pattern) || rule.local_build_pattern.length>1024) return false;
      new RegExp(rule.local_build_pattern,'u');
    }
    const args=commandArgs(rule.cmd);
    return Array.isArray(args) && args.length && args.every(a=>nonempty(a) && !a.includes('\0')) &&
      Number.isSafeInteger(rule.timeout_ms) && rule.timeout_ms>0 && rule.timeout_ms<=2147483647 && typeof rule.required==='boolean';
  },['measurement','local_build_pattern','goal']);
  if ((policy.verify_commands ?? []).filter(row=>row.goal?.capture).length>1) throw refusal('PORTS-CAPTURE-ONE', 'POLICY', '시각 감찰에 사용할 기준 화면 한 개를 지정하세요.', { cause: 'goal.capture가 있는 verify_commands 항목이 둘 이상입니다.', next: fixPolicy('verify_commands의 goal.capture') });
  for (const glob of [...policy.protected_paths,...(policy.approval_paths ?? [])]) globPattern(glob);
  return policy;
}

export function verifyGoalReferences(policy,read) {
  for (const rule of policy.verify_commands ?? []) {
    if (rule.goal && createHash('sha256').update(read(rule.goal.reference)).digest('hex')!==rule.goal.sha256)
      throw refusal('PORTS-GOAL-DIGEST', 'TREE', `${rule.id} · 등록된 목표와 기준 파일의 지문이 다릅니다.`, { cause: '기준 파일의 sha256이 goal.sha256과 다릅니다.', next: `${rule.id}의 기준 파일을 등록한 것으로 되돌리거나 goal.sha256을 고쳐 통합 브랜치에 반영한 뒤 같은 명령을 다시 실행하세요.` });
  }
}

const testPattern=new Script("new RegExp(pattern,'u').test(text)");
export function patternMatches(pattern,text) {
  return testPattern.runInNewContext({pattern,text},{timeout:150,contextCodeGeneration:{strings:false,wasm:false}});
}
// Descriptor channel: the verifier hands the measuring side a pipe (descriptor 4) that judged code cannot reopen by name.
function descriptorCommand(args) {
  return ['/bin/sh','-c','exec "$@" >&2','lubyanka-measure',...args];
}
export const channelHint=' · 측정 통로는 열어서 쓰는 파일 서술자입니다. $LUBYANKA_MEASUREMENT_FILE을 열어 값을 쓰세요(이름 바꾸기·삭제 불가).';
// File channel (locks sealed by 0.14.7 and earlier): capture the file produced by this invocation in the host verifier's sandbox.
function measurementCommand(args) {
  const script=[
    'set -eu',
    'dir=$(mktemp -d "${TMPDIR:-/tmp}/lubyanka-measure.XXXXXXXX")',
    "trap 'rm -rf \"$dir\"' EXIT",
    'export LUBYANKA_MEASUREMENT_FILE="$dir/value.json"',
    '"$@" >&2',
    'if [ ! -f "$LUBYANKA_MEASUREMENT_FILE" ] || [ -L "$LUBYANKA_MEASUREMENT_FILE" ]; then echo LUBYANKA_MISSING_MEASUREMENT; exit 120; fi',
    'cat "$LUBYANKA_MEASUREMENT_FILE"'
  ].join('\n');
  return ['/bin/sh','-c',script,'lubyanka-measure',...args];
}

export function verifyCommands(rows,invoke,observations,{channel='file'}={}) {
  const descriptor=channel==='descriptor';
  if (!rows.some(r=>r.required)) throw refusal('PORTS-REQUIRED', 'POLICY', '필수 검증 명령이 필요합니다.', { cause: 'required가 true인 verify_commands 항목이 없습니다.', next: fixPolicy('verify_commands의 required') });
  for (const row of rows) {
    let result;
    try {
      let args=commandArgs(row.cmd);
      if (row.measurement) args=descriptor ? descriptorCommand(args) : measurementCommand(args);
      result=descriptor && row.measurement ? invoke(row,args,{measure:true}) : invoke(row,args);
    }
    catch (error) { result={exitCode:null,stderr:error.message,runtimeCode:error.code ?? error.runtimeCode ?? 'VERIFY_LAUNCH'}; }
    const stderr=String(result.stderr ?? '').trim();
    const measured=descriptor && row.measurement;
    const stdout=measured ? String(result.measurement ?? '').trim() : String(result.stdout ?? '').trim();
    const output=String(result.stdout ?? '').trim();
    const shown=measured ? output : stdout;
    const summary=stderr && shown ? stderr.slice(0,199)+'\n'+shown.slice(0,200) : (stderr || shown).slice(0,400);
    const record={id:row.id,exit_code:result.exitCode,summary};
    observations.push(record);
    if (measured && result.exitCode===0 && !stdout)
      throw Object.assign(refusal('PORTS-MEASUREMENT-MISSING', 'TREE', `${row.id} · 측정값이 없습니다`, { cause: '검증 명령이 성공했지만 측정값을 내지 않았습니다.', next: `${row.id}의 검증 명령이 측정값을 내도록 고쳐 후보에 반영하세요.` }),{ruleId:row.id,runtimeCode:'MISSING_MEASUREMENT'});
    if (result.exitCode!==0) throw Object.assign(refusal('PORTS-COMMAND-FAILED', 'TREE', `${row.id} · exit ${result.exitCode} · ${summary}${measured && !result.runtimeCode && !stdout ? channelHint : ''}`, { cause: `검증 명령 ${row.id}이 종료 코드 ${result.exitCode}로 끝났습니다.`, next: `위 출력의 원인을 고쳐 ${row.id}가 통과하게 한 뒤 후보를 다시 검증하세요.` }),{ruleId:row.id,runtimeCode:result.runtimeCode ?? (!measured && row.measurement && result.exitCode===120 && stdout==='LUBYANKA_MISSING_MEASUREMENT' ? 'MISSING_MEASUREMENT' : undefined),
        localBuild:result.exitCode===1 && row.local_build_pattern!==undefined && patternMatches(row.local_build_pattern,stderr)});
    if (row.measurement) {
      let observed;
      try { observed=JSON.parse(stdout); } catch { observed=null; }
      if (row.goal) {
        if (!observed || observed.environment!==row.goal.environment || observed.reference_sha256!==row.goal.sha256)
          throw Object.assign(refusal('PORTS-EVIDENCE-BINDING', 'TREE', '등록한 환경과 기준판의 측정 증거가 필요합니다.', { cause: '측정 출력의 environment나 reference_sha256이 등록한 goal과 다릅니다.', next: `${row.id}의 측정 명령이 등록한 environment와 기준판 지문을 내도록 고쳐 후보에 반영하세요.` }),{ruleId:row.id,runtimeCode:'EVIDENCE_BINDING'});
        record.goal={id:row.id,environment:observed.environment,reference_sha256:observed.reference_sha256};
        observed=observed.value;
      }
      if (!Number.isFinite(observed)) throw Object.assign(refusal('PORTS-MEASUREMENT-INVALID', 'TREE', '유한한 수치 관측 파일이 필요합니다.', { cause: '측정 출력이 유한한 수치가 아닙니다.', next: `${row.id}의 측정 명령이 유한한 수치를 내도록 고쳐 후보에 반영하세요.` }),{ruleId:row.id,runtimeCode:'INVALID_MEASUREMENT'});
      const {metric,expected}=row.measurement;
      record.measurement={metric,expected,observed,measurementHash:createHash('sha256').update(measured ? String(result.measurement) : result.stdout).digest('hex'),channel,...(measured ? {} : {forgeable:true})};
      const ok=typeof expected==='number' ? observed===expected : observed>=(expected.min ?? -Infinity) && observed<=(expected.max ?? Infinity);
      if (!ok) throw Object.assign(refusal('PORTS-DELTA', 'TREE', `${row.id} · ${metric} 실측 ${observed}`, { cause: '실측이 기대 범위를 벗어났습니다.', next: `${metric}이 기대 범위에 들도록 후보를 고쳐 다시 검증하세요.` }),{ruleId:row.id,delta:record.measurement});
    }
  }
}
