import {createHash} from 'node:crypto';
import {closeSync,openSync,readSync,realpathSync} from 'node:fs';
import {release} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

function platformRunner() {
  const name={darwin:'macos',linux:'linux'}[process.platform];
  if (!name) throw Error('이 OS에는 격리 실행기가 없습니다.');
  const executable=name==='linux'?'/usr/bin/bwrap':'/usr/bin/sandbox-exec';
  const entry=fileURLToPath(new URL('./adapters/'+name+'/verify.mjs',import.meta.url));
  return {name,executable,entry};
}

export function identify(configuration) {
  if (typeof configuration!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]{0,255}$/u.test(configuration))
    throw Error('실행기 설정 또는 고정 지문이 필요합니다.');
  if (configuration!=='native' && !/^sha256:[0-9a-f]{64}$/u.test(configuration))
    throw Object.assign(Error('기존 이미지 설정을 native로 전환한 뒤 실행기를 다시 봉인하세요.'),{code:'RUNTIME_CHANGED'});
  const {name,executable,entry}=platformRunner();
  const inputs=[entry,fileURLToPath(import.meta.url),fileURLToPath(new URL('./src/core/shared/snapshot.mjs',import.meta.url)),
    process.execPath,executable,'/bin/sh'];
  if (name==='macos') inputs.push(join(dirname(entry),'exec-guard.c'),'/usr/bin/clang');
  const hash=createHash('sha256').update(JSON.stringify([name,process.arch,release()]));
  const buffer=Buffer.allocUnsafe(256*1024);
  for (const path of inputs) {
    const file=openSync(realpathSync(path),'r');
    const digest=createHash('sha256');
    try {
      let n;
      while ((n=readSync(file,buffer))>0) digest.update(buffer.subarray(0,n));
    } finally {closeSync(file);}
    hash.update(digest.digest());
  }
  const id='sha256:'+hash.digest('hex');
  if (configuration.startsWith('sha256:') && configuration!==id)
    throw Object.assign(Error('봉인한 실행기 지문이 변경됐습니다.'),{code:'RUNTIME_CHANGED'});
  return id;
}

export function executeNative(packet) {
  const {entry}=platformRunner();
  const child=spawnSync(process.execPath,[entry],{input:JSON.stringify(packet),encoding:'utf8',
    maxBuffer:16*1024*1024,timeout:Math.min(packet.timeout+120000,2147483647)});
  if (child.error) throw child.error;
  if (child.status!==0) throw Error('격리 실행기 실패 · '+(child.stderr || child.signal || child.status).toString().slice(-2400));
  const result=JSON.parse(child.stdout);
  if (result.runtimeCode) throw Object.assign(Error(result.stderr || result.runtimeCode),{code:result.runtimeCode});
  if (!Number.isInteger(result.exitCode) || typeof result.stdout!=='string' || typeof result.stderr!=='string')
    throw Error('격리 실행기 결과 형식 오류');
  return result;
}
