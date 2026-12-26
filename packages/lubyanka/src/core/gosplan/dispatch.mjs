import {acceptsProtocol} from '../shared/ports.mjs';
import {floorProblem,floorRefusal} from '../shared/formats.mjs';
import { pathsOverlap } from '../shared/pipeline-contract.mjs';
import { sourceImports, trackedPaths } from '../../../source-analysis.mjs';
import { refusal, SAME } from '../shared/refusal.mjs';

function declared(scope,order) {
  const dependencies=[...(scope.depends_on ?? [])];
  for (const match of order.matchAll(/(?:^|\s)@depends\(([^)]*)\)/gu)) {
    if (match[1].trim()) dependencies.push(...match[1].split(',').map(x=>x.trim()));
  }
  return new Set(dependencies);
}
export function dependencyGraph(root,tree,origin,tasks,scopes,orders,documents={},amendments={},basis) {
  const paths=new Set(trackedPaths(root,tree)), cache=new Map();
  const amendedPaths=new Set(Object.values(amendments).flatMap(rows=>rows.map(row=>row.path)));
  const sets=new Map();
  for (const task of tasks) {
    const scope=scopes[task.id];
    const writes=new Set(scope.write);
    if (task.expandedScope) writes.add(task.expandedScope.path);
    const reach=new Set([...scope.read,...writes]), toVisit=[...reach];
    if (amendedPaths.has(basis)) reach.add(basis);
    let complete=true;
    while (toVisit.length) {
      const path=toVisit.pop();
      if (!paths.has(path) || amendedPaths.has(path)) continue;
      if (!cache.has(path)) cache.set(path,sourceImports(root,tree,path,origin));
      const imports=cache.get(path);
      complete &&= imports.complete;
      for (const edge of imports.edges) if (!reach.has(edge.to)) {reach.add(edge.to);toVisit.push(edge.to);}
    }
    for (const document of documents[task.id] ?? []) {writes.add(document.path);reach.add(document.path);}
    sets.set(task.id,{writes,reach,complete});
  }
  return orderDependencies(tasks,scopes,orders,sets);
}

export function orderDependencies(tasks,scopes,orders,sets) {
  const ids=new Set(tasks.map(t=>t.id)), edges={};
  const overlaps=(left,right)=>[...left].some(a=>[...right].some(b=>pathsOverlap(a,b)));
  for (const [index,task] of tasks.entries()) {
    const scope=scopes[task.id], order=orders[index];
    const deps=declared(scope,order), mine=sets.get(task.id);
    for (const id of deps) if (!ids.has(id) || id===task.id) throw refusal('DISPATCH-DEPENDENCY-ID', 'INPUT', `태스크 의존 ID가 유효하지 않습니다 · ${id}`, {cause: '과업의 의존 목록이 없는 과업 번호를 가리킵니다.', next: '지시 폴더의 scope.json에서 의존 과업 번호를 고친 뒤 같은 명령을 다시 실행하세요.'});
    for (const prior of tasks.slice(0,index)) {
      const earlier=sets.get(prior.id);
      if (overlaps(earlier.writes,mine.reach) || overlaps(mine.writes,earlier.reach) ||
          (!mine.complete || !earlier.complete) && scope.depends_on===undefined && !order.includes('@depends(')) deps.add(prior.id);
    }
    edges[task.id]=[...deps];
  }
  const visited=new Set(), active=new Set();
  function visit(id) {
    if (active.has(id)) throw refusal('DISPATCH-DEPENDENCY-CYCLE', 'INPUT', `태스크 의존 순환 · ${id}`, {cause: '과업의 의존이 서로를 가리켜 순서를 정할 수 없습니다.', next: '지시 폴더의 scope.json에서 순환하는 의존을 끊은 뒤 같은 명령을 다시 실행하세요.'});
    if (visited.has(id)) return;
    active.add(id);
    for (const dep of edges[id]) visit(dep);
    active.delete(id);visited.add(id);
  }
  for (const id of ids) visit(id);
  return edges;
}

// A task the user closed from the command line (`ledger close`): it is finished for admission and was never done. Its record stays.
export const closedState='USER_CLOSED';
export const finishedTask=task=>task.state==='DONE' || task.state===closedState;
export const closedNote='명령줄로 정리됨(사용자 확인이 기록되지 않음)';
// What a person reads of a ledger that was closed: the note, why, the evidence commits, when, and which tasks were closed from which state.
export function closedOutput(ledger) {
  const row=ledger?.closed;
  if (!row) return {};
  const {via,reason,evidence,at,version,tasks,additions,unverified}=row;
  return {closed:{note:closedNote,via,reason,evidence,at,version,tasks,...(additions?.length ? {additions} : {}),...(unverified?.length ? {unverified} : {})}};
}

// Where a commit of a closed ledger's evidence is accepted (begin, status, verify merge, the merge hook, the finish report), the place says so
// (decision 134): which record, how it was closed, and that nobody confirmed it.
export function acceptedNote(accepted) {
  const by=new Map();
  for (const row of accepted ?? []) by.set(row.campaign,[...(by.get(row.campaign) ?? []),row.commit.slice(0,12)]);
  return [...by].map(([campaign,commits])=>'정리 기록(campaign '+String(campaign).slice(0,12)+', 명령줄 정리, 사용자 확인 없음)의 근거로 받아들인 커밋: '+commits.join(', ')).join(' · ');
}
export const acceptedOutput=accepted=>accepted?.length ? {accepted_evidence:{note:acceptedNote(accepted),commits:accepted}} : {};

export function selectTask(ledger) {
  if (!ledger) return undefined;
  if (ledger.plan && !acceptsProtocol(ledger.portProtocol) && ledger.tasks.some(t=>!finishedTask(t))) {
    const before=floorProblem({...ledger,version:1});
    if (before) throw floorRefusal(before, '원장 판본 ' + ledger.revision);
    throw refusal('DISPATCH-POLICY-DIFFERS', 'STATE', '이전 배차의 판정 정책이 다릅니다. 발령 당시 버전에서 마치거나 새 예심·계획으로 gosplan replace를 실행하세요.', {cause: SAME, next: '발령 당시 버전에서 마치거나 새 예심·계획으로 gosplan replace를 실행하세요.'});
  }
  if (!ledger.dependencies) return ledger.tasks.find(task=>!finishedTask(task));
  const leased=ledger.tasks.filter(task=>['IN_PROGRESS','VOENPRED_PASS','POLITRUK_PASS','PURGING'].includes(task.state));
  if (leased.length>1 || leased.length && ledger.active!==leased[0].id) throw Error('활성 태스크 예약 불일치');
  if (leased.length) return leased[0];
  const done=new Set(ledger.tasks.filter(t=>t.state==='DONE').map(t=>t.id));
  const ready=ledger.tasks.filter(t=>['PENDING','PURGED'].includes(t.state) && ledger.dependencies[t.id].every(id=>done.has(id)));
  return ready.find(task=>!task.requiresApproval) ?? ready[0];
}

export function partialSummary(ledger,audit) {
  const unfinished=new Set(ledger.tasks.filter(t=>!finishedTask(t)).map(t=>t.id));
  return {status:'partial',head:ledger.head,tasks:ledger.tasks.map(task=>{
    if (task.state==='DONE') return {id:task.id,state:task.state,head:task.merged};
    if (task.state===closedState) return {id:task.id,state:task.state,reason:task.closed?.reason};
    if (task.state==='QUARANTINED') {
      const event=task.razborTerminal?.id, saved=audit.events.find(e=>e.id===event);
      const ecn=(saved?.audits ?? []).flatMap(row=>(row.proposals ?? []).map(item=>item.id));
      return {id:task.id,state:task.state,halt_proof:task.halt_proof,reason:task.hold ?? '서킷 브레이커',audit:{event,reports:saved?.audits ?? [],ecn,
        status:saved?.audits?.length ? 'reported' : 'pending'}};
    }
    return {id:task.id,state:'BLOCKED',depends_on:ledger.dependencies[task.id].filter(id=>unfinished.has(id))};
  })};
}
