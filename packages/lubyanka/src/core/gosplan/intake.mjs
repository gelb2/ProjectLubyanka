import {cancelled,withProjectLock} from '../control/halt.mjs';
import {amendmentInstruction,documentEdits,documentInstruction,expectedDocumentPaths,expectedDocumentsInstruction,documentTargets,readProductDocument} from './product-documents.mjs';
import {policyFiles,registeredChecks,validateCheckOwnership,verifyGoalReferences} from '../shared/ports.mjs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { baseFile, latest, owedOrder, settingsRefusal, splitOrders } from './gosplan.mjs';
import { command, git, runPacket, gitText, imageId } from '../shared/lab.mjs';
import { readRegularFile } from '../shared/lifecycle.mjs';
import { current } from '../../../plan-authority.mjs';
import { hash, hasText, json, save, stateDir } from '../shared/project.mjs';
import { kindOfFile, read as readFormat } from '../shared/formats.mjs';
import { isLegacyTask, legacyWarning, taskDamage } from '../shared/legacy-inventory.mjs';
import { governs, sealDocuments, ssotVerificationFiles } from '../shared/ssot.mjs';
import { approvalOf, archiveFor, basisOf, carriedRecord, carryVersion, eligible, replyFor, treeRows } from './carry.mjs';
import { amendmentKind, askedReads, askedWrites, workerSpace } from '../sharashka/worker-space.mjs';
import { lockedPacket } from '../sharashka/worker.mjs';
import { validateGost, validateScope } from '../shared/pipeline-contract.mjs';
import { assign, oneShot, providerModelsOf, providerPoolOf, useProviderModels } from '../shared/provider.mjs';
import { refusal, SAME } from '../shared/refusal.mjs';

const axes = ['boundary','compatibility','ownership','method','acceptance'];
const id = /^[A-Za-z0-9_-]{1,80}$/u;
const shape = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  isDeepStrictEqual(Object.keys(obj).sort(), [...keys].sort());

export function deriveOrders(raw, parts) {
  const bytes = Buffer.from(raw);
  if (parts === undefined && /^\s*1[.)]/u.test(raw)) {
    const rows = splitOrders(bytes);
    return {orders:raw, parts:rows.map(row=>bytes.subarray(row.start,row.end).toString())};
  }
  const chunks = parts ?? [raw];
  if (!Array.isArray(chunks) || !chunks.length || !chunks.every(hasText) || chunks.join('') !== raw) throw refusal('INTAKE-ITEM-RANGE', 'INPUT', '원문과 일치하는 항목 구간을 지정하세요.', {cause: '예심 초안의 항목 구간이 원문에 일치하지 않습니다.', next: '정찰 응답의 항목 구간을 원문과 일치하게 고쳐 같은 명령을 다시 실행하세요.'});
  const orders = chunks.map((part,index)=>{
    const separator=index && !chunks[index-1].endsWith('\n') ? '\n' : '';
    return separator+(index+1)+'. '+part;
  }).join('');
  if (splitOrders(Buffer.from(orders)).length !== chunks.length) throw refusal('INTAKE-ITEM-BOUNDARY', 'INPUT', '원문 번호 경계를 확인하세요.', {cause: '예심 초안의 항목 구간이 원문의 번호 경계와 맞지 않습니다.', next: '정찰 응답의 항목 구간을 원문의 번호 경계에 맞게 고쳐 같은 명령을 다시 실행하세요.'});
  return {orders,parts:chunks};
}

export function auditAssumptions(response, large, raw) {
  const hasActions=Object.hasOwn(response ?? {},'actions');
  if (!shape(response,hasActions ? ['actions','axes','questions'] : ['axes','questions']) || !shape(response.axes,axes) ||
      !Array.isArray(response.questions) || response.questions.length>5) throw refusal('INTAKE-AXES', 'INPUT', '예심 5축과 최대 다섯 질문이 필요합니다.', {cause: '예심 초안에 다섯 축이 없거나 질문이 다섯을 넘습니다.', next: '정찰 응답에 다섯 축을 모두 두고 질문을 다섯 이하로 고쳐 같은 명령을 다시 실행하세요.'});
  const questions = new Set();
  for (const q of response.questions) {
    if (!shape(q,['id','prompt','A','B']) || typeof q.id!=='string' || !id.test(q.id) || questions.has(q.id) ||
        ![q.prompt,q.A,q.B].every(hasText) || q.A===q.B) throw refusal('INTAKE-CHOICES', 'INPUT', '예심 선택지 오류', {cause: '예심 초안의 질문 선택지가 A·B 형식을 지키지 않습니다.', next: '정찰 응답의 질문 선택지를 A·B 형식으로 고쳐 같은 명령을 다시 실행하세요.'});
    questions.add(q.id);
  }
  const assumptions = new Set(), referenced = new Set();
  for (const axis of axes) {
    if (!Array.isArray(response.axes[axis])) throw refusal('INTAKE-AXIS-MISSING', 'INPUT', `예심 축 누락 · ${axis}`, {cause: '예심 초안에 그 축이 없습니다.', next: '정찰 응답에 그 축을 더해 같은 명령을 다시 실행하세요.'});
    for (const row of response.axes[axis]) {
      if (!shape(row,['id','quote','uncertainty','question']) || typeof row.id!=='string' || !id.test(row.id) || assumptions.has(row.id) ||
          !hasText(row.quote) || !raw.includes(row.quote) || !hasText(row.uncertainty) ||
          !questions.has(row.question)) throw refusal('INTAKE-ASSUMPTION-GROUND', 'INPUT', `예심 가정의 원문·질문 근거 오류 · ${axis}`, {cause: '예심 초안의 가정이 원문 인용이나 질문을 근거로 하지 않습니다.', next: '정찰 응답의 그 축 가정에 원문 인용과 질문 근거를 붙여 같은 명령을 다시 실행하세요.'});
      assumptions.add(row.id);
      referenced.add(row.question);
    }
  }
  if (referenced.size !== questions.size) throw refusal('INTAKE-QUESTION-UNLINKED', 'INPUT', '가정과 연결되지 않은 질문입니다.', {cause: '예심 초안의 질문이 어느 가정과도 연결되지 않습니다.', next: '정찰 응답에서 그 질문을 가정과 연결하거나 빼서 같은 명령을 다시 실행하세요.'});
  const {actions,...ordinary}=response;
  if (hasActions) {
    if (!Array.isArray(actions) || actions.length>5) throw refusal('INTAKE-ACTIONS-LIMIT', 'INPUT', '예심 행위는 최대 다섯 개입니다.', {cause: '예심 초안의 행위가 다섯을 넘습니다.', next: '정찰 응답의 행위를 다섯 이하로 줄여 같은 명령을 다시 실행하세요.'});
    const used=new Set([...questions,...assumptions]);
    for (const row of actions) {
      if (!shape(row,['id','quote','act','check']) || typeof row.id!=='string' || !/^K[1-9][0-9]*$/u.test(row.id) || used.has(row.id) ||
          !hasText(row.quote) || !raw.includes(row.quote) || !hasText(row.act) || [...row.act].length>300 ||
          /[\r\n\u2028\u2029]/u.test(row.act) || row.check!==null && typeof row.check!=='string')
        throw refusal('INTAKE-ACTION-SHAPE', 'INPUT', '예심 행위의 ID·원문 인용·행위 설명·검사 제안을 확인하세요.', {cause: '예심 초안의 행위에 ID·원문 인용·행위 설명·검사 제안 중 빠진 것이 있습니다.', next: '정찰 응답의 행위마다 ID·원문 인용·행위 설명·검사 제안을 채워 같은 명령을 다시 실행하세요.'});
      used.add(row.id);
    }
  }
  // On a large task a scout that names nothing to settle is not believed on its own word: the user approves it.
  return {...ordinary,unassumed:large && !assumptions.size,...(actions?.length ? {actions} : {})};
}

export function decide(draft, reply) {
  // The scout found nothing to settle. The order goes on as written only when the user says so.
  if (draft.unassumed) {
    if (!shape(reply,['approveUnassumed']) || reply.approveUnassumed!==true)
      throw refusal('INTAKE-APPROVE-UNASSUMED', 'STATE', '정찰이 정할 것을 찾지 못한 예심입니다. 사용자가 지시 원문대로 진행을 승인해야 합니다 · {"approveUnassumed":true}', {cause: SAME, next: '승인 답변 파일에 {"approveUnassumed":true}만 적어 intake approve를 다시 실행하세요. 지시 원문대로 진행하지 않으려면 지시를 고쳐 새로 착수하세요.'});
    return [];
  }
  const defaults = shape(reply,['approveDefaults']) && reply.approveDefaults===true;
  if (!defaults && (!shape(reply,['answers']) || !shape(reply.answers,draft.questions.map(q=>q.id)))) throw refusal('INTAKE-ANSWER-MISSING', 'INPUT', '제시된 질문마다 답을 확정하세요.', {cause: '답변 파일에 답이 없는 질문이 있습니다.', next: '승인 답변 파일에 제시된 질문마다 답을 적은 뒤 intake approve를 다시 실행하세요.'});
  return draft.questions.map(q=>{
    const selection = defaults ? 'A' : reply.answers[q.id];
    const value = selection==='A' || selection==='B' ? q[selection] : shape(selection,['text']) && selection.text;
    if (!hasText(value)) throw refusal('INTAKE-ANSWER-FORM', 'INPUT', '답변은 A, B 또는 직접 입력이어야 합니다.', {cause: '답변이 A, B 또는 직접 입력이 아닙니다.', next: '승인 답변 파일의 답을 A, B 또는 직접 입력으로 고친 뒤 intake approve를 다시 실행하세요.'});
    return {id:q.id, value, selection:typeof selection==='string'?selection:'text'};
  });
}

const instruction = 'Read the original order, host code and bound contract. Audit boundary/errors, existing compatibility, data ownership, method choices, and observable acceptance. Return a JSON object including "axes":{"boundary":[],"compatibility":[],"ownership":[],"method":[],"acceptance":[]},"questions":[]}. Each assumption has exactly four strings: id (unique across all axes, ASCII letters, digits, hyphens or underscores), quote (verbatim, contiguous substring of instruction), uncertainty, and question (the id of an entry in questions, never the question text). Each entry in questions has exactly {id,prompt,A,B}; A and B are distinct nonempty answers. Every question must be referenced. Use empty arrays when the existing files and instruction resolve the axis. Group related assumptions into at most five questions. Do not ask about stylistic preferences. Use the language of the user. Do not invent assumptions or revise the order.';
const actionInstruction = ' Record requirements that cannot be met by editing files in scope (running a build, installing on a device, deploying or publishing) in actions with a verbatim quote. Do not turn them into questions or options. Creating, changing or deleting files is not an action. Do not rewrite or shorten the order. The optional actions array has at most five entries with exactly {id,quote,act,check}. Use K1, K2, and so on, unique across assumptions, questions and actions. Each act is a single nonempty line of at most 300 characters. Use a name from registeredChecks for check when appropriate or null.';

export async function inputFiles(root,head,control) {
  const entries = {};
  const tracked = gitText(root, ['ls-tree', '--name-only', head, '--', ...policyFiles]).split('\n').filter(Boolean);
  if (tracked.length > 1) throw refusal('INTAKE-POLICY-DUPLICATE', 'POLICY', '호스트 루트에 정책 정본을 하나만 두세요.', {cause: '호스트 루트에 추적하는 정책 정본이 둘 이상입니다.', next: '통합 브랜치에서 정책 정본을 하나만 남긴 뒤 같은 명령을 다시 실행하세요.'});
  const copies = [];
  for (const name of policyFiles) {
    try { copies.push((await readRegularFile(join(control,name),name)).content); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (copies.length > 1) throw refusal('INTAKE-POLICY-COPIES', 'INPUT', '지시 폴더의 정책 사본이 둘입니다.', {cause: '지시 폴더에 정책 사본이 둘 이상 있습니다.', next: '지시 폴더에서 정책 사본을 하나만 남긴 뒤 같은 명령을 다시 실행하세요.'});
  const original = tracked.length ? baseFile(root,head,tracked[0]) : copies[0];
  if (!original) throw refusal('INTAKE-POLICY-MISSING', 'POLICY', '호스트 정책 파일이 필요합니다.', {cause: '호스트 루트에 추적하는 정책 파일도, 지시 폴더의 사본도 없습니다.', next: '통합 브랜치에 정책 파일을 추적해 반영한 뒤 같은 명령을 다시 실행하세요.'});
  if (!tracked.length && ![1,2].includes(json(original,'gost.json')?.version)) {
    throw refusal('INTAKE-POLICY-V3-TRACKED', 'POLICY', 'GOST v3 정책은 호스트 루트에 추적해야 합니다.', {cause: 'GOST v3 정책이 호스트 루트에 추적되어 있지 않습니다.', next: '통합 브랜치의 호스트 루트에 정책을 추적해 반영한 뒤 같은 명령을 다시 실행하세요.'});
  }
  if (copies.length && !original.equals(copies[0])) throw refusal('INTAKE-POLICY-DIFFERS', 'POLICY', '호스트 기준 GOST와 지시 폴더의 정본이 다릅니다.', {cause: '지시 폴더의 gost.json이 호스트 기준 정책과 다릅니다.', next: '지시 폴더의 gost.json을 호스트 기준 정책과 같게 고치거나 지운 뒤 같은 명령을 다시 실행하세요.'});
  for (const name of ['orders.md','gost.json','scope.json','basis.json','checks.json','intake.json']) {
    if (name==='gost.json') { entries[name]=original; continue; }
    try { entries[name]=(await readRegularFile(join(control,name),name)).content; }
    catch (error) { if (error.code!=='ENOENT' || !['checks.json','intake.json'].includes(name)) throw error; }
  }
  return entries;
}
// A quote may occur in several orders. Project only the intersection with this order.
function quoteTouches(text,quote,start,end) {
  for (let at=text.indexOf(quote,Math.max(0,start-quote.length+1)); at>=0 && at<end; at=text.indexOf(quote,at+1))
    if (at+quote.length>start) return true;
  return false;
}

export function recordActions(actions,raw,keys,parts,checks) {
  let offset=0;
  const ranges=parts.map(part=>{ const start=offset; offset+=part.length; return {start,end:offset}; });
  return actions.map(({id,quote,act,check})=>{
    const tasks=keys.filter((key,index)=>quoteTouches(raw,quote,ranges[index].start,ranges[index].end));
    if (!tasks.length) throw refusal('INTAKE-ACTION-QUOTE', 'INPUT', `${id} · 행위의 인용이 어느 과업의 범위에도 걸리지 않습니다. 인용은 지시 원문의 부분이어야 합니다.`, {cause: '행위의 인용이 어느 과업의 원문 구간에도 걸리지 않습니다.', next: '정찰 응답의 그 행위 인용을 지시 원문의 부분으로 고쳐 같은 명령을 다시 실행하세요.'});
    const names=Object.keys(checks[tasks[0]]).filter(name=>tasks.every(task=>Object.hasOwn(checks[task],name))).sort();
    return {id,quote,act,tasks,checks:names,...(names.includes(check) ? {proposed:check} : {})};
  });
}

export function taskAxioms(record, task, raw) {
  const text=raw.toString();
  const start=raw.subarray(0,task.rawStart).toString().length;
  const end=raw.subarray(0,task.rawEnd).toString().length;
  const needed=new Set();
  const selected=Object.fromEntries(axes.map(axis=>[axis,record.axes[axis].flatMap(row=>{
    const quotes=new Set();
    let at=text.indexOf(row.quote);
    while (at>=0) {
      const first=Math.max(at,start), last=Math.min(at+row.quote.length,end);
      if (first<last) quotes.add(text.slice(first,last));
      at=text.indexOf(row.quote,at+row.quote.length);
    }
    if (!quotes.size) return [];
    needed.add(row.question);
    return [{...row,quote:[...quotes].join('\n')}];
  })]));
  const actions=record.actions?.filter(action=>quoteTouches(text,action.quote,start,end));
  return {seal:record.seal,axes:selected,decisions:record.decisions.filter(item=>needed.has(item.id)),
    ...(actions?.length ? {actions} : {}),
    ...(Array.isArray(record.documentsOnly) && record.documentsOnly.includes(task.id) ? {documentsOnly:[task.id]} : {})};
}

export const digestsFor = files => Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,hash(bytes)]));
export const openingPaths = record => [...new Set(Object.values(record?.openings ?? {}).flatMap(rows=>rows.map(row=>row.path)))].sort();
export const readOpeningPaths = record => [...new Set(Object.values(record?.readOpenings ?? {}).flatMap(rows=>rows.map(row=>row.path)))].sort();
export const amendmentTokens = record => [...new Set(Object.values(record?.amendments ?? {})
  .flatMap(rows=>rows.map(({path,sha256})=>path+'@'+sha256.slice(0,16))))].sort();

export function approveAmendments(record,reply) {
  const amend=amendmentTokens(record);
  if (amend.length) {
    if (!isDeepStrictEqual(reply.amend,amend)) throw refusal('INTAKE-AMEND-APPROVAL', 'STATE', `지침·계약 변경마다 최종 본문의 사용자 승인이 필요합니다 · ${JSON.stringify({amend})}`, {cause: '승인 답변의 amend가 예심이 제시한 지침·계약 변경과 다릅니다.', next: '제시된 amend 값을 승인 답변 파일에 그대로 적어 intake approve를 다시 실행하세요.'});
  } else if (Object.hasOwn(reply,'amend')) throw refusal('INTAKE-AMEND-NONE', 'INPUT', '지침·계약 변경이 없는 예심입니다.', {cause: '이 예심에는 지침·계약 변경이 없는데 답변에 amend가 있습니다.', next: '승인 답변 파일에서 amend를 뺀 뒤 intake approve를 다시 실행하세요.'});
  return amend;
}

// A documentsOnly record and the documents filled as unchanged by the order are part of what the user approved: each joins the seal
// when there is one, so that a task state edited afterwards no longer matches its seal.
export const sealFor = ({digest,decisions,documents,open,amend,openRead,actions,policyApproved,documentsOnly,unchangedDocuments}) =>
  hash(JSON.stringify([digest,decisions,...(documents ? [documents] : []),...(open ? [open] : []),...(amend?.length ? [amend] : []),
    ...(openRead?.length ? [openRead] : []),...(actions && Object.keys(actions).length ? [actions] : []),...(policyApproved ? [{policy:policyApproved}] : []),
    ...(documentsOnly?.length ? [{documentsOnly}] : []),...(unchangedDocuments && Object.keys(unchangedDocuments).length ? [{unchangedDocuments}] : [])]));

export function approvedActions(record,reply) {
  const actions=record.actions;
  if (!actions?.length) {
    if (Object.hasOwn(reply,'actions')) throw refusal('INTAKE-ACTIONS-NONE', 'INPUT', '선택할 행위가 없는 예심입니다. 답변에서 actions를 빼세요.', {cause: SAME, next: '승인 답변 파일에서 actions를 뺀 뒤 intake approve를 다시 실행하세요.'});
    return;
  }
  const selection=Object.hasOwn(reply,'actions') ? reply.actions : record.amendmentActions;
  if (shape(selection,actions.map(({id})=>id)) && actions.every(({id,checks})=>
    selection[id]==='as-written' || shape(selection[id],['check']) && checks.includes(selection[id].check)))
    return Object.fromEntries(actions.map(({id})=>[id,selection[id]]));
  throw refusal('INTAKE-ACTIONS-CHOICE', 'STATE', `파일 편집으로 이룰 수 없는 행위마다 사용자의 선택이 필요합니다 · ${JSON.stringify({actions:Object.fromEntries(actions.map(({id,quote,checks})=>[id,{quote,checks}]))})} · 지시를 고치려면 새 원문으로 착수하고, 검사를 등록하려면 정책에 등록하는 변경을 통합 브랜치에 먼저 반영한 뒤 새로 착수하세요.`, {cause: '이 예심에는 파일 편집으로 이룰 수 없는 행위가 있고 답변에 그 선택이 없습니다.', next: '제시된 actions의 행위마다 선택을 승인 답변 파일에 적어 intake approve를 다시 실행하세요.'});
}

export function clarifiedActions(record,selection) {
  return record.actions?.map(({id,quote,act})=>({id,quote,act,
    ...(selection[id]==='as-written' ? {choice:'as-written'} : {choice:'check',check:selection[id].check})}));
}

function scout(root,config,prompt,packet) {
  if (config.intakeScout) {
    const argv=config.intakeScout;
    if (!Array.isArray(argv) || !argv.length || !argv.every(hasText)) throw refusal('INTAKE-SCOUT-COMMAND', 'POLICY', '정찰 실행 명령이 올바르지 않습니다.', {cause: '통합 브랜치 설정의 intakeScout가 비지 않은 문자열 배열이 아닙니다.', next: '통합 브랜치의 lubyanka.json에서 intakeScout를 문자열 배열로 고치거나 지워 반영한 뒤 같은 명령을 다시 실행하세요.'});
    const result=runPacket(root,config.image,argv,packet);
    if (result.exitCode!==0) throw refusal('INTAKE-SCOUT-RUN', 'ENVIRONMENT', '읽기 전용 정찰기 실행 실패', {cause: '정찰 명령이 0이 아닌 값으로 끝났습니다.', next: '통합 브랜치 설정의 intakeScout 명령을 직접 실행해 실패 원인을 고친 뒤 같은 명령을 다시 실행하세요.'});
    return json(result.stdout,'정찰기 출력');
  }
  const pool = providerPoolOf(config);
  useProviderModels(config);
  return assign(pool[0],provider=>oneShot(provider,prompt,packet),{pool,lead:'정찰을 마칠 수 없습니다',again:'같은 명령을 다시 실행하세요'}).response;
}

const askDocuments=(config,prompt,packet)=>{
  const pool = providerPoolOf(config);
  return assign(pool[0],provider=>oneShot(provider,prompt,packet),
    {pool,lead:'문서 초안을 마칠 수 없습니다',again:'같은 명령을 다시 실행하세요'}).response.documents;
};

async function markAppliedAmendments(root,targets) {
  const amended=Object.values(targets).flat().filter(target=>target.amend);
  if (!amended.length) return;
  const active=await latest(root);
  const mark=async task=>{
    if (task.state!=='DONE' || !task.lockHashes?.['amended.json']) return;
    const sealed=(await lockedPacket(root,task))['amended.json'];
    for (const target of amended) {
      if (sealed.some(row=>row.path===target.path && row.sha256===hash(target.current))) target.alreadyApplied=true;
    }
  };
  if (active?.tasks.some(task=>task.state!=='DONE')) for (const task of active.tasks) await mark(task);
  // The owed order's seals are compared where they can be read. Intake does not stop on them.
  if (active?.owed) {
    const debt=await owedOrder(root, active.owed).catch(() => undefined);
    for (const task of debt?.tasks ?? []) await mark(task).catch(() => undefined);
  }
}

// The policy of GOST v1 and v2 is not tracked: the instruction folder carries it. The first policy and the
// build commands of the checks are pinned in the common Git directory, and a later order whose folder
// differs needs the user's token before it is sealed.
const pinDirectory = root => join(resolve(root,gitText(root,['rev-parse','--git-common-dir'])),'lubyanka');
async function readPin(directory,name) {
  let value;
  try { value=JSON.parse(await readFile(join(directory,name),'utf8')); } catch { return undefined; }
  // The host's own policy copy is kept byte for byte and has no stamp; the two pin records are stamped.
  const kind=kindOfFile(name);
  return kind ? readFormat(kind,value,join(directory,name)).value : value;
}
const buildList = checks => [...new Set(Object.keys(checks).sort().flatMap(key=>checks[key]?.build ? [JSON.stringify(checks[key].build)] : []))].sort();
const buildDigest = checks => hash(JSON.stringify(buildList(checks)));
const topKeys = (before,after) => [...new Set([...Object.keys(before ?? {}),...Object.keys(after ?? {})])]
  .filter(key=>!isDeepStrictEqual(before?.[key],after?.[key])).sort();
async function policyPin(root,state,files) {
  const tracked=gitText(root,['ls-tree','--name-only',state.head,'--',...policyFiles]).split('\n').filter(Boolean);
  if (tracked.length) return;
  const directory=pinDirectory(root), checks=files['checks.json'] ? json(files['checks.json'],'checks.json') : {};
  const policy=hash(files['gost.json']), builds=buildList(checks), build=buildDigest(checks), digest=hash(JSON.stringify([policy,build]));
  const pin=await readPin(directory,'policy-pin.json');
  await mkdir(directory,{recursive:true,mode:0o700});
  if (!pin) {
    await save(directory,'policy-pin.json',{policy,build,builds,since:new Date().toISOString(),task:state.task});
    await writeFile(join(directory,'policy-pin.gost.json'),files['gost.json'],{mode:0o600});
    return {source:'instruction-folder',pinned:'new',digest};
  }
  // An order with fewer build commands than the pin is not a change: only a command the pin has not seen is.
  const buildsSame=Array.isArray(pin.builds) ? builds.every(row=>pin.builds.includes(row)) : pin.build===build;
  // The order that wrote the pin keeps being its first user when it is scouted again.
  if (pin.policy===policy && buildsSame) return {source:'instruction-folder',pinned:pin.task===state.task ? 'new' : 'same',digest};
  const earlier=await readPin(directory,'policy-pin.gost.json');
  const next={policy,build,builds,since:new Date().toISOString(),task:state.task};
  await save(directory,'policy-pin.pending.json',{digest,pin:next,gost:files['gost.json'].toString('utf8')});
  return {source:'instruction-folder',pinned:'changed',digest,previous:hash(JSON.stringify([pin.policy,pin.build])),
    changed:[...(pin.policy!==policy ? topKeys(earlier,JSON.parse(files['gost.json'].toString('utf8'))).map(key=>'policy.'+key) : []),
      ...(!buildsSame ? ['checks.build'] : [])]};
}
export const policyToken = record => record?.policy?.pinned==='changed' ? record.policy.digest.slice(0,12) : undefined;
function approvePolicy(record,reply) {
  const token=policyToken(record);
  if (token) {
    if (reply.policy!==token) throw refusal('INTAKE-POLICY-TOKEN', 'STATE', `지시 폴더의 정책 변경을 승인하는 토큰이 필요합니다 · ${JSON.stringify({policy:token})}`, {cause: `지시 폴더의 정책이 앞선 지시와 다릅니다 · ${record.policy.changed.join(', ')}.`, next: `승인하려면 승인 뒤에 policy:${token}을 적으세요.`});
  } else if (Object.hasOwn(reply,'policy')) throw refusal('INTAKE-POLICY-NONE', 'INPUT', '정책 변경이 없는 예심입니다.', {cause: '이 예심에는 정책 변경이 없는데 답변에 policy가 있습니다.', next: '승인 답변 파일에서 policy를 뺀 뒤 intake approve를 다시 실행하세요.'});
  return token;
}
async function commitPolicyPin(root,record) {
  if (!policyToken(record)) return;
  const directory=pinDirectory(root), pending=await readPin(directory,'policy-pin.pending.json');
  if (pending?.digest!==record.policy.digest) throw refusal('INTAKE-POLICY-PENDING', 'STATE', '정책 고정 기록의 대기본이 승인한 정책과 다릅니다. 예심을 다시 하세요.', {cause: SAME, next: 'intake scan <지시 폴더>로 예심을 다시 한 뒤 승인하세요.'});
  await save(directory,'policy-pin.json',pending.pin);
  await writeFile(join(directory,'policy-pin.gost.json'),pending.gost,{mode:0o600});
  await rm(join(directory,'policy-pin.pending.json'),{force:true});
}

async function makeDraft(root,state,control,attempt) {
  const files=await inputFiles(root,state.head,control);
  const options=files['intake.json'] ? json(files['intake.json'],'intake.json') : {};
  if (!['feature','change',undefined].includes(options.kind)) throw refusal('INTAKE-KIND', 'INPUT', '예심 작업 종류를 확인하세요.', {cause: 'intake.json의 kind가 feature·change 가운데 하나가 아닙니다.', next: '지시 폴더의 intake.json에서 kind를 feature나 change로 고친 뒤 같은 명령을 다시 실행하세요.'});
  const mapped=deriveOrders(state.instruction,options.parts);
  const submitted=files['orders.md'];
  if (![mapped.orders,state.instruction].some(text=>Buffer.from(text).equals(submitted))) throw refusal('INTAKE-ORDERS-DIFFER', 'INPUT', '지시 파일이 착수 원문과 다릅니다.', {cause: '지시 폴더의 orders.md가 begin 때 받은 원문과 다릅니다.', next: '지시 폴더의 orders.md를 begin한 원문으로 되돌린 뒤 같은 명령을 다시 실행하세요. 지시를 바꾸려면 새 원문으로 착수하세요.'});
  const policy=validateGost(json(files['gost.json'],'gost.json'));
  const pinned=await policyPin(root,state,files);
  verifyGoalReferences(policy,path=>baseFile(root,state.head,path));
  const scopes=json(files['scope.json'],'scope.json');
  const keys=splitOrders(Buffer.from(mapped.orders)).map(row=>row.id);
  if (!shape(scopes,keys)) {
    const named=scopes && typeof scopes==='object' && !Array.isArray(scopes) ? Object.keys(scopes).sort() : [];
    throw refusal('INTAKE-SCOPE-TASKS', 'INPUT', '태스크와 예심 범위가 다릅니다', {cause: `지시에서 읽은 과업 ${keys.join(', ')} · scope.json의 과업 ${named.join(', ') || '없음'}`, next: '지시 폴더의 scope.json을 번호 항목마다 과업 하나가 되도록 고친 뒤 같은 명령을 다시 실행하세요. 줄 첫머리에 번호가 있는 줄마다 과업 하나로 읽습니다. 한 과업 안의 목록은 들여쓰거나 번호가 아닌 표기를 쓰세요.'});
  }
  const ownerConfig=json(baseFile(root,state.baseline,'lubyanka.json'),'기준 설정');
  providerModelsOf(ownerConfig);
  providerPoolOf(ownerConfig);
  const paths=new Set(), writes=new Set();
  for (const [index,key] of keys.entries()) {
    const scope = validateScope(scopes[key],policy,mapped.parts[index],path=>amendmentKind(path,ownerConfig.contract));
    for (const path of [...scope.read,...scope.write]) paths.add(path);
    for (const path of scope.write) writes.add(path);
  }
  const refs=[];
  const sections=new Map();
  const openings={};
  const readOpenings={}, taskChecks={};
  const amendmentTargets={};
  const checks=files['checks.json'] ? json(files['checks.json'],'checks.json') : {};
  const basis=json(files['basis.json'],'basis.json');
  const rows=treeRows(git(root,['ls-tree','-r','-z',state.head]));
  const drawn=new Set([...policyFiles,'lubyanka.json',...(policy.verify_commands ?? []).flatMap(rule=>rule.goal ? [rule.goal.reference] : [])]);
  for (const key of keys) {
    const scope=scopes[key];
    const validation=checks[key] ?? {};
    validateCheckOwnership(policy,validation);
    taskChecks[key]=registeredChecks(policy,validation);
    const bound=policy.ssot_docs?.length ? sealDocuments(root,state.head,policy,scope,{
      ...validation,verify_commands:policy.verify_commands,verifyAdapter:ownerConfig.verifyAdapter,verifyTools:ownerConfig.verifyTools,
      checkTimeoutMs:ownerConfig.checkTimeoutMs,
      image:imageId(root,validation.image ?? ownerConfig.image),
    }) : [];
    for (const document of bound) sections.set(document.path,document.text);
    for (const document of bound) {
      drawn.add(document.path);
      for (const rule of document.governs) for (const row of rows) if (governs({governs:[rule]},row.path)) drawn.add(row.path);
    }
    try { for (const file of ssotVerificationFiles(bound,{...validation,verify_commands:policy.verify_commands})) if (typeof file==='string') drawn.add(file); }
    catch { drawn.add('\0bindings'); }
    for (const path of [...scope.snapshots,validation.gate_rules,...(validation.oracle?.command ?? []),...(validation.metrics?.command ?? []),...Object.values(validation.bindings ?? {}).flat()])
      if (typeof path==='string') drawn.add(path);
    const locked={
      'gost.json':policy,'ssot.json':bound,'baseline.json':{baseline:basis},'checks.json':validation,
      ...(basis.command ? {'characterize.json':basis} : {}),
    };
    const policyRef={origin:state.baseline};
    const asked=askedWrites(root,state.head,scope,locked,policyRef);
    for (const row of [...asked.openings,...asked.amendments]) drawn.add(row.path);
    if (asked.openings.length) {
      openings[key]=asked.openings;
      locked['opened.json']=asked.openings.map(row=>row.path);
    }
    if (asked.amendments.length) {
      amendmentTargets[key]=asked.amendments;
      locked['amended.json']=asked.amendments;
    }
    const requestedRead=askedReads(root,state.head,scope,locked,policyRef);
    for (const row of requestedRead) drawn.add(row.path);
    if (requestedRead.length) {
      readOpenings[key]=requestedRead;
      locked['opened-read.json']=requestedRead.map(row=>row.path);
    }
    const space=workerSpace(root,state.head,scope,locked,policyRef);
    for (const path of [...scope.read,...(basis.contract ? [basis.contract] : [])]) {
      if (!space.visible(path)) {
        const reason=space.closedBy(path);
        throw refusal('INTAKE-UNREADABLE-PATH', 'INPUT', `${key} 워커가 읽을 수 없는 경로입니다 · ${path}${reason ? ' · ' + reason : ''}`, {cause: SAME, next: '지시 폴더의 scope.json에서 그 경로를 읽기 범위에서 빼거나 예심에서 읽기로 여는 승인을 받은 뒤 같은 명령을 다시 실행하세요.'});
      }
    }
  }
  if (basis.contract) refs.push(basis.contract);
  const sources=Object.assign(Object.create(null),Object.fromEntries(sections));
  let creates=false;
  for (const path of new Set([...paths,...refs])) {
    if (sections.has(path)) continue;
    if (gitText(root,['--literal-pathspecs','ls-tree',state.head,'--',path])) sources[path]=baseFile(root,state.head,path).toString();
    else if (writes.has(path) && !refs.includes(path)) creates=true;
    else throw refusal('INTAKE-REFERENCE-MISSING', 'TREE', `정찰 기준 파일 누락 · ${path}`, {cause: '쓰기 범위가 아닌 경로가 기준 커밋에 없습니다.', next: '그 경로를 기준 커밋에서 확인하세요. 범위가 틀렸으면 지시 폴더의 scope.json을 고쳐 intake scan부터, 파일이 없으면 통합 브랜치에 반영한 뒤 그 끝에서 다시 착수하세요.'});
  }
  const large = options.kind!=='change' || writes.size>=2 || creates;
  const targets=documentTargets(root,state.head,ownerConfig,policy,basis,scopes,
    Object.fromEntries(Object.entries(openings).map(([id,rows])=>[id,rows.filter(row=>row.kind==='document').map(row=>row.path)])),amendmentTargets);
  await markAppliedAmendments(root,targets);
  for (const path of [...paths,...refs,...Object.values(targets).flat().map(row=>row.path)]) drawn.add(path);
  for (const name of ['contract','oracle','selfCritique','methodAudit','scenarioInventory']) drawn.add(ownerConfig[name]);
  for (const name of ['checkSources','pathCritiques','reviewPlan','reportReview','scenarioReview'])
    for (const path of Array.isArray(ownerConfig[name]) ? ownerConfig[name] : []) drawn.add(path);
  for (const row of Array.isArray(ownerConfig.productDocuments) ? ownerConfig.productDocuments : []) drawn.add(row?.path);
  const ledger=await latest(root).then(row=>row ?? null,()=>undefined);
  const carryBasis=ledger===undefined || drawn.has('\0bindings') ? undefined : basisOf({rows,paths:[...drawn],ledger,
    extras:{'baseline:lubyanka.json':gitText(root,['rev-parse','--verify',state.baseline+':lubyanka.json'])}});
  const carry=carryBasis && await attempt?.(carryBasis);
  if (carry) {
    // The pin is read now: a carried draft keeps what it read, not what the pin said when it was written.
    const {policy:earlier,...carried}=carriedRecord(carry,state);
    const mark=earlier?.pinned==='new' && earlier.digest===pinned?.digest ? earlier : pinned?.pinned==='same' ? undefined : pinned;
    return {record:mark ? {...carried,policy:mark} : carried,basis:carryBasis,carry};
  }
  const documentPrompt=documentInstruction+(Object.keys(amendmentTargets).length ? amendmentInstruction : '');
  const packet={documentTargets:targets,instruction:state.instruction,orders:mapped.parts,gost:policy,scopes,sources,registeredChecks:taskChecks};
  const config=json(baseFile(root,state.baseline,'lubyanka.json'),'기준 설정');
  for (let extraction=1; extraction<=2; extraction++) {
    const response=scout(root,config,instruction+' '+documentPrompt+actionInstruction,{...packet,extraction});
    const {documents,...assumptions}=response;
    let draft;
    try {
      draft=auditAssumptions(assumptions,large,state.instruction);
    } catch (error) {
      if (config.intakeScout || extraction===2) throw error;
      packet.validationError=error.message;
      continue;
    }
    // The scout looks once more before the draft says that nothing is left to settle.
    if (draft.unassumed && extraction===1) continue;
    // Existing host scouts can keep their original five-axis protocol.
    if (!documents && !Object.values(targets).every(rows=>!rows.length)) useProviderModels(config);
    const proposed=documents ?? (Object.values(targets).every(rows=>!rows.length) ? targets : askDocuments(config,documentPrompt,{
      orders:mapped.parts,documentTargets:targets,...(Object.keys(amendmentTargets).length ? {instruction:state.instruction} : {})
    }));
    const asked=await documentProposal(targets,proposed,{
      again:()=>{
        const expected=expectedDocumentsInstruction(targets);
        const retry=scout(root,config,instruction+' '+documentPrompt+expected+actionInstruction,
          {...packet,extraction,documentsRetry:true,expectedDocuments:expectedDocumentPaths(targets)});
        return retry.documents ?? askDocuments(config,documentPrompt+expected,{
          orders:mapped.parts,documentTargets:targets,expectedDocuments:expectedDocumentPaths(targets),
          ...(Object.keys(amendmentTargets).length ? {instruction:state.instruction} : {})
        });
      },raw:state.instruction});
    const {edits,amendments,unchanged,warnings}=asked;
    const {actions,...ordinary}=draft;
    return {basis:carryBasis,warnings,record:{task:state.task,head:state.head,rawHash:hash(state.instruction),inputs:digestsFor(files),mapped,draft:ordinary,documents:edits,extraction,scopeValidation:2,
      ...(Object.keys(unchanged).length ? {unchangedDocuments:unchanged} : {}),
      ...(pinned && pinned.pinned!=='same' ? {policy:pinned} : {}),
      ...(actions ? {actions:recordActions(actions,state.instruction,keys,mapped.parts,taskChecks)} : {}),
      ...(Object.keys(readOpenings).length ? {readOpenings} : {}),
      ...(Object.keys(openings).length ? {openings} : {}),...(Object.keys(amendments).length ? {amendments} : {})}};
  }
}

// The scout's document proposal for the draft. A path or count that does not match is asked once more with the expected
// paths stated; a document still missing then is filled as unchanged by this order unless it is an amendment.
async function documentProposal(targets,proposed,{again,raw,after}) {
  const attempt=(proposal,fill)=>{
    const amendments={}, unchanged={}, warnings=[];
    const edits=documentEdits(targets,proposal,raw,amendments,{fill,unchanged,warnings,after});
    return {edits,amendments,unchanged,warnings};
  };
  try { return attempt(proposed,false); }
  catch (error) {
    if (!error.documentMismatch) throw error;
    return attempt(await again(),true);
  }
}

// The documents the scout left out and the draft filled as unchanged by this order, one line for the scan output.
export const unchangedWarnings = record => Object.keys(record?.unchangedDocuments ?? {}).length
  ? ['정찰이 변경안을 내지 않아 "이 지시로 바뀌지 않음"으로 채운 제품 문서 · '+Object.entries(record.unchangedDocuments).map(([id,paths])=>id+': '+paths.join(', ')).join(' / ')+' · 승인하면 이 문서들은 바뀌지 않습니다.']
  : [];

// The documents that the user saw filled as unchanged and that the answer's re-scout now rewrites: the approval of the
// first list does not cover them, so the card says so and waits again. The record keeps the list the user saw.
export const rescoutedAway = record => Object.entries(record?.rescoutedFrom ?? {})
  .map(([id,paths])=>[id,paths.filter(path=>!(record.unchangedDocuments?.[id] ?? []).includes(path))]).filter(([,paths])=>paths.length);
export const rescoutedNotes = record => [...unchangedWarnings(record),
  ...(rescoutedAway(record).length ? ['앞서 "이 지시로 바뀌지 않음"으로 채웠던 제품 문서는 이제 정찰이 쓴 변경안으로 바뀝니다 · '+
    rescoutedAway(record).map(([id,paths])=>id+': '+paths.join(', ')).join(' / ')+' · 승인하면 그 변경안이 적용됩니다.'] : [])];

// What the approve step checks in a reply, for the user's answer and for an approval that is written again.
function checkApproval(previous,reply) {
  const openRead=readOpeningPaths(previous.record);
  if (openRead.length) {
    if (!isDeepStrictEqual(reply.openRead,openRead))
      throw refusal('INTAKE-OPEN-READ-APPROVAL', 'STATE', `닫힌 경로를 읽기 전용으로 여는 사용자 승인이 필요합니다 · ${JSON.stringify({openRead})}`, {cause: '승인 답변의 openRead가 예심이 제시한 경로와 다릅니다.', next: '제시된 openRead 값을 승인 답변 파일에 그대로 적어 intake approve를 다시 실행하세요.'});
  } else if (Object.hasOwn(reply,'openRead')) throw refusal('INTAKE-OPEN-READ-NONE', 'INPUT', '읽기로 열 경로가 없는 예심입니다.', {cause: '이 예심에는 읽기로 열 경로가 없는데 답변에 openRead가 있습니다.', next: '승인 답변 파일에서 openRead를 뺀 뒤 intake approve를 다시 실행하세요.'});
  const open=openingPaths(previous.record);
  if (open.length) {
    if (!isDeepStrictEqual(reply.open,open)) throw refusal('INTAKE-OPEN-APPROVAL', 'STATE', `닫힌 경로를 여는 사용자 승인이 필요합니다 · ${JSON.stringify({open})}`, {cause: '승인 답변의 open이 예심이 제시한 경로와 다릅니다.', next: '제시된 open 값을 승인 답변 파일에 그대로 적어 intake approve를 다시 실행하세요.'});
  } else if (Object.hasOwn(reply,'open')) throw refusal('INTAKE-OPEN-NONE', 'INPUT', '열 경로가 없는 예심입니다.', {cause: '이 예심에는 열 경로가 없는데 답변에 open이 있습니다.', next: '승인 답변 파일에서 open을 뺀 뒤 intake approve를 다시 실행하세요.'});
  const amend=approveAmendments(previous.record,reply);
  const policy=approvePolicy(previous.record,reply);
  const actions=approvedActions(previous.record,reply);
  if (previous.record.amendmentActions && !isDeepStrictEqual(actions,previous.record.amendmentActions))
    throw refusal('INTAKE-RESCOUT-ACTIONS', 'STATE', '다시 정찰한 변경안을 승인할 때는 확정한 행위 선택을 사용하세요.', {cause: SAME, next: '앞서 확정한 행위 선택을 승인 답변 파일에 그대로 적어 intake approve를 다시 실행하세요.'});
  const priorDecision=previous.record.amendmentDecision;
  const answer=priorDecision && !Object.hasOwn(reply,'decision') ? priorDecision : reply.decision;
  const decisions=decide(previous.record.draft,answer);
  return {openRead,open,amend,actions,priorDecision,decisions,policy};
}

function approvedResult(previous,{decisions,documents,open,amend,openRead,actions,policy,unchanged=previous.record.unchangedDocuments}) {
  // The reason of a draft that was written again belongs to the wait, not to the approval. Any other
  // reason stays on the record as it did before.
  const {reason:waited,...rest}=previous;
  const kept=waited==='AMENDMENT_RESCOUTED' ? rest : previous;
  const result={...kept,status:'approved',decisions,documents,...(open.length ? {open} : {}),...(amend.length ? {amend} : {}),
    ...(openRead.length ? {openRead} : {}),...(actions ? {actions} : {}),...(policy ? {policyApproved:policy} : {}),
    ...(unchanged && Object.keys(unchanged).length ? {unchangedDocuments:unchanged} : {})};
  result.seal=sealFor(result);
  return result;
}

const carryFile = (directory,rawHash) => join(directory,'intake-carry',rawHash+'.json');
async function readCarry(directory,rawHash) {
  try { return JSON.parse(await readFile(carryFile(directory,rawHash),'utf8')); }
  catch { return undefined; }
}
// A copy that cannot be kept never stops the intake.
async function writeCarry(directory,rawHash,value) {
  try {
    await mkdir(join(directory,'intake-carry'),{recursive:true,mode:0o700});
    await save(join(directory,'intake-carry'),rawHash+'.json',value);
  } catch { /* nothing to carry */ }
}
export const forgetCarry = (root,instruction) => rm(carryFile(stateDir(root),hash(instruction)),{force:true});

// Whether a session holds this task. Only a session's own approval carries into a session.
async function sessionOwns(directory,state) {
  try { return JSON.parse(await readFile(join(directory,'session-owner.json'),'utf8')).task===state.task; }
  catch { return false; }
}
// The approve call of the session names its session and its message. A reply that does not is the command line's.
async function sessionApproval(directory,state,reply) {
  try {
    const via=reply.viaSession;
    if (typeof via?.session!=='string' || typeof via.submission!=='string') return 'cli';
    const owner=JSON.parse(await readFile(join(directory,'session-owner.json'),'utf8'));
    const prompt=JSON.parse(await readFile(join(directory,'sessions',via.session,'prompt.json'),'utf8'));
    return owner.task===state.task && owner.session===via.session && prompt.submission===via.submission ? 'session' : 'cli';
  } catch { return 'cli'; }
}
async function archiveApproval(directory,state,result,via) {
  const archive=await readCarry(directory,result.record.rawHash);
  if (archive?.task!==state.task || archive.head!==state.head || !isDeepStrictEqual(archive.record?.inputs,result.record.inputs)) return;
  await writeCarry(directory,result.record.rawHash,archiveFor({state,record:result.record,status:'approved',basis:archive.basis,via,approval:approvalOf(result)}));
}
function carryAttempt(root,directory,state,inputs,allowed) {
  return async basis => {
    if (!allowed) return;
    const archived=await readCarry(directory,hash(state.instruction));
    if (!archived || archived.task===state.task) return;
    // An approval of the command line is not taken over by a session: its re-scouted texts and choices were never shown there.
    if (archived.status==='approved' && archived.via!=='session' && await sessionOwns(directory,state)) return;
    try {
      const ancestor=command('git',['merge-base','--is-ancestor',archived.head,state.head],root).status===0;
      return eligible(archived,{version:carryVersion,inputs,ancestor,basis,cancelled:Boolean(await cancelled(root,archived.task))}) ? archived : undefined;
    } catch { return; }
  };
}

export async function intake(root, action, path) {
  const directory=stateDir(root);
  return withProjectLock(root,directory,async()=>{
    const {state}=await current(root,directory);
    if (state.kind!=='development' || !state.baseline || state.head!==gitText(root,['rev-parse','HEAD'])) throw refusal('INTAKE-NO-DEVELOPMENT-ORDER', 'STATE', '현재 개발 지시와 기준 HEAD가 필요합니다.', {cause: '현재 과업이 개발 지시가 아니거나, begin 뒤 HEAD가 움직였습니다.', next: 'begin으로 개발 지시를 시작한 브랜치에서 HEAD를 begin 때로 되돌리고 같은 명령을 다시 실행하세요. 새로 시작하려면 begin부터 다시 하세요.'});
    const previous=state.intake;
    if (action==='status' && !path) return previous ?? {status:'pending',task:state.task};
    if (action==='scan' && path) {
      const damaged=taskDamage(root,state);
      if (damaged) throw Error(damaged);
      // A task the inventory lists (begun by 0.14.7 or earlier) continues, and the output says what differs.
      const legacy=isLegacyTask(root,state);
      const settingsText=settingsRefusal(root,state.head,state.baseline,undefined,legacy);
      if (settingsText && !legacy) throw Error(settingsText);
      const notes=[...(legacy ? [legacyWarning('intake scan')] : []),...(settingsText ? [settingsText] : [])];
      const scanned=await (async()=>{
      const fingerprints=digestsFor(await inputFiles(root,state.head,path));
      // A draft that an earlier version failed for naming no assumptions is scouted again.
      if (previous?.status!=='fail' && previous?.record.scopeValidation===2 && isDeepStrictEqual(fingerprints,previous.record.inputs)) return previous;
      if (previous?.status==='approved' && previous.record.scopeValidation===2) throw refusal('INTAKE-APPROVED-INPUTS-CHANGED', 'STATE', '확정된 입력을 변경하려면 새 원문 지시로 착수하세요.', {cause: '이미 승인된 예심이 있는데 지시 폴더의 입력이 바뀌었습니다.', next: '지시 폴더를 승인 때의 입력으로 되돌리거나, 바꾼 입력으로는 새 원문 지시로 begin부터 다시 착수하세요.'});
      const draftOf=made=>({status:'pending',record:made.record,digest:hash(JSON.stringify(made.record)),...(made.record.draft.unassumed ? {reason:'NO_ASSUMPTIONS'} : {})});
      let made=await makeDraft(root,state,path,carryAttempt(root,directory,state,fingerprints,previous===undefined));
      notes.push(...(made.warnings ?? []));
      let result=draftOf(made);
      let archived=made.carry && archiveFor({state,record:made.record,status:'pending',basis:made.basis,via:made.carry.via});
      if (made.carry) {
        const {carry}=made;
        result.carried={task:carry.task,head:carry.head,status:carry.status};
        if (carry.status==='approved') {
          try {
            const checked=checkApproval(result,replyFor(made.record,result.digest,carry.approval));
            if (!isDeepStrictEqual(checked.decisions,carry.approval.decisions)) throw refusal('INTAKE-DECISIONS-DIFFER', 'STATE', '확정한 예심 답변이 다릅니다.', {cause: '승인 답변이 이미 확정한 예심 답변과 다릅니다.', next: '확정한 답을 그대로 적은 승인 답변 파일로 intake approve를 다시 실행하세요. 답을 바꾸려면 새 원문으로 착수하세요.'});
            const carried=result.carried;
            result=approvedResult(result,{...checked,documents:carry.approval.documents});
            result.carried=carried;
            archived=archiveFor({state,record:made.record,status:'approved',basis:made.basis,via:carry.via,approval:carry.approval});
          } catch {
            // An approval that does not pass again carries nothing: the order is scouted and asked again.
            made=await makeDraft(root,state,path);
            notes.push(...(made.warnings ?? []));
            result=draftOf(made);
            archived=undefined;
          }
        }
      }
      const {record}=made;
      await save(directory,'task.json',{...state,intake:result,plan:undefined,receipts:{}});
      if (made.basis) await writeCarry(directory,record.rawHash,archived ?? archiveFor({state,record,status:'pending',basis:made.basis}));
      return result;
      })();
      const unchanged=unchangedWarnings(scanned?.record);
      const all=[...notes,...unchanged];
      return all.length && scanned && typeof scanned==='object' ? {...scanned,warnings:[...(scanned.warnings ?? []),...all]} : scanned;
    }
    if (action==='approve' && path && previous && previous.status!=='fail') {
      if (previous.status==='pending' && previous.record.scopeValidation!==2) throw refusal('INTAKE-RESCAN', 'STATE', '봉인 전에 예심 범위를 다시 검사하세요.', {cause: '이 예심은 범위 검증 판본(2) 이전에 열렸습니다.', next: 'intake scan <지시 폴더>로 예심을 다시 연 뒤 승인하세요.'});
      const reply=json(await readFile(path),'예심 답변');
      if (reply.digest!==previous.digest || hash(JSON.stringify(previous.record))!==reply.digest) throw refusal('INTAKE-APPROVAL-TARGET', 'STATE', '승인 대상 예심이 다릅니다.', {cause: '승인 답변의 digest가 지금 예심의 digest와 다릅니다.', next: 'intake status로 지금 예심의 digest를 확인해 승인 답변 파일에 적은 뒤 intake approve를 다시 실행하세요.'});
      const {openRead,open,amend,actions,priorDecision,decisions,policy}=checkApproval(previous,reply);
      if (previous.status==='approved') {
        if (!isDeepStrictEqual(previous.decisions,decisions)) throw refusal('INTAKE-DECISIONS-DIFFER', 'STATE', '확정한 예심 답변이 다릅니다.', {cause: '승인 답변이 이미 확정한 예심 답변과 다릅니다.', next: '확정한 답을 그대로 적은 승인 답변 파일로 intake approve를 다시 실행하세요. 답을 바꾸려면 새 원문으로 착수하세요.'});
        if (!isDeepStrictEqual(previous.actions,actions)) throw refusal('INTAKE-ACTIONS-DIFFER', 'STATE', '확정한 행위 선택이 다릅니다. 선택을 바꾸려면 새 원문으로 착수하세요.', {cause: SAME, next: '확정한 행위 선택을 그대로 적은 승인 답변 파일로 intake approve를 다시 실행하세요.'});
        return approvedIntake(state);
      }
      let documents=previous.record.documents, unchanged, rescoutWarnings=[];
      if (priorDecision && !isDeepStrictEqual(decisions,decide(previous.record.draft,priorDecision)))
        throw refusal('INTAKE-RESCOUT-ANSWERS', 'STATE', '다시 정찰한 변경안을 승인할 때는 확정한 질문 답변을 사용하세요.', {cause: SAME, next: '앞서 확정한 질문 답변을 승인 답변 파일에 그대로 적어 intake approve를 다시 실행하세요.'});
      if (!priorDecision && documents && (amend.length || Object.values(documents).some(rows=>rows.length)) &&
          decisions.some(choice=>choice.selection!=='A')) {
        const config=json(baseFile(root,state.baseline,'lubyanka.json'),'기준 설정');
        const targets=Object.fromEntries(Object.entries(documents).map(([id,rows])=>[id,[
          ...rows.map(({path,governs})=>({path,governs,current:readProductDocument(root,state.head,path)})),
          ...(previous.record.amendments?.[id] ?? []).map(({path,protected:guarded})=>{
            const kind=amendmentKind(path,config.contract);
            return {path,amend:kind,current:readProductDocument(root,state.head,path,kind),...(guarded ? {protected:true} : {})};
          })
        ]]));
        await markAppliedAmendments(root,targets);
        const packet={phase:'documents',instruction:state.instruction,orders:previous.record.mapped.parts,
          documentTargets:targets,confirmedDecisions:decisions,axes:previous.record.draft.axes,
          ...(actions ? {actions:clarifiedActions(previous.record,actions)} : {})};
        const documentPrompt=documentInstruction+(amend.length ? amendmentInstruction : '');
        // The answer's document pass looks at the targets the way the scan does: a path or count that does not match
        // is asked once more with the expected paths, and a document still missing is filled as unchanged unless it is
        // an amendment or new.
        const askedAgain=async(prompt,data,retry)=>{
          const sent=retry ? {...packet,...data} : packet;
          const response=scout(root,config,prompt,sent);
          const pool = providerPoolOf(config);
          useProviderModels(config);
          return response.documents ?? assign(pool[0],provider=>oneShot(provider,prompt,sent),
            {pool,lead:'문서 초안을 마칠 수 없습니다',again:'같은 명령을 다시 실행하세요'}).response.documents;
        };
        const asked=await documentProposal(targets,await askedAgain(documentPrompt),{
          again:()=>{
            const expected=expectedDocumentsInstruction(targets);
            return askedAgain(documentPrompt+expected,{documentsRetry:true,expectedDocuments:expectedDocumentPaths(targets)},true);
          },raw:state.instruction,after:'이 승인은 이미 보인 예심을 바꾸지 않습니다. 기본값(A)으로 승인하거나, 지시 원문에 그 문서의 경로와 쓸 내용을 적어 새 원문으로 착수하세요.'});
        documents=asked.edits;
        const amendments=asked.amendments;
        rescoutWarnings=asked.warnings;
        unchanged=asked.unchanged;
        const seen=previous.record.unchangedDocuments ?? {};
        const shown=!isDeepStrictEqual(unchanged,seen) && (Object.keys(unchanged).length || Object.keys(seen).length);
        // The user approved the list of filled documents they saw. A different list is shown and waited on again.
        if (amend.length || shown) {
          const {unchangedDocuments:_,...rest}=previous.record;
          const record={...rest,...(Object.keys(seen).length ? {rescoutedFrom:seen} : {}),...(Object.keys(unchanged).length ? {unchangedDocuments:unchanged} : {}),documents,...(amend.length ? {amendments} : {}),amendmentDecision:reply.decision,
            ...(actions ? {amendmentActions:actions} : {})};
          const result={status:'pending',record,digest:hash(JSON.stringify(record)),reason:'AMENDMENT_RESCOUTED'};
          await save(directory,'task.json',{...state,intake:result,plan:undefined,receipts:{}});
          const notes=[...rescoutWarnings,...rescoutedNotes(record)];
          return notes.length ? {...result,warnings:notes} : result;
        }
      }
      await commitPolicyPin(root,previous.record);
      const result=approvedResult(previous,{decisions,documents,open,amend,openRead,actions,policy,...(unchanged ? {unchanged} : {})});
      await save(directory,'task.json',{...state,intake:result,plan:undefined,receipts:{}});
      await archiveApproval(directory,state,result,await sessionApproval(directory,state,reply));
      return rescoutWarnings.length ? {...result,warnings:rescoutWarnings} : result;
    }
    throw refusal('INTAKE-USAGE', 'INPUT', '예심 상태에 맞는 scan, status 또는 approve를 지정하세요.', {cause: '지금 예심 상태에서 받지 않는 명령이거나 인수가 맞지 않습니다.', next: 'intake status로 예심 상태를 확인하고, 상태에 맞는 scan <지시 폴더>·status·approve <답변 파일> 중 하나로 다시 실행하세요.'});
  });
}

export function approvedIntake(state) {
  const row=state.intake;
  if (row?.status!=='approved' || row.record.task!==state.task || row.record.head!==state.head ||
      row.record.rawHash!==hash(state.instruction) || row.digest!==hash(JSON.stringify(row.record)) ||
      !isDeepStrictEqual(row.open,openingPaths(row.record).length ? openingPaths(row.record) : undefined) ||
      !isDeepStrictEqual(row.openRead,readOpeningPaths(row.record).length ? readOpeningPaths(row.record) : undefined) ||
      !isDeepStrictEqual(row.policyApproved,policyToken(row.record)) ||
      !isDeepStrictEqual(row.amend,amendmentTokens(row.record).length ? amendmentTokens(row.record) : undefined) ||
      row.seal!==sealFor(row)) throw refusal('INTAKE-APPROVED-MISSING', 'STATE', '현재 원문·범위에 승인된 고스플란 예심이 필요합니다', {cause: '승인된 예심 기록이 없거나 승인 뒤 원문·범위·기준 커밋·승인 봉인 중 하나가 바뀌었습니다.', next: 'intake scan <지시 폴더>로 예심을 다시 열고 승인한 뒤 plan을 다시 실행하세요.'});
  if (!isDeepStrictEqual(row.actions,approvedActions(row.record,row))) throw refusal('INTAKE-ACTIONS-APPROVED-MISSING', 'STATE', '현재 원문에 승인된 행위 선택이 필요합니다. 새 원문으로 착수해 예심에서 행위마다 선택하세요.', {cause: SAME, next: '새 원문으로 begin부터 착수해 예심에서 행위마다 선택하세요.'});
  return row;
}
