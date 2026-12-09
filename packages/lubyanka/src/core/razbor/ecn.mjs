import { Script } from 'node:vm';
import { isDeepStrictEqual } from 'node:util';
import {hostAnalysis} from '../../../source-analysis.mjs';
import { validateGost, repoPath } from '../shared/pipeline-contract.mjs';
import { section } from '../shared/ssot.mjs';
import { hash } from '../shared/project.mjs';
import { impactRecord, policyImpact } from '../shared/policy-impact.mjs';

export const layers = ['GOST','SSOT_DOC','GOSPLAN','SHARASHKA','VOENPRED','POLITRUK'];
const codes = ['MISSING_INVARIANT','DOC_DRIFT','GATE_GAP','UNDER_SCOPED','AUDITOR_OVERREACH','REPEATED_ANTI_PATTERN','SSOT_BLOAT'];
function requireThat(value, reason) { if (!value) throw Error('INVALID_RAZBOR · ' + reason); }
function shape(value, fields) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join() === fields.split(' ').sort().join(), fields);
}
const line = text => typeof text === 'string' && !!text.trim() && text.length <= 600 && !/[\r\n\u2028\u2029]/u.test(text);

const regexTest=new Script("new RegExp(pattern,'u').test(sample)");
export function matchesRule(rule,sample) {
  if (Object.hasOwn(rule,'contains')) return sample.includes(rule.contains);
  return regexTest.runInNewContext({pattern:rule.pattern,sample},{timeout:150,contextCodeGeneration:{strings:false,wasm:false}});
}

export function ruleSet(value) {
  requireThat(Array.isArray(value),'규칙 배열');
  const ids = new Set();
  for (const rule of value) {
    const field=Object.hasOwn(rule,'contains')?'contains':'pattern';
    shape(rule,'id '+field+' good bad');
    requireThat(typeof rule.id==='string' && /^[\w.-]{1,100}$/u.test(rule.id) && !ids.has(rule.id) &&
      [rule[field],rule.good,rule.bad].every(line) && rule[field].length<=256 &&
      matchesRule(rule,rule.bad) && !matchesRule(rule,rule.good),'규칙 및 대조 표본');
    ids.add(rule.id);
  }
  return value;
}

function jsonChange(target, action, patch) {
  const keys = action==='ADD' ? 'kind pointer value' : action==='DELETE' ? 'kind pointer old' : 'kind pointer old value';
  shape(patch,keys);
  requireThat(typeof patch.pointer==='string' && patch.pointer.startsWith('/') && !/~(?![01])/u.test(patch.pointer),'JSON pointer');
  const parts = patch.pointer.slice(1).split('/').map(p=>p.replaceAll('~1','/').replaceAll('~0','~'));
  requireThat(parts.every(p=>p && !['__proto__','prototype','constructor'].includes(p)),'JSON 키');
  let parent = target;
  for (const key of parts.slice(0,-1)) {
    requireThat(parent && Object.hasOwn(parent,key),'중간 키');
    parent = parent[key];
  }
  const key = parts.at(-1);
  requireThat(parent && typeof parent==='object','JSON 부모');
  if (Array.isArray(parent)) {
    const index = key==='-' && action==='ADD' ? parent.length : Number(key);
    requireThat((key==='-' || String(index)===key) && Number.isSafeInteger(index) && index>=0 &&
      index <= parent.length && (action==='ADD' ? index===parent.length : index<parent.length),'배열 위치');
    if (action==='ADD') parent.push(patch.value);
    else {
      requireThat(isDeepStrictEqual(parent[index],patch.old),'예상 이전값');
      parent.splice(index,1,...(action==='DELETE' ? [] : [patch.value]));
    }
  } else if (action==='ADD') {
    requireThat(!Object.hasOwn(parent,key),'이미 있는 키');
    parent[key]=patch.value;
  } else {
    requireThat(Object.hasOwn(parent,key) && isDeepStrictEqual(parent[key],patch.old),'예상 이전값');
    if (action==='DELETE') delete parent[key];
    else parent[key]=patch.value;
  }
  return target;
}

export function dryPatch(target,item) {
  const patch = item.concrete_patch;
  requireThat(patch && typeof patch==='object' && !Array.isArray(patch),'구조화 패치');
  let result;
  if (patch.kind==='json' && target.layer==='GOST') {
    const original=JSON.parse(target.text);
    const value=jsonChange(structuredClone(original),item.action,patch);
    requireThat(!isDeepStrictEqual(original,value),'변경 없음');
    validateGost(value);
    result=JSON.stringify(value,null,2)+'\n';
  } else if (patch.kind==='rule' && target.layer==='VOENPRED') {
    shape(patch,'kind rule');
    const rules=ruleSet(JSON.parse(target.text));
    const [rule]=ruleSet([patch.rule]);
    requireThat(['ADD','PROMOTE_TO_VOENPRED'].includes(item.action),'규칙 추가 동작');
    result=JSON.stringify(ruleSet([...rules,rule]),null,2)+'\n';
  } else {
    const source = patch.kind==='source';
    requireThat(source ? ['GOSPLAN','SHARASHKA','VOENPRED','POLITRUK'].includes(target.layer) :
      patch.kind==='text' && ['SSOT_DOC','POLITRUK','SHARASHKA','GOSPLAN'].includes(target.layer),'패치 대상 종류');
    shape(patch,source ? 'kind symbol old_text new_text' : 'kind section old_text new_text');
    requireThat(typeof patch.old_text==='string' && patch.old_text && typeof patch.new_text==='string' &&
      patch.new_text!==patch.old_text,'치환 내용');
    requireThat(item.action==='ADD' ? patch.new_text.includes(patch.old_text) :
      item.action==='DELETE' ? patch.new_text==='' : item.action==='MODIFY','치환 동작');
    let area=target.text, offset=0;
    if (source) {
      requireThat(line(patch.symbol) && target.symbols?.includes(patch.symbol),'등록된 소스 심볼');
    } else {
      requireThat(patch.section===target.section,'관할 섹션');
      const bounds=section(target.text,patch.section);
      area=bounds.text;
      offset=target.text.split('\n').slice(0,bounds.start-1).reduce((n,l)=>n+l.length+1,0);
    }
    const at=area.indexOf(patch.old_text);
    requireThat(at>=0 && area.indexOf(patch.old_text,at+1)<0,'유일한 이전 본문');
    result=target.text.slice(0,offset+at)+patch.new_text+target.text.slice(offset+at+patch.old_text.length);
    if (source) {
      requireThat(target.owner && target.base,'봉인된 소스 분석 기준');
      const proof=hostAnalysis(target.owner,target.base,'sourcePatch',{path:target.path,symbol:patch.symbol,old_text:patch.old_text,
        before:target.text,text:result});
      requireThat(proof?.valid===true,'소스 선언 및 구문 검증');
    }
  }
  requireThat(result!==target.text,'빈 변경');
  return result;
}

function verifyEvidence(e,item,packet) {
  shape(e,'attempt_or_commit code_coord doc_coord gate_log_ref');
  const matched = packet.attempts.filter(a=>a.attempt===e.attempt_or_commit || a.head===e.attempt_or_commit ||
    a.candidates?.some(c=>c.tree===e.attempt_or_commit) || (packet.merged && e.attempt_or_commit===packet.merged));
  requireThat(matched.length && [e.code_coord,e.doc_coord,e.gate_log_ref].every(x=>typeof x==='string') &&
    (e.code_coord || e.doc_coord || e.gate_log_ref),'실존 좌표 필요');
  const reports=matched.flatMap(a=>a.reports);
  const gate=e.gate_log_ref && reports.find(r=>r.ref===e.gate_log_ref);
  if (e.gate_log_ref) requireThat(gate,'게이트 좌표');
  if (e.code_coord) {
    const m=/^(.+):([1-9]\d*)$/u.exec(e.code_coord);
    requireThat(m && matched.flatMap(a=>a.candidates ?? []).some(c=>(!gate || c.id===gate.candidate) &&
      c.coords[m[1]]?.lines>=Number(m[2])),'코드 좌표');
  }
  if (e.doc_coord) {
    const m=/^(.+)#(.+):([1-9]\d*)$/u.exec(e.doc_coord);
    requireThat(m && packet.docs.some(d=>d.path===m[1] && d.section===m[2] && +m[3]>=d.start && +m[3]<=d.end),'문서 좌표');
  }
  if (item.defect_code==='DOC_DRIFT') requireThat(e.doc_coord,'DOC_DRIFT 문서');
  requireThat(packet.kind==='batch' || packet.state==='QUARANTINED' || packet.dissent.length || packet.anti_priors.length ||
    reports.some(r=>r.verdict==='REJECT') || (item.defect_code==='DOC_DRIFT' && packet.governed),'원고의 감사 사건');
}

// Supply the same added source text consumed by the live ANTI_CHEAT gate.
function observedAdditions(diff) {
  const chunks=[];
  let added, inHunk=false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ') || line.startsWith('@@ ')) {
      if (added) chunks.push(added);
      added='';
      inHunk=line.startsWith('@@ ');
    } else if (inHunk && line.startsWith('+')) added+=line.slice(1)+'\n';
  }
  if (added) chunks.push(added);
  return chunks;
}

// How a proposal changes what the checks guard. It is read from what the owner's signature binds: the path of the target,
// the target's text at the signed Git object, and the resulting text. Nothing the journal keeps beside them (the kind of the
// patch, the quoted passages) is used. A policy file (.json object) is classified by policyImpact; a rule file (.json list)
// weakens only when an entry is gone; a document removes text when the result is shorter; any other file is source.
// 'weakens', 'removes-text' and 'source' are the classes that the owner's signature must name.
export const explicitClasses = ['weakens', 'removes-text', 'source'];
const documentFile = /\.(?:md|markdown|txt|rst|adoc)$/iu;
export function impactOf(path, beforeText, content) {
  if (/\.json$/iu.test(path)) {
    let before, after;
    try { before = JSON.parse(beforeText); after = JSON.parse(content); } catch { return impactRecord('weakens', [{ at: '', kind: 'unreadable' }]); }
    if (Array.isArray(before) && Array.isArray(after)) {
      const gone = before.filter(entry => !after.some(other => isDeepStrictEqual(other, entry)));
      return gone.length ? impactRecord('weakens', gone.map(entry => ({ at: '', kind: 'removed-entry', before: entry }))) : impactRecord('adds', []);
    }
    // A side that is not an object (a list for an object, a scalar) or cannot be read is not judged: it weakens, so that the
    // owner's explicit signature is the only way to deliver it.
    const { weakens, unjudged } = policyImpact(before, after);
    if (!weakens.length && unjudged.length) return impactRecord('weakens', unjudged.map(row => ({ at: row.at, kind: row.reason })));
    return impactRecord(weakens.length ? 'weakens' : 'adds', weakens);
  }
  if (!documentFile.test(path)) return impactRecord('source', []);
  return impactRecord(typeof beforeText !== 'string' || content.length < beforeText.length ? 'removes-text' : 'edits-text', []);
}

export function validateECN(reply,packet,targets,counts,due=[]) {
  shape(reply,'task_id status ecn_items');
  requireThat(reply.task_id===packet.task_id && Array.isArray(reply.ecn_items) && reply.ecn_items.length<=64 &&
    (reply.ecn_items.length ? reply.status==='ECN_ISSUED' : reply.status==='NO_DEFECT'),'응답 상태');
  const results=reply.ecn_items.map(item=>{
    shape(item,'target_layer defect_code evidence root_cause action target_path concrete_patch recurrence_count');
    const target=targets.find(t=>t.path===item.target_path && t.layer===item.target_layer);
    requireThat(target && layers.includes(item.target_layer) && repoPath(item.target_path) && codes.includes(item.defect_code) &&
      line(item.root_cause) && ['ADD','MODIFY','DELETE','PROMOTE_TO_VOENPRED'].includes(item.action),'대상·원인·동작');
    verifyEvidence(item.evidence,item,packet);
    const count=(counts[item.defect_code] ?? 0)+1;
    requireThat(item.recurrence_count===count && (count<3 || item.action==='PROMOTE_TO_VOENPRED'),'반복 승격');
    if (item.action==='PROMOTE_TO_VOENPRED') requireThat(item.concrete_patch.kind==='rule','승격 형식');
    if (packet.kind==='batch') requireThat(item.defect_code==='SSOT_BLOAT' && item.action==='DELETE','정기 정리');
    const content=dryPatch(target,item);
    if (item.concrete_patch.kind==='rule') {
      const e=item.evidence;
      const matching=packet.attempts.filter(a=>a.attempt===e.attempt_or_commit || a.head===e.attempt_or_commit ||
        a.candidates?.some(c=>c.tree===e.attempt_or_commit) || packet.merged===e.attempt_or_commit);
      const report=matching.flatMap(a=>a.reports).find(r=>r.ref===e.gate_log_ref);
      const observed=matching.flatMap(a=>a.candidates ?? []).filter(c=>!report || c.id===report.candidate)
        .flatMap(c=>Array.isArray(c.additions) ? c.additions.map(row=>row.text) : observedAdditions(c.diff ?? ''));
      requireThat(observed.some(chunk=>matchesRule(item.concrete_patch.rule,chunk)),'실제 추가 코드에서 재현되지 않는 검측 규칙');
    }
    const fingerprint=hash(JSON.stringify([target.owner,target.path,target.blob,content]));
    return {item,owner:target.owner,ref:target.ref,blob:target.blob,fingerprint,content,impact:impactOf(target.path,target.text,content)};
  });
  requireThat(new Set(results.map(r=>r.fingerprint)).size===results.length,'중복 제안');
  for (const code of due) requireThat(results.some(r=>r.item.defect_code===code && r.item.action==='PROMOTE_TO_VOENPRED'),'필수 승격 누락');
  return results;
}
