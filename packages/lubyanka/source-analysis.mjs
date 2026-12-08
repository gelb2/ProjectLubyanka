import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {baseFile} from './gosplan.mjs';
import {git,hostLimitsOf,imageId,runLab} from './src/core/shared/lab.mjs';
import {SAME,refusal} from './src/core/shared/refusal.mjs';
import {repoPath} from './pipeline-contract.mjs';
export function trackedPaths(root,tree) {
  return git(root,['ls-tree','-r','--name-only','-z',tree]).toString().split('\0').filter(Boolean);
}
export function hostAnalysis(root,origin,kind,payload) {
  const policy=JSON.parse(baseFile(root,origin,'lubyanka.json'));
  const command=policy.analysisTools?.[kind];
  if (!command) {
    if (!policy.analysisAdapter || !['imports','interfaces','sourcePatch'].includes(kind)) return undefined;
    if (!/^[a-z][a-z0-9-]{0,48}$/u.test(policy.analysisAdapter)) throw refusal('ANALYSIS-ADAPTER-NAME', 'POLICY', '분석 어댑터 이름 오류', {
      cause: SAME, next: '통합 브랜치의 lubyanka.json에서 analysisAdapter를 소문자·숫자·하이픈 이름(예: javascript)으로 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.',
    });
    const entry=new URL('./adapters/'+policy.analysisAdapter+'/analysis.mjs',import.meta.url);
    const child=spawnSync(process.execPath,[fileURLToPath(entry)],{input:JSON.stringify({kind,payload:{...payload,root}}),
      encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024});
    if (child.error || child.status!==0) throw refusal('ANALYSIS-ADAPTER-RUN', 'ENVIRONMENT', `등록한 분석 어댑터 실행 실패 · ${kind}`, {
      cause: SAME, next: `lubyanka.json의 analysisAdapter(${policy.analysisAdapter})가 이 호스트에서 실행되고 15초 안에 끝나는지 확인한 뒤 같은 명령을 다시 실행하세요.`,
    });
    return JSON.parse(child.stdout);
  }
  const result=runLab(root,origin,imageId(root,policy.image),command,undefined,{reportInput:payload,...hostLimitsOf(policy)});
  if (result.exitCode!==0) throw refusal('ANALYSIS-TOOL-RUN', 'ENVIRONMENT', `프로젝트 분석기 실행 실패 · ${kind}`, {
    cause: SAME, next: `lubyanka.json의 analysisTools.${kind} 명령이 격리 실행에서 0으로 끝나게 고친 뒤 같은 명령을 다시 실행하세요.`,
  });
  return JSON.parse(result.stdout);
}
export function sourceImports(root,tree,path,origin) {
  const text=baseFile(root,tree,path).toString(), files=new Set(trackedPaths(root,tree));
  const adapted=hostAnalysis(root,origin,'imports',{tree,path,text,paths:[...files]});
  if (adapted!==undefined) {
    if (!Array.isArray(adapted.edges) || typeof adapted.complete!=='boolean' || !adapted.edges.every(e=>
      repoPath(e.to) && files.has(e.to) && Number.isSafeInteger(e.line) && e.line>0 && e.line<=text.split('\n').length)) {
      throw refusal('ANALYSIS-IMPORT-EVIDENCE', 'POLICY', '호스트 import 분석 근거 오류', {
        cause: '분석기가 돌려준 edges·complete가 형식에 맞지 않거나 추적하지 않는 파일·범위 밖 줄을 가리킵니다.',
        next: 'lubyanka.json의 analysisAdapter 또는 analysisTools.imports가 {complete:boolean, edges:[{to,line}]}를 추적 파일과 실제 줄 번호로 돌려주게 고친 뒤 같은 명령을 다시 실행하세요.',
      });
    }
    return adapted;
  }
  return {complete:false,edges:[]};
}
