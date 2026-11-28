import { baseFile } from './gosplan.mjs';
import { git, gitText, runLab } from './lab.mjs';
import { hash } from './project.mjs';
import { repoPath, pathsOverlap } from './pipeline-contract.mjs';

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

export function registry(rows) {
  if (!Array.isArray(rows)) throw Error('ssot_docs 배열이 필요합니다.');
  const ids = new Set(), paths = new Set();
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join() !== 'doc_id,path' || (typeof row.doc_id!=='string' || !idPattern.test(row.doc_id)) ||
        !repoPath(row.path) || ids.has(row.doc_id) || paths.has(row.path.normalize('NFC').toLowerCase())) throw Error('SSOT 항목 또는 중복');
    ids.add(row.doc_id);
    paths.add(row.path.normalize('NFC').toLowerCase());
  }
}

function glob(pattern) {
  if (!repoPath(pattern) || /[[\]{}!]/u.test(pattern)) throw Error('지원하지 않는 governs glob');
  const parts = pattern.match(/\*\*\/|\*\*|\*|\?|[^*?]/gu);
  return new RegExp('^' + parts.map(p => {
    if (p === '**/') return '(?:.*/)?';
    if (p === '**') return '.*';
    if (p === '*') return '[^/]*';
    if (p === '?') return '[^/]';
    return p.replace(/[.*+?^$(){}|[\]\\]/gu,'\\$&');
  }).join('') + '$', 'u');
}

export function governs(document, path) {
  return document.governs.some(rule => typeof rule === 'string' ? glob(rule).test(path) : rule.path === path);
}

export function section(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex(line => /^#{1,6} /u.test(line) && line.replace(/^#+ /u,'') === title);
  if (start < 0 || lines.slice(start + 1).some(line => /^#{1,6} /u.test(line) && line.replace(/^#+ /u,'') === title)) throw Error('SSOT 섹션 누락 또는 중복');
  const depth = lines[start].indexOf(' ');
  const boundary = lines.findIndex((line,index) => index > start && new RegExp('^#{1,' + depth + '} ').test(line));
  return { start:start + 1, end:boundary < 0 ? lines.length : boundary, text:lines.slice(start,boundary < 0 ? undefined : boundary).join('\n') };
}

export function runBinding(root, tree, doc, checks) {
  const symbols = doc.governs.filter(g => typeof g === 'object');
  const found = new Set();
  for (const id of doc.verified_by) {
    const cmd = checks.bindings?.[id];
    if (!Array.isArray(cmd) || !cmd.length) throw Error('SSOT 검증기 누락 · ' + id);
    const run = runLab(root,tree,checks.image,cmd);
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
      const cmd=checks.bindings?.[id];
      if (!Array.isArray(cmd) || !cmd.every(a=>typeof a==='string')) throw Error('SSOT 검증 명령 누락 · '+id);
      for (const file of cmd.filter(a=>tracked.includes(a))) {
        if (!policy.protected_paths.some(path=>pathsOverlap(path,file))) throw Error('SSOT 검증 파일을 보호하세요 · '+file);
      }
    }
    runBinding(root,head,document,checks);
    return document;
  });
}
