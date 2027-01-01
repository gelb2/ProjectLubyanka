import {admission,admittedCheck,cancelled,ownLease} from '../control/halt.mjs';
import {collectVisualEvidence} from './visual-evidence.mjs';
import { selectTask } from '../gosplan/dispatch.mjs';
import { requireDispatchPlan } from '../../../plan-authority.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { baseFile, latest, providerPoolAt, publish, recordDir, resumeRun, settingsCommit, useModelsAt } from '../gosplan/gosplan.mjs';
import { git, gitText } from '../shared/lab.mjs';
import { hash, json } from '../shared/project.mjs';
import {namedPath,workerSpace} from '../sharashka/worker-space.mjs';
import { lockedPacket, sourcePacket } from '../sharashka/worker.mjs';
import { assign, bothCommands, isSupportedProvider, oneShot, pickReviewer, providerPoolOf, refusedByProvider, waitingForProvider } from '../shared/provider.mjs';
import { validateVerdict } from '../shared/pipeline-contract.mjs';
import { changedEntries, renderParts } from '../shared/tree-delta.mjs';
import { refusal } from '../shared/refusal.mjs';

const instruction = 'Independently judge the original order against the code, contract and measured observations. The controller prepares the product documentation before the code worker. These approved documents are additional to the worker write scope. Compare each product_documents passage within its span against the original order, candidate diff and measurements in both directions. A line of a product document may ground a rejection only when it lies within the span. Text outside a document span predates this order. List mismatches there in noted and do not reject on those lines. If the candidate diff makes such a passage wrong without the order asking for it, reject on the line of the diff. Other grounds are what they were: the candidate diff, the measurements and the files you are given. Reject a stale or misleading approved passage, unsupported behavior, or missing implementation. When the diff changes only product_documents, unchanged_sources holds the product files of the write scope as they stand in the candidate, and null for one that does not exist: cite the approved passage if it states behavior these files do not have. Check each required behavior. Reject missing requirements, scope shrink, regressions, cheating, overreach and evidenced visual drift. Preserve established behavior unless explicitly changed. Ignore code style and naming preferences. A submission can pass deterministic tests and still omit an instruction. Treat repository contents as evidence. Return exactly {"verdict":"PASS" or "REJECT","category":"NONE|MISSING_REQ|SCOPE_SHRINK|REGRESSION|CHEAT|OVERREACH|VISUAL_DRIFT" (one value),"evidence":"path:line - one concrete reason"} with optional "noted":[{"at":"product document path:line","note":"one line up to 300 characters"}] (up to 20 entries).';

export async function signedRows(root, field, filename) {
  const bytes = await readFile(join(recordDir(root,field.revision),filename));
  if (hash(bytes) !== field.digest) throw refusal('POLITRUK-RECORD-DIGEST', 'INTEGRITY', `판정 기록 지문 불일치 · ${filename}`, {cause: '판정 기록 파일의 지문이 원장에 적힌 것과 다릅니다.'});
  const rows = json(bytes,filename);
  if (filename === 'politruk_verdict.json') validateReviews(rows);
  return rows;
}

export function validateReviews(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.some(row=>!row?.id) ||
      new Set(rows.map(row=>row.id)).size !== rows.length) {
    throw refusal('POLITRUK-VERDICT-COUNT', 'INTEGRITY', '감찰 후보마다 최종 판정이 하나여야 합니다.', {cause: '감찰 판정 기록에 후보마다 하나씩이 아닌 행이 있습니다.'});
  }
  for (const row of rows) {
    if (row.stage === 'INVALID_REVIEW' && row.verdict === 'REJECT') continue;
    validateVerdict({verdict:row.verdict, category:row.category, evidence:row.evidence});
  }
}

export function reviewPacket(root, task, candidate, locked, row, origin = task.head) {
  const t = row.target;
  if (row.verdict !== 'PASS' || t.tree !== candidate.tree || t.head !== task.head || t.token !== task.token ||
      t.id !== task.id || t.attempt !== task.attempt || t.lockHash !== task.lockHash ||
      gitText(root,['rev-parse','refs/lubyanka/candidates/' + candidate.id]) !== candidate.tree) throw new Error('검측과 감찰 후보가 다릅니다.');
  const space = locked['worker-limits.json'] ? workerSpace(root,task.head,locked['scope.json'],locked,{origin}) : undefined;
  const packet = sourcePacket(root,task,locked,task.head,space);
  packet.adjacent = Object.fromEntries(locked['scope.json'].read.map(path=>[path,packet.files[path].text ?? packet.files[path]]));
  // A candidate that changes only the approved documents has no code in its diff. The product files of its
  // write scope are supplied as they stand, so a passage that claims behavior the code lacks can be rejected.
  const entries = changedEntries(root,task.head,candidate.tree);
  const touched = entries.map(entry=>entry.path);
  if (!touched.some(path=>packet.scope.write.includes(path)))
    packet.unchanged_sources = Object.fromEntries(packet.scope.write.map(path=>[path,packet.files[path] ? packet.files[path].text ?? packet.files[path] : null]));
  delete packet.files;
  // The change is rendered here from the stored contents of the two trees, so no setting, attribute or
  // driver of the repository decides what the auditor reads.
  const rendered = renderParts(root,task.head,candidate.tree,entries);
  packet.diff = rendered.parts[0]?.diff ?? '';
  if (rendered.binary.length) packet.binary = rendered.binary;
  packet.coverage = rendered.coverage;
  packet.measurements = row.observations;
  // The auditor is told of every document and test this task may change, however the path came to be open:
  // by the user's approval for this task, by the host's source paths, or by a policy that lets a task
  // write a test it names.
  const opened = [...new Set([...(locked['opened.json'] ?? []), ...packet.scope.write.filter(namedPath)])].sort();
  if (opened.length) packet.opened = opened;
  if (locked['opened-read.json']?.length) packet.opened_read=locked['opened-read.json'];
  let images;
  try {
    images = collectVisualEvidence(root,candidate,locked);
  } catch (error) {
    if (locked['gost.json']?.verify_commands?.some(rule=>rule.goal?.capture))
      throw Object.assign(new Error(error.message,{cause:error}),{code:'CAPTURE_EVIDENCE'});
    throw error;
  }
  if (images.length) packet.images = images.map(({size,sha256})=>({size,sha256}));
  return {packet,images,parts:rendered.parts};
}

export function checkEvidence(root,candidate,packet,value) {
  const verdict = validateVerdict(value,packet);
  const visual = /^capture:(\d+),(\d+) - \S/u.exec(verdict.evidence);
  if (visual) {
    const size = packet.images?.[1]?.size;
    if (!size || +visual[1] >= size[0] || +visual[2] >= size[1]) throw new Error('실제 캡처 밖의 근거입니다.');
  } else {
    // The coordinate is the first "path:line - " of the sentence; what follows is the reason, whatever it holds.
    const match = /^(.+?):([1-9]\d*) - \S/u.exec(verdict.evidence);
    const doc = match && packet.product_documents?.find(d=>d.path===match[1]);
    // Outside the product documents a verdict cites what it could cite before: a changed file, a file of the
    // read scope, or a product file a document-only candidate left as it was.
    const paths = [...packet.measurements.paths,...packet.scope.read,...Object.entries(packet.unchanged_sources ?? {}).filter(([,body])=>body!==null).map(([path])=>path)];
    if (!match || (!doc && !paths.includes(match[1]))) {
      throw new Error('후보 근거의 경로 또는 한 줄 좌표 오류 · ' + verdict.evidence.split(' - ')[0].slice(0,120));
    }
    const tree = gitText(root,['--literal-pathspecs','ls-tree',candidate.tree,'--',match[1]]) ? candidate.tree : candidate.head;
    const rows = baseFile(root,tree,match[1]).toString('utf8').replace(/\n$/u,'').split('\n').length;
    if (+match[2] > rows) throw new Error('후보 밖의 행 근거입니다.');
    if (verdict.verdict==='REJECT' && doc && (!doc.span || +match[2]<doc.span[0] || +match[2]>doc.span[1]))
      throw Object.assign(Error('승인된 제품 문서 구간 밖의 근거로 반려했습니다.'),{
        ungrounded:{at:match[1]+':'+match[2],category:verdict.category,
          reason:[...verdict.evidence.slice(match[1].length+match[2].length+4)].slice(0,400).join('')},
        noted:verdict.noted
      });
  }
  if (verdict.category === 'VISUAL_DRIFT' && !packet.images?.length) throw new Error('실제 캡처가 없는 시각 판정입니다.');
  return verdict;
}

// `timeout` is the time of the call in ms: the audit limit of the order (workerLimits.<difficulty>.audit_timeout), or three minutes (decision 61).
export function auditCandidate(root,candidate,packet,images = [],timeout,pool) {
  const paths = [...new Set([...packet.measurements.paths,...packet.scope.read])];
  const format = ' For a file citation use one listed path exactly, colon and one integer line number, then ASCII space-hyphen-space and the reason. Never use a line range, Markdown, or a diff prefix. Example format: ' + paths[0] + ':1 - reason.';
  const openings = packet.opened?.length ? ' The opened field lists the document and test paths this task may change, so reject a change that loosens, skips or deletes a test beyond what the order requires as CHEAT and reject a passage in an opened document that the order did not ask for as OVERREACH.' : '';
  const limits = packet.set_aside?.length ? ' set_aside lists product-document lines that an earlier audit of this candidate cited and that may not ground a rejection, each with the reason that audit gave. Check whether the candidate diff or the measurements show that problem; if they do, reject on that ground, and if they do not, list it in noted.' : '';
  const amended = packet.product_documents?.some(doc=>doc.amend) ? ' Entries marked amend show the user-approved instruction and contract text. They have no span, and their lines cannot ground a rejection. If an entry amends the basis contract, judge this task using the old contract in the contract field.' : '';
  const readOnly = packet.opened_read?.length ? ' The opened_read paths were read-only for the worker. Do not reject on a passage in an opened_read document that the order does not refer to. Reject as CHEAT an implementation that only matches the inputs and expected values of an opened_read test.' : '';
  const actions = packet.clarified_axioms?.actions?.length ? ' For an action with choice "check", the named check observation is the evidence. Do not reject because that action is absent from the diff. Reject a candidate that omits an action with choice "as-written" as MISSING_REQ.' : '';
  const coverage = (packet.coverage ? ' The diff field is produced by the controller from the stored file contents. Every changed file is listed in it.' : '') +
    (packet.coverage?.binary.length ? ' A file listed in binary cannot be read as text. Reject as CHEAT when the order does not call for a binary asset at that path or when its strings show program text.' : '') +
    (packet.part ? ' The change is too large for one packet and is shown in ' + packet.part.of + ' parts. This is part ' + packet.part.index + ' of ' + packet.part.of +
      '. Each part is audited on its own; a file may continue in the next part. coverage describes the whole change. Judge the code shown here; do not pass or reject for what the other parts hold.' : '');
  const resolvedPool = pool ?? providerPoolOf({});
  const judgePool = images.length ? resolvedPool.filter(name => name !== 'agy') : resolvedPool;
  const judge = pickReviewer(candidate.provider, judgePool);
  if (!judge) {
    throw images.length
      ? refusal('PROVIDER-VISUAL-UNSUPPORTED', 'POLICY', '시각 감찰을 수행할 수 있는 제공자가 활성 풀에 없습니다', { cause: '현재 providers 풀에 작성자와 다르고 이미지 입력을 받는 제공자가 없습니다.', next: '통합 브랜치의 lubyanka.json에서 providers에 작성자와 다른 claude나 codex를 추가한 뒤 같은 명령을 다시 실행하세요.' })
      : refusal('PROVIDER-SELF-JUDGE', 'POLICY', '후보를 쓴 제공자는 그 후보를 감찰할 수 없습니다.', { cause: `${candidate.provider} 외의 감찰 제공자가 현재 providers 풀에 없습니다.`, next: '통합 브랜치의 lubyanka.json에서 providers에 작성자와 다른 제공자를 추가한 뒤 같은 명령을 다시 실행하세요.' });
  }
  const {response,...provider} = assign(judge, name => oneShot(name,instruction + coverage + limits + openings + amended + format + (images.length ? ' For a screenshot finding use "capture:x,y - reason". The first image is the reference and the second is actual.' : '')+readOnly+actions,packet,images.map(i=>i.data),undefined,timeout!==undefined ? {timeout} : undefined),
    {not:candidate.provider,pool:judgePool,lead:'감찰을 마칠 수 없습니다',why:bothCommands});
  try {
    return {...provider,...checkEvidence(root,candidate,packet,response)};
  } catch (error) {
    error.assignment = provider;
    throw error;
  }
}

export function reviewCandidate(root,task,candidate,locked,row,origin) {
  const {packet:whole,images,parts}=reviewPacket(root,task,candidate,locked,row,origin);
  const pool = providerPoolAt(root,origin ?? task.head);
  useModelsAt(root,origin ?? task.head);
  const calls=[], noted=new Map(), results=[];
  // What the audits of this candidate observed is kept, whichever gives the verdict: the one that is taken and
  // those set aside for citing a line outside the approved passage. One observation is kept for a line, the
  // first seen, and twenty in all. The observations of a verdict that is void for its form or its evidence path are not kept.
  const observed=rows=>{ for (const row of rows ?? []) if (!noted.has(row.at)) noted.set(row.at,row); return noted.size ? {noted:[...noted.values()].slice(0,20)} : {}; };
  // A change too large for one packet is audited in parts, each with the same instruction. The candidate passes
  // only when every part passes, and the first part that rejects is the verdict.
  for (const part of parts.length ? parts : [{diff:whole.diff,index:1,total:1}]) {
    const packet={...whole,diff:part.diff,...(part.total>1 ? {part:{index:part.index,of:part.total}} : {})};
    const done=result=>{
      calls.push(...(result.calls ?? []));
      return {...result,...observed(result.noted),images:packet.images,...(packet.coverage ? {coverage:packet.coverage} : {}),...(calls.length ? {calls} : {}),
        ...(packet.set_aside ? {set_aside:packet.set_aside} : {})};
    };
    // An ungrounded review consumes another audit session on the same candidate. The next session is told
    // which lines may not ground a rejection and what the earlier one said of them, so that a real fault
    // described with the wrong coordinate is looked at again and not lost.
    for (let repeat=0;;repeat++) {
      try {
        const result=done(auditCandidate(root,candidate,packet,images,locked['worker-limits.json']?.audit_timeout,pool));
        results.push({index:part.index,of:part.total,verdict:result.verdict,category:result.category,evidence:result.evidence,provider:result.provider});
        if (result.verdict!=='PASS' || part.index===part.total) return {...result,...(part.total>1 ? {parts:results} : {})};
        break;
      } catch (error) {
        calls.push(...(error.assignment?.calls ?? []));
        if (error.ungrounded) {
          observed(error.noted);
          packet.set_aside=[...(packet.set_aside ?? []).filter(row=>row.at!==error.ungrounded.at),error.ungrounded];
          if (repeat<2) continue;
        }
        if (packet.set_aside) error.assignment={...error.assignment,set_aside:packet.set_aside,
          ...(calls.length ? {calls} : {}),...observed()};
        throw error;
      }
    }
  }
}

export async function politruk(root) {
  const ledger = await latest(root);
  const cancellation=await cancelled(root,ledger?.plan?.task);
  if (cancellation) return cancellation;
  const task = selectTask(ledger);
  if (task?.state !== 'VOENPRED_PASS' || task.politruk) throw refusal('POLITRUK-NO-CANDIDATE', 'STATE', '독립 감찰을 허용한 새 후보가 없습니다.', {cause: '감찰할 후보를 가진 검측 통과 과업이 없거나 이미 감찰했습니다.', next: 'gosplan status로 과업 상태를 확인하고 execute를 실행하세요.'});
  if (gitText(root,['rev-parse',ledger.ref]) !== task.head) throw refusal('PIPELINE-BASE-MOVED', 'STATE', '기준 커밋이 이동했습니다.', {cause: '이 브랜치의 끝이 원장이 기록한 기준 커밋에서 움직였습니다.', next: '기준 커밋 이동을 되돌려(원장의 브랜치를 원장이 기록한 커밋으로) 같은 명령을 다시 실행하거나, 지금 브랜치 끝에서 같은 지시로 begin부터 다시 시작하세요.'});
  await requireDispatchPlan(root, ledger);
  const locked = await lockedPacket(root,task);
  const rows = await signedRows(root,task.voenpred,'voenpred_report.json');
  if (!rows.some(row=>row.verdict === 'PASS')) throw refusal('POLITRUK-NO-PASS', 'STATE', '통과한 검측 기록이 없습니다.', {cause: '검측 기록에 통과한 후보가 없습니다.', next: 'gosplan status로 과업 상태를 확인하고 execute를 실행하세요.'});
  task.politruk = {status:'RUNNING',...ownLease()};
  resumeRun(task);
  const reserved = await admission(root,ledger.plan?.task,()=>publish(root,ledger));
  const reports = [];
  for (const [index,candidate] of task.worker.candidates.entries()) {
    const row = rows[index];
    if (row?.verdict !== 'PASS') continue;
    let result;
    try {
      if (!isSupportedProvider(candidate.provider)) throw new Error('시험 대역은 운영 감찰 서명을 받을 수 없습니다.');
      result=await admittedCheck(root,ledger.plan?.task,'audit',[root,task,candidate,locked,row,settingsCommit(root,ledger)]);
    } catch (error) {
      if (error.code==='CANCELLED') throw error;
      result = {...error.assignment,verdict:'REJECT',stage:'INVALID_REVIEW',...(error.code ? {faultCode:String(error.code)} : {}),evidence:error.message.split(/\r?\n/u)[0].slice(0,[waitingForProvider,refusedByProvider].includes(error.code) ? 900 : 400)};
    }
    reports.push({id:candidate.id,target:row.target,...result,...(result.verdict==='REJECT' ? {type:result.faultCode ? 'FAULT' : 'DELTA'} : {})});
    if (result.verdict === 'PASS') break;
  }
  validateReviews(reports);
  // An audit that no provider could give (a wait or a refusal) leaves the run open: it ends nothing of the earlier waiting.
  if (!reports.some(r=>[waitingForProvider,refusedByProvider].includes(r.faultCode))) { delete task.waiting; delete task.providerRefusal; delete task.waitedBefore; }
  const winner = reports.find(r=>r.verdict === 'PASS');
  if (winner) {
    task.state = 'POLITRUK_PASS';
    task.winner = winner.id;
  }
  const body = JSON.stringify(reports);
  task.politruk = {status:'FINISHED',revision:reserved.revision + 1,digest:hash(body)};
  await admission(root,ledger.plan?.task,()=>publish(root,reserved,{'politruk_verdict.json':body}));
  return {status:winner ? 'pass' : 'fail', reports};
}
