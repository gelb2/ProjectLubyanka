import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { baseFile, controllerDir, recordDir } from '../../../gosplan.mjs';
import { gitText } from '../shared/lab.mjs';
import { hash } from '../shared/project.mjs';
import { additions, changedEntries, renderChanges } from '../shared/tree-delta.mjs';
import { lockedPacket } from '../../../worker.mjs';
import { governs } from '../../../ssot.mjs';

export const auditDir = root => join(controllerDir(root),'..','razbor');
// A task the user closed from the command line is a case of the post-run audit too, once a run of it was locked (decision 134).
const terminal = task => ['DONE','QUARANTINED'].includes(task.state) || (task.state==='USER_CLOSED' && Boolean(task.lockRevision));

function candidateProof(root, c, scope, files) {
  const entries = changedEntries(root,c.head,c.tree);
  const paths = entries.map(entry=>entry.path);
  const coords = {};
  for (const path of new Set([...paths,...scope.read])) {
    const tree = gitText(root,['--literal-pathspecs','ls-tree',c.tree,'--',path]) ? c.tree : c.head;
    const bytes = baseFile(root,tree,path);
    const text = bytes.toString('utf8');
    if (bytes.length && Buffer.from(text).equals(bytes) && !bytes.includes(0)) {
      const digest=hash(bytes);
      if (files) files['audit-blobs/'+digest]=bytes;
      coords[path] = {digest,lines:text.replace(/\n$/u,'').split('\n').length};
    }
  }
  const diff = renderChanges(root,c.head,c.tree,entries).diff;
  const added = entries.flatMap(entry=>additions(root,entry)).map(({path,line,text})=>({path,line,text}));
  return {id:c.id, tree:c.tree, paths, coords, diff, additions:added, dissent:c.dissent};
}

// Attach evidence to the same immutable revision that first observes it.
export async function sealRevision(root, ledger, files) {
  const revision = ledger.revision + 1;
  let wake = false;
  for (const task of ledger.tasks) {
    if (task.razborTerminal || (!task.lockRevision && !terminal(task))) continue;
    const history = task.razborHistory ??= [];
    const session = task.worker?.session;
    const fresh = session && task.worker.status !== 'RUNNING' && !history.some(e=>e.session === session);
    const machine = task.voenpred?.revision === revision;
    const review = task.politruk?.revision === revision;
    const finalCheck = task.mergeCheck?.revision === revision;
    const dispatch=task.lockRevision===revision && task.state==='IN_PROGRESS';
    if (fresh || machine || review || finalCheck || dispatch) {
      const filename = 'razbor-' + task.id + '.json';
      const evidence = {attempt:task.attempt, token:task.token, revision, head:task.head, lockRevision:task.lockRevision};
      try {
        if (dispatch) {
          const scope=JSON.parse(files['lock/'+task.id+'/scope.json']);
          const paths=[...scope.read,...scope.write].filter(path=>gitText(root,['--literal-pathspecs','ls-tree',task.head,'--',path]));
          evidence.baseline=true;
          evidence.candidates=[candidateProof(root,{id:'baseline',head:task.head,tree:task.head},{read:paths},files)];
        }
        if (fresh) {
          const locked = await lockedPacket(root,task);
          evidence.candidates = task.worker.candidates.map(c=>candidateProof(root,c,locked['scope.json'],files));
          evidence.aborts = task.worker.aborts ?? [];
        }
        evidence.reports = [];
        for (const [active,field,name] of [[machine,'voenpred','voenpred_report.json'],[review,'politruk','politruk_verdict.json'],[finalCheck,'mergeCheck','merge_check.json']]) {
          if (!active) continue;
          if (hash(files[name]) !== task[field].digest) throw Error('판정 지문 불일치');
          for (const [i,row] of [JSON.parse(files[name])].flat().entries()) {
            const candidate = row.id ?? (finalCheck ? task.winner : task.worker.candidates[i]?.id);
            if (!candidate || !task.worker.candidates.some(c=>c.id===candidate && c.tree===row.target.tree)) throw Error('판정 후보 불일치');
            evidence.reports.push({ref:[ledger.inputRevision,task.id,revision,field,i].join('/'),candidate,...row});
          }
        }
      } catch (error) { evidence.error = error.message; }
      const body = JSON.stringify(evidence);
      files[filename] = body;
      history.push({revision,filename,digest:hash(body),...(fresh ? {session} : {})});
    }
    if (terminal(task)) {
      task.razborTerminal = {id:hash(JSON.stringify([ledger.campaign,ledger.inputRevision,ledger.plan?.task,task.id,revision])),
        revision, inputRevision:ledger.inputRevision, campaign:ledger.campaign, plan:ledger.plan?.task};
      wake = true;
    }
  }
  return wake;
}

export function wakeDrain(root,terminalEvent=false) {
  if (!existsSync(join(auditDir(root),'control.json'))) return;
  if (!terminalEvent) {
    const pointer=join(auditDir(root),'cursor.json');
    if (existsSync(pointer)) {
      try {
        const cursor=JSON.parse(readFileSync(pointer));
        if (Date.now()<cursor.nextCheck) return;
      } catch (error) { if (!(error instanceof SyntaxError) && error.code!=='ENOENT') throw error; }
    }
  }
  const child = spawn(process.execPath,[fileURLToPath(new URL('../../../managed.mjs',import.meta.url)),'_razbor_drain',root],
    {cwd:root, stdio:'ignore',detached:true});
  child.on('error',()=>{/* The durable terminal entry is picked up by the next drain. */});
  child.unref();
}

export async function terminalPacket(root, task) {
  const locked = await lockedPacket(root,task);
  const attempts = [];
  for (const ref of task.razborHistory ?? []) {
    const body = await readFile(join(recordDir(root,ref.revision),ref.filename));
    if (hash(body) !== ref.digest) throw Error('감사 증거 지문 불일치');
    const item = JSON.parse(body);
    if (item.error) throw Error(item.error);
    const checked=new Set();
    for (const candidate of item.candidates ?? []) for (const coord of Object.values(candidate.coords)) {
      if (checked.has(coord.digest)) continue;
      const blob=await readFile(join(recordDir(root,ref.revision),'audit-blobs',coord.digest));
      if (hash(blob)!==coord.digest || blob.toString('utf8').replace(/\n$/u,'').split('\n').length!==coord.lines) throw Error('후보 줄 근거 원본 불일치');
      checked.add(coord.digest);
    }
    attempts.push(item);
  }
  if (!attempts.some(a=>a.attempt===task.attempt)) {
    const scope=locked['scope.json'];
    const tracked=[...scope.read,...scope.write].filter(path=>gitText(root,['--literal-pathspecs','ls-tree',task.head,'--',path]));
    const baseline=candidateProof(root,{id:'baseline',head:task.head,tree:task.head},{read:tracked});
    attempts.push({attempt:task.attempt,head:task.head,reports:[],candidates:[baseline],baseline:true});
  }
  for (const decision of task.decisions ?? []) {
    const bytes=await readFile(join(recordDir(root,decision.revision),'control-event.json'));
    if (hash(bytes)!==decision.digest) throw Error('재시도 사건 지문 불일치');
    const event=JSON.parse(bytes);
    if (event.id!==task.id || event.action!==decision.action || event.revision!==decision.revision)
      throw Error('재시도 사건의 과업 또는 판본 불일치');
    attempts.push({attempt:event.attempt,head:event.head,revision:event.revision,session:event.session,
      decision:event.action,code:event.code,tree:event.tree,reports:[]});
  }
  const candidates = attempts.filter(a=>!a.baseline).flatMap(row=>row.candidates ?? []);
  const reports = attempts.flatMap(row=>row.reports);
  for (const report of reports) {
    if (!candidates.some(c=>c.id===report.candidate)) throw Error('봉인된 후보 누락');
  }
  if (task.state === 'DONE' && (!candidates.some(c=>c.id===task.winner) ||
      !['voenpred','politruk','mergeCheck'].every(stage=>reports.some(r=>r.ref.split('/')[3]===stage && r.candidate===task.winner && r.verdict==='PASS')))) throw Error('완료 후보의 검측·감찰·병합 증거 누락');
  let priors = locked['anti_priors.json'] ?? [];
  if (task.priorRecord) {
    const bytes = await readFile(join(recordDir(root,task.priorRecord.revision),'anti_priors.json'));
    if (hash(bytes) !== task.priorRecord.digest) throw Error('폐기 근거 지문 불일치');
    priors = JSON.parse(bytes);
  }
  const docs = locked['ssot.json'] ?? [];
  const seenAttempts=new Set(attempts.map(a=>a.attempt));
  if (Array.from({length:task.attempt},(_,i)=>i+1).some(n=>!seenAttempts.has(n))) throw Error('이전 시도 감사 증거 누락');
  const touched = [...new Set(candidates.flatMap(c=>c.paths))];
  const relevant = docs.filter(doc=>[...touched,...locked['scope.json'].read,...locked['scope.json'].write].some(path=>governs(doc,path)));
  const dissent = [...candidates.map(c=>c.dissent),...attempts.flatMap(a=>a.aborts ?? [])].filter(Boolean);
  return {event:task.razborTerminal,task_id:task.id,state:task.state,halt_proof:task.halt_proof,decisions:task.decisions,reason:task.hold,head:task.head,merged:task.merged,
    order:locked['raw_order.txt'],scope:locked['scope.json'],gost:locked['gost.json'],docs:relevant,anti_priors:priors,
    dissent,attempts,governed:docs.some(doc=>touched.some(path=>governs(doc,path))), simple:candidates.length===1,
    missing_stages:['voenpred','politruk'].filter(stage=>!reports.some(r=>r.ref.split('/')[3]===stage))};
}

export function trigger(packet) {
  if (packet.attempts?.some(row=>['RECOVER','REMEASURE'].includes(row.decision))) return 'AUDIT';
  if (packet.state==='QUARANTINED' || packet.state==='USER_CLOSED' || packet.anti_priors.length || packet.dissent.length || packet.governed) return 'AUDIT';
  return packet.simple ? 'SKIPPED' : 'UNCLASSIFIED';
}
