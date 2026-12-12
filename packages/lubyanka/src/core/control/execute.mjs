import { closedOutput, finishedTask, partialSummary, selectTask } from '../gosplan/dispatch.mjs';
import { approvedPlan } from '../../../plan-authority.mjs';
import { status as auditStatus, unavailableAudits } from '../razbor/razbor.mjs';
import { gitText } from '../shared/lab.mjs';
import { loadState, stateDir } from '../shared/project.mjs';
import { dispatch, latest, legacyMergeRefusal, owedOutput, prepare } from '../gosplan/gosplan.mjs';
import { worker } from '../sharashka/worker.mjs';
import { voenpred } from '../voenpred/voenpred.mjs';
import { politruk } from '../politruk/politruk.mjs';
import {cancelled} from './halt.mjs';
import { completedCampaign, exhaustionNote, recover, retry, settle } from './fallback.mjs';

// The warnings of prepare, dispatch and settle (an older task's settings, a forgeable measurement) reach the output.
export async function execute(root, control) {
  const warnings = [];
  let result;
  try { result = await executeLoop(root, control, warnings); }
  catch (error) {
    // A stage that refuses does not take the warnings of the stages before it along.
    if (warnings.length && error && typeof error === 'object') error.warnings = [...new Set([...(error.warnings ?? []), ...warnings])];
    throw error;
  }
  const all = [...new Set([...(result?.warnings ?? []), ...warnings])];
  return all.length && result && typeof result === 'object' ? { ...result, warnings: all } : result;
}

async function executeLoop(root, control, warnings) {
  if (control) {
    const state=await loadState(stateDir(root));
    const cancellation=await cancelled(root,state.task);
    if (cancellation) return cancellation;
    await latest(root,{repairInvalidStop:true});
    await prepare(root,control,false,warnings);
  }
  let mergeable=false;
  for (;;) {
    const ledger = await latest(root,{repairInvalidStop:true});
    if (!ledger) throw new Error('먼저 지시 폴더를 지정하세요.');
    const cancellation=await cancelled(root,ledger.plan?.task);
    if (cancellation) return cancellation;
    const task = selectTask(ledger);
    // A ledger a released version opened is refused, before any worker runs, when its branch cannot pass the merge check (decision 47).
    if (task && task.state!=='QUARANTINED' && !mergeable) {
      const refusal=await legacyMergeRefusal(root,ledger);
      if (refusal) throw new Error(refusal);
      mergeable=true;
    }
    if (!task) {
      // A ledger the user closed from the command line is not this work copy's task when another task holds the state: nothing here to finish.
      const closed=closedOutput(ledger);
      if (closed.closed && (await loadState(stateDir(root))).task!==ledger.plan?.task)
        return {status:'closed',campaign:ledger.campaign,branch:String(ledger.ref).replace(/^refs\/heads\//u,''),...closed,
          next:'이 원장은 정리되어 끝난 것으로 봅니다. 새 지시는 지시 폴더를 지정해 execute로 발령하세요.'};
      if (ledger.dependencies && ledger.tasks.some(t=>!finishedTask(t))) {
        const summary=partialSummary(ledger,await auditStatus(root));
        const stopped=ledger.tasks.find(t=>t.state==='QUARANTINED');
        return stopped ? {...summary,...await exhaustionNote(root,stopped)} : summary;
      }
      const state = await loadState(stateDir(root));
      const head = gitText(root,['rev-parse',ledger.ref]);
      await completedCampaign(root,state,gitText(root,['rev-parse',head + '^{tree}']),head);
      // An earlier run's post-run audit that no provider could make is told here, with its cause (it is not only in the audit log).
      const unavailable=unavailableAudits(await auditStatus(root).catch(()=>undefined));
      return {status:'done',head,tasks:ledger.tasks.filter(t=>t.state==='DONE').map(t=>({id:t.id,head:t.merged})),...closedOutput(ledger),...await owedOutput(root,ledger),...(unavailable.length ? {post_audit_unavailable:unavailable} : {})};
    }
    if (task.state==='QUARANTINED') return {status:'pending',state:task.state,id:task.id,halt_proof:task.halt_proof,razbor:task.razborTerminal?.id,...await exhaustionNote(root,task)};
    if (task.state==='PURGING' || ['RUNNING','CHECKING_ABORT'].includes(task.worker?.status) || task.politruk?.status === 'RUNNING') {
      // Whatever can refuse the run is checked before the recovery is written: a refusal here leaves the one recovery unspent (decision 125).
      await approvedPlan(root,ledger);
      const recovered=await recover(root);
      warnings.push(...(recovered.warnings ?? []));
      if (recovered.status==='pending' && recovered.state!=='QUARANTINED') return recovered;
      continue;
    }
    if (task.worker?.status === 'ABORT_REVIEW') {
      const judgment=await retry(root);
      if (judgment.status==='pending' && judgment.state!=='QUARANTINED') return judgment;
      continue;
    }
    if (task.worker?.status === 'FAILED') {
      const result = await retry(root);
      if (result.status === 'pending' && result.state!=='QUARANTINED') return result;
      continue;
    }
    if (['PENDING','PURGED'].includes(task.state)) warnings.push(...(await dispatch(root)).warnings ?? []);
    else if (task.state === 'IN_PROGRESS' && !task.worker) {
      try { await worker(root); }
      catch (error) {
        if (error.code==='CANCELLED') return error.receipt;
        const after = await latest(root);
        if (after.tasks.find(t=>t.id===task.id)?.worker?.status !== 'FAILED') throw error;
        const result = await retry(root);
        if (result.status === 'pending' && result.state!=='QUARANTINED') return result;
        continue;
      }
    } else if (task.state === 'IN_PROGRESS' && !task.voenpred) await voenpred(root);
    else if (task.state === 'VOENPRED_PASS' && !task.politruk) await politruk(root);
    else if (task.state === 'POLITRUK_PASS') {
      const result = await settle(root,'integrate',undefined,warnings);
      if (result.status === 'pending' && result.state!=='QUARANTINED') return result;
    } else if (['IN_PROGRESS','VOENPRED_PASS'].includes(task.state)) {
      const result = await retry(root);
      if (result.status === 'pending' && result.state!=='QUARANTINED') return result;
    } else throw new Error('알 수 없는 원장 상태 · ' + task.state);
  }
}
