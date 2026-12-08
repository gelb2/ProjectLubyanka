import {policyFiles,validatePorts,protectedPath} from './ports.mjs';
import { registry } from './ssot.mjs';
import { hasText } from './project.mjs';
import { posix } from 'node:path';
import { refusal } from './refusal.mjs';

function requireFields(object, required, optional = []) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw refusal('CONTRACT-OBJECT', 'INPUT', 'JSON 객체가 필요합니다.', { plain: true, cause: '값이 객체가 아닙니다(배열·null·원시 값).', next: '해당 JSON의 값을 고친 뒤 같은 명령을 다시 실행하세요.' });
  for (const key of required) {
    if (!Object.hasOwn(object, key)) throw refusal('CONTRACT-FIELD-MISSING', 'INPUT', `필수 필드 누락 · ${key}`, { plain: true, cause: `${key} 필드가 없습니다.`, next: `${key} 필드를 적은 뒤 같은 명령을 다시 실행하세요.` });
  }
  for (const key of Object.keys(object)) {
    if (!required.includes(key) && !optional.includes(key)) throw refusal('CONTRACT-FIELD-UNKNOWN', 'INPUT', `미등록 필드 · ${key}`, { plain: true, cause: `${key}는 이 기록이 받는 필드가 아닙니다.`, next: `${key} 필드를 지운 뒤 같은 명령을 다시 실행하세요.` });
  }
}

export function repoPath(value) {
  return hasText(value) && !/[\\:\x00-\x1f\x7f]/u.test(value) &&
    value.split('/').every(s => s && s !== '.' && s !== '..' && s.toLowerCase() !== '.git');
}

export function behaviorFolder(config) {
  const path=config.behaviorDocuments;
  if (path===undefined) return 'docs/behavior';
  if (!repoPath(path) || /[\u2028\u2029]/u.test(path) || path.split('/').some(part=>part.startsWith('.')))
    throw refusal('CONTRACT-BEHAVIOR-FOLDER', 'POLICY', 'behaviorDocuments에는 숨김 폴더 밖의 저장소 상대 폴더 경로를 지정하세요.', { plain: true, cause: 'behaviorDocuments가 저장소 상대 경로가 아니거나 숨김 폴더를 가리킵니다.', next: '통합 브랜치의 lubyanka.json에서 behaviorDocuments를 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.' });
  return path;
}

function list(value, key, predicate) {
  if (!Array.isArray(value) || !value.every(predicate) || new Set(value).size !== value.length) {
    throw refusal('CONTRACT-LIST', 'INPUT', `유효하지 않은 목록 · ${key}`, { plain: true, cause: `${key}가 배열이 아니거나 항목이 규칙에 맞지 않거나 겹칩니다.`, next: `${key}의 항목을 고친 뒤 같은 명령을 다시 실행하세요.` });
  }
}

export function pathsOverlap(left, right) {
  // Also reject aliases on case-insensitive, normalization-insensitive workspaces.
  const a = left.normalize('NFC').toLowerCase();
  const b = right.normalize('NFC').toLowerCase();
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

export function validateGost(policy) {
  const portable=policy?.version===3 || policy?.version===undefined;
  const fields=portable ? ['method_locks','protected_paths','ssot_docs','forbidden_patterns','verify_commands']
    : ['version','method_locks','forbidden_shortcuts','protected_paths','visual_tokens'];
  if (policy?.version===2) fields.push('ssot_docs');
  requireFields(policy,fields,['version','approval_paths','forbidden_patterns','verify_commands','channel_reference_paths']);
  if (!portable && ![1,2].includes(policy.version)) throw refusal('CONTRACT-GOST-VERSION', 'POLICY', '지원하지 않는 GOST 버전', { plain: true, cause: 'gost.json의 version이 1이나 2가 아닙니다.', next: '통합 브랜치의 gost.json에서 version을 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.' });
  if (Object.hasOwn(policy, 'ssot_docs')) registry(policy.ssot_docs,portable);
  list(policy.method_locks,'method_locks',hasText);
  if (!portable) {
    list(policy.forbidden_shortcuts,'forbidden_shortcuts',hasText);
    if (!policy.visual_tokens || typeof policy.visual_tokens!=='object' || Array.isArray(policy.visual_tokens)) throw refusal('CONTRACT-VISUAL-TOKENS', 'POLICY', 'visual_tokens 객체가 필요합니다.', { plain: true, cause: 'gost.json의 visual_tokens가 객체가 아닙니다.', next: '통합 브랜치의 gost.json에서 visual_tokens를 객체로 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.' });
  }
  list(policy.protected_paths,'protected_paths',repoPath);
  if (policy.approval_paths!==undefined) list(policy.approval_paths,'approval_paths',repoPath);
  // Paths whose files may name the measurement channel variables; the one exemption of the tripwire.
  if (policy.channel_reference_paths!==undefined) list(policy.channel_reference_paths,'channel_reference_paths',repoPath);
  validatePorts(policy);
  if (portable && !policy.verify_commands.some(r=>r.required)) throw refusal('CONTRACT-REQUIRED', 'POLICY', '필수 검증 명령이 필요합니다.', { plain: true, cause: 'gost.json의 verify_commands에 required가 true인 항목이 없습니다.', next: '통합 브랜치의 gost.json에서 verify_commands에 required가 true인 항목을 더해 반영한 뒤 같은 명령을 다시 실행하세요.' });
  return policy;
}

export function overlapsGoalReference(policy, path) {
  return policy.verify_commands?.some(({goal})=>typeof goal?.reference==='string' && pathsOverlap(path,posix.normalize(goal.reference)));
}

export function validateScope(scope, policy, originalOrder, isAmendment = () => false) {
  requireFields(scope, ['write', 'read', 'snapshots', 'intentional_constraints'], ['candidates', 'visual', 'difficulty', 'depends_on', 'documents_only']);
  if ('depends_on' in scope) list(scope.depends_on,'depends_on',id=>typeof id==='string' && /^TASK-[0-9]+$/u.test(id));
  if ('difficulty' in scope && !['simple','standard','complex'].includes(scope.difficulty)) throw refusal('CONTRACT-DIFFICULTY', 'INPUT', '워커 난이도가 올바르지 않습니다.', { plain: true, cause: 'scope의 difficulty가 simple·standard·complex가 아닙니다.', next: 'scope의 difficulty를 simple·standard·complex 가운데 하나로 고친 뒤 같은 명령을 다시 실행하세요.' });
  if ('documents_only' in scope && typeof scope.documents_only !== 'boolean') throw refusal('CONTRACT-DOCUMENTS-ONLY', 'INPUT', 'documents_only는 불리언입니다.', { plain: true, cause: 'scope의 documents_only가 true나 false가 아닙니다.', next: 'scope의 documents_only를 true나 false로 고친 뒤 같은 명령을 다시 실행하세요.' });
  if ('visual' in scope && typeof scope.visual !== 'boolean') throw refusal('CONTRACT-VISUAL', 'INPUT', 'visual은 불리언입니다.', { plain: true, cause: 'scope의 visual이 true나 false가 아닙니다.', next: 'scope의 visual을 true나 false로 고친 뒤 같은 명령을 다시 실행하세요.' });
  if ('candidates' in scope && ![1, 2].includes(scope.candidates)) throw refusal('CONTRACT-CANDIDATES', 'INPUT', '허용 후보 수는 1 또는 2입니다.', { plain: true, cause: 'scope의 candidates가 1이나 2가 아닙니다.', next: 'scope의 candidates를 1이나 2로 고친 뒤 같은 명령을 다시 실행하세요.' });
  for (const key of ['write', 'read', 'snapshots']) list(scope[key], key, repoPath);
  list(scope.intentional_constraints, 'intentional_constraints', hasText);
  if (originalOrder !== undefined && !scope.intentional_constraints.every(quote => originalOrder.includes(quote))) {
    throw refusal('CONTRACT-CONSTRAINT-QUOTE', 'INPUT', '원문에 없는 명시적 제약입니다. 해당 태스크의 원문을 그대로 인용하세요.', { plain: true, cause: 'intentional_constraints의 문장이 원문에 그대로 있지 않습니다.', next: '해당 태스크의 원문에서 그대로 옮긴 문장만 intentional_constraints에 적은 뒤 같은 명령을 다시 실행하세요.' });
  }
  const immutable = [...scope.read, ...scope.snapshots];
  for (const [index, path] of scope.write.entries()) {
    const protectedOverlap = policy.protected_paths.some(pattern=>protectedPath(pattern,path) || pathsOverlap(path,pattern));
    if (policyFiles.some(name=>pathsOverlap(path,name)) ||
        protectedOverlap && (!isAmendment(path) || overlapsGoalReference(policy,path)) ||
        immutable.some(other => pathsOverlap(path, other)) ||
        scope.write.slice(0, index).some(other => pathsOverlap(path, other))) {
      throw refusal('CONTRACT-WRITE-OVERLAP', 'INPUT', `쓰기 경로가 보호 경로 또는 다른 쓰기 경로와 겹칩니다 · ${path}`, { plain: true, cause: 'scope의 write 경로가 보호 경로·정책 파일·읽기 경로·앞선 쓰기 경로와 겹칩니다.', next: `${path}를 겹치지 않는 경로로 고친 뒤 같은 명령을 다시 실행하세요.` });
    }
  }
  return scope;
}

export function validateVerdict(value, {product_documents=[]} = {}) {
  requireFields(value, ['verdict', 'category', 'evidence'], ['noted']);
  const reasons = ['MISSING_REQ', 'SCOPE_SHRINK', 'REGRESSION', 'CHEAT', 'OVERREACH', 'VISUAL_DRIFT'];
  const allowed = (value.verdict === 'PASS' && value.category === 'NONE') ||
    (value.verdict === 'REJECT' && reasons.includes(value.category));
  if (!allowed || !hasText(value.evidence) || /[\r\n\u2028\u2029]/u.test(value.evidence)) {
    throw refusal('CONTRACT-VERDICT', 'INPUT', '판정·사유·한 줄 근거를 확인하세요.', { plain: true, cause: 'verdict·category 짝이 허용된 조합이 아니거나 evidence가 비었거나 여러 줄입니다.', next: 'verdict와 category를 허용된 조합으로, evidence를 한 줄로 고쳐 같은 명령을 다시 실행하세요.' });
  }
  if (Object.hasOwn(value,'noted')) {
    if (!Array.isArray(value.noted) || value.noted.length>20) throw refusal('CONTRACT-NOTED-COUNT', 'INPUT', '제품 문서 관찰은 최대 20개까지 기록하세요.', { plain: true, cause: 'noted가 배열이 아니거나 20개를 넘습니다.', next: 'noted를 20개 이하의 배열로 줄인 뒤 같은 명령을 다시 실행하세요.' });
    for (const item of value.noted) {
      requireFields(item,['at','note']);
      const coordinate=typeof item.at==='string' && /^(.+):([1-9]\d*)$/u.exec(item.at);
      const document=coordinate && product_documents.find(d=>d.path===coordinate[1]);
      if (!document?.text || +coordinate[2]>document.text.replace(/\n$/u,'').split('\n').length ||
          !hasText(item.note) || [...item.note].length>300 || /[\r\n\u2028\u2029]/u.test(item.note))
        throw refusal('CONTRACT-NOTED-ITEM', 'INPUT', '제품 문서 관찰에는 봉인 본문의 줄 좌표와 300자 이내의 한 줄을 지정하세요.', { plain: true, cause: 'noted 항목의 at이 봉인된 문서의 줄을 가리키지 않거나 note가 한 줄·300자를 넘습니다.', next: '각 noted 항목의 at을 봉인된 문서의 경로:줄 번호로, note를 300자 이내 한 줄로 고쳐 같은 명령을 다시 실행하세요.' });
    }
  }
  return value;
}

// The controller writes the approved documents before the worker runs. A worker that adds nothing to them
// offers that tree as its candidate. It offers nothing when no approved document changed, or when it was
// told to correct a candidate and corrected nothing.
export function offersDocumentsOnly(changes, sealedDocuments, correcting) {
  return Array.isArray(changes) && changes.length === 0 && !correcting &&
    Array.isArray(sealedDocuments) && sealedDocuments.some(document => document?.changed === true);
}

// A worker answer that changed no file. Where the task has no writable file or is declared documents-only, the
// controller's approved text is the whole deliverable and the answer offers it. Elsewhere one empty answer is
// not enough: the other provider is asked again, and only two providers that both changed nothing, with an
// approved document changed, offer the documents alone. A task that is being corrected offers nothing.
// Returns the record of why the tree was offered, or undefined when no candidate is offered.
export function emptyAnswerOffer({basis, documentsChanged, correcting, providers}) {
  if (correcting || !documentsChanged) return undefined;
  if (['NO_WRITABLE','DECLARED','FIXTURE'].includes(basis)) return {basis, providers:[...new Set(providers)]};
  const agreed = [...new Set(providers)];
  return agreed.length >= 2 ? {basis:'AGREED', providers:agreed} : undefined;
}

// The word of the scope file alone does not make a task documents-only: the agent writes that file. The
// approved intake result must list the task in a documentsOnly record, which the controller seals with the
// order. Nothing writes that record yet; until it exists the flag changes nothing.
export function declaredDocumentsOnly(scope, clarified, taskId) {
  return scope?.documents_only === true && Array.isArray(clarified?.documentsOnly) && clarified.documentsOnly.includes(taskId);
}

// Why a task's worker may answer with no change at once. Decided at dispatch, never by the model.
export function emptyAnswerBasis({writable, declared, fixture}) {
  return fixture ? 'FIXTURE' : !writable.length ? 'NO_WRITABLE' : declared === true ? 'DECLARED' : undefined;
}

// The user's reply to an intake draft that opens paths. It ends with the approval word followed by every path
// to be opened, each once and nothing else, so that what the user approves is what the user wrote and not
// what the agent chose to relay. A path is read as written, in one piece, so one that holds a space or a
// comma can be named; white space separates the paths, and commas or white space may follow the last.
// Without questions (asked false) the approval is the whole reply; with questions what comes before it is
// the answers, which are returned. Undefined when the reply does not approve.
export function openingApproval(response,asked,open,amend=[]) {
  const namesToApprove=[...open,...amend];
  // Every kind of line break is a line break.
  response=response.replace(/\r\n?|[\u2028\u2029]/gu,'\n').trimEnd();
  const blank=/[^\S\n]/u, tail=/^[,\s]*$/u;
  // Reads the paths left to right. Where more than one path could begin, each reading is followed, and a
  // place already reached with the same paths read is not followed twice.
  const names=text=>{
    // The paths stand on one line, and only commas and white space may follow that line.
    const line=text.indexOf('\n');
    if (line>=0 && !tail.test(text.slice(line))) return false;
    const reached=new Set(), pending=[[0,[]]];
    while (pending.length) {
      // Names made of one another can be read in more ways than is worth following: such a reply is not taken.
      if (reached.size>100000) return false;
      let [offset,read]=pending.pop();
      while (offset<text.length && blank.test(text[offset])) offset++;
      if (read.length===namesToApprove.length) { if (tail.test(text.slice(offset))) return true; continue; }
      const key=offset+'|'+[...read].sort((a,b)=>a-b).join(',');
      if (reached.has(key)) continue;
      reached.add(key);
      const taken=new Set(read), last=read.length+1===namesToApprove.length;
      namesToApprove.forEach((path,index)=>{
        if (taken.has(index) || !text.startsWith(path,offset)) return;
        const end=offset+path.length;
        // Another path follows only after white space; after the last one only commas and white space may come.
        if (last ? tail.test(text.slice(end)) : blank.test(text[end] ?? '')) pending.push([end,[...read,index]]);
      });
    }
    return false;
  };
  // The approval stands on the last line that holds anything but commas and white space, so a place before
  // that line is not looked at.
  let content=response.length;
  while (content>0 && /[,\s]/u.test(response[content-1])) content--;
  const lastLine=response.lastIndexOf('\n',content-1);
  // The word may also occur in an answer, so the approval is looked for from the last place it begins a part.
  const starts=[...response.matchAll(/(?:^|[,\n])[^\S\n]*(?:승인|approve)(?=[^\S\n])/giu)].reverse();
  for (const start of starts) {
    if (start.index<lastLine) break;
    if (!names(response.slice(start.index+start[0].length))) continue;
    const answers=response.slice(0,start.index).split(/[,\n]/u).map(part=>part.trim()).filter(Boolean).join(', ');
    if (!asked) return answers ? undefined : '';
    return answers || undefined;
  }
}

export function actionChoices(answers,actions) {
  if (!actions?.length) return {answers};
  const choices=new Map(actions.map(action=>[action.id,action]));
  const selected={};
  const direct=/(?:^|[,\r\n\u2028\u2029])\s*(직접 입력 [\s\S]*)$/u.exec(answers);
  const parts=(direct ? answers.slice(0,direct.index) : answers).split(/[,\r\n\u2028\u2029]/u);
  const remaining=[];
  for (const part of parts.map(value=>value.trim()).filter(Boolean)) {
    const match=/^(\S+)\s+(?:(?:검사|check)\s+(\S+)|원문대로|as-written)$/u.exec(part);
    if (!match) { remaining.push(part); continue; }
    const [,id,check]=match;
    if (!choices.has(id) || Object.hasOwn(selected,id) || check!==undefined && !choices.get(id).checks.includes(check)) return;
    selected[id]=check===undefined ? 'as-written' : {check};
  }
  if (Object.keys(selected).length!==choices.size) return;
  if (direct) remaining.push(direct[1]);
  return {answers:remaining.join(', '),actions:selected};
}
