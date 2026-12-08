import {globPattern,policyFiles,protectedPath} from '../shared/ports.mjs';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { command, git, gitText } from '../shared/lab.mjs';
import { overlapsGoalReference, pathsOverlap, repoPath } from '../shared/pipeline-contract.mjs';
import { ssotVerificationFiles } from '../shared/ssot.mjs';
import { baseFile } from '../gosplan/gosplan.mjs';

// The paths a worker never sees: credentials, the session settings of the host and the package's own records.
export const credentialPath = path => /(?:^|\/)(?:\.env(?:\.|$)|\.npmrc$|\.ssh\/)/iu.test(path);
export const harnessPath = path => /(?:^|\/)(?:\.codex\/|\.claude\/)/iu.test(path);
export const internalPath = path => /(?:^|\/)(?:\.git(?:\/|$)|lock\/TASK-|razbor-ledger\.jsonl$)/iu.test(path);
const forbidden = path => credentialPath(path) || harnessPath(path) || internalPath(path);
const previous = JSON.parse(readFileSync(new URL('../../../migrations/containment-0.8.0.json',import.meta.url),'utf8'));
const previousDocuments = new RegExp(previous.documents,'iu');
const previousSuites = new RegExp(previous.suites,'iu');
export const previousPacketDocuments = new RegExp(previous.packetDocuments,'iu');
// A path that the name classification takes for a document or for a test.
export const namedPath = path => previousDocuments.test(path) || previousSuites.test(path);
const instructionName=/^(?:AGENTS(?:\.override)?|CLAUDE)\.md$/i;
const foldedInstructionName=new RegExp(instructionName.source,'iu');
export const agentInstruction = path => instructionName.test(posix.basename(path));
export const instructionAlias = path => foldedInstructionName.test(posix.basename(path)) && !agentInstruction(path);
// The root AGENTS.md is the one the package manages: it carries the managed marker and the default block.
// An instruction file in another folder is the host's own and carries neither.
export function amendmentKind(path,contract) {
  if (instructionAlias(path)) return;
  const agents=/^AGENTS\.md$/i.test(path);
  if (path===localPath(contract)) return agents ? 'agents-contract' : 'contract';
  return agents ? 'agents' : agentInstruction(path) ? 'instruction' : undefined;
}
const denied=(message='작업 공간 접근 거부')=>Object.assign(Error(message),{code:'EACCES'});
const missing=()=>Object.assign(Error('해당 파일이 작업 공간에 없습니다.'),{code:'ENOENT'});
const localPath=path=>typeof path==='string' ? posix.normalize(path) : path;
const pathKey=path=>path.normalize('NFC').toLowerCase();
export const namedKind=path=>previousDocuments.test(path) ? 'document' : previousSuites.test(path) ? 'test' : undefined;
const protectedReason='정책의 protected_paths에 든 보호 경로입니다';
const checkReason='독립 검사에 쓰는 자료입니다';
const namedReadReasons={
  document:'문서 경로이고 제품 소스로 열려 있지 않습니다',
  test:'시험 경로이고 제품 소스로 열려 있지 않습니다',
};

export function readOpeningKind(path,reason,protectedCheckInput) {
  const kind=namedKind(path);
  if (kind && reason===namedReadReasons[kind]) {
    if (protectedCheckInput(path)) return {reason:checkReason};
    return {kind};
  }
  if (kind==='document' && reason===protectedReason) {
    if (protectedCheckInput(path)) return {reason:checkReason};
    // A path that also bears a test name is a protected test: it stays closed.
    if (previousSuites.test(path)) return {reason};
    return {kind,protected:true};
  }
  return {reason:reason ?? '이미 읽을 수 있는 경로입니다'};
}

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

// The review commands of the host whose arguments name check files.
export const hostReviewArgs = host => [...(host.reviewPlan ?? []),...(host.reportReview ?? []),...(host.scenarioReview ?? [])];

// The check files that the arguments of check commands name. A command word such as "test" or "report" is a
// check file only when a tracked file bears exactly that name. An argument written as a path ("./check",
// "tools/check.mjs") is one whatever the case of the tracked file. When such an argument names a document or
// test file that is not there yet, it is a check file before the file exists. A folder of tracked files of that
// name, in any case, is left alone: closing it would close the files under it, which a task could write before.
export function checkArgFiles(args,tracked) {
  const checkFiles=[];
  const checkArgs=args.filter(arg=>typeof arg==='string').map(arg=>({path:localPath(arg),written:/[./]/u.test(arg)})).filter(arg=>repoPath(arg.path));
  const exactArgs=new Set(checkArgs.map(arg=>arg.path)), foldedArgs=new Set(checkArgs.filter(arg=>arg.written).map(arg=>pathKey(arg.path)));
  const folders=new Set();
  for (const path of tracked) {
    if (exactArgs.has(path) || foldedArgs.has(pathKey(path))) checkFiles.push(path);
    for (let parent=path; parent.includes('/');) folders.add(pathKey(parent=parent.slice(0,parent.lastIndexOf('/'))));
  }
  for (const {path,written} of checkArgs)
    if (written && !folders.has(pathKey(path)) && posix.basename(path).includes('.') && (previousDocuments.test(path) || previousSuites.test(path))) checkFiles.push(path);
  return checkFiles;
}

function spaceRules(root,tree,scope,locked,policy,allowsProtectedAmendment=()=>false) {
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
  const contract=localPath(host.contract);
  const config=locked['checks.json'] ?? {};
  const gost=locked['gost.json'];
  const checkFiles=[...(host.checkSources ?? []),host.oracle,host.selfCritique,host.methodAudit,host.scenarioInventory,
    ...(host.pathCritiques ?? []),...scope.snapshots,config.gate_rules].map(localPath).filter(repoPath);
  const checkArgs=[
    ...hostReviewArgs(host),
    ...(config.oracle?.command ?? []),...(config.metrics?.command ?? []),...Object.values(config.bindings ?? {}).flat()
  ];
  checkFiles.push(...checkArgFiles(checkArgs,objects.keys()));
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
  function policyBlock(path,allowProtected=false) {
    if ([...policyFiles,'lubyanka.json'].some(name=>pathsOverlap(name,path))) return '설정·정책 파일입니다';
    if (forbidden(path)) return '자격 증명이나 내부 기록 경로입니다';
    if (checkFiles.some(p=>pathsOverlap(p,path))) return checkReason;
    if (matches(boundary.hidden_paths,path)) return 'lubyanka.json의 containment.hidden_paths에 든 경로입니다';
    if (!allowProtected && !bound.has(path) && matches(gost.protected_paths,path)) return protectedReason;
  }
  function protectedCheckInput(path) {
    if (overlapsGoalReference(gost,path)) return true;
    const checks={...config,verify_commands:gost.verify_commands};
    // An argument is read as the tracked file it names: "./docs/guide.md" and "DOCS/guide.md" are docs/guide.md.
    const tracked=new Map([...objects.keys()].map(name=>[pathKey(name),name]));
    const spelled=arg=>{ const named=localPath(arg); return repoPath(named) ? tracked.get(pathKey(named)) ?? named : arg; };
    return ssotVerificationFiles(locked['ssot.json'] ?? [],checks,spelled)
      .filter(file=>typeof file==='string' && repoPath(file)).some(file=>pathKey(file)===pathKey(path));
  }
  const required=['AGENTS.md',contract].filter(Boolean);
  function writeBlock(path) {
    if (!repoPath(path)) return {reason:'저장소 안의 경로가 아닙니다'};
    const amend=amendmentKind(path,contract);
    const allowProtected=amend && allowsProtectedAmendment(path);
    const reason=policyBlock(path,allowProtected);
    if (reason) return {reason};
    if ([...registered.keys()].some(name=>pathsOverlap(name,path)) ||
        baseline && pathsOverlap(baseline,path) && !(amend && baseline===path)) return {reason:'바인딩한 문서입니다'};
    if (required.some(name=>name!==path && pathsOverlap(name,path))) return {reason:'필수 문서 경로와 겹칩니다'};
    if (instructionAlias(path)) return {reason:'에이전트 지침 파일 이름의 표기가 다릅니다'};
    if (amend) {
      if (path.split('/').some(part=>part.startsWith('.'))) return {reason:'숨김 경로입니다'};
      if (matches(gost.protected_paths,path)) {
        if (!allowProtected) return {reason:'정책의 protected_paths에 든 보호 경로입니다'};
        if (protectedCheckInput(path)) return {reason:'독립 검사에 쓰는 자료입니다'};
      }
      if ([...objects.keys()].some(name=>pathKey(name)===pathKey(path) && name!==path)) return {reason:'기준 파일의 경로 표기가 다릅니다'};
      return {amend};
    }
    if (isSource(path)) return {};
    if (previousDocuments.test(path)) return {kind:'document'};
    if (previousSuites.test(path)) return {kind:'test'};
    return {reason:'제품 소스로 열려 있지 않은 경로입니다'};
  }
  function validateWrites(onOpening,onAmendment) {
    for (const path of writable) {
      const {kind,reason,amend}=writeBlock(path);
      if (reason) throw denied('워커가 쓸 수 없는 경로입니다 · '+path+' · '+reason);
      if (kind) onOpening(path,kind);
      if (amend) onAmendment(path,amend);
    }
  }
  function readBlock(path,opened,protectedReads) {
    const reason=policyBlock(path,allowsProtectedAmendment(path) || protectedReads?.has(path));
    if (reason) return reason;
    if (!bound.has(path) && !opened.has(path) && !isSource(path))
      return namedReadReasons[namedKind(path)] ?? '제품 소스로 열려 있지 않은 경로입니다';
    if (portable && !explicit.has(path) && !matches(boundary.readable_paths,path)) return '과업 범위와 containment.readable_paths에 없는 경로입니다';
  }
  function readKind(path) {
    if (!repoPath(path)) return {reason:'저장소 안의 경로가 아닙니다'};
    return readOpeningKind(path,readBlock(path,new Set()),protectedCheckInput);
  }
  return {objects,host,registered,bound,writable,writeBlock,validateWrites,readBlock,readKind};
}

export function askedReads(root,tree,scope,locked,policy) {
  const {readKind}=spaceRules(root,tree,scope,locked,policy);
  return [...new Set(scope.read)].sort().flatMap(path=>{
    const result=readKind(path);
    if (result.kind) return [{path,...result}];
    return [];
  });
}

export function askedWrites(root,tree,scope,locked,policy) {
  const openings=[], amendments=[];
  spaceRules(root,tree,scope,locked,policy,()=>true).validateWrites(
    (path,kind)=>openings.push({path,kind}), (path,amend)=>amendments.push({path,amend}));
  const sorted=rows=>rows.sort((a,b)=>a.path<b.path ? -1 : Number(a.path>b.path));
  return {openings:sorted(openings),amendments:sorted(amendments)};
}

export const askedOpenings = (...args) => askedWrites(...args).openings;
export const workerScope = (scope,amendments) => amendments?.length
  ? {...scope,write:scope.write.filter(path=>!amendments.some(row=>row.path===path)),
    read:[...scope.read,...amendments.map(row=>row.path)]}
  : scope;

export function workerSpace(root,tree,scope,locked,policy) {
  const amendments=new Set((locked['amended.json'] ?? []).map(row=>row.path));
  const {objects,host,registered,bound,writable:requested,writeBlock,validateWrites,readBlock,readKind}=
    spaceRules(root,tree,scope,locked,policy,path=>amendments.has(path));
  const paths=Object.hasOwn(locked,'opened.json') ? locked['opened.json'] : [];
  if (!Array.isArray(paths)) throw denied('열 수 없는 경로입니다 · '+JSON.stringify(paths));
  const opened=new Set(paths);
  for (const path of opened) if (!requested.has(path) || !writeBlock(path).kind)
    throw denied('열 수 없는 경로입니다 · '+(typeof path==='string' ? path : JSON.stringify(path)));
  for (const path of amendments) if (!requested.has(path) || !writeBlock(path).amend)
    throw denied('고칠 수 없는 지침·계약 경로입니다 · '+path);
  const readPaths=Object.hasOwn(locked,'opened-read.json') ? locked['opened-read.json'] : [];
  const rejectRead=(path,reason)=>denied('읽기로 열 수 없는 경로입니다 · '+(typeof path==='string' ? path : JSON.stringify(path))+
    ' · '+reason+' · 읽기 범위를 확인하고 다시 정찰한 뒤 승인하세요.');
  if (!Array.isArray(readPaths)) throw rejectRead(readPaths,'봉인한 읽기 열림 목록이 배열이 아닙니다');
  const readOpened=new Set(readPaths), protectedReads=new Set();
  for (const path of readOpened) {
    if (!scope.read.includes(path)) throw rejectRead(path,'과업의 읽기 범위에 없습니다');
    if ([...requested].some(other=>pathsOverlap(path,other))) throw rejectRead(path,'과업의 쓰기 범위와 겹칩니다');
    const result=readKind(path);
    if (!result.kind) throw rejectRead(path,result.reason);
    if (result.protected) protectedReads.add(path);
  }
  validateWrites(path=>{
    if (!opened.has(path)) throw denied('워커가 쓸 수 없는 경로입니다 · '+path+' · 문서·시험 경로는 예심에서 사용자가 여는 것을 승인해야 워커가 씁니다');
  },path=>{
    if (!amendments.has(path)) throw denied('워커가 쓸 수 없는 경로입니다 · '+path+' · 승인한 지침·계약 본문이 필요합니다');
  });
  const writable=new Set([...requested].filter(path=>!amendments.has(path)));
  const readable=new Set([...opened,...amendments,...readOpened]);
  const hidden=path=>Boolean(readBlock(path,readable,protectedReads));
  const overlay=new Map();
  const tools=host.workerTools ?? {};
  for (const [name,args] of Object.entries(tools)) {
    if (!['build','lint'].includes(name) || !Array.isArray(args) || !args.length ||
        args.some(a=>typeof a!=='string' || /\0/u.test(a)) ||
        /(?:^|\/)(?:git|env|printenv|sh|bash|zsh|curl|wget|docker)$/u.test(args[0])) throw Error('고정 빌드·린트 명령을 확인하세요.');
  }

  function visible(path) {
    return repoPath(path) && !hidden(path) && (objects.has(path) || writable.has(path) || amendments.has(path));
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
  // Why a path is out of the worker's reach, in the host's terms. Undefined for a path within reach.
  function closedBy(path) {
    if (!repoPath(path)) return '저장소 안의 경로가 아닙니다';
    const reason=readBlock(path,readable,protectedReads);
    if (reason) return (reason===protectedReason || Object.values(namedReadReasons).includes(reason)) && scope.read.includes(path) ? readKind(path).reason ?? reason : reason;
    if (!objects.has(path) && !writable.has(path) && !amendments.has(path))
      return gitText(root,['--literal-pathspecs','ls-tree',tree,'--',path]) ? '일반 파일이 아닙니다' : '기준 커밋에 없는 파일입니다';
  }
  return {read,write,visible,closedBy,materialize,tools,
    expandable:path=>objects.has(path) && !readOpened.has(path) && !hidden(path) && !bound.has(path) && !instructionAlias(path) && !writeBlock(path).amend,
    changes:()=>[...overlay.values()]};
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
