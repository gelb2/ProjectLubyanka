import {protectedPath} from '../shared/ports.mjs';
import { baseFile, providerPoolAt, settingsCommit, useModelsFor } from '../gosplan/gosplan.mjs';
import { overlappingOwedPath } from '../gosplan/owed.mjs';
import { gitText, hostLimitsOf, runLab } from '../shared/lab.mjs';
import { repoPath } from '../shared/pipeline-contract.mjs';
import { hasText } from '../shared/project.mjs';
import { hostAnalysis, sourceImports } from '../../../source-analysis.mjs';
import { assign, bothCommands, isSupportedProvider, oneShot, pickReviewer } from '../shared/provider.mjs';
import { refusal } from '../shared/refusal.mjs';
import { workerScope, workerSpace } from './worker-space.mjs';

const reasons = new Set(['TYPE_IMPOSSIBLE','MISSING_DEPENDENCY','AXIOM_CONFLICT','UNDER_SCOPED']);
const line = value => hasText(value) && value.length<=500 && !/[\r\n\u2028\u2029]/u.test(value);
export function abortClaim(value) {
  if (Object.keys(value ?? {}).sort().join(',')!=='abort_reason,blocking_coord,minimal_proof,status' ||
      value.status!=='ABORT' || !reasons.has(value.abort_reason) || !line(value.blocking_coord) || !line(value.minimal_proof)) throw Error('구조화한 ABORT 근거가 필요합니다.');
  return {abort_reason:value.abort_reason,blocking_coord:value.blocking_coord,minimal_proof:value.minimal_proof};
}

function coordinate(root,task,locked,claim,space) {
  const match=/^(.+):([1-9]\d*)$/u.exec(claim.blocking_coord);
  if (match && repoPath(match[1]) && gitText(root,['--literal-pathspecs','ls-tree',task.head,'--',match[1]])) {
    try { space.read(match[1]); } catch { return {missing:true}; }
    const doc=(locked['ssot.json'] ?? []).find(row=>row.path===match[1]);
    if (doc && (+match[2]<doc.start || +match[2]>doc.end)) return {missing:true};
    const text=baseFile(root,task.head,match[1]).toString().replace(/\n$/u,'').split(/\r?\n/u);
    if (+match[2]<=text.length) return {path:match[1],line:+match[2],source:text[+match[2]-1]};
  }
  const axioms=locked['clarified_axioms.json'];
  const action=axioms.actions?.find(row=>row.id===claim.blocking_coord);
  if (action) return {action};
  const entry=Object.values(axioms.axes).flat().find(row=>row.id===claim.blocking_coord || row.question===claim.blocking_coord);
  if (entry) return {axiom:entry,decision:axioms.decisions.find(d=>d.id===entry.question)};
  return {missing:true};
}

export const abortInstruction = actions => 'Fresh read-only auditor. Judge if the reported obstacle actually makes this order impossible under the sealed scope. Missing coordinates, alternatives and requirement conflicts matter. Return only {"verdict":"VALID_ABORT" or "FAKE_ABORT","coord":"the exact blocking_coord","evidence":"one concrete independently supported reason"}. This does not approve a code candidate.'+
  (actions?.some(row=>row.choice==='check') ? ' A claim whose only ground is that an action bound to a check cannot be performed is FAKE_ABORT whatever its coordinate.' : '');

export function assessAbort(root,ledger,task,locked,claim,provider) {
  const sealedScope=locked['scope.json'];
  const scope=workerScope(sealedScope,locked['amended.json']);
  const space=workerSpace(root,task.head,sealedScope,locked,{origin:settingsCommit(root,ledger)});
  const coord=coordinate(root,task,locked,claim,space);
  if (coord.action?.choice==='check') return {verdict:'FAKE_ABORT',coord:claim.blocking_coord,
    evidence:'사용자가 검사 '+coord.action.check+'에 묶은 행위입니다'};
  const packet={order:locked['raw_order.txt'],claim,coordinate:coord,scope,contract:locked['baseline.json'].baseline,
    axioms:locked['clarified_axioms.json'],constraints:locked['gost.json'].method_locks,dependencies:[]};
  if (packet.contract.contract) packet.contract=baseFile(root,task.head,packet.contract.contract).toString();
  if (claim.abort_reason==='UNDER_SCOPED' && coord.path && !scope.write.includes(coord.path) &&
      !task.expandedScope && !locked['gost.json'].protected_paths.some(p=>protectedPath(p,coord.path)) &&
      !scope.intentional_constraints.some(q=>q.includes(coord.path)) && !scope.snapshots.includes(coord.path)) {
    for (const from of scope.write) {
      if (!gitText(root,['--literal-pathspecs','ls-tree',task.head,'--',from])) continue;
      const imports=sourceImports(root,task.head,from,settingsCommit(root,ledger));
      for (const edge of imports.edges.filter(e=>e.to===coord.path)) packet.dependencies.push({from,...edge});
    }
    if (packet.dependencies.length) {
      let proof=hostAnalysis(root,settingsCommit(root,ledger),'scopeProof',{...packet,tree:task.head});
      const checks=locked['checks.json'];
      if (proof===undefined && checks?.build) {
        const run=runLab(root,task.head,checks.image,checks.build,undefined,hostLimitsOf(checks));
        const location=coord.path+':'+coord.line;
        const diagnostic=(run.stderr+'\n'+run.stdout).split(/\r?\n/u).find(row=>{
          const text=row.trim().replace(/^\.\//u,'');
          return text.startsWith(location+':');
        });
        if (run.exitCode!==0 && diagnostic) proof={required:true,path:coord.path,...packet.dependencies[0],evidence:diagnostic.slice(0,500)};
      }
      if (space.expandable(coord.path) && proof?.required===true && proof.path===coord.path &&
          packet.dependencies.some(edge=>edge.from===proof.from && edge.line===proof.line) && line(proof.evidence) &&
          !overlappingOwedPath(ledger.owed, [coord.path])) {
        return {verdict:'EXPAND',path:coord.path,evidence:proof.evidence,edge:{from:proof.from,line:proof.line}};
      }
    }
  }
  const checks=hostAnalysis(root,settingsCommit(root,ledger),'abortProof',{...packet,tree:task.head});
  if (checks!==undefined) packet.independentProof=checks;
  const instruction=abortInstruction(locked['clarified_axioms.json'].actions);
  useModelsFor(root,ledger);
  const pool = providerPoolAt(root, settingsCommit(root, ledger));
  const preferred = isSupportedProvider(provider) ? pickReviewer(provider, pool) : (pool.includes('claude') ? 'claude' : pool[0]);
  if (!preferred) throw refusal('PROVIDER-SELF-JUDGE', 'POLICY', '후보를 쓴 제공자는 그 후보를 감찰할 수 없습니다.', { cause: `${provider} 외의 감찰 제공자가 현재 providers 풀에 없습니다.`, next: '통합 브랜치의 lubyanka.json에서 providers에 작성자와 다른 제공자를 추가한 뒤 같은 명령을 다시 실행하세요.' });
  const {response,...assignment}=assign(preferred,name=>oneShot(name,instruction,packet,[],undefined,locked['worker-limits.json']?.audit_timeout!==undefined ? {timeout:locked['worker-limits.json'].audit_timeout} : undefined),{not:provider,pool,lead:'실행 불가 심사를 마칠 수 없습니다',why:bothCommands});
  if (Object.keys(response ?? {}).sort().join(',')!=='coord,evidence,verdict' || !['VALID_ABORT','FAKE_ABORT'].includes(response.verdict) ||
      response.coord!==claim.blocking_coord || !line(response.evidence) || response.verdict==='VALID_ABORT' && coord.missing) throw Error('항명 감찰의 좌표·판정·근거가 유효하지 않습니다.');
  return {...assignment,...response};
}
