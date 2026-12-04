// The target inherits only standard I/O. Descriptor 3 belongs to the launcher.
import {spawn} from 'node:child_process';
import {writeSync} from 'node:fs';
if (process.env.LUBYANKA_TARGET_CWD) {
  process.chdir(process.env.LUBYANKA_TARGET_CWD);
  delete process.env.LUBYANKA_TARGET_CWD;
  delete process.env.CODEX_HOME;
}
const [executable,...args]=process.argv.slice(2);
const env=Object.fromEntries(['HOME','TMPDIR','PATH','OPENSSL_CONF','LUBYANKA_PLAN_JSON'].filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]]));
const child=spawn(executable,args,{stdio:'inherit',env});
child.once('spawn',()=>writeSync(3,JSON.stringify({started:child.pid})+'\n'));
child.once('error',error=>writeSync(3,JSON.stringify({failure:'LAUNCH_FAILED',message:error.message})+'\n'));
child.once('exit',(code,signal)=>writeSync(3,JSON.stringify(signal?{failure:'TARGET_SIGNALED'}:{code})+'\n'));

// Keep the launcher (and its process-group ID) alive until the controller receives its record.
setInterval(()=>{},60000);
