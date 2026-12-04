import {globPattern,policyFiles,protectedPath} from '../shared/ports.mjs';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { command, git, gitText } from '../shared/lab.mjs';
import { pathsOverlap, repoPath } from '../shared/pipeline-contract.mjs';
import { baseFile } from '../gosplan/gosplan.mjs';

const forbidden = path => /(?:^|\/)(?:\.git(?:\/|$)|\.env(?:\.|$)|\.npmrc$|\.ssh\/|\.codex\/|\.claude\/|lock\/TASK-|razbor-ledger\.jsonl$)/iu.test(path);
const previous = JSON.parse(readFileSync(new URL('../../../migrations/containment-0.8.0.json',import.meta.url),'utf8'));
const previousDocuments = new RegExp(previous.documents,'iu');
const previousSuites = new RegExp(previous.suites,'iu');
export const previousPacketDocuments = new RegExp(previous.packetDocuments,'iu');
const denied=(message='작업 공간 접근 거부')=>Object.assign(Error(message),{code:'EACCES'});
const missing=()=>Object.assign(Error('해당 파일이 작업 공간에 없습니다.'),{code:'ENOENT'});

// A large file is changed by exact replacements. Each old block must occur once in the current text.
export function applyPatch(text, patch) {
  if (typeof text!=='string' || !Array.isArray(patch) || !patch.length) throw Error('부분 변경 형식 오류');
  let result=text;
  for (const step of patch) {
    if (!step || Object.keys(step).sort().join(',')!=='new_text,old_text' || typeof step.old_text!=='string' ||
        !step.old_text || typeof step.new_text!=='string' || step.old_text===step.new_text) throw Error('부분 변경 형식 오류');
    const at=result.indexOf(step.old_text);
    if (at<0 || result.indexOf(step.old_text,at+1)>=0) throw Error('부분 변경의 이전 본문은 현재 파일에 한 번만 있어야 합니다.');
    result=result.slice(0,at)+step.new_text+result.slice(at+step.old_text.length);
  }
  return result;
}

export function workerSpace(root,tree,scope,locked,policy) {
  const rows=git(root,['ls-tree','-r','-z',tree]).toString().split('\0').filter(Boolean);
  const objects=new Map();
  for (const row of rows) {
    const tab=row.indexOf('\t'), [mode,type,oid]=row.slice(0,tab).split(' ');
    const path=row.slice(tab+1);
    if (repoPath(path) && type==='blob' && ['100644','100755'].includes(mode)) objects.set(path,{oid,mode});
  }
  const host=JSON.parse(baseFile(root,policy.origin,'lubyanka.json'));
  const registered=new Map((locked['ssot.json'] ?? []).map(row=>[row.path,row.text]));
  const bound=new Set(registered.keys());
  const baseline=locked['baseline.json']?.baseline.contract;
  if (baseline) bound.add(baseline);
  const config=locked['checks.json'] ?? {};
  const checkFiles=[...(host.checkSources ?? []),host.oracle,host.selfCritique,host.methodAudit,host.scenarioInventory,
    ...(host.pathCritiques ?? []),...scope.snapshots,config.gate_rules,
    ...(host.reviewPlan ?? []),...(host.reportReview ?? []),...(host.scenarioReview ?? []),
    ...(config.oracle?.command ?? []),...(config.metrics?.command ?? []),...Object.values(config.bindings ?? {}).flat()
  ].filter(path=>objects.has(path));
  const writable=new Set(scope.write);
  const explicit=new Set([...scope.read,...scope.write,...bound]);
  const portable=locked['gost.json'].verify_commands!==undefined;
  const boundary=host.containment ?? {};
  for (const key of ['hidden_paths','readable_paths','source_paths']) {
    if (boundary[key]!==undefined && (!Array.isArray(boundary[key]) || !boundary[key].every(pattern=>repoPath(pattern) && globPattern(pattern)))) throw Error('격리 경로 목록 오류');
  }
  const matches=(patterns,path)=>patterns?.some(pattern=>protectedPath(pattern,path));
  function isSource(path) {
    if (portable && boundary.source_paths !== undefined) return matches(boundary.source_paths,path);
    if (portable && ![1,2].includes(locked['gost.json'].version) && explicit.has(path)) return !previousDocuments.test(path);
    return !previousDocuments.test(path) && !previousSuites.test(path);
  }
  const hidden=path=>[...policyFiles,'lubyanka.json'].some(name=>pathsOverlap(name,path)) || forbidden(path) ||
    checkFiles.some(p=>pathsOverlap(p,path)) || matches(boundary.hidden_paths,path) ||
    (!bound.has(path) && matches(locked['gost.json'].protected_paths,path)) ||
    (!bound.has(path) && !isSource(path)) ||
    (portable && !explicit.has(path) && !matches(boundary.readable_paths,path));
  for (const path of writable) if (hidden(path) || bound.has(path)) throw denied('워커가 쓸 수 없는 경로입니다 · '+path);
  const overlay=new Map();
  const tools=host.workerTools ?? {};
  for (const [name,args] of Object.entries(tools)) {
    if (!['build','lint'].includes(name) || !Array.isArray(args) || !args.length ||
        args.some(a=>typeof a!=='string' || /\0/u.test(a)) ||
        /(?:^|\/)(?:git|env|printenv|sh|bash|zsh|curl|wget|docker)$/u.test(args[0])) throw Error('고정 빌드·린트 명령을 확인하세요.');
  }

  function visible(path) {
    return repoPath(path) && !hidden(path) && (objects.has(path) || writable.has(path));
  }
  function read(path) {
    if (!visible(path)) throw missing();
    if (registered.has(path)) return {text:registered.get(path)};
    const delta=overlay.get(path);
    if (delta?.remove) throw missing();
    if (delta) return delta.text!==undefined ? {text:delta.text} : {base64:delta.base64};
    if (!objects.has(path)) return null;
    const bytes=baseFile(root,tree,path), text=bytes.toString('utf8');
    return Buffer.from(text).equals(bytes) ? {text} : {base64:bytes.toString('base64')};
  }
  function write(change) {
    if (!change || !repoPath(change.path) || !writable.has(change.path) || hidden(change.path)) throw denied();
    const fields=Object.keys(change).sort().join(',');
    if (fields==='patch,path') {
      const current=read(change.path);
      if (typeof current?.text!=='string') throw Error('부분 변경은 기존 텍스트 파일에만 적용합니다.');
      overlay.set(change.path,{path:change.path,text:applyPatch(current.text,change.patch)});
      return;
    }
    if (!(fields==='path,text' && typeof change.text==='string') &&
        !(fields==='base64,path' && typeof change.base64==='string' && Buffer.from(change.base64,'base64').toString('base64')===change.base64) &&
        !(fields==='path,remove' && change.remove===true && objects.has(change.path))) throw Error('쓰기 자료 형식 오류');
    overlay.set(change.path,{...change});
  }
  function materialize(dir) {
    for (const path of new Set([...objects.keys(),...overlay.keys()])) {
      if (hidden(path) || overlay.get(path)?.remove) continue;
      const dest=join(dir,path);
      mkdirSync(dirname(dest),{recursive:true});
      const change=overlay.get(path);
      if (registered.has(path)) writeFileSync(dest,registered.get(path),{flag:'wx',mode:0o444});
      else if (change) writeFileSync(dest,change.text ?? Buffer.from(change.base64,'base64'),{flag:'wx',mode:0o444});
      else {
        const {mode,oid}=objects.get(path);
        const fd=openSync(dest,'wx',mode==='100755'?0o555:0o444);
        try {
          const result=command('git',['cat-file','blob',oid],root,{stdio:['ignore',fd,'pipe']});
          if (result.status!==0) throw Error('워커 기준 파일을 읽을 수 없습니다.');
        } finally { closeSync(fd); }
      }
    }
  }
  return {read,write,visible,materialize,tools,expandable:path=>objects.has(path) && !hidden(path) && !bound.has(path),changes:()=>[...overlay.values()]};
}

export function runWorkerTool(space, call, execute) {
  try {
    if (!call || typeof call!=='object') throw denied();
    if (call.tool==='read' && Object.keys(call).sort().join(',')==='path,tool') return {value:space.read(call.path)};
    if (call.tool==='write' && Object.keys(call).sort().join(',')==='change,tool') {
      space.write(call.change);
      return {written:call.change.path};
    }
    if (['build','lint'].includes(call.tool) && Object.keys(call).length===1 && space.tools[call.tool]) {
      return execute(space.tools[call.tool]);
    }
    throw denied();
  } catch (error) {
    if (!['EACCES','ENOENT'].includes(error.code)) throw error;
    return {error:error.code};
  }
}
