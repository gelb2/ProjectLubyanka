import {closeSync, fchmodSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, symlinkSync, writeSync} from 'node:fs';
import {join} from 'node:path';
import {repoPath} from './pipeline-contract.mjs';
import {checkCancellation,command} from './lab.mjs';

function readBytes(fd,buffer) {
  let offset=0;
  while (offset<buffer.length) {
    const n=readSync(fd,buffer,offset,buffer.length-offset);
    if (!n) throw Error('후보 blob의 데이터가 부족합니다.');
    offset+=n;
  }
  return buffer;
}

// Read raw Git blobs: archive filters and platform-specific tar metadata cannot
// change a path, symlink target, or the bytes supplied to verification.
export function prepareSnapshot(root,tree,directory,{allowSymlinks=true}={}) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(tree)) throw Error('후보 트리의 전체 Git 지문이 필요합니다.');
  checkCancellation();
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !key.startsWith('GIT_') || ['GIT_CONFIG_GLOBAL','GIT_CONFIG_SYSTEM','GIT_CONFIG_NOSYSTEM'].includes(key)));
  env.GIT_NO_REPLACE_OBJECTS='1';
  const inspect=args=>{
    const run=command('git',args,root,{env});
    if (run.status!==0) throw Error(run.stderr?.toString().trim() || '후보 저장소 확인 실패');
    return run.stdout;
  };
  if (inspect(['rev-parse','--verify','--end-of-options',tree+'^{tree}']).toString().trim()!==tree)
    throw Error('후보 트리의 전체 Git 지문이 필요합니다.');
  const listing=inspect(['ls-tree','-r','-t','-l','-z','--full-tree',tree]);
  const rows=new TextDecoder('utf-8',{fatal:true}).decode(listing).split('\0').filter(Boolean);
  // The host may raise the size limit in the lubyanka.json of the same tree. The default stays 128 MiB.
  let limit=128;
  const host=command('git',['cat-file','blob',tree+':lubyanka.json'],root,{env});
  if (host.status===0) {
    let configured;
    try { configured=JSON.parse(host.stdout.toString()).snapshotLimitMiB; } catch { configured=undefined; }
    if (configured!==undefined) {
      if (!Number.isSafeInteger(configured) || configured<1 || configured>16384) throw Error('snapshotLimitMiB는 1 이상 16384 이하의 정수입니다.');
      limit=configured;
    }
  }
  let totalBytes=0;
  // Count directory entries as well as blobs before allocating any filesystem objects.
  if (rows.length>32768) throw Error('후보의 파일·디렉터리가 32768개를 초과합니다.');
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
    if (!match || !repoPath(match[4])) throw Error('지원하지 않는 후보 경로 또는 Git 항목입니다.');
    const [,mode,oid,bytes,path]=match;
    if (mode==='120000' && !allowSymlinks) throw Error('검증 후보에는 일반 파일만 허용합니다.');
    const size=Number(bytes);
    totalBytes+=size;
    if (totalBytes>limit*1024*1024) throw Error('후보가 '+limit+' MiB를 초과합니다. 호스트의 lubyanka.json에 snapshotLimitMiB를 지정하세요.');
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
      if (run.status!==0) throw Error(run.stderr?.toString().trim() || 'Git blob 읽기 실패');
    } finally {closeSync(out);}
    fd=openSync(spool,'r');
    const chunk=Buffer.allocUnsafe(256*1024);
    for (const {mode,oid,size,path} of entries) {
      checkCancellation();
      const header=Buffer.from(oid+' blob '+size+'\n');
      if (!readBytes(fd,Buffer.alloc(header.length)).equals(header)) throw Error('후보 blob 지문 또는 크기 불일치');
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
      if (readBytes(fd,chunk.subarray(0,1))[0]!==10) throw Error('후보 blob 경계 불일치');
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
