import {execFileSync,spawn} from 'node:child_process';
import {closeSync,openSync,writeFileSync,existsSync,mkdtempSync,realpathSync,mkdirSync,rmSync,readFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {prepareSnapshot} from '../../src/core/shared/snapshot.mjs';

const {root,tree,args,timeout,report,plan,writable=false,cancelFile,packetOnly=false,workspace}=JSON.parse(readFileSync(0,'utf8'));
if (process.platform!=='darwin') throw Error('macOS verification requires a macOS runner');
if (!Array.isArray(args) || typeof args[0]!=='string' || !args[0] || args[0].startsWith('-') ||
    args.some(arg=>typeof arg!=='string' || arg.includes('\0')) ||
    !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647)
  throw Error('검증 명령 또는 시간 한도 오류');
const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-native-')));
const scratch=join(dir,'scratch');
const owner=process.ppid;
let input;
try {
  if (report!==undefined) {
    if (typeof report!=='string' || Buffer.byteLength(report)>20*1024*1024) throw Error('종료 검토 입력 한도 오류');
    const path=join(dir,'report.json');
    writeFileSync(path,report,{flag:'wx',mode:0o600});
    input=openSync(path,'r');
  }
  const src=packetOnly ? (workspace?realpathSync(workspace):mkdtempSync(join(dir,'empty-'))) : prepareSnapshot(root,tree,dir,{allowSymlinks:writable});
  mkdirSync(scratch,{mode:0o700});
  const developer=realpathSync(execFileSync('/usr/bin/xcode-select',['-p'],{encoding:'utf8'}).trim());
  const helper=join(dir,'exec-guard');
  const helperSource=fileURLToPath(new URL('./exec-guard.c',import.meta.url));
  execFileSync('/usr/bin/clang',['-Wall','-Werror','-o',helper,helperSource],{
    cwd:dir,timeout:30000,env:{PATH:'/usr/bin:/bin',TMPDIR:scratch,DEVELOPER_DIR:developer},
  });
  const allowed=['/System','/usr','/bin','/sbin','/Library/Developer','/Library/Apple','/private/var/db/xcode_select_link',
    '/dev',developer,...(developer.endsWith('.app/Contents/Developer')?[dirname(developer)]:[]),src,scratch].map(path=>'(subpath '+JSON.stringify(path)+')').join(' ');
  const node=realpathSync(process.execPath);
  const parents=new Set();
  for (const path of [src,scratch,developer,node]) {
    for (let parent=dirname(path); !parents.has(parent); parent=dirname(parent)) parents.add(parent);
  }
  const metadata=[...parents].map(path=>'(literal '+JSON.stringify(path)+')').join(' ');
  const candidateWrite=writable?' (subpath '+JSON.stringify(src)+')':'';
  const executable=' (literal '+JSON.stringify(node)+') (literal '+JSON.stringify(helper)+')';
  const profile='(version 1)(deny default)(import "system.sb")(allow process-exec sysctl-read)(deny process-fork)'+
    '(allow file-read-metadata '+metadata+')'+
    '(allow file-read* file-map-executable '+allowed+executable+')(allow file-write* (subpath '+JSON.stringify(scratch)+')'+candidateWrite+' (literal "/dev/null"))';
  const child=spawn('/usr/bin/sandbox-exec',['-p',profile,helper,args[0]==='node'?node:args[0],...args.slice(1)],{cwd:src,detached:true,stdio:[input??'ignore','pipe','pipe','pipe'],
    env:{...(plan===undefined?{}:{LUBYANKA_PLAN_JSON:plan}),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:scratch,TMPDIR:scratch,CLANG_MODULE_CACHE_PATH:join(scratch,'modules'),DEVELOPER_DIR:developer}});
  let failure='',size=0,pipeDeadline,launchRecord='';
  child.stdio[3].setEncoding('utf8').on('data',text=>{launchRecord+=text;});
  const output={stdout:[],stderr:[]};
  function stop(reason) {
    failure ||= reason;
    if (!pipeDeadline) pipeDeadline=setTimeout(()=>{
      failure ||= 'OUTPUT_STREAM_NOT_CLOSED';
      child.stdout.destroy();child.stderr.destroy();child.stdio[3].destroy();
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
  const monitor=setInterval(()=>{
    if (process.ppid!==owner || (cancelFile && existsSync(cancelFile))) stop('INTERRUPTED');
  },100);
  const interrupted=()=>stop('INTERRUPTED');
  process.once('SIGTERM',interrupted);
  let exitCode;
  try {
    exitCode=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',()=>stop(''));
      child.once('close',(status,signal)=>{
        if (!failure && (signal || launchRecord!=='ARM\n')) failure=signal?'TARGET_SIGNALED':'LAUNCH_FAILED';
        resolve(status ?? 1);
      });
    });
  } finally {clearInterval(monitor);clearTimeout(timer);clearTimeout(pipeDeadline);process.off('SIGTERM',interrupted);}
  console.log(JSON.stringify({exitCode:failure?1:exitCode,...(failure?{runtimeCode:failure}:{}),stdout:Buffer.concat(output.stdout).toString(),stderr:failure || Buffer.concat(output.stderr).toString()}));
} finally {if (input!==undefined) closeSync(input);rmSync(dir,{recursive:true,force:true});}
