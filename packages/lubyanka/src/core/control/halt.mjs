import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {recordDir,taskLock} from '../shared/ledger-paths.mjs';
import {hash} from '../shared/project.mjs';

export const limits = Object.freeze({version:1, corrections:3, purges:3});
const invalid = () => Error('ILLEGAL_HALT · 현재 과업과 일치하는 독립 정지 증명이 필요합니다.');

export function recordDecision(ledger,task,action,details,files) {
  const revision=ledger.revision+1;
  const event={campaign:ledger.campaign,inputRevision:ledger.inputRevision,id:task.id,head:task.head,
    attempt:task.attempt,lockHash:task.lockHash,session:task.worker?.session,revision,action,...details};
  const body=JSON.stringify(event);
  files['control-event.json']=body;
  const ref={revision,digest:hash(body),action};
  (task.decisions ??= []).push(ref);
  return ref;
}

async function verifyOrigin(root,ledger,event,previousRefs) {
  const before=JSON.parse(await readFile(join(recordDir(root,event.revision-1),'ledger.json')));
  const task=before.tasks.find(row=>row.id===event.id);
  if (before.campaign!==ledger.campaign || before.inputRevision!==ledger.inputRevision ||
      !task || task.attempt!==event.attempt || task.lockHash!==event.lockHash || task.head!==event.head ||
      task.worker?.session!==event.session || !isDeepStrictEqual(task.decisions ?? [],previousRefs)) throw invalid();
  if (event.reportHash) {
    const [source,file]=task.mergeCheck ? [task.mergeCheck,'merge_check.json'] :
      task.politruk?.digest ? [task.politruk,'politruk_verdict.json'] : [task.voenpred,'voenpred_report.json'];
    if (!source) throw invalid();
    const body=await readFile(join(recordDir(root,source.revision),file));
    if (hash(body)!==source.digest) throw invalid();
    const report=[JSON.parse(body)].flat().find(row=>hash(JSON.stringify(row))===event.reportHash);
    if (report?.verdict!=='REJECT' || report.target.tree!==event.tree || report.target.id!==task.id ||
        report.target.lockHash!==task.lockHash || report.target.token!==task.token || report.target.head!==task.head ||
        report.target.attempt!==task.attempt || !task.worker.candidates.some(candidate=>candidate.tree===event.tree)) throw invalid();
    if (event.action==='FAULT' && (report.type!=='FAULT' || report.faultCode!==event.code)) throw invalid();
    if (['CORRECT','EXHAUSTED'].includes(event.action) && !(report.delta || report.localBuild)) throw invalid();
  } else if (['EXHAUSTED','CORRECT'].includes(event.action)) throw invalid();
  else if (event.action==='FAULT') {
    const lease=task.politruk?.status==='RUNNING' ? task.politruk : task.worker;
    const orphaned=event.code==='ESRCH' && Number.isSafeInteger(event.pid) && event.pid===lease.pid;
    if (!orphaned && (task.worker.status!=='FAILED' || task.worker.faultCode!==event.code)) throw invalid();
  }
  if (event.action==='PURGE' && !event.prior?.refutation_evidence) throw invalid();
}

async function eventsFor(root,ledger,task,files) {
  const events=[];
  let last=ledger.inputRevision;
  for (const ref of task.decisions ?? []) {
    if (!Number.isSafeInteger(ref.revision) || ref.revision<=last || ref.revision>ledger.revision+(files?1:0)) throw invalid();
    const body=files && ref.revision===ledger.revision+1 ? files['control-event.json'] :
      await readFile(join(recordDir(root,ref.revision),'control-event.json'));
    if (!body || hash(body)!==ref.digest) throw invalid();
    const event=JSON.parse(body);
    if (event.action!==ref.action || event.id!==task.id || event.campaign!==ledger.campaign || event.inputRevision!==ledger.inputRevision ||
        event.revision!==ref.revision || !event.session) throw invalid();
    await verifyOrigin(root,ledger,event,task.decisions.slice(0,events.length));
    events.push(event);
    last=ref.revision;
  }
  return events;
}

export async function makeHaltProof(root,ledger,task,reason,files) {
  const budget=await readFile(join(taskLock(root,task),'retry-budget.json'));
  if (hash(budget)!==task.lockHashes['retry-budget.json'] || hash(JSON.stringify(task.lockHashes))!==task.lockHash ||
      !isDeepStrictEqual(JSON.parse(budget),limits)) throw invalid();
  const events=await eventsFor(root,ledger,task,files);
  const event=events.at(-1);
  if (!event || event.attempt!==task.attempt || event.head!==task.head || event.lockHash!==task.lockHash) throw invalid();
  if (reason==='CORRECTIONS_EXHAUSTED' || reason==='PURGES_EXHAUSTED') {
    const local=reason==='CORRECTIONS_EXHAUSTED';
    const uses=events.filter(row=>row.action===(local?'CORRECT':'PURGE'));
    if (uses.length!==(local?limits.corrections:limits.purges) ||
        new Set(uses.map(row=>row.session)).size!==uses.length ||
        (local ? event.action!=='EXHAUSTED' || uses.some(row=>row.session===event.session) : event.action!=='PURGE')) throw invalid();
  } else if (reason==='VALID_ABORT') {
    if (event.action!=='ABORT') throw invalid();
    const ref=task.abortReviews?.at(-1);
    if (ref?.revision!==event.revision) throw invalid();
    const body=files?.['abort-review.json'] ?? await readFile(join(recordDir(root,ref.revision),'abort-review.json'));
    if (hash(body)!==ref.digest) throw invalid();
    const audit=JSON.parse(body);
    if (audit.task!==task.id || audit.head!==task.head || audit.attempt!==task.attempt ||
        audit.lockHash!==task.lockHash || !audit.results.some(r=>r.verdict==='VALID_ABORT' && r.coord===event.coord && r.evidence &&
          task.worker.abortClaims.some(c=>c.id===r.id && c.claim.blocking_coord===r.coord))) throw invalid();
  } else if (reason==='RUNTIME_FAULT') {
    if (event.action!=='FAULT' || typeof event.code!=='string' || !event.code.length) throw invalid();
  } else throw invalid();
  return {type:'FAULT',reason,task:task.id,campaign:ledger.campaign,attempt:task.attempt,head:task.head,
    lockHash:task.lockHash,tree:event.tree ?? null,evidence:task.decisions.at(-1)};
}

export async function validateHalts(root,ledger) {
  for (const task of ledger.tasks.filter(row=>row.state==='QUARANTINED')) {
    const proof=task.halt_proof;
    if (!proof || !isDeepStrictEqual(proof,await makeHaltProof(root,ledger,task,proof.reason))) throw invalid();
  }
}
