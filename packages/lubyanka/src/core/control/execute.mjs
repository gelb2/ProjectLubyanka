import { closedOutput, finishedTask, partialSummary, selectTask } from '../gosplan/dispatch.mjs';
import { approvedPlan } from '../../../plan-authority.mjs';
import { status as auditStatus, unavailableAudits } from '../razbor/razbor.mjs';
import { command, gitText } from '../shared/lab.mjs';
import { loadState, stateDir } from '../shared/project.mjs';
import { dispatch, latest, legacyMergeRefusal, owedOutput, prepare } from '../gosplan/gosplan.mjs';
import { worker } from '../sharashka/worker.mjs';
import { voenpred } from '../voenpred/voenpred.mjs';
import { politruk } from '../politruk/politruk.mjs';
import {cancelled} from './halt.mjs';
import { completedCampaign, exhaustionNote, recover, retry, settle } from './fallback.mjs';
import { refusal } from '../shared/refusal.mjs';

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

const branchOf=ref=>String(ref ?? '').replace(/^refs\/heads\//u,'');

// References other than the ledger's own branch that hold the ledger end: local branches first, then remote-tracking references. The installed
// hooks let a missing branch be created only at a commit another branch (local or remote-tracking) already holds, so what the hints below
// name depends on whether there is one.
const holdersOf=(root,ledger)=>{ try { return gitText(root,['for-each-ref','--format=%(refname)','--contains',String(ledger.head),'refs/heads','refs/remotes']).split('\n').map(row=>row.trim()).filter(row=>row && row!==ledger.ref && !/^refs\/remotes\/[^/]+\/HEAD$/u.test(row)).map(row=>({remote:row.startsWith('refs/remotes/'),name:row.replace(/^refs\/(heads|remotes)\//u,'')})); } catch { return []; } };
const closeStep=ledger=>'lubyanka ledger <Git 루트> close --campaign ' + String(ledger.campaign).slice(0,12) + ' --reason "<사유>"';
// Why the hooks accept the branch made again from the holder.
const holderSaid=holder=>holder.remote ? '원격 추적 참조 ' + holder.name + '이(가) 원장 끝을 가지고 있어 이 참조에서 다시 만드는 것을 설치된 훅이 받습니다' : '원장 끝을 ' + holder.name + ' 브랜치가 가지고 있어 설치된 훅이 받습니다';
// No reference holds the end. The hooks also take a commit the recorded remote holds under the same branch name, so a fetch comes first.
const fetchStep='원장 끝이 기록된 원격에 있다면 git fetch로 가져온 뒤 execute를 다시 실행하세요(가져온 원격 추적 참조에서 다시 만드는 것을 설치된 훅이 받습니다)';

// The branch is gone (decision 138; decision 139 for a finished ledger and for a remote-tracking holder): it can be made again only at a commit
// another branch holds. A finished ledger is not closed, a new order is given.
function missingNext(root,ledger,name,finished=false) {
  const holder=holdersOf(root,ledger)[0];
  if (holder) return 'git branch ' + name + ' ' + String(ledger.head) + ' 를 실행하고 git switch ' + name + ' 로 옮긴 뒤 execute하세요(' + holderSaid(holder) + ')' + (finished ? '.' : '. 아니면 ' + closeStep(ledger) + '로 원장을 정리하세요.');
  if (finished) return '원장은 모든 과업이 끝났고 끝난 원장은 정리하지 않습니다. 원장 끝을 가진 다른 브랜치도 없습니다. 새 지시는 begin이나 지시 폴더를 지정한 execute로 발령하세요.';
  return '원장 끝을 가진 다른 브랜치가 없습니다. ' + fetchStep + '. 원장을 포기하려면 ' + closeStep(ledger) + '로 원장을 정리하세요.';
}

// The branch ends elsewhere than the ledger (decisions 138, 139). Whenever the branch exists the copy comes first: the hooks make the branch
// again only at a commit another branch holds, and the copy keeps what the branch has beyond the ledger end (hand commits, or the commits of
// a branch that was rewritten). Below the ledger end the end is on no copy of this branch: another branch that holds it, or the close.
function movedNext(root,ledger,name,found) {
  const end=String(ledger.head);
  const is=(ancestor,descendant)=>command('git',['merge-base','--is-ancestor',ancestor,descendant],root).status===0;
  const kind=is(end,found) ? 'above' : is(found,end) ? 'below' : 'diverged';
  const copy='먼저 git branch ' + name + '-hand로 사본을 두세요(설치된 훅은 다른 브랜치가 가진 커밋에서만 브랜치를 다시 만들게 하고, 브랜치 끝의 커밋도 이 사본에 남습니다). ';
  const steps='그 뒤 git switch --detach 와 git branch -D ' + name + ' 와 git branch ' + name + ' ' + end + '를 차례로 실행하고 git switch ' + name + '로 돌아오세요. 설치된 훅은 브랜치를 강제로 옮기는 git branch -f를 받지 않습니다.';
  if (kind==='above') return copy + steps + ' 손 커밋이 그 일을 마친 것이면 ' + closeStep(ledger) + ' --evidence <손 커밋>으로 원장을 정리하세요(정리는 손 커밋을 지우지 않고 브랜치에 남깁니다).';
  const said=kind==='below' ? '브랜치가 원장 끝 아래로 옮겨졌습니다. ' : '브랜치가 원장 끝과 갈라졌습니다. ';
  const holder=holdersOf(root,ledger)[0];
  if (holder) return said + copy + holderSaid(holder) + '. ' + steps + ' 아니면 ' + closeStep(ledger) + '로 원장을 정리하세요(정리는 브랜치의 커밋을 지우지 않습니다).';
  return said + '원장 끝을 가진 다른 브랜치가 없어 되돌릴 수 없습니다. ' + fetchStep + '. 아니면 ' + closeStep(ledger) + '로 원장을 정리하세요(정리는 브랜치의 커밋을 지우지 않습니다).';
}

// Everything the run after a recovery would refuse is checked before the recovery is written, the ledger's branch included: the run needs
// that branch checked out and ending where the ledger ends (decision 134).
async function beforeRecovery(root,ledger) {
  const name=branchOf(ledger.ref);
  const tip=command('git',['rev-parse','--verify','--quiet',ledger.ref+'^{commit}'],root);
  if (tip.status!==0) throw refusal('EXECUTE-LEDGER-BRANCH-MISSING', 'STATE', '원장의 브랜치가 없어 실행을 이어 갈 수 없습니다', { cause: `브랜치 ${name}이(가) 이 저장소에 없습니다. 회수 기록을 쓰지 않았습니다`, next: missingNext(root,ledger,name) });
  const at=command('git',['symbolic-ref','-q','HEAD'],root).stdout.toString().trim();
  if (at!==ledger.ref) throw refusal('EXECUTE-LEDGER-BRANCH-AWAY', 'STATE', '원장의 브랜치에서 실행해야 합니다', { cause: `지금 작업 브랜치는 ${at ? branchOf(at) : '(브랜치 아님)'}이고 원장은 ${name}에 있습니다. 회수 기록을 쓰지 않았습니다`, next: 'git switch ' + name + ' 뒤 execute를 다시 실행하세요.' });
  const found=tip.stdout.toString().trim();
  if (found!==ledger.head) throw refusal('EXECUTE-LEDGER-BRANCH-MOVED', 'STATE', '원장의 브랜치 끝이 원장과 다릅니다', { cause: `브랜치 ${name}의 끝 ${found.slice(0,12)}이 원장 끝 ${String(ledger.head).slice(0,12)}과 다릅니다. 회수 기록을 쓰지 않았습니다`, next: movedNext(root,ledger,name,found) });
  await approvedPlan(root,ledger);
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
    if (!ledger) throw refusal('EXECUTE-NO-ORDERS', 'STATE', '먼저 지시 폴더를 지정하세요.', { cause: '원장이 아직 없습니다.', next: 'lubyanka execute <Git 루트> <지시 폴더>로 지시 폴더를 지정해 다시 실행하세요.' });
    const cancellation=await cancelled(root,ledger.plan?.task);
    if (cancellation) return cancellation;
    const task = selectTask(ledger);
    // A ledger a released version opened is refused, before any worker runs, when its branch cannot pass the merge check (decision 47).
    if (task && task.state!=='QUARANTINED' && !mergeable) {
      const legacy=await legacyMergeRefusal(root,ledger);
      if (legacy) throw new Error(legacy);
      mergeable=true;
    }
    if (!task) {
      // A ledger the user closed from the command line with nothing finished in it is closed, not done (decision 134).
      const closed=closedOutput(ledger);
      if (closed.closed && (!ledger.tasks.some(t=>t.state==='DONE') || (await loadState(stateDir(root))).task!==ledger.plan?.task))
        return {status:'closed',campaign:ledger.campaign,branch:branchOf(ledger.ref),...closed,
          next:'이 원장은 정리되어 끝난 것으로 봅니다. 완료로 보고할 과업이 없습니다. 새 지시는 지시 폴더를 지정해 execute로 발령하세요.'};
      if (ledger.dependencies && ledger.tasks.some(t=>!finishedTask(t))) {
        const summary=partialSummary(ledger,await auditStatus(root));
        const stopped=ledger.tasks.find(t=>t.state==='QUARANTINED');
        return stopped ? {...summary,...await exhaustionNote(root,stopped)} : summary;
      }
      const state = await loadState(stateDir(root));
      const tip = command('git',['rev-parse','--verify','--quiet',ledger.ref+'^{commit}'],root);
      if (tip.status!==0) throw refusal('EXECUTE-LEDGER-BRANCH-UNREADABLE', 'STATE', '원장의 브랜치를 읽을 수 없습니다', { cause: `브랜치 ${branchOf(ledger.ref)}이(가) 이 저장소에 없습니다.`, next: missingNext(root,ledger,branchOf(ledger.ref),true) });
      const head = tip.stdout.toString().trim();
      await completedCampaign(root,state,gitText(root,['rev-parse',head + '^{tree}']),head);
      // An earlier run's post-run audit that no provider could make is told here, with its cause (it is not only in the audit log).
      const unavailable=unavailableAudits(await auditStatus(root).catch(()=>undefined));
      return {status:'done',head,tasks:ledger.tasks.filter(t=>t.state==='DONE').map(t=>({id:t.id,head:t.merged})),...closedOutput(ledger),...await owedOutput(root,ledger),...(unavailable.length ? {post_audit_unavailable:unavailable} : {})};
    }
    if (task.state==='QUARANTINED') return {status:'pending',state:task.state,id:task.id,halt_proof:task.halt_proof,razbor:task.razborTerminal?.id,...await exhaustionNote(root,task)};
    if (task.state==='PURGING' || ['RUNNING','CHECKING_ABORT'].includes(task.worker?.status) || task.politruk?.status === 'RUNNING') {
      // Whatever can refuse the run is checked before the recovery is written: a refusal here leaves the one recovery unspent (decision 125).
      await beforeRecovery(root,ledger);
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
    } else throw refusal('EXECUTE-LEDGER-STATE', 'INTEGRITY', `알 수 없는 원장 상태 · ${task.state}`, { cause: '이 패키지가 모르는 과업 상태가 원장에 있습니다(더 새 패키지의 원장일 수 있습니다).', next: '더 새 패키지로 만든 원장이면 그 패키지로 이어 가세요. 아니면 lubyanka gosplan <Git 루트> status의 출력과 이 문구를 함께 보고하세요.' });
  }
}
