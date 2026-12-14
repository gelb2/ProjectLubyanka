import {spawn} from 'node:child_process';
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,realpathSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {basename,delimiter,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {groupMayExist,recordOnce,stopOwnedGroup} from '../../src/core/sharashka/worker-processes.mjs';
import {prepareSnapshot} from '../../src/core/shared/snapshot.mjs';

function inside(root,path) {
  const rel=relative(root,path);
  return !rel || (!rel.startsWith('..'+sep) && rel!=='..' && !isAbsolute(rel));
}
function registeredTools(rows,root,directory) {
  if (!Array.isArray(rows)) throw Error('검증 도구 디렉터리 목록 오류');
  return rows.map(row=>{
    if (!row || !['directory','capability,directory'].includes(Object.keys(row).sort().join()) ||
        (row.capability!==undefined && row.capability!=='headless-browser') ||
        typeof row.directory!=='string' || !isAbsolute(row.directory))
      throw Error('검증 도구에는 절대 디렉터리 경로가 필요합니다.');
    const path=realpathSync(row.directory),home=realpathSync(homedir());
    const installations=['/Applications','/Library/Developer','/opt','/usr/local','/usr/lib',
      join(home,'Library','Caches'),join(home,'.cache')];
    const installed=installations.some(prefix=>inside(prefix,path) && relative(prefix,path).split(sep).length>=2);
    if (!installed || !statSync(path).isDirectory() || inside(path,root) || inside(root,path) ||
        inside(path,directory) || inside(directory,path))
      throw Error('격리 데이터와 분리된 단일 설치 도구 디렉터리를 지정하세요.');
    return {...row,directory:path};
  });
}
export async function verify(launch) {
  const packet=JSON.parse(readFileSync(0,'utf8'));
  const {root,tree,args,timeout,report,plan,writable=false,cancelFile,packetOnly=false,workspace,verifyTools=[],measure=false}=packet;
  if (!Array.isArray(args) || typeof args[0]!=='string' || !args[0] || args[0].startsWith('-') ||
      args.some(arg=>typeof arg!=='string' || arg.includes('\0')) ||
      !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647)
    throw Error('검증 명령 또는 시간 한도 오류');
  const directory=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-native-')));
  const owner=packet.ownerPid ?? process.ppid;
  const slot=process.env.LUBYANKA_WORKER_SLOT;
  const ticket=slot?mkdtempSync(join(slot,'verify-')):undefined;
  let input,group,target,unconfirmed=false,waitForReap;

  try {
    if(process.ppid!==owner || (slot && existsSync(join(slot,'stop'))))throw Error('종료된 워커 검측 예약입니다.');
    if (report!==undefined) {
      if (typeof report!=='string' || Buffer.byteLength(report)>20*1024*1024) throw Error('종료 검토 입력 한도 오류');
      const path=join(directory,'report.json');
      writeFileSync(path,report,{flag:'wx',mode:0o600});
      input=openSync(path,'r');
    }
    const source=packetOnly?(workspace?realpathSync(workspace):mkdtempSync(join(directory,'empty-'))):prepareSnapshot(root,tree,directory,{allowSymlinks:writable});
    const scratch=join(directory,'scratch'),bin=join(directory,'bin'),node=realpathSync(process.execPath);
    mkdirSync(scratch,{mode:0o700});mkdirSync(bin,{mode:0o700});
    symlinkSync(node,join(bin,'node'));
    const readPaths=[bin];
    const cli=join(dirname(node),'npm');
    if (existsSync(cli)) {
      const entry=realpathSync(cli);
      const installation=dirname(dirname(entry));
      if (basename(entry)==='npm-cli.js' && basename(dirname(entry))==='bin' &&
          existsSync(join(installation,'package.json')) && JSON.parse(readFileSync(join(installation,'package.json'),'utf8')).name==='npm') {
        symlinkSync(entry,join(bin,'npm'));
        // Host checks written for the earlier container runner call tools through npx.
        const runner=join(dirname(entry),'npx-cli.js');
        if (existsSync(runner)) symlinkSync(runner,join(bin,'npx'));
        readPaths.push(installation);
      }
    }
    const tools=registeredTools(verifyTools,realpathSync(root),directory);
    const env={PATH:[bin,'/usr/bin','/bin','/usr/sbin','/sbin'].join(delimiter),HOME:scratch,TMPDIR:scratch,
      ...(plan===undefined?{}:{LUBYANKA_PLAN_JSON:plan}),...(measure?{LUBYANKA_TARGET_MEASURE:'1'}:{})};
    const config=launch({directory,source,scratch,writable,tools,node,env,args,readPaths});
    const child=spawn(config.executable,config.args,{cwd:source,env:config.env,detached:true,stdio:[input??'ignore','pipe','pipe','pipe',...(measure?['pipe']:[])]});
    group=child.pid;
    let failure='',message='',exitCode,cleaning=false,bytes=0,timer,monitor,streamTimer,reapTimer,rejectRun;
    const output={stdout:[],stderr:[]},measured=[];let measuredBytes=0;
    function finish(reason='',detail=''){
      if(reason && !failure){failure=reason;message=detail;}
      if(cleaning)return;
      cleaning=true;
      waitForReap=stopOwnedGroup(child);
      if(waitForReap)reapTimer=setTimeout(()=>{
        child.unref();
        rejectRun(Error('검측 프로세스 그룹의 종료를 확인할 수 없습니다.'));
      },2500);
      streamTimer=setTimeout(()=>{
        unconfirmed=true;
        failure ||= 'OUTPUT_STREAM_NOT_CLOSED';
        child.stdout.destroy();child.stderr.destroy();child.stdio[3].destroy();child.stdio[4]?.destroy();
      },1000);
    }
    try {
      for(const key of Object.keys(output))child[key].on('data',chunk=>{
        bytes+=chunk.length;
        if(bytes<=2*1024*1024)output[key].push(chunk);else finish('OUTPUT_LIMIT');
      });
      // Descriptor 4 is the measurement channel: only the measuring side holds the write end.
      child.stdio[4]?.on('data',chunk=>{
        measuredBytes+=chunk.length;
        if(measuredBytes<=65536)measured.push(chunk);else finish('MEASUREMENT_LIMIT');
      });
      child.stdio[4]?.on('error',()=>{});
      createInterface({input:child.stdio[3]}).on('line',line=>{
        try{
          const record=JSON.parse(line);
          if(Number.isSafeInteger(record.started) && record.started>1 && target===undefined) {
            target=record.started;
            if(ticket)recordOnce(join(ticket,'started'),JSON.stringify({group,target,scratch}));
            return;
          }
          if(!Number.isInteger(record.code) && !record.failure)throw Error('실행 결과 오류');
          exitCode=record.code;finish(record.failure,record.message);
        }catch(error){finish('CONTROL_FAILED',error.message);}
      });
      timer=setTimeout(()=>finish('TIMEOUT'),timeout);
      monitor=setInterval(()=>{if(process.ppid!==owner || (slot && existsSync(join(slot,'stop'))) || (cancelFile && existsSync(cancelFile)))finish('INTERRUPTED');},100);
      const interrupt=()=>finish('INTERRUPTED');
      process.once('SIGTERM',interrupt);process.once('SIGINT',interrupt);
      try {await new Promise((resolve,reject)=>{rejectRun=reject;child.once('error',reject);child.once('close',resolve);});}
      finally{process.off('SIGTERM',interrupt);process.off('SIGINT',interrupt);}
    }finally{clearTimeout(timer);clearInterval(monitor);clearTimeout(streamTimer);clearTimeout(reapTimer);}
    if(!failure && exitCode===undefined)failure='LAUNCH_FAILED';
    console.log(JSON.stringify({exitCode:failure?1:exitCode,stdout:Buffer.concat(output.stdout).toString(),
      stderr:(message || Buffer.concat(output.stderr).toString() || failure),...(measure && {measurement:Buffer.concat(measured).toString()}),...(failure && {runtimeCode:failure})}));
  }finally{
    if(input!==undefined)closeSync(input);
    if(ticket || waitForReap) {
      for(let poll=0;group && poll<100 && groupMayExist(group);poll++)await delay(20);
      if(unconfirmed || (group && groupMayExist(group)))throw Error('검측 프로세스 그룹의 종료를 확인할 수 없습니다.');

    }
    rmSync(directory,{recursive:true,force:true});
    if(ticket)recordOnce(join(ticket,'closed'),JSON.stringify({controller:process.pid,group:group ?? null,target:target ?? null}));
  }
}
