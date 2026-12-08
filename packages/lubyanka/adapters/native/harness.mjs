import {accessSync,constants,mkdirSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verify} from './verify.mjs';
import {refusal} from '../../src/core/shared/refusal.mjs';

function launch({directory,source,scratch,writable,tools,node,env,args,readPaths}) {
  if(process.platform==='win32')throw refusal('HARNESS-PLATFORM', 'ENVIRONMENT', '이 호스트의 작업 종료를 검증할 격리 어댑터가 필요합니다.', { plain: true, cause: 'Windows 호스트에는 이 격리 어댑터가 없습니다.', next: 'macOS나 Linux 호스트에서 같은 명령을 다시 실행하세요.' });
  const executable=process.env.LUBYANKA_SEALED_HARNESS;
  if(!executable || !isAbsolute(executable))throw refusal('HARNESS-SANDBOX', 'ENVIRONMENT', '설치된 호스트 샌드박스 경로가 필요합니다.', { plain: true, cause: 'LUBYANKA_SEALED_HARNESS가 설정돼 있지 않거나 절대 경로가 아닙니다.', next: 'LUBYANKA_SEALED_HARNESS에 설치된 호스트 샌드박스 실행 파일의 절대 경로를 지정한 뒤 같은 명령을 다시 실행하세요.' });
  accessSync(executable,constants.X_OK);
  const target=fileURLToPath(new URL('./target.mjs',import.meta.url));
  const home=join(directory,'config');mkdirSync(home,{mode:0o700});
  const paths=new Map([...readPaths,...tools.map(row=>row.directory),node,target].map(path=>[path,'read']));
  paths.set(source,writable?'write':'read');paths.set(scratch,'write');
  const policy=['[permissions.lubyanka.filesystem]','":minimal"="read"',
    ...Array.from(paths,([path,access])=>JSON.stringify(path)+'='+JSON.stringify(access)),
    '[permissions.lubyanka.network]','enabled=false',''].join('\n');
  writeFileSync(join(home,'config.toml'),policy,{flag:'wx',mode:0o600});
  return {executable,args:['sandbox','-P','lubyanka','-C',home,'--',node,target,...args],env:{...env,CODEX_HOME:home,OPENSSL_CONF:'/dev/null',LUBYANKA_TARGET_CWD:source}};
}
await verify(launch);
