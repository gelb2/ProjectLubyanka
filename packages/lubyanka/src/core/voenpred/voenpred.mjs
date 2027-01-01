import {admission,admittedCheck,cancelled} from '../control/halt.mjs';
import {readProductDocument} from '../gosplan/product-documents.mjs';
import {runVerification} from '../../../verify-adapter.mjs';
import {declaredDocumentsOnly} from '../shared/pipeline-contract.mjs';
import {pathMatches, patternMatches, validateCheckOwnership, verifyCommands} from '../shared/ports.mjs';
import { selectTask } from '../gosplan/dispatch.mjs';
import { matchesRule } from '../razbor/ecn.mjs';
import { isSupportedProvider } from '../shared/provider.mjs';
import { governs, runBinding } from '../shared/ssot.mjs';
import { isDeepStrictEqual } from 'node:util';
import { baseFile, latest, observe, publish } from '../gosplan/gosplan.mjs';
import { git, gitText, hostLimitsOf, runLab } from '../shared/lab.mjs';
import { hash, hasText, json } from '../shared/project.mjs';
import { lockedPacket } from '../sharashka/worker.mjs';
import { additions, blobBytes, changedEntries, nonTextAt, treeEntries } from '../shared/tree-delta.mjs';
import { refusal } from '../shared/refusal.mjs';

function changes(root, base, tree) {
  return changedEntries(root, base, tree).map(({path,before,after}) => ({ path, before:before?.mode ?? '000000', after:after?.mode ?? '000000' }));
}

const nonText = found => found.kind + ' 첫 위치 ' + found.offset;

// A text file does not turn into a binary one, and a new binary file is let in only where the repository
// keeps such files. What is let in is still read for forbidden patterns, byte for byte.
export function checkContent(root, head, entries, exempt = () => false) {
  let textExtensions;
  const isTextExtension = extension => {
    textExtensions ??= new Map();
    if (!textExtensions.has(extension)) {
      const tracked = [...treeEntries(root, head)].filter(([path, entry]) => entry.type === 'blob' && extensionOf(path) === extension)
        .sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0).slice(0, 64);
      textExtensions.set(extension, tracked.length > 0 && tracked.every(([, entry]) => !nonTextAt(blobBytes(root, entry.oid))));
    }
    return textExtensions.get(extension);
  };
  for (const { path, before, after } of entries) {
    if (!after || after.type !== 'blob' || exempt(path)) continue;
    const bytes = blobBytes(root, after.oid);
    const found = nonTextAt(bytes);
    if (!found) continue;
    if (before?.type === 'blob') {
      if (!nonTextAt(blobBytes(root, before.oid))) throw new Error(path + ':1 텍스트 파일이 이진 내용으로 바뀌었습니다 · ' + nonText(found));
      continue;
    }
    if (bytes.subarray(0, 2).toString('latin1') === '#!') throw new Error(path + ':1 실행 스크립트가 이진 내용입니다');
    const extension = extensionOf(path);
    if (extension && isTextExtension(extension))
      throw new Error(path + ':1 이 저장소에서 .' + extension + ' 파일은 모두 텍스트인데 후보는 이진 내용입니다 · ' + nonText(found));
  }
}

function extensionOf(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function checkTamper(root, task, candidate, locked) {
  if (candidate.head !== task.head || candidate.attempt !== task.attempt || candidate.lockHash !== task.lockHash ||
      gitText(root, ['rev-parse','refs/lubyanka/candidates/' + candidate.id]) !== candidate.tree) throw new Error('후보·잠금·시도 결합이 다릅니다.');
  for (const [path, expected] of Object.entries({...locked['protected_hashes.json'], ...locked['baseline.json'].fixtures})) {
    if (hash(baseFile(root,candidate.tree,path)) !== expected) throw new Error(path + ':1 보호 파일 변경');
  }
  const rows = changes(root, task.head, candidate.tree);
  if (!rows.length) throw new Error('검사할 변경 파일이 없습니다.');
  const docs=locked['product-documents.json'] ?? [];
  const amended=locked['amended.json'] ?? [];
  for (const doc of docs) {
    if (readProductDocument(root,candidate.tree,doc.path)!==doc.text) throw Error(doc.path+':1 · 봉인한 제품 문서와 후보가 다릅니다.');
  }
  for (const doc of amended) {
    if (hash(doc.text)!==doc.sha256 || !baseFile(root,candidate.tree,doc.path).equals(Buffer.from(doc.text)))
      throw Error(doc.path+':1 · 봉인한 지침·계약 본문과 후보가 다릅니다.');
  }
  // A candidate registered with no change from the worker is accepted only for the reason it recorded, and
  // only where the sealed task bears that reason out.
  if (candidate.rules>=1) {
    const writable=locked['scope.json'].write.filter(path=>!amended.some(doc=>doc.path===path) && !docs.some(doc=>doc.path===path && doc.changed));
    if (!rows.some(row=>writable.includes(row.path))) {
      const {basis,providers}=candidate.noChange ?? {};
      const bears=basis==='NO_WRITABLE' ? !writable.length : basis==='DECLARED' ? declaredDocumentsOnly(locked['scope.json'],locked['clarified_axioms.json'],task.id) :
        basis==='AGREED' ? Array.isArray(providers) && new Set(providers).size===2 && providers.every(name=>isSupportedProvider(name)) :
        basis==='FIXTURE' ? candidate.provider==='fixture' : false;
      if (!bears) throw Error('쓰기 범위의 파일이 하나도 바뀌지 않았습니다 · 문서만 고치는 과업으로 봉인되지 않았고 두 제공자의 빈 답 기록도 없습니다');
    }
  }
  for (const row of rows) {
    if (amended.some(doc=>doc.path===row.path)) {
      if (row.after==='100644' && row.before==='000000' || row.before===row.after && ['100644','100755'].includes(row.after)) continue;
      throw Error(row.path+':1 지침·계약 파일 모드 이탈');
    }
    if (docs.some(doc=>doc.path===row.path && doc.changed && row.after==='100644' && ['000000','100644'].includes(row.before))) continue;
    if (!locked['scope.json'].write.includes(row.path) || ![row.before,row.after].every(m => ['000000','100644','100755'].includes(m)) ||
        (row.before !== '000000' && row.after !== '000000' && row.before !== row.after)) throw new Error(row.path + ':1 허용 경로·모드 이탈');
  }
  checkContent(root, task.head, changedEntries(root, task.head, candidate.tree),
    path => docs.some(doc=>doc.path===path) || amended.some(doc=>doc.path===path));
  return rows;
}

export function checkPatterns(root, head, tree, rows, policy, gates) {
  const entries = new Map(changedEntries(root, head, tree).map(entry => [entry.path, entry]));
  for (const {path} of rows) {
    const entry = entries.get(path);
    if (!entry) continue;
    for (const {line, text} of additions(root, entry)) {
      for (const rule of policy.forbidden_patterns ?? []) {
        if (pathMatches(rule.scope_glob,path) && patternMatches(rule.regex,text)) throw Error(path+':'+Math.max(1,line)+' '+rule.id+' · '+rule.reason);
      }
      if ((policy.forbidden_shortcuts ?? []).some(shortcut => text.includes(shortcut)) || gates.some(rule=>matchesRule(rule,text))) throw new Error(path + ':' + Math.max(1,line) + ' 금지 패턴');
    }
  }
}

// Tripwire: the measuring channel's names belong to the host. Judged code that names them is refused.
// Hosts whose product handles these names list those paths in policy.channel_reference_paths.
function checkChannelReference(root, head, tree, rows, policy, exempt) {
  const entries = new Map(changedEntries(root, head, tree).map(entry => [entry.path, entry]));
  for (const {path} of rows) {
    const entry = entries.get(path);
    if (!entry || exempt.includes(path) || (policy.channel_reference_paths ?? []).some(glob=>pathMatches(glob,path))) continue;
    for (const {line, text} of additions(root, entry)) {
      if (/LUBYANKA_[A-Z0-9_]+/u.test(text)) throw Error(path+':'+Math.max(1,line)+' LUBYANKA_CHANNEL · 검측이 쓰는 통로의 이름을 후보가 참조합니다');
    }
  }
}

function measure(root, tree, config, rule) {
  if (!rule || !Array.isArray(rule.command) || !rule.expected || Array.isArray(rule.expected) || !Object.keys(rule.expected).length) throw new Error('등록한 관측 기준이 비었습니다.');
  const run = runLab(root,tree,config.image,rule.command,undefined,hostLimitsOf(config));
  if (run.exitCode !== 0) throw Object.assign(Error('관측기 실행 실패 · '+run.exitCode),{runtimeCode:'MEASURE_EXIT_'+run.exitCode});
  let actual;
  try { actual=json(run.stdout,'독립 관측'); } catch (error) { throw Object.assign(error,{runtimeCode:'MEASURE_PROTOCOL'}); }
  if (!actual || Array.isArray(actual) || !isDeepStrictEqual(Object.keys(actual).sort(),Object.keys(rule.expected).sort())) throw Object.assign(Error('관측 항목 누락·추가 또는 빈 실측'),{runtimeCode:'MEASURE_PROTOCOL'});
  for (const [key, expected] of Object.entries(rule.expected)) {
    const bounded = expected && typeof expected === 'object' && Object.keys(expected).every(k=>['min','max'].includes(k)) && Object.keys(expected).length > 0;
    const ok = bounded ? Object.values(expected).every(Number.isFinite) && Number.isFinite(actual[key]) &&
      actual[key] >= (expected.min ?? -Infinity) && actual[key] <= (expected.max ?? Infinity) : isDeepStrictEqual(actual[key],expected);
    if (!ok) {
      const error=Error('관측 불일치 · ' + key + ' 실측 ' + JSON.stringify(actual[key]).slice(0,100));
      if (Number.isFinite(actual[key]) && (Number.isFinite(expected) || bounded)) {
        error.delta={metric:key,expected,observed:actual[key],measurementHash:hash(run.stdout)};
      }
      throw error;
    }
  }
  return actual;
}

function regression(root, candidate, locked, checks) {
  if (!locked['characterize.json']) return;
  const baseline = structuredClone(locked['baseline.json'].baseline);
  for (const change of checks.replaceCases ?? []) {
    if (!Number.isInteger(change.index) || !baseline.cases[change.index] || !hasText(change.quote) ||
        !locked['raw_order.txt'].includes(change.quote) || !Object.hasOwn(change,'output')) throw new Error('원문 근거가 없는 특성화 기준 변경');
    baseline.cases[change.index].output = change.output;
  }
  const observed = observe(root,candidate.tree,locked['characterize.json'],locked['scope.json'],hostLimitsOf(locked['checks.json']));
  if (!isDeepStrictEqual(observed,baseline)) throw new Error('특성화 사례 또는 시그니처 회귀');
}

export function inspect(root, task, candidate, locked) {
  const target = { id:task.id, attempt:task.attempt, token:task.token, head:task.head, tree:candidate.tree, lockHash:task.lockHash };
  const observations = {};
  const checks = locked['checks.json'];
  let stage = 'TAMPER', localBuild = false;
  const pass=()=>{
    const bound=locked['clarified_axioms.json']?.actions?.filter(action=>action.choice==='check');
    if (bound?.length) {
      stage='VERIFY';
      observations.actions=[];
      for (const {id,check} of bound) {
        const observation=check.startsWith('verify:')
          ? observations.commands?.find(row=>row.id===check.slice(7))
          : ['checks:build','checks:oracle','checks:metrics'].includes(check) ? observations[check.slice(7)] : undefined;
        if (observation===undefined) throw Object.assign(Error('이번 후보의 행위 검사 관측이 없습니다 · '+id+' · '+check+
          ' · 검측에서 이 검사를 실행하도록 등록하세요.'),{code:'ACTION_CHECK_MISSING'});
        observations.actions.push({id,check,observation});
      }
    }
    return {target,verdict:'PASS',observations};
  };
  try {
    const rows = checkTamper(root, task, candidate, locked);
    observations.paths = rows.map(row=>row.path);
    stage = 'ANTI_CHEAT';
    checkPatterns(root,task.head,candidate.tree,rows,locked['gost.json'],locked['gate-rules.json'] ?? []);
    checkChannelReference(root,task.head,candidate.tree,rows,locked['gost.json'],
      [...(locked['product-documents.json'] ?? []),...(locked['amended.json'] ?? [])].map(doc=>doc.path));
    const policy=locked['gost.json'];
    stage='VERIFY';
    validateCheckOwnership(policy,checks ?? {});
    const documents=(locked['ssot.json'] ?? []).filter(doc=>rows.some(row=>governs(doc,row.path)));
    const bindingChecks={...checks,verify_commands:policy.verify_commands};
    if (policy.verify_commands?.length) {
      stage='VERIFY';
      observations.commands=[];
      try {
        // Locks sealed by 0.14.7 and earlier carry no channel and keep the file channel.
        const channel=checks.measurementChannel==='descriptor' ? 'descriptor' : 'file';
        verifyCommands(policy.verify_commands,(rule,args,options)=>runVerification(root,candidate.tree,checks,args,rule.timeout_ms,options),observations.commands,{channel});
      } catch (error) {
        const doc=documents.find(item=>item.verified_by.includes(error.ruleId));
        if (doc) {
          stage='DOC_DRIFT';
          error.message=doc.path+'#'+doc.section+':'+doc.start+' · '+error.message;
        }
        localBuild=Boolean(error.localBuild);
        throw error;
      }
    }
    stage='DOC_DRIFT';
    const completed=new Set(observations.commands?.map(row=>row.id));
    for (const doc of documents) runBinding(root,candidate.tree,doc,bindingChecks,completed);
    if (policy.verify_commands?.length) {
      if (!checks.build && !checks.oracle) {
        stage='ORACLE';
        regression(root,candidate,locked,checks);
        if (checks.metrics) {
          stage='METRICS';
          observations.metrics=measure(root,candidate.tree,checks,checks.metrics);
        }
        return pass();
      }
    }
    stage = 'BUILD';
    if (!checks?.image || !Array.isArray(checks.build) || !checks.build.length) throw new Error('등록한 독립 빌드 명령이 없습니다.');
    const build = runLab(root,candidate.tree,checks.image,checks.build,undefined,hostLimitsOf(checks));
    if (build.exitCode !== 0) {
      const code=checks.local_build_pattern;
      localBuild=typeof code==='string' && build.exitCode===1 && patternMatches(code,build.stderr);
      throw new Error('빌드 실패 · '+build.exitCode);
    }
    observations.build = build.exitCode;
    stage = 'ORACLE';
    observations.oracle = measure(root,candidate.tree,checks,checks.oracle);
    regression(root,candidate,locked,checks);
    if (checks.metrics) {
      stage = 'METRICS';
      observations.metrics = measure(root,candidate.tree,checks,checks.metrics);
    }
    return pass();
  } catch (error) {
    return {target,verdict:'REJECT',stage,...(error.ruleId ? {rule_id:error.ruleId} : {}),localBuild,
      type:error.code || error.runtimeCode ? 'FAULT' : 'DELTA',
      ...(error.code || error.runtimeCode ? {faultCode:String(error.code ?? error.runtimeCode)} : {}),
      ...(error.delta ? {delta:error.delta} : {}),evidence:error.message.split(/\r?\n/u)[0].slice(0,400),observations};
  }
}

export async function voenpred(root) {
  const ledger = await latest(root);
  const cancellation=await cancelled(root,ledger?.plan?.task);
  if (cancellation) return cancellation;
  const task = selectTask(ledger);
  if (task?.state !== 'IN_PROGRESS' || task.worker?.status !== 'PROPOSED' || task.voenpred) throw refusal('VOENPRED-NO-CANDIDATE', 'STATE', '검측할 신규 후보가 없습니다.', {cause: '검측할 후보를 낸 진행 중인 과업이 없거나 이미 검측했습니다.', next: 'gosplan status로 과업 상태를 확인하고 execute를 실행하세요.'});
  if (gitText(root,['rev-parse',ledger.ref]) !== task.head) throw refusal('PIPELINE-BASE-MOVED', 'STATE', '기준 커밋이 이동했습니다.', {cause: '이 브랜치의 끝이 원장이 기록한 기준 커밋에서 움직였습니다.', next: '기준 커밋 이동을 되돌려(원장의 브랜치를 원장이 기록한 커밋으로) 같은 명령을 다시 실행하거나, 지금 브랜치 끝에서 같은 지시로 begin부터 다시 시작하세요.'});
  const locked = await lockedPacket(root,task);
  const reports = [];
  for (const candidate of task.worker.candidates)
    reports.push(await admittedCheck(root,ledger.plan?.task,'measure',[root,task,candidate,locked]));
  const pass = reports.some(r=>r.verdict === 'PASS');
  if (pass) task.state = 'VOENPRED_PASS';
  task.voenpred = { revision:ledger.revision + 1, digest:hash(JSON.stringify(reports)) };
  await admission(root,ledger.plan?.task,()=>publish(root,ledger,{ 'voenpred_report.json':JSON.stringify(reports) }));
  return { status:pass ? 'pass' : 'fail', reports };
}
