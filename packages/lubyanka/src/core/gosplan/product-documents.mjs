// The controller owns document edits. The worker receives the approved result read-only.
import {git,gitText} from '../shared/lab.mjs';
import {hash,hasText} from '../shared/project.mjs';
import {repoPath,pathsOverlap} from '../shared/pipeline-contract.mjs';
import {globPattern,protectedPath} from '../shared/ports.mjs';

export function readProductDocument(root, tree, path) {
  const entry=gitText(root,['--literal-pathspecs','ls-tree',tree,'--',path]);
  if (!entry) return '';
  if (!entry.startsWith('100644 blob ')) throw Error('제품 문서에는 일반 텍스트 파일이 필요합니다 · '+path);
  const bytes=git(root,['show',tree+':'+path]);
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if (!text.trim() || text.includes('\0')) throw Error('빈 문서 또는 바이너리 문서 · '+path);
  return text;
}

export function documentTargets(root,tree,config,policy,basis,scopes) {
  const configured=config.productDocuments === undefined ? [] : config.productDocuments;
  if (!Array.isArray(configured)) throw Error('productDocuments 배열이 필요합니다.');
  const reserved=[basis.contract,config.contract,config.oracle,config.selfCritique,config.methodAudit,config.scenarioInventory,
    ...Object.values(scopes).flatMap(s=>[...s.read,...s.write,...s.snapshots]),...(config.checkSources ?? []),
    ...(config.pathCritiques ?? []),...(policy.ssot_docs ?? []).map(d=>d.path)].filter(Boolean);
  const names=new Set();
  for (const row of configured) {
    if (!row || !repoPath(row.path) || !Array.isArray(row.governs) || !row.governs.length || !row.governs.every(p=>globPattern(p)) ||
        names.has(row.path.normalize('NFC').toLowerCase())) throw Error('제품 문서 등록 오류 또는 중복');
    names.add(row.path.normalize('NFC').toLowerCase());
  }
  const result={};
  for (const [id,scope] of Object.entries(scopes)) {
    const selected=configured.filter(row=>row.governs.some(glob=>scope.write.some(p=>globPattern(glob).test(p)))).map(row=>row.path);
    const uncovered=scope.write.filter(p=>!configured.some(row=>row.governs.some(g=>globPattern(g).test(p))));
    if (uncovered.length) {
      for (const p of uncovered) selected.push('docs/behavior/'+hash(p).slice(0,20)+'.md');
    }
    result[id]=selected.map(path=>{
      const shape=!path.toLowerCase().endsWith('.md') || path.split('/').some(p=>p.startsWith('.'));
      const scoped=reserved.some(p=>pathsOverlap(p,path));
      const guarded=[...policy.protected_paths,...(config.containment?.hidden_paths ?? [])].some(p=>protectedPath(p,path));
      if (shape || scoped || guarded) {
        // A path assigned here says nothing of the file it stands for. Name that file, what closes the
        // path, and what to register.
        const cause=uncovered.find(p=>'docs/behavior/'+hash(p).slice(0,20)+'.md'===path);
        const why=shape ? '제품 문서 경로는 숨김 폴더 밖의 .md 파일이어야 합니다'
          : guarded ? '보호 경로(protected_paths)나 숨김 경로(containment.hidden_paths)와 겹칩니다'
          : '과업의 읽기·쓰기 범위나 정본·검사 자료 경로와 겹칩니다';
        throw Error('제품 문서와 보호·작업 경로 충돌 · '+path+' · '+why+(cause
          ? ' · 쓰기 대상 '+cause+'를 관할하는 제품 문서가 없어 자동으로 배정한 경로입니다. 통합 브랜치 lubyanka.json의 productDocuments에서 기존 제품 문서의 governs에 '+cause+'를 등록하세요'
          : ''));
      }
      for (let parent=path;parent.includes('/');) {
        parent=parent.slice(0,parent.lastIndexOf('/'));
        const entry=gitText(root,['--literal-pathspecs','ls-tree',tree,'--',parent]);
        if (entry && !entry.startsWith('040000 tree ')) throw Error('문서 상위 경로 충돌 · '+parent);
      }
      const source=uncovered.find(p=>'docs/behavior/'+hash(p).slice(0,20)+'.md'===path);
      return {path,governs:source?[source]:scope.write.filter(p=>configured.find(r=>r.path===path).governs.some(g=>globPattern(g).test(p))),
        current:readProductDocument(root,tree,path)};
    });
  }
  return result;
}

export const documentInstruction='For each task and every listed documentTargets path return documents:{TASK_ID:[{path,old_text,new_text}]}. Write observable product behavior for readers, in the language of the project. Preserve unrelated statements. For an existing document replace a unique passage, or append a new paragraph with empty old_text. For a new file write a Markdown heading and concrete behavior. For behavior already accurately documented, old_text and new_text may be the same unique, nonempty passage. Do not copy private conversation or credentials.';

export function applyDocumentEdit(current,edit) {
  if (typeof edit.old_text!=='string' || !hasText(edit.new_text) || edit.new_text.includes('\0')) throw Error('제품 문서의 변경 전후 본문이 필요합니다 · '+edit.path);
  if (!edit.old_text) return current ? current+(current.endsWith('\n')?'\n':'\n\n')+edit.new_text.trim()+'\n' : edit.new_text.trim()+'\n';
  const index=current.indexOf(edit.old_text);
  if (index<0 || current.indexOf(edit.old_text,index+1)>=0) throw Error('문서 원문이 사라졌거나 중복됩니다 · '+edit.path);
  return current.slice(0,index)+edit.new_text+current.slice(index+edit.old_text.length);
}

export function documentEdits(targets,proposal) {
  if (!proposal || Object.keys(proposal).sort().join()!==Object.keys(targets).sort().join()) throw Error('태스크별 제품 문서 변경안을 예심에 포함하세요.');
  const result={};
  const projected=new Map();
  for (const [id,expected] of Object.entries(targets)) {
    const rows=proposal[id];
    if (!Array.isArray(rows) || rows.length!==expected.length) throw Error(id+' · 제품 문서 누락 또는 추가');
    result[id]=expected.map(({path,current,governs})=>{
      const edit=rows.find(r=>r?.path===path);
      if (!edit || Object.keys(edit).sort().join()!=='new_text,old_text,path') throw Error('제품 문서 변경안 경로·형식 오류 · '+path);
      projected.set(path,applyDocumentEdit(projected.get(path) ?? current,edit));
      return {...edit,governs};
    });
  }
  return result;
}
