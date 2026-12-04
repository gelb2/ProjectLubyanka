import {infrastructureAsset,violations} from './architecture-boundary.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,relative,resolve} from 'node:path';

const pkg=resolve(process.argv[2]);
const manifest=JSON.parse(readFileSync(join(pkg,'package.json'),'utf8'));
assert.equal(manifest.name,'lubyanka-oracle-scaffold');
assert.equal(process.platform,'darwin','이 증명은 실제 macOS 호스트에서 실행해야 합니다.');

if (process.argv[3]==='--require-no-daemon') {
  for (const name of ['dockerd','com.docker.backend','Docker Desktop','colima','podman']) {
    const lookup=spawnSync('/usr/bin/pgrep',['-x',name],{encoding:'utf8'});
    assert.equal(lookup.status,1,name+' 프로세스가 없는 macOS 러너가 필요합니다.');
  }
  for (const socket of ['/var/run/docker.sock',join(homedir(),'.docker/run/docker.sock')]) {
    assert.equal(existsSync(socket),false,'호스트 소켓 발견 · '+socket);
  }
  console.log('호스트 점검 · Docker 계열 데몬과 기본 소켓 없음');
}

function inspect(dir) {
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const path=join(dir,item.name);
    if (item.isDirectory()) inspect(path);
    else {
      assert.equal(infrastructureAsset(path),false,path);
      const file=relative(pkg,path);
      if (/\.[cm]?js$/u.test(file) && !file.startsWith('vendor/') && !file.endsWith('.test.mjs')) {
        assert.deepEqual(violations(readFileSync(path,'utf8'),file,{adapter:file.startsWith('adapters/')}),[]);
      }
    }
  }
}
inspect(pkg);
const dir=mkdtempSync(join(tmpdir(),'lubyanka-no-daemon-'));
try {
  const endpoint=join(dir,'absent.sock');
  assert.ok(!existsSync(endpoint));
  const env={PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,DOCKER_HOST:'unix://'+endpoint,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'};
  const lookup=spawnSync('/bin/sh',['-c','command -v docker'],{env,encoding:'utf8'});
  assert.equal(lookup.status,1,lookup.stdout);
  const checks=[
    'macOS verification reads the candidate',
    'default lab runs the sealed Git candidate',
    'a scout receives its packet',
    'cancel during a running native command',
    'macOS worker group shutdown',
  ];
  const result=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern='+checks.join('|'),join(pkg,'snapshot.test.mjs')],
    {env,encoding:'utf8',timeout:60000});
  if (result.error) throw result.error;
  assert.equal(result.status,0,result.stdout+result.stderr);
  for (const check of checks) assert.match(result.stdout,new RegExp('^ok [0-9]+ - '+check,'mu'));
  assert.match(result.stdout,new RegExp('^# pass '+checks.length+'$','mu'));
  assert.ok(!existsSync(endpoint));
  console.log(manifest.name+'@'+manifest.version+' macOS 설치본 통과 · Docker CLI·소켓 없이 셸, 실측, 접근 거부, 하위 프로세스 종료 확인');
} finally {rmSync(dir,{recursive:true,force:true});}
