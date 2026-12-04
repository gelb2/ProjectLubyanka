import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareSnapshot} from '../../src/core/shared/snapshot.mjs';

const {root,tree,args,timeout}=JSON.parse(readFileSync(0,'utf8'));
if (process.platform!=='darwin') throw Error('macOS verification requires a macOS runner');
if (!Array.isArray(args) || typeof args[0]!=='string' || !args[0] || args[0].startsWith('-') ||
    args.some(arg=>typeof arg!=='string' || arg.includes('\0')) ||
    !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647)
  throw Error('검증 명령 또는 시간 한도 오류');
const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-native-')));
const scratch=join(dir,'scratch');
try {
  const src=prepareSnapshot(root,tree,dir,{allowSymlinks:false});
  mkdirSync(scratch,{mode:0o700});
  const developer=realpathSync(execFileSync('/usr/bin/xcode-select',['-p'],{encoding:'utf8'}).trim());
  const allowed=['/System','/usr','/bin','/sbin','/Library/Developer','/Library/Apple','/private/var/db/xcode_select_link',
    '/dev',developer,...(developer.endsWith('.app/Contents/Developer')?[dirname(developer)]:[]),src,scratch].map(path=>'(subpath '+JSON.stringify(path)+')').join(' ');
  const parents=new Set();
  for (const path of [src,scratch,developer]) {
    for (let parent=dirname(path); !parents.has(parent); parent=dirname(parent)) parents.add(parent);
  }
  const metadata=[...parents].map(path=>'(literal '+JSON.stringify(path)+')').join(' ');
  const profile='(version 1)(deny default)(import "system.sb")(allow process-exec sysctl-read)(deny process-fork)'+
    '(allow file-read-metadata '+metadata+')'+
    '(allow file-read* file-map-executable '+allowed+')(allow file-write* (subpath '+JSON.stringify(scratch)+') (literal "/dev/null"))';
  const child=spawn('/usr/bin/sandbox-exec',['-p',profile,...args],{cwd:src,detached:true,stdio:['ignore','pipe','pipe'],
    env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:scratch,TMPDIR:scratch,CLANG_MODULE_CACHE_PATH:join(scratch,'modules'),DEVELOPER_DIR:developer}});
  let failure='',size=0,pipeDeadline;
  const output={stdout:[],stderr:[]};
  function stop(reason) {
    failure ||= reason;
    if (!pipeDeadline) pipeDeadline=setTimeout(()=>{
      failure ||= 'OUTPUT_STREAM_NOT_CLOSED';
      child.stdout.destroy();child.stderr.destroy();
    },1000);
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
  } finally {clearTimeout(timer);clearTimeout(pipeDeadline);process.off('SIGTERM',interrupted);}
  console.log(JSON.stringify({exitCode:failure?1:exitCode,...(failure?{runtimeCode:failure}:{}),stdout:Buffer.concat(output.stdout).toString(),stderr:failure || Buffer.concat(output.stderr).toString()}));
} finally {rmSync(dir,{recursive:true,force:true});}
