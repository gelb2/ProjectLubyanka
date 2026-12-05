import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {baseFile} from './gosplan.mjs';
import {git,hostLimitsOf,imageId,runLab} from './src/core/shared/lab.mjs';
import {repoPath} from './pipeline-contract.mjs';
export function trackedPaths(root,tree) {
  return git(root,['ls-tree','-r','--name-only','-z',tree]).toString().split('\0').filter(Boolean);
}
export function hostAnalysis(root,origin,kind,payload) {
  const policy=JSON.parse(baseFile(root,origin,'lubyanka.json'));
  const command=policy.analysisTools?.[kind];
  if (!command) {
    if (!policy.analysisAdapter || !['imports','interfaces','sourcePatch'].includes(kind)) return undefined;
    if (!/^[a-z][a-z0-9-]{0,48}$/u.test(policy.analysisAdapter)) throw Error('분석 어댑터 이름 오류');
    const entry=new URL('./adapters/'+policy.analysisAdapter+'/analysis.mjs',import.meta.url);
    const child=spawnSync(process.execPath,[fileURLToPath(entry)],{input:JSON.stringify({kind,payload:{...payload,root}}),
      encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024});
    if (child.error || child.status!==0) throw Error('등록한 분석 어댑터 실행 실패 · '+kind);
    return JSON.parse(child.stdout);
  }
  const result=runLab(root,origin,imageId(root,policy.image),command,undefined,{reportInput:payload,...hostLimitsOf(policy)});
  if (result.exitCode!==0) throw Error('프로젝트 분석기 실행 실패 · '+kind);
  return JSON.parse(result.stdout);
}
export function sourceImports(root,tree,path,origin) {
  const text=baseFile(root,tree,path).toString(), files=new Set(trackedPaths(root,tree));
  const adapted=hostAnalysis(root,origin,'imports',{tree,path,text,paths:[...files]});
  if (adapted!==undefined) {
    if (!Array.isArray(adapted.edges) || typeof adapted.complete!=='boolean' || !adapted.edges.every(e=>
      repoPath(e.to) && files.has(e.to) && Number.isSafeInteger(e.line) && e.line>0 && e.line<=text.split('\n').length)) throw Error('호스트 import 분석 근거 오류');
    return adapted;
  }
  return {complete:false,edges:[]};
}
