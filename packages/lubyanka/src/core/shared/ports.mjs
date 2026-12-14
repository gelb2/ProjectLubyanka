import {createHash} from 'node:crypto';
// The host owns the rule text, command and file selectors. This module owns their contracts.
import {Script} from 'node:vm';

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
      pattern.split('/').some(p=>!p || p==='.' || p==='..' || p.toLowerCase()==='.git')) throw Error('파일 glob 오류');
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
  if (!Array.isArray(rows)) throw Error('호스트 정책 배열이 필요합니다.');
  const ids=new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).filter(key=>!optional.includes(key)).sort().join()!==fields || !id(row.id) || ids.has(row.id) || !check(row)) throw Error('호스트 정책 형식 또는 중복 ID 오류 · '+row?.id);
    ids.add(row.id);
  }
}
export function commandArgs(cmd) {
  return typeof cmd==='string' ? ['/bin/sh','-c',cmd] : cmd;
}

export function validateCheckOwnership(policy, checks) {
  if (policy.version === 1 || policy.version === 2) return;
  for (const key of ['build','oracle','metrics']) {
    if (Object.hasOwn(checks,key)) throw Error(key+' · 이 검사를 GOST verify_commands에 등록하세요.');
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
  if ((policy.verify_commands ?? []).filter(row=>row.goal?.capture).length>1) throw Error('시각 감찰에 사용할 기준 화면 한 개를 지정하세요.');
  for (const glob of [...policy.protected_paths,...(policy.approval_paths ?? [])]) globPattern(glob);
  return policy;
}

export function verifyGoalReferences(policy,read) {
  for (const rule of policy.verify_commands ?? []) {
    if (rule.goal && createHash('sha256').update(read(rule.goal.reference)).digest('hex')!==rule.goal.sha256)
      throw Error(rule.id+' · 등록된 목표와 기준 파일의 지문이 다릅니다.');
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
  if (!rows.some(r=>r.required)) throw Error('필수 검증 명령이 필요합니다.');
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
      throw Object.assign(Error(row.id+' · 측정값이 없습니다'),{ruleId:row.id,runtimeCode:'MISSING_MEASUREMENT'});
    if (result.exitCode!==0) throw Object.assign(Error(row.id+' · exit '+result.exitCode+' · '+summary+(measured && !result.runtimeCode && !stdout ? channelHint : '')),{ruleId:row.id,runtimeCode:result.runtimeCode ?? (!measured && row.measurement && result.exitCode===120 && stdout==='LUBYANKA_MISSING_MEASUREMENT' ? 'MISSING_MEASUREMENT' : undefined),
        localBuild:result.exitCode===1 && row.local_build_pattern!==undefined && patternMatches(row.local_build_pattern,stderr)});
    if (row.measurement) {
      let observed;
      try { observed=JSON.parse(stdout); } catch { observed=null; }
      if (row.goal) {
        if (!observed || observed.environment!==row.goal.environment || observed.reference_sha256!==row.goal.sha256)
          throw Object.assign(Error('등록한 환경과 기준판의 측정 증거가 필요합니다.'),{ruleId:row.id,runtimeCode:'EVIDENCE_BINDING'});
        record.goal={id:row.id,environment:observed.environment,reference_sha256:observed.reference_sha256};
        observed=observed.value;
      }
      if (!Number.isFinite(observed)) throw Object.assign(Error('유한한 수치 관측 파일이 필요합니다.'),{ruleId:row.id,runtimeCode:'INVALID_MEASUREMENT'});
      const {metric,expected}=row.measurement;
      record.measurement={metric,expected,observed,measurementHash:createHash('sha256').update(measured ? String(result.measurement) : result.stdout).digest('hex'),channel,...(measured ? {} : {forgeable:true})};
      const ok=typeof expected==='number' ? observed===expected : observed>=(expected.min ?? -Infinity) && observed<=(expected.max ?? Infinity);
      if (!ok) throw Object.assign(Error(row.id+' · '+metric+' 실측 '+observed),{ruleId:row.id,delta:record.measurement});
    }
  }
}
