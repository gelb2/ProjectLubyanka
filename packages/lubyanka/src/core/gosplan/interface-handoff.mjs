import { baseFile } from './gosplan.mjs';
import { git } from '../shared/lab.mjs';
import { hash } from '../shared/project.mjs';
import { repoPath } from '../shared/pipeline-contract.mjs';
import { hostAnalysis } from '../../../source-analysis.mjs';
import { refusal } from '../shared/refusal.mjs';

// Declarations contain short labels and type information. Bodies and arbitrary extra fields are rejected.
const label=s=>typeof s==='string' && s.length>0 && s.length<=256 && !/[\r\n\x00-\x1f;]/u.test(s);
function declaration(s) {
  if (!s || !label(s.name) || !label(s.kind)) return false;
  if (Object.keys(s).some(k=>!['name','kind','parameters','returns','members','async','generator','static','from','source'].includes(k))) return false;
  return ['from','source','returns'].every(k=>s[k]===undefined || label(s[k])) &&
    ['async','generator','static'].every(k=>s[k]===undefined || typeof s[k]==='boolean') &&
    (s.parameters===undefined || Array.isArray(s.parameters) && s.parameters.every(label)) &&
    (s.members===undefined || Array.isArray(s.members) && s.members.every(declaration));
}
function symbols(root,tree,path,origin) {
  const text=baseFile(root,tree,path).toString();
  const result=hostAnalysis(root,origin,'interfaces',{tree,path,text});
  if (!Array.isArray(result?.symbols) || !result.symbols.every(declaration)) throw refusal('HANDOFF-ANALYZER-RESPONSE', 'ENVIRONMENT', `등록된 공개 선언 분석기의 유효한 응답이 필요합니다 · ${path}`, {cause: '등록된 공개 선언 분석기가 유효한 응답을 내지 않았습니다.', next: '통합 브랜치에 등록한 분석기가 그 경로를 읽어 유효한 응답을 내는지 확인한 뒤 같은 명령을 다시 실행하세요.'});
  return result.symbols;
}
export function projectInterface(root,task,origin) {
  if (!task) return {task:null,files:[]};
  if (task.state!=='DONE' || !task.merged || task.offer?.merge!==task.merged) throw refusal('HANDOFF-ADOPTION', 'INTEGRITY', '확정된 태스크의 채택 기록이 필요합니다.', {cause: '이전 과업의 채택 기록이 없어 공개 인계를 만들 수 없습니다.'});
  const parts=git(root,['diff','--name-status','--find-renames','-z',task.head,task.merged,'--']).toString().split('\0');
  const files=[];
  for (let index=0;index<parts.length-1;) {
    const status=parts[index++], before=parts[index++], after=status.startsWith('R')?parts[index++]:before;
    if (task.documentPaths?.includes(after) || task.openedDocuments?.includes(after)) continue;
    if (!repoPath(before) || !repoPath(after) || !/^(?:A|M|D|R\d+)$/u.test(status)) throw refusal('HANDOFF-CHANGE-KIND', 'INTEGRITY', '공개 인계 파일 변경 종류 오류', {cause: '공개 인계 파일의 변경 종류가 읽을 수 있는 값이 아닙니다.'});
    const row={path:after,change:status[0]};
    if (status.startsWith('R')) row.previousPath=before;
    row.symbols=status==='D' ? [] : symbols(root,task.merged,after,origin);
    if (status!=='A') {
      const active=new Set(row.symbols.map(s=>s.name));
      row.removed=symbols(root,task.head,before,origin).map(s=>s.name).filter(name=>!active.has(name));
    }
    files.push(row);
  }
  const record={task:task.id,base:task.head,merged:task.merged,extractor:'host@'+origin,files};
  return {...record,digest:hash(JSON.stringify(record))};
}
