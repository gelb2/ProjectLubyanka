// The host owns the rule text, command and file selectors. This module owns their contracts.
import {Script} from 'node:vm';

export const portProtocol = 2;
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

function records(rows,fields,check) {
  if (!Array.isArray(rows)) throw Error('호스트 정책 배열이 필요합니다.');
  const ids=new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join()!==fields || !id(row.id) || ids.has(row.id) || !check(row)) throw Error('호스트 정책 형식 또는 중복 ID 오류 · '+row?.id);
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

export function validatePorts(policy) {
  records(policy.forbidden_patterns === undefined ? [] : policy.forbidden_patterns,'id,reason,regex,scope_glob',rule=>{
    if (!nonempty(rule.regex) || rule.regex.length>1024 || !nonempty(rule.reason)) return false;
    new RegExp(rule.regex,'u');
    globPattern(rule.scope_glob);
    return true;
  });
  records(policy.verify_commands === undefined ? [] : policy.verify_commands,'cmd,id,required,timeout_ms',rule=>{
    const args=commandArgs(rule.cmd);
    return Array.isArray(args) && args.length && args.every(a=>nonempty(a) && !a.includes('\0')) &&
      Number.isSafeInteger(rule.timeout_ms) && rule.timeout_ms>0 && rule.timeout_ms<=2147483647 && typeof rule.required==='boolean';
  });
  for (const glob of [...policy.protected_paths,...(policy.approval_paths ?? [])]) globPattern(glob);
  return policy;
}

const testPattern=new Script("new RegExp(pattern,'u').test(text)");
export function patternMatches(pattern,text) {
  return testPattern.runInNewContext({pattern,text},{timeout:150,contextCodeGeneration:{strings:false,wasm:false}});
}
export function verifyCommands(rows,invoke,observations) {
  if (!rows.some(r=>r.required)) throw Error('필수 검증 명령이 필요합니다.');
  for (const row of rows) {
    let result;
    try { result=invoke(row,commandArgs(row.cmd)); }
    catch (error) { result={exitCode:null,stderr:error.message}; }
    const stderr=String(result.stderr ?? '').trim();
    const stdout=String(result.stdout ?? '').trim();
    const summary=stderr && stdout ? stderr.slice(0,199)+'\n'+stdout.slice(0,200) : (stderr || stdout).slice(0,400);
    observations.push({id:row.id,exit_code:result.exitCode,summary});
    if (result.exitCode!==0) throw Object.assign(Error(row.id+' · exit '+result.exitCode+' · '+summary),{ruleId:row.id});
  }
}
