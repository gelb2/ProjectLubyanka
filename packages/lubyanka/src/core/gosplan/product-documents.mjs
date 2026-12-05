// The controller owns document edits. The worker receives the approved result read-only.
import {git,gitText} from '../shared/lab.mjs';
import {hash,hasText} from '../shared/project.mjs';
import {behaviorFolder,repoPath,pathsOverlap} from '../shared/pipeline-contract.mjs';
import {globPattern,pathMatches,protectedPath} from '../shared/ports.mjs';

export function readProductDocument(root, tree, path) {
  const entry=gitText(root,['--literal-pathspecs','ls-tree',tree,'--',path]);
  if (!entry) return '';
  if (!entry.startsWith('100644 blob ')) throw Error('제품 문서에는 일반 텍스트 파일이 필요합니다 · '+path);
  const bytes=git(root,['show',tree+':'+path]);
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if (!text.trim() || text.includes('\0')) throw Error('빈 문서 또는 바이너리 문서 · '+path);
  return text;
}

// `opened` names, per task, the write paths that the task opens as documents. Such a path is its own
// description and gets no behavior document; a registered document still covers every file it governs.
export function documentTargets(root,tree,config,policy,basis,scopes,opened={}) {
  const folder=behaviorFolder(config);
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
    const selected=configured.map(({path,governs})=>({path,governs:scope.write.filter(p=>governs.some(g=>pathMatches(g,p)))}))
      .filter(row=>row.governs.length);
    for (const source of scope.write.filter(p=>!opened[id]?.includes(p) && !selected.some(row=>row.governs.includes(p))))
      selected.push({path:folder+'/'+hash(source).slice(0,20)+'.md',governs:[source],source});
    result[id]=selected.map(({path,governs,source})=>{
      const shape=!path.toLowerCase().endsWith('.md') || path.split('/').some(p=>p.startsWith('.'));
      const scoped=reserved.some(p=>pathsOverlap(p,path));
      const guarded=[...policy.protected_paths,...(config.containment?.hidden_paths ?? [])].some(p=>protectedPath(p,path));
      if (shape || scoped || guarded) {
        const why=shape ? '제품 문서 경로는 숨김 폴더 밖의 .md 파일이어야 합니다'
          : guarded ? '보호 경로(protected_paths)나 숨김 경로(containment.hidden_paths)와 겹칩니다'
          : '과업의 읽기·쓰기 범위나 정본·검사 자료 경로와 겹칩니다';
        throw Error('제품 문서와 보호·작업 경로 충돌 · '+path+' · '+why+(source
          ? ' · 쓰기 대상 '+source+'를 관할하는 제품 문서가 없어 자동으로 배정한 경로입니다. 통합 브랜치 lubyanka.json의 behaviorDocuments 폴더('+folder+')를 바꾸거나 productDocuments에서 기존 제품 문서의 governs에 '+source+'를 등록하세요'
          : ''));
      }
      for (let parent=path;parent.includes('/');) {
        parent=parent.slice(0,parent.lastIndexOf('/'));
        const entry=gitText(root,['--literal-pathspecs','ls-tree',tree,'--',parent]);
        if (entry && !entry.startsWith('040000 tree ')) throw Error('문서 상위 경로 충돌 · '+parent);
      }
      return {path,governs,current:readProductDocument(root,tree,path)};
    });
  }
  return result;
}

export const documentInstruction='For each task and every listed documentTargets path return documents:{TASK_ID:[{path,old_text,new_text}]}. Return an empty array for a task with no document targets. Write observable product behavior for readers, in the language of the project. Preserve unrelated statements. For an existing document replace a unique passage, or append a new paragraph with empty old_text. For a new file write a Markdown heading and concrete behavior. For behavior already accurately documented, old_text and new_text may be the same unique, nonempty passage. Do not copy private conversation or credentials.';

export function editedDocument(current,edit) {
  if (typeof edit.old_text!=='string' || !hasText(edit.new_text) || edit.new_text.includes('\0')) throw Error('제품 문서의 변경 전후 본문이 필요합니다 · '+edit.path);
  let before,passage,after;
  if (edit.old_text) {
    const index=current.indexOf(edit.old_text);
    if (index<0 || current.indexOf(edit.old_text,index+1)>=0) throw Error('문서 원문이 사라졌거나 중복됩니다 · '+edit.path);
    before=current.slice(0,index);
    passage=edit.new_text;
    after=current.slice(index+edit.old_text.length);
  } else {
    before=current ? current+(current.endsWith('\n')?'\n':'\n\n') : '';
    passage=edit.new_text.trim();
    after='\n';
  }
  const text=before+passage+after;
  // The approved passage is the lines that came out different, not everything the edit quoted.
  const span=changedDocumentSpan(current,text);
  return span ? {text,span} : {text};
}

export const applyDocumentEdit = (current,edit) => editedDocument(current,edit).text;

// The lines of the new text that an edit added or changed: what is left after the lines that stand
// unchanged at both ends are dropped. An edit that only removed lines is carried by the line that now stands
// where they were. A lock sealed before spans were kept holds only the resulting text, and is read the same way.
export function changedDocumentSpan(current,text) {
  if (current===text) return;
  // Lines are compared by content: a line ends at LF or CRLF, and one final line ending is not a line.
  const lines=body=>{ const kept=body.replace(/\r?\n$/u,''); return kept ? kept.split(/\r?\n/u) : []; };
  const before=lines(current), after=lines(text);
  let first=0, oldEnd=before.length, newEnd=after.length;
  while (first<oldEnd && first<newEnd && before[first]===after[first]) first++;
  while (oldEnd>first && newEnd>first && before[oldEnd-1]===after[newEnd-1]) { oldEnd--; newEnd--; }
  if (first<newEnd) return [first+1,newEnd];
  // No line differs when only the final newline changed, and an emptied text has no line to name.
  if (first===oldEnd || !after.length) return;
  const at=Math.min(first+1,after.length);
  return [at,at];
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
