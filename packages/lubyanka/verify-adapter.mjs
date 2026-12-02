import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {runLab} from './src/core/shared/lab.mjs';

export function runVerification(root,tree,checks,args,timeout) {
  if (checks.verifyAdapter===undefined) return runLab(root,tree,checks.image,args,undefined,{timeout});
  if (!/^[a-z][a-z0-9-]{0,48}$/u.test(checks.verifyAdapter)) throw Error('검증 어댑터 이름 오류');
  const entry=fileURLToPath(new URL('./adapters/'+checks.verifyAdapter+'/verify.mjs',import.meta.url));
  const child=spawnSync(process.execPath,[entry],{input:JSON.stringify({root,tree,args,timeout}),encoding:'utf8',maxBuffer:8*1024*1024,
    timeout:Math.min(timeout+60000,2147483647)});
  if (child.error || child.status!==0) {
    const reason = child.error?.code ?? child.signal ?? child.status;
    const stderr = (child.stderr ?? '').trim();
    const diagnostic = stderr.split('\n').find(line=>/^\w*Error(?: \[\w+\])?:/u.test(line)) ?? stderr;
    throw Object.assign(Error('검증 어댑터 실패 · '+checks.verifyAdapter+' · '+reason+' · '+diagnostic.slice(0,300)),{runtimeCode:'ADAPTER_'+reason});
  }
  const result=JSON.parse(child.stdout);
  if (!Number.isInteger(result.exitCode) || typeof result.stdout!=='string' || typeof result.stderr!=='string') throw Error('검증 어댑터 응답 오류');
  return result;
}
