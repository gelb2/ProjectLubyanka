import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verify} from '../native/verify.mjs';
import {refusal} from '../../src/core/shared/refusal.mjs';

const target=fileURLToPath(new URL('../native/target.mjs',import.meta.url));

function launch({source,scratch,writable,tools,node,env,args,readPaths}) {
  const parents=new Set();
  for (const path of [source,scratch,node,target,...tools.map(row=>row.directory),...readPaths]) {
    for (let parent=dirname(path);!parents.has(parent);parent=dirname(parent)) parents.add(parent);
  }
  const selectors=(name,paths)=>paths.map(path=>'('+name+' '+JSON.stringify(path)+')').join(' ');
  const allowed=['/System','/usr/bin','/usr/lib','/usr/libexec','/usr/share','/bin','/sbin','/Library/Apple',source,scratch,...tools.map(row=>row.directory),...readPaths];
  const profile='(version 1)(deny default)(import "system.sb")(allow process-exec process-fork sysctl-read)'+
    (tools.some(row=>row.capability==='headless-browser')?'(allow iokit-open (iokit-user-client-class "RootDomainUserClient"))':'')+
    '(deny signal)(allow signal (target same-sandbox))'+
    '(deny syscall-unix (with errno EPERM) (syscall-number SYS_setsid SYS_setpgid))'+
    '(allow file-read-metadata '+selectors('literal',[...parents])+')'+
    '(allow file-read* file-map-executable '+selectors('subpath',allowed)+' '+selectors('literal',[node,target,'/private/var/select/sh','/dev/random','/dev/urandom'])+')'+
    '(allow file-write* '+selectors('subpath',writable?[scratch,source]:[scratch])+' (literal "/dev/null"))';
  return {executable:'/usr/bin/sandbox-exec',args:['-p',profile,node,target,...args],env};
}
if (process.platform!=='darwin') throw refusal('MACOS-VERIFY-PLATFORM', 'ENVIRONMENT', '현재 호스트에는 이 검증 어댑터가 없습니다.', { plain: true, cause: 'macOS가 아닌 호스트입니다.', next: 'macOS 호스트에서 같은 명령을 다시 실행하세요.' });
await verify(launch);
