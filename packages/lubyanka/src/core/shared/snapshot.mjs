import {closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, rmSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {repoPath} from './pipeline-contract.mjs';
import {candidateGitEnv, checkCancellation, command, sourceArchive} from './lab.mjs';

// Reserve every Git path on the destination filesystem before introducing any
// symlinks. Case and normalization aliases then fail before archive extraction.
export function prepareSnapshot(root, tree, directory, {allowSymlinks=true}={}) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(tree)) throw Error('후보 트리의 전체 Git 지문이 필요합니다.');
  checkCancellation();
  const env=candidateGitEnv();
  const resolved=command('git',['rev-parse','--verify','--end-of-options',tree+'^{tree}'],root,{env});
  if (resolved.status!==0 || resolved.stdout.toString().trim()!==tree) throw Error('후보 트리의 전체 Git 지문이 필요합니다.');
  const listing=command('git',['ls-tree','-r','-l','-z','--full-tree',tree],root,{env});
  if (listing.status!==0) throw Error(listing.stderr.toString());
  const rows=new TextDecoder('utf-8',{fatal:true}).decode(listing.stdout).split('\0').filter(Boolean);
  const scratch=mkdtempSync(join(directory,'archive-'));
  let snapshot,archive;
  try {
    snapshot=mkdtempSync(join(directory,'candidate-'));
    const directories=new Set(['']);
    const entries=[];
    let totalBytes=0;
    for (const row of rows) {
      const match=/^(100644|100755|120000) blob [a-f0-9]+ +([0-9]+)\t(.+)$/u.exec(row);
      if (!match || !repoPath(match[3])) throw Error('지원하지 않는 후보 경로 또는 Git 항목입니다.');
      const [,mode,size,path]=match;
      totalBytes+=Number(size);
      if (totalBytes>128*1024*1024) throw Error('후보가 128 MiB를 초과합니다.');
      if (mode==='120000' && !allowSymlinks) throw Error('검증 후보에는 일반 파일만 허용합니다.');
      const parts=path.split('/');
      let parent='';
      for (const part of parts.slice(0,-1)) {
        parent=parent ? parent+'/'+part : part;
        if (!directories.has(parent)) {
          mkdirSync(join(snapshot,parent),{mode:0o700});
          directories.add(parent);
        }
      }
      const target=join(snapshot,path);
      closeSync(openSync(target,'wx',0o600));
      entries.push({mode,target});
    }
    for (const {target} of entries) unlinkSync(target);
    checkCancellation();
    archive=sourceArchive(root,tree,scratch);
    if (fstatSync(archive).size>128*1024*1024) throw Error('후보 아카이브가 128 MiB를 초과합니다.');
    checkCancellation();
    const unpack=command('tar',['-xf','-','-C',snapshot],directory,{
      stdio:[archive,'ignore','pipe'],env:{PATH:'/usr/bin:/bin',LC_ALL:'C.UTF-8'}
    });
    if (unpack.status!==0) throw Error(unpack.stderr.toString().trim() || '후보 전개 실패');
    for (const {mode,target} of entries) {
      const stat=lstatSync(target);
      if (mode==='120000' ? !stat.isSymbolicLink() :
          !stat.isFile() || Boolean(stat.mode & 0o100)!==(mode==='100755'))
        throw Error('후보 파일 종류 또는 실행 권한 불일치');
    }
    checkCancellation();
    return snapshot;
  } catch (error) {
    if (snapshot) rmSync(snapshot,{recursive:true,force:true});
    throw error;
  } finally {
    if (archive!==undefined) closeSync(archive);
    rmSync(scratch,{recursive:true,force:true});
  }
}
