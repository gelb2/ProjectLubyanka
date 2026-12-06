import {runVerification} from '../../../verify-adapter.mjs';
import {isDeepStrictEqual} from 'node:util';
import {commandArgs,verifyCommands,globPattern,protectedPath} from './ports.mjs';
import { baseFile } from '../gosplan/gosplan.mjs';
import { git, gitText, hostLimitsOf, runLab } from './lab.mjs';
import { hash } from './project.mjs';
import { repoPath, pathsOverlap } from './pipeline-contract.mjs';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function registry(rows,portable=false) {
  if (!Array.isArray(rows)) throw Error('ssot_docs 배열이 필요합니다.');
  const ids = new Set(), paths = new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join() !== (portable?'doc_id,governs,path,verified_by':'doc_id,path') || (typeof row.doc_id!=='string' || !idPattern.test(row.doc_id)) ||
        !repoPath(row.path) || ids.has(row.doc_id) || paths.has(row.path.normalize('NFC').toLowerCase())) throw Error('SSOT 항목 또는 중복');
    if (portable && (!Array.isArray(row.governs) || !row.governs.length || !row.governs.every(g=>typeof g==='string' && globPattern(g)) ||
        !Array.isArray(row.verified_by) || !row.verified_by.length || !row.verified_by.every(k=>typeof k==='string' && idPattern.test(k)))) throw Error('SSOT 바인딩 오류');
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
  if (start < 0 || lines.slice(start + 1).some(line => /^#{1,6} /u.test(line) && line.replace(/^#+ /u,'') === title)) throw Error('SSOT 섹션 누락 또는 중복');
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
    if (!Array.isArray(cmd) || !cmd.length) throw Error('SSOT 검증기 누락 · ' + id);
    const run = runLab(root,tree,checks.image,cmd,undefined,hostLimitsOf(checks));
    if (run.exitCode !== 0) throw Error(doc.path + '#' + doc.section + ':' + doc.start + ' · ' + id);
    const receipt = JSON.parse(run.stdout);
    if (receipt.id !== id || receipt.pass !== true) throw Error('SSOT 검측 실패 · ' + id);
    for (const sym of receipt.symbols ?? []) found.add(JSON.stringify([sym.path,sym.symbol]));
  }
  for (const sym of symbols) if (!found.has(JSON.stringify([sym.path,sym.symbol]))) throw Error('미확인 공개 심볼 · ' + sym.symbol);
}

export function sealDocuments(root, head, policy, scope, checks) {
  if (!policy.ssot_docs?.length) return [];
  const tracked = git(root,['ls-tree','-r','--name-only','-z',head]).toString().split('\0').filter(Boolean);
  return policy.ssot_docs.map(row => {
    const text = baseFile(root,head,row.path).toString('utf8');
    const header = /^<!-- lubyanka-ssot (.+) -->\r?\n/u.exec(text);
    if (!header) throw Error('SSOT 메타데이터 누락 · ' + row.path);
    const meta = JSON.parse(header[1]);
    if (row.governs && (!isDeepStrictEqual(meta.governs,row.governs) || !isDeepStrictEqual(meta.verified_by,row.verified_by))) throw Error('GOST와 SSOT 문서의 바인딩이 다릅니다.');
    const headings = [...text.matchAll(/^# (.+)$/gmu)];
    if (meta.section === undefined && headings.length === 1) meta.section=headings[0][1];
    if (meta.doc_id !== row.doc_id || !Array.isArray(meta.governs) || !meta.governs.length ||
        !Array.isArray(meta.verified_by) || !meta.verified_by.length || !meta.verified_by.every(id => typeof id === 'string' && idPattern.test(id)) ||
        typeof meta.section !== 'string' || !meta.section || scope.write.some(path=>pathsOverlap(path,row.path))) throw Error('SSOT 바인딩 충돌 · ' + row.path);
    for (const rule of meta.governs) {
      if (typeof rule !== 'string' && (!rule || !repoPath(rule.path) || typeof rule.symbol !== 'string' || !rule.symbol)) throw Error('governs 심볼 오류');
      const selection = tracked.filter(path=>governs({governs:[rule]},path));
      if (!selection.length) throw Error('governs 경로 누락 · ' + row.path);
      for (const path of selection) {
        const mode = gitText(root,['--literal-pathspecs','ls-tree',head,'--',path]).split(' ')[0];
        if (!['100644','100755'].includes(mode)) throw Error('governs 일반 파일 필요 · ' + path);
      }
    }
    const selected = section(text,meta.section);
    const document = { ...row, governs:meta.governs, verified_by:meta.verified_by, section:meta.section, ...selected,
      digest:hash(text), blob:gitText(root,['rev-parse',head + ':' + row.path]) };
    for (const id of document.verified_by) {
      const {port,cmd:declared}=bindingCommand(checks,id);
      const cmd=port ? commandArgs(declared) : declared;
      if (row.verified_by && !port) throw Error('호스트 정책의 SSOT 검증 ID 누락 · '+id);
      if (!Array.isArray(cmd) || !cmd.every(a=>typeof a==='string')) throw Error('SSOT 검증 명령 누락 · '+id);
      for (const file of cmd.filter(a=>tracked.includes(a))) {
        if (verifierFile(document,port,cmd,file) && !policy.protected_paths.some(path=>protectedPath(path,file))) throw Error('SSOT 검증 파일을 보호하세요 · '+file);
      }
    }
    runBinding(root,head,document,checks);
    return document;
  });
}
