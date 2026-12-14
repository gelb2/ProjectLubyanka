import {createHash} from 'node:crypto';
import {accessSync,constants,closeSync,openSync,readSync,realpathSync} from 'node:fs';
import {release} from 'node:os';
import {delimiter,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {acceptedRuntimeSeal,runtimeSeals} from './src/core/shared/formats.mjs';

function platformRunner() {
  if (process.platform==='win32') throw Error('이 호스트에는 작업 종료를 보장하는 검증 어댑터가 필요합니다.');
  const native=process.platform==='darwin';
  const name=native?'macos':'native';
  const executable=native?'/usr/bin/sandbox-exec':resolveHarness();
  const entry=fileURLToPath(new URL('./adapters/'+name+(native?'/verify.mjs':'/harness.mjs'),import.meta.url));
  return {name,executable,entry};
}

function resolveHarness() {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    try {
      const path=realpathSync(join(directory,'codex'));
      accessSync(path,constants.X_OK);
      return path;
    } catch(error) {if (!['ENOENT','EACCES','ENOTDIR'].includes(error.code)) throw error;}
  }
  throw Error('설치된 호스트 샌드박스 실행기를 찾을 수 없습니다.');
}

// A fingerprint sealed by a released version stays valid after the package is upgraded: the files that
// version bound are recomputed from the release table, on this host. `seals` is for tests.
export function identify(configuration,{seals=runtimeSeals,onReleased}={}) {
  if (typeof configuration!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]{0,255}$/u.test(configuration))
    throw Error('실행기 설정 또는 고정 지문이 필요합니다.');
  if (configuration!=='native' && !/^sha256:[0-9a-f]{64}$/u.test(configuration))
    throw Object.assign(Error('기존 이미지 설정을 native로 전환한 뒤 실행기를 다시 봉인하세요.'),{code:'RUNTIME_CHANGED'});
  const {name,executable,entry}=platformRunner();
  const runnerSupport=fileURLToPath(new URL('./adapters/',import.meta.url));
  const support=['./src/core/shared/snapshot.mjs','./src/core/shared/lab.mjs','./razbor-sandbox.mjs','./src/core/shared/provider.mjs',
    './verify-adapter.mjs','./src/core/sharashka/worker-processes.mjs'];
  const inputs=[entry,fileURLToPath(import.meta.url),...support.map(path=>fileURLToPath(new URL(path,import.meta.url))),
    join(runnerSupport,'macos','razbor.mjs'),join(runnerSupport,'native','verify.mjs'),join(runnerSupport,'native','target.mjs'),process.execPath,executable,'/bin/sh'];
  const hash=createHash('sha256').update(JSON.stringify([name,process.arch,release()]));
  const buffer=Buffer.allocUnsafe(256*1024);
  const digests=[];
  for (const path of inputs) {
    const file=openSync(realpathSync(path),'r');
    const digest=createHash('sha256');
    try {
      let n;
      while ((n=readSync(file,buffer))>0) digest.update(buffer.subarray(0,n));
    } finally {closeSync(file);}
    const value=digest.digest();
    digests.push(value);
    hash.update(value);
  }
  const id='sha256:'+hash.digest('hex');
  if (configuration.startsWith('sha256:') && configuration!==id) {
    const released=acceptedRuntimeSeal(configuration,id,{platform:name,arch:process.arch,release:release(),host:digests.slice(-3)},seals);
    if (!released) throw Object.assign(Error('봉인한 실행기 지문이 변경됐습니다.'),{code:'RUNTIME_CHANGED'});
    onReleased?.(released);
  }
  return id;
}

export function executeNative(packet,{raw=false}={}) {
  const {entry,executable}=platformRunner();
  const child=spawnSync(process.execPath,[entry],{input:JSON.stringify({...packet,ownerPid:process.pid}),encoding:'utf8',detached:true,env:{...process.env,LUBYANKA_SEALED_HARNESS:executable},
    maxBuffer:16*1024*1024,timeout:Math.min(packet.timeout+120000,2147483647)});
  if (child.error) throw child.error;
  if (child.status!==0) throw Error('격리 실행기 실패 · '+(child.stderr || child.signal || child.status).toString().slice(-2400));
  const result=JSON.parse(child.stdout);
  if (!raw && result.runtimeCode) throw Object.assign(Error(result.stderr || result.runtimeCode),{code:result.runtimeCode});
  if (!Number.isInteger(result.exitCode) || typeof result.stdout!=='string' || typeof result.stderr!=='string')
    throw Error('격리 실행기 결과 형식 오류');
  return result;
}
