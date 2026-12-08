import {closeSync, fchmodSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, symlinkSync, writeSync} from 'node:fs';
import {join} from 'node:path';
import {repoPath} from './pipeline-contract.mjs';
import {checkCancellation,command} from './lab.mjs';
import { refusal, SAME } from './refusal.mjs';
const reportDefect = '패키지 결함입니다. 이 문구와 실행한 명령을 함께 보고하세요.';
const retryAfter = '위 Git 출력의 원인을 해결한 뒤 같은 명령을 다시 실행하세요.';

function readBytes(fd,buffer) {
  let offset=0;
  while (offset<buffer.length) {
    const n=readSync(fd,buffer,offset,buffer.length-offset);
    if (!n) throw refusal('SNAPSHOT-BLOB-SHORT', 'ENVIRONMENT', '후보 blob의 데이터가 부족합니다.', { plain: true, cause: 'git cat-file --batch의 출력이 기대한 크기보다 짧습니다.', next: retryAfter });
    offset+=n;
  }
  return buffer;
}

// Read raw Git blobs: archive filters and platform-specific tar metadata cannot
// change a path, symlink target, or the bytes supplied to verification.
export function prepareSnapshot(root,tree,directory,{allowSymlinks=true}={}) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(tree)) throw refusal('SNAPSHOT-TREE-OID', 'INTERNAL', '후보 트리의 전체 Git 지문이 필요합니다.', { plain: true, cause: SAME, next: reportDefect });
  checkCancellation();
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !key.startsWith('GIT_') || ['GIT_CONFIG_GLOBAL','GIT_CONFIG_SYSTEM','GIT_CONFIG_NOSYSTEM'].includes(key)));
  env.GIT_NO_REPLACE_OBJECTS='1';
  const inspect=args=>{
    const run=command('git',args,root,{env});
    if (run.status!==0) throw refusal('SNAPSHOT-GIT-INSPECT', 'ENVIRONMENT', `${run.stderr?.toString().trim() || '후보 저장소 확인 실패'}`, { plain: true, cause: `git ${args[0]}가 종료 코드 ${run.status}로 끝났습니다.`, next: retryAfter });
    return run.stdout;
  };
  if (inspect(['rev-parse','--verify','--end-of-options',tree+'^{tree}']).toString().trim()!==tree)
    throw refusal('SNAPSHOT-TREE-OID-RESOLVED', 'INTERNAL', '후보 트리의 전체 Git 지문이 필요합니다.', { plain: true, cause: SAME, next: reportDefect });
  const listing=inspect(['ls-tree','-r','-t','-l','-z','--full-tree',tree]);
  const rows=new TextDecoder('utf-8',{fatal:true}).decode(listing).split('\0').filter(Boolean);
  // The host may raise the size limit in the lubyanka.json of the same tree. The default stays 128 MiB.
  let limit=128;
  const host=command('git',['cat-file','blob',tree+':lubyanka.json'],root,{env});
  if (host.status===0) {
    let configured;
    try { configured=JSON.parse(host.stdout.toString()).snapshotLimitMiB; } catch { configured=undefined; }
    if (configured!==undefined) {
      if (!Number.isSafeInteger(configured) || configured<1 || configured>16384) throw refusal('SNAPSHOT-LIMIT', 'POLICY', 'snapshotLimitMiB는 1 이상 16384 이하의 정수입니다.', { plain: true, cause: '후보 트리의 lubyanka.json에 적은 snapshotLimitMiB가 범위 밖이거나 정수가 아닙니다.', next: '통합 브랜치의 lubyanka.json에서 snapshotLimitMiB를 1~16384 사이의 정수로 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.' });
      limit=configured;
    }
  }
  let totalBytes=0;
  // Count directory entries as well as blobs before allocating any filesystem objects.
  if (rows.length>32768) throw refusal('SNAPSHOT-ENTRY-COUNT', 'TREE', '후보의 파일·디렉터리가 32768개를 초과합니다.', { plain: true, cause: '후보 트리의 파일과 폴더가 32768개를 넘습니다.', next: '후보의 파일·폴더 수를 32768개 이하로 줄여 통합 브랜치에 반영한 뒤 같은 명령을 다시 실행하세요.' });
  const directories=[];
  const entries=[];
  for (const row of rows) {
    const directoryMatch=/^040000 tree [a-f0-9]+ +-\t(.+)$/u.exec(row);
    if (directoryMatch && repoPath(directoryMatch[1])) {
      directories.push(directoryMatch[1]);
      continue;
    }
    // A submodule entry names a commit of another repository. Its directory stays empty, as in git archive.
    const submodule=/^160000 commit [a-f0-9]+ +-\t(.+)$/u.exec(row);
    if (submodule && repoPath(submodule[1])) {
      directories.push(submodule[1]);
      continue;
    }
    const match=/^(100644|100755|120000) blob ([a-f0-9]+) +([0-9]+)\t(.+)$/u.exec(row);
    if (!match || !repoPath(match[4])) throw refusal('SNAPSHOT-ENTRY', 'TREE', '지원하지 않는 후보 경로 또는 Git 항목입니다.', { plain: true, cause: '후보 트리에 일반 파일·폴더·서브모듈·심볼릭 링크가 아닌 항목이나 허용되지 않는 경로가 있습니다.', next: '그 항목을 지우거나 허용되는 경로로 옮겨 통합 브랜치에 반영한 뒤 같은 명령을 다시 실행하세요.' });
    const [,mode,oid,bytes,path]=match;
    if (mode==='120000' && !allowSymlinks) throw refusal('SNAPSHOT-SYMLINK', 'TREE', '검증 후보에는 일반 파일만 허용합니다.', { plain: true, cause: '이 검증에는 심볼릭 링크를 허용하지 않는데 후보 트리에 있습니다.', next: '심볼릭 링크를 일반 파일로 바꿔 통합 브랜치에 반영한 뒤 같은 명령을 다시 실행하세요.' });
    const size=Number(bytes);
    totalBytes+=size;
    if (totalBytes>limit*1024*1024) throw refusal('SNAPSHOT-SIZE', 'TREE', `후보가 ${limit} MiB를 초과합니다. 호스트의 lubyanka.json에 snapshotLimitMiB를 지정하세요.`, { plain: true, cause: `후보 트리의 파일 크기 합계가 한도 ${limit} MiB를 넘었습니다.`, next: '후보의 크기를 줄이거나 호스트의 lubyanka.json에 snapshotLimitMiB(최대 16384)를 지정해 통합 브랜치에 반영한 뒤 같은 명령을 다시 실행하세요.' });
    entries.push({mode,oid,size,path});
  }
  const scratch=mkdtempSync(join(directory,'objects-'));
  let snapshot,fd;
  try {
    snapshot=mkdtempSync(join(directory,'candidate-'));
    for (const path of directories) mkdirSync(join(snapshot,path),{mode:0o700});
    const spool=join(scratch,'blobs');
    const out=openSync(spool,'wx',0o600);
    try {
      checkCancellation();
      const run=command('git',['cat-file','--batch'],root,{env,
        input:entries.map(entry=>entry.oid+'\n').join(''),stdio:['pipe',out,'pipe']});
      if (run.status!==0) throw refusal('SNAPSHOT-BLOB-READ', 'ENVIRONMENT', `${run.stderr?.toString().trim() || 'Git blob 읽기 실패'}`, { plain: true, cause: `git cat-file이 종료 코드 ${run.status}로 끝났습니다.`, next: retryAfter });
    } finally {closeSync(out);}
    fd=openSync(spool,'r');
    const chunk=Buffer.allocUnsafe(256*1024);
    for (const {mode,oid,size,path} of entries) {
      checkCancellation();
      const header=Buffer.from(oid+' blob '+size+'\n');
      if (!readBytes(fd,Buffer.alloc(header.length)).equals(header)) throw refusal('SNAPSHOT-BLOB-HEADER', 'INTERNAL', '후보 blob 지문 또는 크기 불일치', { plain: true, cause: 'git cat-file --batch의 머리 줄이 요청한 oid·크기와 다릅니다.', next: reportDefect });
      const target=join(snapshot,path);
      if (mode==='120000') {
        symlinkSync(readBytes(fd,Buffer.alloc(size)),target);
      } else {
        const file=openSync(target,'wx',0o600);
        try {
          let remaining=size;
          while (remaining) {
            const bytes=readBytes(fd,chunk.subarray(0,Math.min(remaining,chunk.length)));
            let offset=0;
            while (offset<bytes.length) offset+=writeSync(file,bytes,offset,bytes.length-offset);
            remaining-=bytes.length;
          }
          fchmodSync(file,mode==='100755'?0o755:0o644);
        } finally {closeSync(file);}
      }
      if (readBytes(fd,chunk.subarray(0,1))[0]!==10) throw refusal('SNAPSHOT-BLOB-BOUNDARY', 'INTERNAL', '후보 blob 경계 불일치', { plain: true, cause: 'git cat-file --batch의 blob 끝에 줄바꿈이 없습니다.', next: reportDefect });
    }
    checkCancellation();
    return snapshot;
  } catch (error) {
    if (snapshot) rmSync(snapshot,{recursive:true,force:true});
    throw error;
  } finally {
    if (fd!==undefined) closeSync(fd);
    rmSync(scratch,{recursive:true,force:true});
  }
}
