import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { mkdir, open, readFile, readdir, rename, rm, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { auditDir } from './razbor-evidence.mjs';
import { command, gitText } from '../shared/lab.mjs';
import { refusal } from '../shared/refusal.mjs';

async function syncDir(dir) {
  const fd=await open(dir,'r');
  try { await fd.sync(); } finally { await fd.close(); }
}
export async function atomicFile(dir,name,value,mode=0o600) {
  const temp=join(dir,'.write-'+randomUUID());
  const fd=await open(temp,'wx',mode);
  try {
    try { await fd.writeFile(value); await fd.sync(); } finally { await fd.close(); }
    await rename(temp,join(dir,name));
    await syncDir(dir);
  } finally { await rm(temp,{force:true}); }
}
async function optional(path) {
  try { return await readFile(path); } catch (error) { if (error.code!=='ENOENT') throw error; return Buffer.alloc(0); }
}

export async function exclusive(root,fn) {
  const ref='refs/lubyanka/razbor-controller';
  const existing=command('git',['rev-parse','--verify','--quiet',ref],root);
  if (existing.status!==0 && existing.status!==1) throw refusal('RAZBOR-LOCK-LOOKUP', 'ENVIRONMENT', '감사 잠금 조회 실패', {cause: 'git rev-parse가 감사 관리자 잠금 참조를 읽지 못했습니다.'});
  const old=existing.stdout.toString().trim();
  if (old) {
    const lease=JSON.parse(gitText(root,['cat-file','blob',old]));
    if (lease.host!==hostname()) throw refusal('RAZBOR-LOCK-HOST', 'STATE', '다른 호스트의 감사 관리자 잠금', {cause: '감사 관리자 잠금을 다른 호스트가 잡고 있습니다.', next: '그 호스트의 감사 관리자가 끝나기를 기다리거나, 그 호스트가 더는 돌지 않는다면 refs/lubyanka/razbor-controller 참조를 확인해 지운 뒤 같은 명령을 다시 실행하세요.'});
    try { process.kill(lease.pid,0); return {status:'busy'}; }
    catch (error) { if (error.code!=='ESRCH') throw error; }
  }
  const put=command('git',['hash-object','-w','--stdin'],root,{input:JSON.stringify({pid:process.pid,host:hostname(),nonce:randomUUID()})});
  if (put.status!==0) throw refusal('RAZBOR-LOCK-CREATE', 'ENVIRONMENT', '감사 잠금 생성 실패', {cause: 'git hash-object가 감사 관리자 잠금 기록을 쓰지 못했습니다.'});
  const oid=put.stdout.toString().trim();
  const acquired=command('git',['update-ref',ref,oid,old],root);
  if (acquired.status!==0) {
    if (command('git',['rev-parse','--verify',ref],root).stdout.toString().trim()!==old) return {status:'busy'};
    throw refusal('RAZBOR-LOCK-ACQUIRE', 'ENVIRONMENT', '감사 잠금 획득 실패', {cause: 'git update-ref가 감사 관리자 잠금 참조를 갱신하지 못했습니다.'});
  }
  try { return await fn(); }
  finally { gitText(root,['update-ref','-d',ref,oid]); }
}

export function pending(rows) {
  const decided=new Set(rows.filter(r=>r.decision).map(r=>r.id));
  const proposals=new Map();
  for (const row of rows) for (const p of row.proposals ?? []) {
    if (!decided.has(p.id)) proposals.set(p.id,p);
  }
  return [...proposals.values()];
}

export async function journal(root) {
  const dir=auditDir(root), entries=join(dir,'entries');
  await mkdir(entries,{recursive:true,mode:0o700});
  const files=(await readdir(entries)).filter(s=>/^\d{12}\.json$/u.test(s)).sort();
  const rows=[];
  for (const [i,file] of files.entries()) {
    if (Number(file.slice(0,12))!==i+1) throw refusal('RAZBOR-LEDGER-MISSING-ENTRY', 'INTEGRITY', '감사 원장 판본 누락', {cause: '감사 원장의 판본 파일 번호가 1부터 이어지지 않습니다.'});
    rows.push(JSON.parse(await readFile(join(entries,file))));
  }
  async function project() {
    const name=join(dir,'razbor-ledger.jsonl');
    const bytes=await optional(name);
    const boundary=bytes.lastIndexOf(10)+1;
    const complete=bytes.subarray(0,boundary);
    const expected=Buffer.from(rows.map(r=>JSON.stringify(r)+'\n').join(''));
    if (!expected.subarray(0,boundary).equals(complete) || !expected.subarray(boundary,boundary+bytes.length-boundary).equals(bytes.subarray(boundary))) throw refusal('RAZBOR-LEDGER-MISMATCH', 'INTEGRITY', '감사 원장 불일치', {cause: '감사 원장의 jsonl 투영이 판본 파일들과 맞지 않습니다.'});
    if (bytes.length!==boundary) await truncate(name,boundary);
    const fd=await open(name,'a',0o600);
    try { await fd.writeFile(expected.subarray(boundary)); await fd.sync(); } finally { await fd.close(); }
    await atomicFile(dir,'pending_ecn.json',JSON.stringify(pending(rows),null,2)+'\n');
  }
  await project();
  return {rows, async append(row) {
    await atomicFile(entries,String(rows.length+1).padStart(12,'0')+'.json',JSON.stringify(row));
    rows.push(row);
    await project();
  }};
}
