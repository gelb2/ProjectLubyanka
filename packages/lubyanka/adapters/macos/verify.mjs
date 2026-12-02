import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {git} from '../../src/core/shared/lab.mjs';
import {repoPath} from '../../pipeline-contract.mjs';

const {root,tree,args,timeout}=JSON.parse(readFileSync(0,'utf8'));
if (process.platform!=='darwin') throw Error('macOS verification requires a macOS runner');
const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-native-')));
const src=join(dir,'candidate'),scratch=join(dir,'scratch');
try {
  mkdirSync(src);mkdirSync(scratch);
  const rows=git(root,['ls-tree','-r','-z',tree]).toString().split('\0').filter(Boolean);
  for (const row of rows) {
    const tab=row.indexOf('\t'),path=row.slice(tab+1),[mode,type,oid]=row.slice(0,tab).split(' ');
    if (!repoPath(path) || type!=='blob' || !['100644','100755'].includes(mode)) throw Error('Native candidate requires regular tracked files.');
    const dest=join(src,path);mkdirSync(dirname(dest),{recursive:true});
    writeFileSync(dest,git(root,['cat-file','blob',oid]),{flag:'wx',mode:mode==='100755'?0o555:0o444});
  }
  const developer=realpathSync(execFileSync('/usr/bin/xcode-select',['-p'],{encoding:'utf8'}).trim());
  const allowed=['/System','/usr','/bin','/sbin','/Library/Developer','/Library/Apple','/private/var/db/xcode_select_link',
    '/dev',developer,...(developer.endsWith('.app/Contents/Developer')?[dirname(developer)]:[]),src,scratch].map(path=>'(subpath '+JSON.stringify(path)+')').join(' ');
  const profile='(version 1)(deny default)(import "system.sb")(allow process-exec process-fork sysctl-read file-read-metadata)'+
    '(allow file-read* file-map-executable '+allowed+')(allow file-write* (subpath '+JSON.stringify(scratch)+') (literal "/dev/null"))';
  const child=spawn('/usr/bin/sandbox-exec',['-p',profile,'/usr/bin/env',...args],{cwd:src,detached:true,stdio:['ignore','pipe','pipe'],
    env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:scratch,TMPDIR:scratch,CLANG_MODULE_CACHE_PATH:join(scratch,'modules'),DEVELOPER_DIR:developer}});
  let failure='',size=0;
  const output={stdout:[],stderr:[]};
  function stop(reason) {
    failure ||= reason;
    if (!child.pid) return;
    try {process.kill(-child.pid,'SIGKILL');} catch (error) {if (error.code!=='ESRCH') {
      const groups=execFileSync('/bin/ps',['-axo','pgid=,stat='],{encoding:'utf8'});
      if (groups.split('\n').some(row=>{const [group,state]=row.trim().split(/\s+/u);return +group===child.pid && !state.startsWith('Z');})) failure ||= error.message;
    }}
  }
  for (const key of Object.keys(output)) child[key].on('data',chunk=>{
    size+=chunk.length;
    if (size<=2*1024*1024) output[key].push(chunk); else stop('OUTPUT_LIMIT');
  });
  const timer=setTimeout(()=>stop('TIMEOUT'),timeout);
  const interrupted=()=>stop('INTERRUPTED');
  process.once('SIGTERM',interrupted);
  let exitCode;
  try {
    exitCode=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',()=>stop(''));
      child.once('close',status=>resolve(status ?? 1));
    });
  } finally {clearTimeout(timer);process.off('SIGTERM',interrupted);}
  console.log(JSON.stringify({exitCode:failure?1:exitCode,...(failure?{runtimeCode:failure}:{}),stdout:Buffer.concat(output.stdout).toString(),stderr:failure || Buffer.concat(output.stderr).toString()}));
} finally {rmSync(dir,{recursive:true,force:true});}
