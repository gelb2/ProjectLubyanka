import {createHash} from 'node:crypto';
import {accessSync,constants,closeSync,openSync,readSync,realpathSync} from 'node:fs';
import {release} from 'node:os';
import {delimiter,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {SAME,refusal} from './src/core/shared/refusal.mjs';
import {acceptedRuntimeSeal,runtimeSeals} from './src/core/shared/formats.mjs';

// The code RUNTIME_CHANGED is compared by callers: both ways the sealed runtime stops matching carry it.
const runtimeChanged = (head, cause, next) => refusal('RUNTIME_CHANGED', 'INTEGRITY', `${head}`, { cause, next, code: 'RUNTIME_CHANGED' });

function platformRunner() {
  if (process.platform==='win32') throw refusal('NATIVE-HOST-UNSUPPORTED', 'ENVIRONMENT', '이 호스트에는 작업 종료를 보장하는 검증 어댑터가 필요합니다.', {
    cause: SAME, next: 'macOS나 Linux 호스트에서 같은 명령을 다시 실행하세요. Windows에서는 격리 실행기를 쓸 수 없습니다.',
  });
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
  throw refusal('NATIVE-HARNESS-MISSING', 'ENVIRONMENT', '설치된 호스트 샌드박스 실행기를 찾을 수 없습니다.', {
    cause: SAME, next: 'PATH의 절대 경로 디렉터리에 codex 실행 파일을 설치한 뒤 같은 명령을 다시 실행하세요.',
  });
}

// A fingerprint sealed by a released version stays valid after the package is upgraded: the files that
// version bound are recomputed from the release table, on this host. `seals` is for tests.
export function identify(configuration,{seals=runtimeSeals,onReleased}={}) {
  if (typeof configuration!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]{0,255}$/u.test(configuration))
    throw refusal('NATIVE-RUNTIME-CONFIG', 'POLICY', '실행기 설정 또는 고정 지문이 필요합니다.', {
      cause: SAME, next: '통합 브랜치의 lubyanka.json에서 image를 native 또는 sha256:<64자리 지문>으로 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.',
    });
  if (configuration!=='native' && !/^sha256:[0-9a-f]{64}$/u.test(configuration))
    throw runtimeChanged('기존 이미지 설정을 native로 전환한 뒤 실행기를 다시 봉인하세요.', SAME,
      '통합 브랜치의 lubyanka.json에서 image를 native로 바꿔 반영한 뒤 새 지시를 lubyanka gosplan <Git 루트> prepare <지시 폴더>로 발령해 실행기를 다시 봉인하세요.');
  const {name,executable,entry}=platformRunner();
  const runnerSupport=fileURLToPath(new URL('./adapters/',import.meta.url));
  // The fingerprint binds the files of the isolated runner that were fixed from 0.13.9 on (the release table lists exactly these). It is a list of
  // files, not of what they import: refusal.mjs (which the runner entries import to word their refusals), formats.mjs, git.mjs and pipeline-contract.mjs
  // are not in it. Wording an error cannot change what the sandbox runs or measures, and binding it would make every wording change a new sealed value
  // that a task dispatched earlier would have to be accepted under through a new row of the table.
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
    if (!released) throw runtimeChanged('봉인한 실행기 지문이 변경됐습니다.', '이 호스트의 실행기 구성이 발령 때 봉인한 것과 다릅니다.',
      '실행기(샌드박스 실행 파일, Node, 패키지)를 발령 때 상태로 되돌리세요. 되돌릴 수 없으면 새 지시를 lubyanka gosplan <Git 루트> prepare <지시 폴더>로 다시 발령해 실행기를 새로 봉인하세요.');
    onReleased?.(released);
  }
  return id;
}

export function executeNative(packet,{raw=false}={}) {
  const {entry,executable}=platformRunner();
  const child=spawnSync(process.execPath,[entry],{input:JSON.stringify({...packet,ownerPid:process.pid}),encoding:'utf8',detached:true,env:{...process.env,LUBYANKA_SEALED_HARNESS:executable},
    maxBuffer:16*1024*1024,timeout:Math.min(packet.timeout+120000,2147483647)});
  if (child.error) throw child.error;
  if (child.status!==0) throw refusal('NATIVE-RUNNER-FAILED', 'ENVIRONMENT', `격리 실행기 실패 · ${(child.stderr || child.signal || child.status).toString().slice(-2400)}`, {
    cause: SAME, next: '위 출력의 실행기 오류를 해결한 뒤 같은 명령을 다시 실행하세요.',
  });
  const result=JSON.parse(child.stdout);
  if (!raw && result.runtimeCode) throw Object.assign(refusal('NATIVE-RUNTIME-REPORTED', 'ENVIRONMENT', `${String(result.stderr ?? '').trim() ? result.stderr : result.runtimeCode}`, {
    cause: SAME, next: '격리 실행기가 보고한 위 사유를 해결한 뒤 같은 명령을 다시 실행하세요.',
  }),{code:result.runtimeCode});
  if (!Number.isInteger(result.exitCode) || typeof result.stdout!=='string' || typeof result.stderr!=='string')
    throw refusal('NATIVE-RESULT-MALFORMED', 'INTERNAL', '격리 실행기 결과 형식 오류', {
      cause: SAME, next: '패키지 결함 또는 변조된 실행기입니다. 실행기 파일을 확인하고 이 문구를 보고하세요. 같은 명령을 다시 실행해도 같은 결과가 나옵니다.',
    });
  return result;
}
