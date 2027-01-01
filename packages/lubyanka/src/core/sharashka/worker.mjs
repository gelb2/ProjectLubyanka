import {admission,ownLease} from '../control/halt.mjs';
import { selectTask } from '../gosplan/dispatch.mjs';
import { abortClaim } from './abort-review.mjs';
import { performance } from 'node:perf_hooks';
import {workerSlots,watchSupervisor,drainSlot} from './worker-processes.mjs';
import { budgetError, supervised, requestTurn } from './leash.mjs';
import { workerScope, workerSpace, runWorkerTool, previousPacketDocuments } from './worker-space.mjs';
import { governs } from '../shared/ssot.mjs';
import { declaredDocumentsOnly, emptyAnswerBasis, emptyAnswerOffer } from '../shared/pipeline-contract.mjs';
import { requireDispatchPlan } from '../../../plan-authority.mjs';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { baseFile, damagedRecordNext, latest, providerModelsFor, providerPoolAt, publish, resumeRun, settingsCommit, taskLock } from '../gosplan/gosplan.mjs';
import { changedDocumentSpan, readProductDocument } from '../gosplan/product-documents.mjs';
import { runPacket,command, git, gitText, imageId } from '../shared/lab.mjs';
import { hash, json,stateDir } from '../shared/project.mjs';
import { runGit } from '../shared/git.mjs';
import { providerExecutable, assign, oneShot, providerPoolOf, useProviderModels, withModels, withModelsAsync, otherProvider, takeAnswers, takeCalls, Unavailable, comesBack, providerRefusal, nextFallback, refusedByProvider, waitingForProvider, bothCommands, timedOutWords } from '../shared/provider.mjs';
import { refusal } from '../shared/refusal.mjs';

const instruction = 'Use the approved edits in product_documents as the behavior specification for this order. Treat passages outside the approved edits as prior context. Only change product files. Implement the original order using only the supplied files. Reply with {"status":"PROPOSED","changes":[{"path":"exact writable path","text":"full new UTF-8 file contents"}],"dissent":""}. Use {"path":"...","remove":true} for deletion or {"path":"...","base64":"..."} for binary data. Use {"status":"ABORT","dissent":"one line"} if impossible. Do not claim that your own work passed.';
// Added only where the dispatch decided that an answer with no change is the whole deliverable.
const emptyBasisInstruction = {
  NO_WRITABLE:' This task has no writable file. The controller has already applied the approved text. Reply with {"status":"PROPOSED","changes":[],"dissent":""}.',
  DECLARED:' The user approved this task as documentation only: the approved edits in product_documents are the whole deliverable. Reply with {"status":"PROPOSED","changes":[],"dissent":""} unless a file in scope.write must change for those edits to be true.'
};
const emptyReply = response => response?.status==='PROPOSED' && Array.isArray(response.changes) && response.changes.length===0;
// Added when the other provider cannot give the second opinion and the same provider is asked once more.
const sameProviderNote=' Your previous answer to this same input changed nothing. Confirm that no change is needed by replying with an empty changes array, or reply with the change.';
const amendmentInstruction = ' The controller applies the entries marked amend. These files are read-only. When the basis contract is amended, the contract field holds the version from before this task.';

// A long or multi-line note is recorded as one line. The candidate's files decide its fate.
export const recordedDissent = text => text.replace(/\s+/gu,' ').trim().slice(0,500);

// A task does not carry its ledger's campaign id: the next step says where to read it.
const lockNext = () => damagedRecordNext('<campaign 앞 12자(gosplan status가 보여 줍니다)>');

export async function lockedPacket(root, task) {
  if (hash(JSON.stringify(task.lockHashes)) !== task.lockHash) throw refusal('WORKER-LOCK-DIGEST', 'INTEGRITY', '원장의 잠금 지문이 다릅니다.', {cause: '과업의 잠금 지문 목록이 원장이 적은 잠금 지문과 다릅니다.', next: lockNext()});
  const locked = {};
  for (const [name, digest] of Object.entries(task.lockHashes)) {
    const bytes = await readFile(join(taskLock(root, task), name));
    if (hash(bytes) !== digest) throw refusal('WORKER-LOCKED-FILE', 'INTEGRITY', `봉인한 자료가 바뀌었습니다 · ${name}`, {cause: `봉인한 잠금 파일이 발령 때의 지문과 다릅니다.`, next: lockNext()});
    locked[name] = ['raw_order.txt','orders.md'].includes(name) ? bytes.toString('utf8') : json(bytes, name);
  }
  return locked;
}

function contents(root, tree, path, allowMissing) {
  if (allowMissing && !gitText(root, ['--literal-pathspecs','ls-tree',tree,'--',path])) return null;
  const bytes = baseFile(root, tree, path);
  const text = bytes.toString('utf8');
  return Buffer.from(text).equals(bytes) ? { text } : { base64: bytes.toString('base64') };
}

const amendmentChanged=(root,task,{path,text})=>readProductDocument(root,task.head,path,true)!==text;

export function sourcePacket(root, task, locked, tree = task.head, space) {
  const amended=locked['amended.json'];
  const scope = workerScope(locked['scope.json'],amended);
  const baseline = locked['baseline.json'].baseline;
  const docs = locked['ssot.json'];
  let productDocuments = locked['product-documents.json']?.map(doc=>{
    if (!doc.changed || Object.hasOwn(doc,'span')) return doc;
    const span=changedDocumentSpan(readProductDocument(root,task.head,doc.path),doc.text);
    return span ? {...doc,span} : doc;
  });
  if (amended?.length) productDocuments=[...(productDocuments ?? []),...amended.map(row=>({
    path:row.path,text:row.text,changed:amendmentChanged(root,task,row),amend:true
  }))];
  const documentContent = path => {
    if (space) return space.read(path);
    if (amended?.some(row=>row.path===path)) return contents(root,tree,path,true);
    const doc = docs?.find(d=>d.path===path);
    if (doc) return {text:doc.text};
    if (docs && previousPacketDocuments.test(path) && path!==baseline.contract) {
      throw Error('미등록 문서 입력 · '+path);
    }
    return contents(root,tree,path,scope.write.includes(path));
  };
  const contract = baseline.contract ? amended?.some(row=>row.path===baseline.contract)
    ? contents(root,task.head,baseline.contract,false) : documentContent(baseline.contract) : baseline;
  return { id: task.id, ...(productDocuments ? {product_documents:productDocuments} : {}), ...(locked['clarified_axioms.json'] ? {clarified_axioms:locked['clarified_axioms.json']} : {}), raw_order: locked['raw_order.txt'], gost: locked['gost.json'], scope, contract,
    ...(docs ? {ssot:docs.filter(doc=>[...scope.read,...scope.write].some(path=>governs(doc,path)))} : {}),
    files: Object.fromEntries([...scope.read, ...scope.write].map(path => [path, documentContent(path)])) };
}

export function candidateTree(root, base, scope, changes) {
  if (!Array.isArray(changes) || !changes.length) throw new Error('후보 변경이 비었습니다.');
  const seen = new Set();
  const dir = mkdtempSync(join(tmpdir(), 'lubyanka-worker-index-'));
  function index(args, input) {
    const result = runGit(root, args, { index: join(dir,'index'), input });
    if (result.status !== 0) throw new Error('후보 인덱스 작업 실패 · ' + args[0]);
    return result.stdout.toString().trim();
  }
  try {
    index(['read-tree', base]);
    for (const change of changes) {
      const path = change?.path;
      if (!scope.write.includes(path) || seen.has(path)) throw new Error('쓰기 범위 이탈 또는 중복 · ' + path);
      seen.add(path);
      const keys = Object.keys(change).sort().join(',');
      const prior = gitText(root, ['--literal-pathspecs','ls-tree',base,'--',path]);
      if (keys === 'path,remove' && change.remove === true && prior) {
        index(['--literal-pathspecs','update-index','--force-remove','--',path]);
        continue;
      }
      let bytes;
      if (keys === 'path,text' && typeof change.text === 'string') bytes = Buffer.from(change.text);
      else if (keys === 'base64,path' && typeof change.base64 === 'string') {
        bytes = Buffer.from(change.base64, 'base64');
        if (bytes.toString('base64') !== change.base64) throw new Error('유효하지 않은 base64 · ' + path);
      } else throw new Error('후보 파일 형식 오류 · ' + path);
      const oid = index(['hash-object','-w','--stdin'], bytes);
      index(['update-index','--add','--cacheinfo',prior ? prior.split(' ')[0] : '100644',oid,path]);
    }
    const tree = index(['write-tree']);
    if (tree === gitText(root, ['rev-parse',base + '^{tree}'])) throw new Error('기준과 후보 트리가 같습니다.');
    return tree;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sandbox(root,fixture,packet) {
  const result=runPacket(root,fixture.image,fixture.command,packet);
  if (result.exitCode!==0) throw Error('격리 시험 프로세스 실패');
  return json(result.stdout,'격리 시험 응답');
}

function localCheck(root,space,image,args) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-worker-build-')));
  try {
    space.materialize(dir);
    const result=runPacket(root,image,args,undefined,dir);
    return {exitCode:result.exitCode,output:(result.stdout+result.stderr).slice(-8000)};
  } catch(error) {
    if (!['LAUNCH_FAILED','TARGET_SIGNALED','OUTPUT_LIMIT','TIMEOUT'].includes(error.code)) throw error;
    return {exitCode:null,runtimeCode:error.code,output:error.message.slice(-8000)};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

const toolContract=' For ABORT return exactly {status:"ABORT",abort_reason:"TYPE_IMPOSSIBLE|MISSING_DEPENDENCY|AXIOM_CONFLICT|UNDER_SCOPED" (choose one),blocking_coord:"path:line or axiom ID",minimal_proof:"one line"}. To use the workspace send {"status":"TOOLS","calls":[{"tool":"read","path":"..."},{"tool":"write","change":{"path":"...","text":"..."}} or for a small edit of a large file {"tool":"write","change":{"path":"...","patch":[{"old_text":"exact existing block that occurs once","new_text":"replacement"}]}},{"tool":"build"}]}. Read and write use exact repository paths. Only registered build/lint tools exist. Output PROPOSED with changes, or an empty changes array to submit staged writes. A PROPOSED change may use the same patch form instead of full text.';

const measurementContract = ' An independent verifier measures the candidate after you submit it. In submit_candidate, implement the order using its specified initial or default behavior when supplied, then submit the candidate for measurement. In correct_candidate, use the current candidate and supplied delta. A pending post-submission measurement alone does not prevent a proposal. Report a separate genuine blocker through ABORT.';
const boundActionInstruction = ' In clarified_axioms.actions, entries with choice "check" are checked by the named verifier after submission. Do not perform, simulate or ABORT because of those actions. Edit the files in scope so the named checks pass.';

// The code of a worker run whose final answer wrote outside the scope it was given.
export const outsideScope='OUT_OF_SCOPE';
// The shortest model call a run still makes (the least `model_timeout` a host may set).
const minimumCall=1000;
const firstAssignment='첫 배정을 마칠 수 없습니다';
async function produce({root,fixture,packet,preferred,workspace,modelTimeout,emptyBasis,second,providerModels,providerPool}) {
  useProviderModels({providerModels});
  const pool = providerPool ? providerPoolOf({providers: providerPool}) : providerPoolOf({});
  const startProvider = pool.includes(preferred) ? preferred : pool[0];
  const call=modelTimeout ? {timeout:modelTimeout} : undefined;
  const actions=packet.clarified_axioms?.actions;
  const prompt=instruction+(emptyBasisInstruction[emptyBasis] ?? '')+(packet.product_documents?.some(row=>row.amend) ? amendmentInstruction : '');
  const bound=actions?.some(action=>action.choice==='check') ? boundActionInstruction : '';
  const tools=actions?.some(action=>action.choice==='as-written')
    ? toolContract.replace('path:line or axiom ID','path:line, axiom ID or action ID') : toolContract;
  // An answer that changed nothing is kept as the model wrote it. Where one empty answer is not enough, the
  // other provider is asked once with the same input, and a change from it is the result of this stage.
  async function afterEmpty(first,ask) {
    const empties=[];
    const keep=result=>empties.push({provider:result.provider,...takeAnswers().at(-1)});
    if (!emptyReply(first.response)) { takeAnswers(); return first; }
    keep(first);
    let final=first;
    if (second) {
      const other=otherProvider(first.provider, pool);
      if (other !== first.provider) {
      takeAnswers(); takeCalls();
      // The second opinion has its own turns and its own wall-clock time, not what the first provider left.
      process.send?.({kind:'second'});
      let sameProvider;
      // A provider that will not come back by itself is a refusal that names the cause: no attempt is spent and nothing
      // is recorded against the worker (decision 41).
      const refuse=(who,error)=>providerRefusal(who,error,'둘째 의견을 받을 수 없습니다',undefined,bothCommands);
      try { final=await ask(other); }
      catch (error) {
        if (!(error instanceof Unavailable)) throw error;
        if (!comesBack(error)) throw refuse(other,error);
        // The other provider cannot answer: that does not stop the order. The provider that answered is asked once more.
        sameProvider={provider:first.provider,unavailable:other,code:error.code ?? null,reason:error.message.split('\n')[0].slice(0,300)};
        takeAnswers(); takeCalls();
        process.send?.({kind:'second'});
        // Neither the other provider nor a second answer of this one is a second opinion: the run waits for the other
        // provider. It spends no attempt and puts no blame on the worker (decision 39).
        // The other provider not coming back in time is the one cause a host setting can change: the wait says so, and the count of such waits follows (decision 61).
        const wait=(cause,timedOut=sameProvider.code==='ETIMEDOUT')=>Object.assign(new Error('둘째 의견을 받지 못했습니다 · 다른 제공자 '+other+'가 응답하지 않았고(원인: '+sameProvider.reason+'), 같은 제공자 '+first.provider+'가 '+cause+
          (timedOut ? ' · '+timedOutWords : '')+'. 시도 횟수를 쓰지 않았고 워커 탓으로 기록하지 않았습니다. 다음: 다른 제공자가 돌아오면 execute를 다시 실행하세요. 그러면 다른 제공자에게 둘째 의견을 묻습니다.'),{code:waitingForProvider});
        try { final=await ask(first.provider,sameProviderNote); }
        catch (again) {
          if (!(again instanceof Unavailable)) throw again;
          if (!comesBack(again)) throw refuse(first.provider,again);
          throw wait('다시 응답하지 못했습니다 · '+again.message.split('\n')[0].slice(0,200),sameProvider.code==='ETIMEDOUT' && again.code==='ETIMEDOUT');
        }
        if (emptyReply(final.response)) throw wait('다시 변경 없는 답을 냈습니다');
        empties[0].secondOpinion={...sameProvider,sameProvider:true};
      }
      if (emptyReply(final.response)) keep(final); else takeAnswers();
      final={...final,preferred:first.preferred,calls:[...(first.calls ?? []),...(final.calls ?? [])]};
      }
    }
    return {...final,emptyAnswers:empties};
  }
  if (!workspace) {
    if (fixture) return {provider:'fixture',response:sandbox(root,fixture,packet)};
    takeAnswers();
    const ask=(name,note='')=>{ const {value:r,...record}=withModels(name,()=>oneShot(name,prompt+bound+note,packet,[],undefined,call)); const calls=takeCalls(); return {provider:name,response:r,executable:providerExecutable(name),...record,...(calls.length?{calls}:{})}; };
    return afterEmpty(assign(startProvider,name=>oneShot(name,prompt+bound,packet,[],undefined,call),{pool,lead:firstAssignment,why:bothCommands}),ask);
  }
  async function drive(provider,note='',via) {
    process.send({kind:'checkpoint',provider,changes:[]});
    const space=workerSpace(root,workspace.tree,workspace.locked['scope.json'],workspace.locked,{origin:workspace.origin});
    const files=Object.fromEntries(Object.keys(packet.files).map(path=>[path,space.read(path)]));
    const {protected_paths, verify_commands, ...publicGost}=packet.gost;
    const {snapshots,...publicScope}=packet.scope;
    const input={...packet,gost:publicGost,scope:publicScope,files,tools:['read','write',...Object.keys(space.tools)]};
    // The independent gate runs after submission. Its command and reference stay private.
    if (verify_commands?.some(rule => rule.measurement)) {
      input.measurement_stage = packet.delta ? 'correct_candidate' : 'submit_candidate';
    }
    const exchanges=[];
    for (;;) {
      const remaining=await requestTurn(!fixture);
      input.exchanges=exchanges;
      let response;
      // A call is not given more time than the run has left: one that does not return ends as the provider's timeout
      // (the next provider, then a wait) before the run's own clock ends it (decision 53).
      const room=Number.isFinite(remaining) ? Math.max(1,Math.floor(remaining-Math.min(1000,remaining*0.1))) : undefined;
      // With less than a second left no call can be made: the run used up its own time over calls that all returned.
      if (room!==undefined && room<minimumCall) throw budgetError();
      const callLimit=call?.timeout ?? 180000;
      const timeout=room===undefined ? call?.timeout : Math.min(callLimit,room);
      // A call that does not return in time is the provider's timeout, whether its own limit or the time the run had left
      // cut it (decision 64): the run's own time ends only outside a model call (the supervisor, the check above).
      try { response=fixture ? sandbox(root,fixture,input) : oneShot(provider,prompt+tools+(input.measurement_stage ? measurementContract : '')+bound+note,input,[],undefined,{...call,...via,...(timeout!==undefined ? {timeout} : {})}); }
      catch (error) {
        // A call the provider could not answer is not a turn of the worker (decision 50).
        if (error instanceof Unavailable) process.send({kind:'refund'});
        throw error;
      }
      if (response.status!=='TOOLS') {
        if (response.status==='PROPOSED') {
          if (!Array.isArray(response.changes) || new Set(response.changes.map(c=>c.path)).size!==response.changes.length) throw Error('후보 변경 중복 또는 형식 오류');
          for (const change of response.changes) {
            try { space.write(change); }
            catch (error) {
              // A final answer that writes outside its scope is the worker's own violation: one rejection of the candidate (decision 56).
              if (error?.code==='EACCES' && !(error instanceof Unavailable)) throw Object.assign(Error(outsideScope+' · '+(typeof change?.path==='string' ? change.path.replace(/\s+/gu,' ').slice(0,150) : '(경로 없음)')+' · '+error.message),{code:outsideScope});
              throw error;
            }
          }
          response.changes=space.changes();
        }
        return response;
      }
      if (!Array.isArray(response.calls) || !response.calls.length) throw Error('워커 도구 요청이 비었습니다.');
      // The model has answered: what runs now is the worker's own work, which the run's clock ends as its own.
      process.send({kind:'tools'});
      const results=response.calls.map(call=>runWorkerTool(space,call,args=>localCheck(root,space,workspace.image,args)));
      exchanges.push({calls:response.calls,results});
      process.send({kind:'checkpoint',provider,changes:space.changes()});
    }
  }
  if (fixture) return {provider:'fixture',response:await drive('fixture')};
  takeCalls(); takeAnswers();
  // The next model or provider starts with a fresh budget of turns and time (decision 50).
  const fresh=()=>process.send?.({kind:'second'});
  const run=async (provider,extra,note)=>{ const {value,...record}=await withModelsAsync(provider,(model,via)=>drive(provider,note,via),undefined,fresh); return {preferred:startProvider,provider,...extra,response:value,executable:providerExecutable(provider),...record,calls:takeCalls()}; };
  const ask=(provider,note)=>run(provider,undefined,note);
  let first;
  const tried=[];
  let current=startProvider;
  for (;;) {
    try { first=await run(current,tried.length ? {fallback:tried.at(-1)[1].message} : undefined); break; }
    catch (error) {
      if (!(error instanceof Unavailable)) throw error;
      takeAnswers();
      tried.push([current,error]);
      current=nextFallback(tried,{pool,lead:firstAssignment,why:bothCommands});
      fresh();
    }
  }
  // Outside the fallback above: it asks the other provider, and the same one again when the other cannot answer.
  return afterEmpty(first,ask);
}

function isolatedCall(input) {
  return new Promise((resolve, reject) => {
    const child = new Worker(new URL(import.meta.url), { workerData: input });
    let answer;
    child.once('message', message => { answer = message; });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0 && answer) resolve(answer);
      else reject(new Error('격리 작업자가 응답 없이 종료했습니다.'));
    });
  });
}

if (parentPort && workerData?.kind === 'sharashka') parentPort.postMessage(await produce(workerData));
if (process.argv[2]==='--worker-session' && process.send) {
  // Keep the process group leader alive until its supervisor consumes the reply.
  let ownsGroup=false;
  process.once('disconnect',()=>{if(ownsGroup)process.kill(-process.pid,'SIGKILL');else process.exit(1);});
  process.once('message',async message=>{
    try {
      watchSupervisor(process.env.LUBYANKA_WORKER_SLOT,message.owner);
      ownsGroup=true;
      process.send({kind:'result',value:await produce(message.input)});
    }
    catch (error) { process.send({kind:'error',reason:error.message,code:error.code}); }
  });
}

export async function worker(root, fixturePath) {
  const ledger = await latest(root);
  const task = selectTask(ledger);
  if (task?.state !== 'IN_PROGRESS' || task.worker) throw refusal('WORKER-NO-DISPATCH', 'STATE', '새 워커를 실행할 배차가 없습니다', {cause: '진행 중인 과업이 없거나 이미 워커가 배정됐습니다.', next: 'gosplan status로 상태를 확인하고 execute를 실행하세요.'});
  if (gitText(root,['rev-parse',ledger.ref]) !== task.head) throw refusal('PIPELINE-BASE-MOVED', 'STATE', '기준 커밋이 이동했습니다.', {cause: '이 브랜치의 끝이 원장이 기록한 기준 커밋에서 움직였습니다.', next: '기준 커밋 이동을 되돌려(원장의 브랜치를 원장이 기록한 커밋으로) 같은 명령을 다시 실행하거나, 지금 브랜치 끝에서 같은 지시로 begin부터 다시 시작하세요.'});
  await requireDispatchPlan(root, ledger);
  const locked = await lockedPacket(root, task);
  const fixture = fixturePath ? json(await readFile(fixturePath), '격리 시험 설정') : null;
  const count = locked['scope.json'].candidates ?? 1;
  if (![1,2].includes(count)) throw refusal('WORKER-CANDIDATES', 'INPUT', '허용 후보 수는 1 또는 2입니다.', {cause: '지시 폴더 scope.json의 candidates가 1이나 2가 아닙니다.', next: '지시 폴더의 scope.json에서 candidates를 1이나 2로 고쳐 새 예심으로 발령하세요.'});
  const session = randomUUID();
  const limits=locked['worker-limits.json'];
  const deadline=limits ? performance.now()+limits.wall_clock_timeout : null;
  task.worker = { session, status:'RUNNING', ...ownLease(), candidates: [], ...(limits?{limits,reservedAt:Date.now(),processes:{version:1,slots:count}}:{}) };
  // This run restarts a ledger that waited: the wait ends here, and a run that is alive is no resting ledger (decision 65).
  resumeRun(task);
  const slots=limits?workerSlots(stateDir(root),task.worker,{create:true}):[];
  let reserved;
  try {
    const amended=(locked['amended.json'] ?? []).filter(row=>amendmentChanged(root,task,row));
    const changes=[...(locked['product-documents.json'] ?? []).filter(d=>d.changed),...amended].map(({path,text})=>({path,text}));
    const documented=changes.length ? candidateTree(root,task.head,{write:changes.map(c=>c.path)},changes) : task.head;
    const workingTree = task.patchTree ?? documented;
    const settingsAt = settingsCommit(root,ledger);
    const space = ledger.intakeSeal ? workerSpace(root,workingTree,locked['scope.json'],locked,{origin:settingsAt}) : undefined;
    const packet = sourcePacket(root, task, locked, workingTree, space);
    if (locked['interface-handoff.json']) packet.interface_handoff=locked['interface-handoff.json'];
    if (!task.patchTree && locked['anti_priors.json']) packet.anti_priors = locked['anti_priors.json'];
    if (task.patchReason) packet.delta = task.patchReason;
    const workspace=ledger.intakeSeal ? {tree:workingTree,origin:settingsAt,locked,
      image:locked['checks.json']?.image ?? imageId(root,JSON.parse(baseFile(root,settingsAt,'lubyanka.json')).image)} : undefined;
    // Where the worker may answer with no change at once is decided here. Anywhere else one empty answer is
    // not a candidate: the other provider is asked as well.
    const documentsChanged=packet.product_documents?.some(row=>row?.changed===true) ?? false;
    const writable=packet.scope.write.filter(path=>!changes.some(row=>row.path===path));
    const emptyBasis=emptyAnswerBasis({writable,declared:declaredDocumentsOnly(locked['scope.json'],locked['clarified_axioms.json'],task.id),fixture:Boolean(fixture)});
    const correcting=Boolean(task.patchTree);
    const providerPool = providerPoolAt(root, settingsAt);
    const preferred = task.preferred && providerPool.includes(task.preferred) ? task.preferred : providerPool[0];
    const input = { kind:'sharashka', root, fixture, packet, workspace, preferred, modelTimeout:limits?.model_timeout,
      emptyBasis, second:!fixture && (!emptyBasis || correcting), providerModels:providerModelsFor(root,ledger), providerPool };
    const {running}=await admission(root,ledger.plan?.task,async ()=>{
      reserved=await publish(root,ledger);
      return {running:Promise.allSettled(Array.from({length:count},(_,index)=>limits
        ? supervised(new URL(import.meta.url),input,limits,deadline,slots[index])
        : isolatedCall(input)))};
    });
    const results=await running;
    // A second candidate cannot mask an unresolved shutdown of its sibling.
    await Promise.all(slots.map(drainSlot));
    return await admission(root,ledger.plan?.task,async ()=>{
      task.worker.aborts = ledger.intakeSeal ? [] : results.flatMap(result => {
        const value = result.status === 'fulfilled' && result.value.response;
        return value?.status === 'ABORT' && typeof value.dissent === 'string' && !/[\r\n]/u.test(value.dissent) && value.dissent.length <= 500 ? [value.dissent] : [];
      });
      task.worker.abortClaims=[];
      const errors=[];
      let invalidAbort=false;
      for (const result of results) {
        try {
          if (result.status === 'rejected') throw result.reason;
          const answer = result.value;
          const { response, emptyAnswers, ...assignment } = answer;
          if (emptyAnswers?.length) (task.worker.emptyAnswers ??= []).push(...emptyAnswers);
          if (ledger.intakeSeal && response?.status==='ABORT') {
            let claim;
            try { claim=abortClaim(response); } catch (error) { invalidAbort=true; throw error; }
            task.worker.abortClaims.push({id:randomUUID(),provider:assignment.provider,head:task.head,attempt:task.attempt,lockHash:task.lockHash,claim});
            task.worker.aborts.push(claim.minimal_proof);
            continue;
          }
          if (typeof response?.dissent !== 'string') throw new Error('이견은 문자열로 기록하세요.');
          response.dissent = recordedDissent(response.dissent);
          if (response.status === 'ABORT' && Object.keys(response).sort().join(',') === 'dissent,status') throw new Error('워커가 실행 불가를 반환했습니다.');
          if (response.status !== 'PROPOSED' || Object.keys(response).sort().join(',') !== 'changes,dissent,status') throw new Error('후보 응답 형식 오류');
          // The controller has already written the approved documents into the working tree. A worker that
          // adds nothing to them offers that tree; one that has nothing at all to offer, or nothing to add
          // to a candidate it was told to correct, offers no candidate.
          const noChange = emptyReply(response) ? emptyAnswerOffer({basis:emptyBasis,documentsChanged,correcting,
            providers:emptyAnswers?.length ? emptyAnswers.map(row=>row.provider) : [assignment.provider]}) : undefined;
          const tree = noChange ? workingTree : candidateTree(root, workingTree, packet.scope, response.changes);
          const id = randomUUID();
          git(root, ['update-ref','refs/lubyanka/candidates/' + id,tree,'']);
          task.worker.candidates.push({ id, tree, head:task.head, lockHash:task.lockHash, attempt:task.attempt, ...assignment, dissent:response.dissent, rules:1, ...(noChange ? {noChange} : {}) });
        } catch (error) { errors.push(error); }
      }
      if (errors.length) task.worker.failures=errors.map(error=>error.message);
      if (errors.length && !task.worker.candidates.length && !task.worker.abortClaims.length) {
        if (invalidAbort) task.worker.invalidAbort=true;
        throw errors[0];
      }
      task.worker.status = task.worker.abortClaims.length ? 'ABORT_REVIEW' : 'PROPOSED';
      // The provider answered: a wait or a refusal that came before is over.
      delete task.waiting; delete task.providerRefusal; delete task.waitedBefore;
      await publish(root,reserved);
      return task.worker;
    });
  } catch (error) {
    if (!reserved || error.code==='CANCELLED') throw error;
    task.worker.status = 'FAILED';
    task.worker.error = error.message;
    if (error.code) task.worker.faultCode=String(error.code);
    // Only the two outcomes that keep the run open keep their record; any other failure ends the wait.
    if (![waitingForProvider,refusedByProvider].includes(error.code)) { delete task.waiting; delete task.providerRefusal; delete task.waitedBefore; }
    await admission(root,ledger.plan?.task,()=>publish(root,reserved));
    throw error;
  }
}
