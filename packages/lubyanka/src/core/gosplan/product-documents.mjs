// The controller owns document edits. The worker receives the approved result read-only.
import {git,gitText} from '../shared/lab.mjs';
import {contractPendingMarker,hash,hasText,managedAgentPreservedLines,managedMarker} from '../shared/project.mjs';
import {behaviorFolder,repoPath,pathsOverlap} from '../shared/pipeline-contract.mjs';
import {globPattern,pathMatches,protectedPath} from '../shared/ports.mjs';
import {refusal,SAME} from '../shared/refusal.mjs';

export function readProductDocument(root, tree, path, amend) {
  const entry=gitText(root,['--literal-pathspecs','ls-tree',tree,'--',path]);
  if (!entry) return '';
  if (!entry.startsWith('100644 blob ') && !(amend && entry.startsWith('100755 blob '))) throw refusal('PRODDOC-PLAIN-TEXT', 'INPUT', `제품 문서에는 일반 텍스트 파일이 필요합니다 · ${path}`, {cause: '제품 문서로 등록한 경로가 일반 텍스트 파일이 아닙니다.', next: 'lubyanka.json의 productDocuments에서 그 경로를 일반 텍스트 파일로 고치거나 뺀 뒤 같은 명령을 다시 실행하세요.'});
  const bytes=git(root,['show',tree+':'+path]);
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if ((!amend && !text.trim()) || text.includes('\0')) throw refusal('PRODDOC-EMPTY-OR-BINARY', 'INPUT', `빈 문서 또는 바이너리 문서 · ${path}`, {cause: '제품 문서가 비어 있거나 텍스트가 아닙니다.', next: '그 문서에 텍스트 내용을 채우거나 productDocuments에서 뺀 뒤 같은 명령을 다시 실행하세요.'});
  return text;
}

// `opened` names, per task, the write paths that the task opens as documents. Such a path is its own
// description and gets no behavior document; a registered document still covers every file it governs.
export function documentTargets(root,tree,config,policy,basis,scopes,opened={},amendments={}) {
  const folder=behaviorFolder(config);
  const configured=config.productDocuments === undefined ? [] : config.productDocuments;
  if (!Array.isArray(configured)) throw refusal('PRODDOC-ARRAY', 'POLICY', 'productDocuments 배열이 필요합니다.', {cause: 'lubyanka.json의 productDocuments가 배열이 아닙니다.', next: '통합 브랜치의 lubyanka.json에서 productDocuments를 배열로 고쳐 반영한 뒤 lubyanka preflight <루트>로 확인하세요.'});
  const reserved=[basis.contract,config.contract,config.oracle,config.selfCritique,config.methodAudit,config.scenarioInventory,
    ...Object.values(scopes).flatMap(s=>[...s.read,...s.write,...s.snapshots]),...(config.checkSources ?? []),
    ...(config.pathCritiques ?? []),...(policy.ssot_docs ?? []).map(d=>d.path)].filter(Boolean);
  const names=new Set();
  for (const row of configured) {
    if (!row || !repoPath(row.path) || !Array.isArray(row.governs) || !row.governs.length || !row.governs.every(p=>globPattern(p)) ||
        names.has(row.path.normalize('NFC').toLowerCase())) throw refusal('PRODDOC-REGISTRATION', 'POLICY', '제품 문서 등록 오류 또는 중복', {cause: 'productDocuments의 항목이 형식에 맞지 않거나 같은 경로가 두 번 있습니다.', next: '통합 브랜치의 lubyanka.json에서 productDocuments의 항목을 고쳐 반영한 뒤 lubyanka preflight <루트>로 확인하세요.'});
    names.add(row.path.normalize('NFC').toLowerCase());
  }
  const result={};
  for (const [id,scope] of Object.entries(scopes)) {
    const selected=configured.map(({path,governs})=>({path,governs:scope.write.filter(p=>governs.some(g=>pathMatches(g,p)))}))
      .filter(row=>row.governs.length);
    const amendmentsForTask=amendments[id] ?? [];
    // A file the task amends is prepared once, as an amendment, also when the host registered it as a product document.
    for (const row of amendmentsForTask) {
      const index=selected.findIndex(other=>other.path===row.path);
      if (index>=0) selected.splice(index,1);
    }
    for (const source of scope.write.filter(p=>!opened[id]?.includes(p) && !amendmentsForTask.some(row=>row.path===p) &&
        !selected.some(row=>row.governs.includes(p))))
      selected.push({path:folder+'/'+hash(source).slice(0,20)+'.md',governs:[source],source});
    result[id]=[...selected,...amendmentsForTask].map(({path,governs,source,amend})=>{
      const shape=(!amend && !path.toLowerCase().endsWith('.md')) || path.split('/').some(p=>p.startsWith('.'));
      const scoped=!amend && reserved.some(p=>pathsOverlap(p,path));
      const protectedDocument=policy.protected_paths.some(p=>protectedPath(p,path));
      const guarded=(!amend && protectedDocument) || config.containment?.hidden_paths?.some(p=>protectedPath(p,path));
      if (shape || scoped || guarded) {
        const why=shape ? '제품 문서 경로는 숨김 폴더 밖의 .md 파일이어야 합니다'
          : guarded ? '보호 경로(protected_paths)나 숨김 경로(containment.hidden_paths)와 겹칩니다'
          : '과업의 읽기·쓰기 범위나 정본·검사 자료 경로와 겹칩니다';
        throw refusal('PRODDOC-PATH-CONFLICT', 'INPUT', `제품 문서와 보호·작업 경로 충돌 · ${path} · ${why}${source
          ? ` · 쓰기 대상 ${source}를 관할하는 제품 문서가 없어 자동으로 배정한 경로입니다. 통합 브랜치 lubyanka.json의 behaviorDocuments 폴더(${folder})를 바꾸거나 productDocuments에서 기존 제품 문서의 governs에 ${source}를 등록하세요`
          : ''}`, {cause: SAME, next: '지시 폴더의 scope.json이나 gost.json에서 충돌하는 경로를 고친 뒤 같은 명령을 다시 실행하세요.'});
      }
      for (let parent=path;parent.includes('/');) {
        parent=parent.slice(0,parent.lastIndexOf('/'));
        const entry=gitText(root,['--literal-pathspecs','ls-tree',tree,'--',parent]);
        if (entry && !entry.startsWith('040000 tree ')) throw refusal('PRODDOC-PARENT-CONFLICT', 'INPUT', `문서 상위 경로 충돌 · ${parent}`, {cause: '제품 문서의 상위 경로가 일반 디렉터리가 아니거나 다른 경로와 겹칩니다.', next: '지시 폴더의 scope.json에서 그 상위 경로를 고친 뒤 같은 명령을 다시 실행하세요.'});
      }
      return {path,...(amend ? {amend,...(protectedDocument ? {protected:true} : {})} : {governs}),current:readProductDocument(root,tree,path,amend)};
    });
  }
  return result;
}

export const documentInstruction='For each task and every listed documentTargets path return documents:{TASK_ID:[{path,old_text,new_text}]}. Return an empty array for a task with no document targets. Write observable product behavior for readers, in the language of the project. Preserve unrelated statements. For an existing document replace a unique passage, or append a new paragraph with empty old_text. For a new file write a Markdown heading and concrete behavior. For behavior already accurately documented, old_text and new_text may be the same unique, nonempty passage. Do not copy private conversation or credentials.';
export const amendmentInstruction=' For targets marked amend, write the requested instruction or contract text. Use the exact wording from the order when supplied. To insert it at the top, replace a unique leading passage with the new text followed by that passage. A target whose amend is agents or agents-contract is the root AGENTS.md: it must contain exactly one '+managedMarker+' marker, and its package-managed instruction lines stay byte for byte. Do not add that marker to any other file. Preserve unrelated statements. Contract text must be nonempty and cannot add '+contractPendingMarker+'. Every amendment must change the file unless the target is marked alreadyApplied and the current text fulfills the order. In that case, quote the same unique, nonempty passage as old_text and new_text.';

export function validateAmendment(path,kind,current,text,before=current,alreadyApplied=false) {
  if (text===before && !(alreadyApplied && text===current)) throw refusal('PRODDOC-AMENDMENT-NOOP', 'INPUT', `지침·계약 변경안이 파일을 바꾸지 않습니다 · ${path}`, {cause: '지침·계약 변경안의 최종 본문이 기준 커밋의 파일과 같습니다.', next: '변경안의 최종 본문을 바꾸거나 그 변경안을 뺀 뒤 같은 명령을 다시 실행하세요.'});
  if (typeof text!=='string' || text.includes('\0') || Buffer.from(text).toString()!==text)
    throw refusal('PRODDOC-AMENDMENT-UTF8', 'INPUT', `지침·계약 변경안의 최종 본문은 유효한 UTF-8이어야 합니다 · ${path}`, {cause: '지침·계약 변경안의 최종 본문이 유효한 UTF-8이 아닙니다.', next: '변경안의 최종 본문을 UTF-8 텍스트로 고친 뒤 같은 명령을 다시 실행하세요.'});
  if (kind==='agents' || kind==='agents-contract') {
    const line = value => value.replace(/\r?\n$/u,'');
    const runs=[];
    let run='';
    for (const part of current.match(/[^\n]*\n|[^\n]+$/gu) ?? []) {
      if (managedAgentPreservedLines.includes(line(part))) run+=part;
      else if (run) { runs.push(run); run=''; }
    }
    if (run) runs.push(run);
    if (text.split(managedMarker).length!==2 || runs.some(block=>block.endsWith('\n')
      ? !('\n'+text).includes('\n'+block)
      : !('\n'+text+'\n').includes('\n'+block+'\n') && !('\n'+text).includes('\n'+block+'\r\n')))
      throw refusal('PRODDOC-AGENTS-MARKS', 'INPUT', `AGENTS.md 관리 표시와 기본 지침 줄을 보존하세요 · ${path}`, {cause: 'AGENTS.md 변경안이 관리 표시나 기본 지침 줄을 지웠습니다.', next: '변경안에서 AGENTS.md의 관리 표시와 기본 지침 줄을 되살린 뒤 같은 명령을 다시 실행하세요.'});
  }
  if ((kind==='contract' || kind==='agents-contract') &&
      (!hasText(text) || text.split(contractPendingMarker).length>before.split(contractPendingMarker).length))
    throw refusal('PRODDOC-CONTRACT-BODY', 'INPUT', `계약 본문이 비었거나 미확정 표시가 추가되었습니다 · ${path}`, {cause: '계약 변경안의 본문이 비었거나 미확정 표시가 들어 있습니다.', next: '변경안의 계약 본문을 채우고 미확정 표시를 지운 뒤 같은 명령을 다시 실행하세요.'});
}

export function editedDocument(current,edit) {
  if (typeof edit.old_text!=='string' || !hasText(edit.new_text) || edit.new_text.includes('\0')) throw refusal('PRODDOC-EDIT-BEFORE-AFTER', 'INPUT', `제품 문서의 변경 전후 본문이 필요합니다 · ${edit.path}`, {cause: '제품 문서 변경안에 변경 전 본문이나 변경 후 본문이 없습니다.', next: '변경안에 변경 전·후 본문을 모두 적은 뒤 같은 명령을 다시 실행하세요.'});
  let before,passage,after;
  if (edit.old_text) {
    const index=current.indexOf(edit.old_text);
    if (index<0 || current.indexOf(edit.old_text,index+1)>=0) throw refusal('PRODDOC-EDIT-ANCHOR', 'INPUT', `문서 원문이 사라졌거나 중복됩니다 · ${edit.path}`, {cause: '변경안의 변경 전 본문이 문서에 없거나 둘 이상입니다.', next: '변경안의 변경 전 본문을 문서에 한 번만 있는 구절로 고친 뒤 같은 명령을 다시 실행하세요.'});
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

// What the scout was told to return, per task: the paths the request names again when the scout is asked once more.
export const expectedDocumentPaths = targets => Object.fromEntries(Object.entries(targets).map(([id,rows])=>[id,rows.map(row=>row.path)]));
export const expectedDocumentsInstruction = targets => ' Return documents for exactly these paths, each once per task, and no other path: '+
  Object.entries(expectedDocumentPaths(targets)).map(([id,paths])=>id+': '+(paths.join(', ') || '(none)')).join(' / ')+'.';

// `options.fill`: a missing document that is not an amendment is taken as unchanged by this order, listed in
// `options.unchanged`. `options.warnings` collects what was dropped. A path or count that does not match throws an
// error that carries `documentMismatch` (what was expected, received, missing and extra, per task) and `refillable`.
export function documentEdits(targets,proposal,raw,amendments={},options={}) {
  if (!proposal || typeof proposal!=='object') throw refusal('PRODDOC-EDITS-MISSING', 'INPUT', '태스크별 제품 문서 변경안을 예심에 포함하세요.', {cause: SAME, next: '정찰이 과업마다 제품 문서 변경안을 내도록 한 뒤 intake scan부터 다시 하세요.'});
  const wrong=[], filled={}, kept={};
  const mismatch={};
  let refillable=true;
  for (const [id,expected] of Object.entries(targets)) {
    const rows=Array.isArray(proposal[id]) ? proposal[id] : [];
    const paths=expected.map(row=>row.path);
    const got=rows.map(row=>typeof row?.path==='string' ? row.path : '(경로 없음)');
    const extra=[...new Set(got.filter(path=>!paths.includes(path)))];
    const repeated=[...new Set(got.filter((path,i)=>paths.includes(path) && got.indexOf(path)!==i))];
    const missing=paths.filter(path=>!got.includes(path));
    if (extra.length) options.warnings?.push(id+' · 기대 목록에 없는 제품 문서 경로를 버렸습니다 · '+extra.join(', '));
    kept[id]=rows.filter(row=>paths.includes(row?.path));
    if (!missing.length && !repeated.length) continue;
    mismatch[id]={expected:paths,received:got,missing,extra:[...extra,...repeated]};
    const unfillable=expected.filter(row=>missing.includes(row.path) && (row.amend || !row.current));
    if (repeated.length || !options.fill || unfillable.length) {
      if (options.fill) refillable=false;
      wrong.push({id,detail:id+' · 기대 경로: '+(paths.join(', ') || '없음')+' · 받은 경로: '+(got.join(', ') || '없음')+
        (missing.length ? ' · 빠진 경로: '+missing.join(', ') : '')+(extra.length || repeated.length ? ' · 더해졌거나 겹친 경로: '+[...extra,...repeated].join(', ') : '')+
        (unfillable.length ? ' · 지침·계약 변경 대상이나 새 문서는 "이 지시로 바뀌지 않음"으로 채울 수 없습니다 · '+unfillable.map(row=>row.path+(row.amend ? ' (지침·계약 변경 대상)' : ' (새 문서: 본문을 써야 함)')).join(', ')+
        ' · 계속 빠지면 지시 원문에 그 문서의 경로와 쓸 내용을 적으세요' : '')});
    } else filled[id]=missing;
  }
  for (const id of Object.keys(proposal)) if (!Object.hasOwn(targets,id)) options.warnings?.push(id+' · 기대 목록에 없는 과업의 제품 문서 변경안을 버렸습니다');
  if (wrong.length) throw Object.assign(refusal('INTAKE-DOCUMENT-MISMATCH', 'INPUT', `${wrong[0].id} · 제품 문서 누락 또는 추가`, {
    cause: wrong.map(row=>row.detail).join('\n'),
    next: options.after ?? '정찰이 위 기대 경로마다 변경안을 한 번씩 내도록 지시문을 고치거나, 정찰기를 확인한 뒤 intake scan을 다시 실행하세요.',
  }),{documentMismatch:mismatch,refillable});
  const result={};
  const projected=new Map();
  for (const [id,expected] of Object.entries(targets)) {
    const rows=kept[id];
    result[id]=expected.flatMap(({path,current,governs,amend,alreadyApplied,protected:guarded})=>{
      const before=projected.get(path) ?? current;
      const fill=filled[id]?.includes(path);
      const edit=fill ? {path,old_text:before,new_text:before} : rows.find(r=>r?.path===path);
      if (!edit || Object.keys(edit).sort().join()!=='new_text,old_text,path') throw refusal('PRODDOC-EDIT-FORM', 'INPUT', `제품 문서 변경안 경로·형식 오류 · ${path}`, {cause: '제품 문서 변경안의 경로나 형식이 규칙에 맞지 않습니다.', next: '변경안의 경로와 형식을 고쳐 같은 명령을 다시 실행하세요.'});
      const text=applyDocumentEdit(before,edit);
      if (fill) (options.unchanged[id] ??= []).push(path);
      if (amend) {
        validateAmendment(path,amend,current,text,before,alreadyApplied);
        (amendments[id] ??= []).push({path,text,sha256:hash(text),verbatim:raw.includes(edit.new_text),...(guarded ? {protected:true} : {})});
      }
      projected.set(path,text);
      return amend ? [] : [{...edit,governs}];
    });
  }
  return result;
}
