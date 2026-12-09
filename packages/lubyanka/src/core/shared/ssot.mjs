import {runVerification} from '../../../verify-adapter.mjs';
import {isDeepStrictEqual} from 'node:util';
import {commandArgs,verifyCommands,globPattern,protectedPath} from './ports.mjs';
import { baseFile } from '../gosplan/gosplan.mjs';
import { git, gitText, hostLimitsOf, runLab } from './lab.mjs';
import { hash } from './project.mjs';
import { repoPath, pathsOverlap } from './pipeline-contract.mjs';
import { refusal } from './refusal.mjs';
const reportDefect = '패키지 결함입니다. 이 문구와 실행한 명령을 함께 보고하세요.';
// ssot_docs, protected_paths and the others of the GOST policy are keys of the policy file, not of lubyanka.json: the one tracked at the
// host root (gost.json or lubyanka.manifest.json), or, for a v1 or v2 policy that is not tracked there, the gost.json of the order folder.
// The verify commands and bindings a document names are in the checks.json of the order folder.
const fixPolicy = key => `정책 파일(호스트 루트에 추적한 gost.json 또는 lubyanka.manifest.json, 호스트 루트에 없으면 지시 폴더의 gost.json)에서 ${key} 항목을 고친 뒤 같은 명령을 다시 실행하세요. 호스트 루트의 파일은 통합 브랜치에 반영해야 합니다.`;
const fixChecks = key => `지시 폴더의 checks.json에서 ${key} 항목을 고친 뒤 같은 명령을 다시 실행하세요.`;
const fixDocument = what => `통합 브랜치의 SSOT 문서에서 ${what}을 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.`;

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function registry(rows,portable=false) {
  if (!Array.isArray(rows)) throw refusal('SSOT-DOCS-ARRAY', 'POLICY', 'ssot_docs 배열이 필요합니다.', { cause: '호스트 정책의 ssot_docs가 배열이 아닙니다.', next: fixPolicy('ssot_docs') });
  const ids = new Set(), paths = new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join() !== (portable?'doc_id,governs,path,verified_by':'doc_id,path') || (typeof row.doc_id!=='string' || !idPattern.test(row.doc_id)) ||
        !repoPath(row.path) || ids.has(row.doc_id) || paths.has(row.path.normalize('NFC').toLowerCase())) throw refusal('SSOT-ENTRY', 'POLICY', 'SSOT 항목 또는 중복', { cause: 'ssot_docs의 항목에 필드가 빠졌거나 틀렸거나, doc_id나 path가 겹칩니다.', next: fixPolicy('ssot_docs') });
    if (portable && (!Array.isArray(row.governs) || !row.governs.length || !row.governs.every(g=>typeof g==='string' && globPattern(g)) ||
        !Array.isArray(row.verified_by) || !row.verified_by.length || !row.verified_by.every(k=>typeof k==='string' && idPattern.test(k)))) throw refusal('SSOT-BINDING', 'POLICY', 'SSOT 바인딩 오류', { cause: 'ssot_docs 항목의 governs나 verified_by가 올바르지 않습니다.', next: fixPolicy('ssot_docs') });
    ids.add(row.doc_id);
    paths.add(row.path.normalize('NFC').toLowerCase());
  }
}

export function governs(document, path) {
  return document.governs.some(rule => typeof rule === 'string' ? globPattern(rule).test(path) : rule.path === path);
}

function bindingCommand(checks, id) {
  const port=checks.verify_commands?.find(rule=>rule.id===id);
  return {port,cmd:port ? port.cmd : checks.bindings?.[id]};
}

const verifierFile=(doc,port,cmd,file)=>!port || file===cmd[0] || !(file===doc.path || governs(doc,file));

// The files that the verify commands of bound documents name, other than the documents and what they govern.
// `spelled` maps an argument to the repository path it names, so that a subject is one however the command writes it.
export function ssotVerificationFiles(documents, checks, spelled = file => file) {
  return documents.flatMap(doc=>(doc.verified_by ?? []).flatMap(id=>{
    const {port,cmd}=bindingCommand(checks,id);
    if (!Array.isArray(cmd)) return [];
    const files=cmd.map(arg=>typeof arg==='string' ? spelled(arg) : arg);
    return files.filter(file=>verifierFile(doc,port,files,file));
  }));
}

export function section(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex(line => /^#{1,6} /u.test(line) && line.replace(/^#+ /u,'') === title);
  if (start < 0 || lines.slice(start + 1).some(line => /^#{1,6} /u.test(line) && line.replace(/^#+ /u,'') === title)) throw refusal('SSOT-SECTION', 'TREE', 'SSOT 섹션 누락 또는 중복', { cause: 'SSOT 문서에 그 제목의 섹션이 없거나 둘 이상 있습니다.', next: fixDocument('섹션 제목이 한 번만 나오게') });
  const depth = lines[start].indexOf(' ');
  const boundary = lines.findIndex((line,index) => index > start && new RegExp('^#{1,' + depth + '} ').test(line));
  return { start:start + 1, end:boundary < 0 ? lines.length : boundary, text:lines.slice(start,boundary < 0 ? undefined : boundary).join('\n') };
}

export function runBinding(root, tree, doc, checks, completedCommands) {
  const symbols = doc.governs.filter(g => typeof g === 'object');
  const found = new Set();
  for (const id of doc.verified_by) {
    const port=checks.verify_commands?.find(row=>row.id===id);
    if (port) {
      if (completedCommands?.has(id)) continue;
      verifyCommands([{...port,required:true}],(rule,args)=>runVerification(root,tree,checks,args,rule.timeout_ms),[]);
      continue;
    }
    const cmd = checks.bindings?.[id];
    if (!Array.isArray(cmd) || !cmd.length) throw refusal('SSOT-VERIFIER-MISSING', 'INPUT', `SSOT 검증기 누락 · ${id}`, { cause: '문서가 가리키는 검증 ID가 verify_commands에도 bindings에도 없습니다.', next: fixChecks('verify_commands 또는 bindings') });
    const run = runLab(root,tree,checks.image,cmd,undefined,hostLimitsOf(checks));
    if (run.exitCode !== 0) throw refusal('SSOT-VERIFIER-FAILED', 'TREE', `${doc.path}#${doc.section}:${doc.start} · ${id}`, { cause: `SSOT 검증 명령 ${id}이 종료 코드 ${run.exitCode}로 끝났습니다.`, next: fixDocument('검증 명령이 실패한 문서 구간') });
    const receipt = JSON.parse(run.stdout);
    if (receipt.id !== id || receipt.pass !== true) throw refusal('SSOT-RECEIPT', 'TREE', `SSOT 검측 실패 · ${id}`, { cause: '검증기의 영수증이 이 검증 ID와 pass:true에 맞지 않습니다.', next: fixDocument('검증기가 통과시키지 않은 문서 구간') });
    for (const sym of receipt.symbols ?? []) found.add(JSON.stringify([sym.path,sym.symbol]));
  }
  for (const sym of symbols) if (!found.has(JSON.stringify([sym.path,sym.symbol]))) throw refusal('SSOT-SYMBOL', 'TREE', `미확인 공개 심볼 · ${sym.symbol}`, { cause: '검증기의 영수증에 이 공개 심볼이 없습니다.', next: fixDocument('governs에 적은 심볼이 실제로 공개되게') });
}

export function sealDocuments(root, head, policy, scope, checks) {
  if (!policy.ssot_docs?.length) return [];
  const tracked = git(root,['ls-tree','-r','--name-only','-z',head]).toString().split('\0').filter(Boolean);
  return policy.ssot_docs.map(row => {
    const text = baseFile(root,head,row.path).toString('utf8');
    const header = /^<!-- lubyanka-ssot (.+) -->\r?\n/u.exec(text);
    if (!header) throw refusal('SSOT-META', 'TREE', `SSOT 메타데이터 누락 · ${row.path}`, { cause: '문서 첫 줄에 lubyanka-ssot 머리 주석이 없습니다.', next: fixDocument('첫 줄의 lubyanka-ssot 머리 주석') });
    const meta = JSON.parse(header[1]);
    if (row.governs && (!isDeepStrictEqual(meta.governs,row.governs) || !isDeepStrictEqual(meta.verified_by,row.verified_by))) throw refusal('SSOT-GOST-MISMATCH', 'POLICY', 'GOST와 SSOT 문서의 바인딩이 다릅니다.', { cause: 'GOST의 governs·verified_by가 SSOT 문서 머리 주석의 것과 다릅니다.', next: `${fixPolicy('ssot_docs')} (문서 머리 주석의 governs·verified_by와 같아야 합니다.)` });
    const headings = [...text.matchAll(/^# (.+)$/gmu)];
    if (meta.section === undefined && headings.length === 1) meta.section=headings[0][1];
    if (meta.doc_id !== row.doc_id || !Array.isArray(meta.governs) || !meta.governs.length ||
        !Array.isArray(meta.verified_by) || !meta.verified_by.length || !meta.verified_by.every(id => typeof id === 'string' && idPattern.test(id)) ||
        typeof meta.section !== 'string' || !meta.section || scope.write.some(path=>pathsOverlap(path,row.path))) throw refusal('SSOT-BINDING-CONFLICT', 'TREE', `SSOT 바인딩 충돌 · ${row.path}`, { cause: '머리 주석의 doc_id·governs·verified_by·section이 정책과 다르거나 문서가 쓰기 범위 안에 있습니다.', next: fixDocument('머리 주석') });
    for (const rule of meta.governs) {
      if (typeof rule !== 'string' && (!rule || !repoPath(rule.path) || typeof rule.symbol !== 'string' || !rule.symbol)) throw refusal('SSOT-GOVERNS-SYMBOL', 'TREE', 'governs 심볼 오류', { cause: 'governs의 심볼 항목에 path나 symbol이 없거나 올바르지 않습니다.', next: fixDocument('governs의 심볼 항목') });
      const selection = tracked.filter(path=>governs({governs:[rule]},path));
      if (!selection.length) throw refusal('SSOT-GOVERNS-PATH', 'TREE', `governs 경로 누락 · ${row.path}`, { cause: 'governs가 가리키는 경로가 기준 커밋에 없습니다.', next: fixDocument('governs의 경로') });
      for (const path of selection) {
        const mode = gitText(root,['--literal-pathspecs','ls-tree',head,'--',path]).split(' ')[0];
        if (!['100644','100755'].includes(mode)) throw refusal('SSOT-GOVERNS-FILE', 'TREE', `governs 일반 파일 필요 · ${path}`, { cause: 'governs가 가리키는 항목이 일반 파일이 아닙니다.', next: fixDocument('governs의 경로') });
      }
    }
    const selected = section(text,meta.section);
    const document = { ...row, governs:meta.governs, verified_by:meta.verified_by, section:meta.section, ...selected,
      digest:hash(text), blob:gitText(root,['rev-parse',head + ':' + row.path]) };
    for (const id of document.verified_by) {
      const {port,cmd:declared}=bindingCommand(checks,id);
      const cmd=port ? commandArgs(declared) : declared;
      if (row.verified_by && !port) throw refusal('SSOT-POLICY-VERIFIER', 'INPUT', `호스트 정책의 SSOT 검증 ID 누락 · ${id}`, { cause: 'ssot_docs가 가리키는 검증 ID가 verify_commands에 없습니다.', next: fixChecks('verify_commands') });
      if (!Array.isArray(cmd) || !cmd.every(a=>typeof a==='string')) throw refusal('SSOT-COMMAND', 'INPUT', `SSOT 검증 명령 누락 · ${id}`, { cause: '그 검증 ID의 명령이 문자열 배열이 아니거나 없습니다.', next: fixChecks('verify_commands 또는 bindings') });
      for (const file of cmd.filter(a=>tracked.includes(a))) {
        if (verifierFile(document,port,cmd,file) && !policy.protected_paths.some(path=>protectedPath(path,file))) throw refusal('SSOT-PROTECT', 'POLICY', `SSOT 검증 파일을 보호하세요 · ${file}`, { cause: '검증기가 쓰는 파일이 protected_paths에 없습니다.', next: fixPolicy('protected_paths') });
      }
    }
    runBinding(root,head,document,checks);
    return document;
  });
}
