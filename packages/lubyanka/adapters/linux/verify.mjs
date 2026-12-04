import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareSnapshot} from '../../src/core/shared/snapshot.mjs';

const {root,tree,args,timeout}=JSON.parse(readFileSync(0,'utf8'));
if (process.platform!=='linux') throw Error('Linux verification requires a Linux runner');
if (!Array.isArray(args) || !args.length || args.some(arg=>typeof arg!=='string' || arg.includes('\0')) ||
    !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647)
  throw Error('검증 명령 또는 시간 한도 오류');
const directory=mkdtempSync(join(tmpdir(),'lubyanka-linux-'));
try {
  const source=prepareSnapshot(root,tree,directory,{allowSymlinks:false});
  const command=['--unshare-all','--die-with-parent','--new-session','--cap-drop','ALL','--clearenv',
    '--ro-bind','/usr','/usr'];
  for (const path of ['/bin','/sbin','/lib','/lib64']) {
    if (existsSync(path)) command.push('--ro-bind',realpathSync(path),path);
  }
  command.push('--proc','/proc','--dev','/dev','--dir','/runtime','--ro-bind',realpathSync(process.execPath),'/runtime/node',
    '--ro-bind',source,'/work','--size',String(32*1024*1024),'--tmpfs','/tmp','--setenv','TMPDIR','/tmp',
    '--setenv','HOME','/tmp','--setenv','PATH','/runtime:/usr/bin:/bin','--chdir','/work','--json-status-fd','3','--',...args);
  const child=spawn('/usr/bin/bwrap',command,{env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'},detached:true,stdio:['ignore','pipe','pipe','pipe']});
  let failure='',size=0,statusRecords='';
  child.stdio[3].setEncoding('utf8').on('data',text=>{statusRecords+=text;});
  const output={stdout:[],stderr:[]};
  function stop(reason) {
    failure ||= reason;
    if (!child.pid) return;
    try {process.kill(-child.pid,'SIGKILL');} catch(error) {if (error.code!=='ESRCH') failure ||= error.message;}
  }
  for (const stream of ['stdout','stderr']) child[stream].on('data',chunk=>{
    size+=chunk.length;
    if (size<=2*1024*1024) output[stream].push(chunk); else stop('OUTPUT_LIMIT');
  });
  const timer=setTimeout(()=>stop('TIMEOUT'),timeout);
  const interrupted=()=>stop('INTERRUPTED');
  process.once('SIGTERM',interrupted);
  try {
    const code=await new Promise((resolve,reject)=>{
      child.once('error',reject);child.once('close',resolve);
    });
    if (!failure) {
      const records=statusRecords.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
      const completed=records.filter(record=>Object.hasOwn(record,'exit-code'));
      if (completed.length!==1 || !Number.isInteger(code) || completed[0]['exit-code']!==code)
        throw Error('Linux 검증 명령 실행 확인 실패 · '+Buffer.concat(output.stderr).toString().trim());
    }
    console.log(JSON.stringify({exitCode:failure?1:code??1,stdout:Buffer.concat(output.stdout).toString(),
      stderr:failure||Buffer.concat(output.stderr).toString(),...(failure && {runtimeCode:failure})}));
  } finally {clearTimeout(timer);process.off('SIGTERM',interrupted);}
} finally {rmSync(directory,{recursive:true,force:true});}
