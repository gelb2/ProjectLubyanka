import {infrastructureAsset} from './architecture-boundary.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const pkg=resolve(process.argv[2]);
const manifest=JSON.parse(readFileSync(join(pkg,'package.json'),'utf8'));
assert.equal(manifest.name,'lubyanka-oracle-scaffold');
assert.equal(process.platform,'darwin','이 증명은 실제 macOS 호스트에서 실행해야 합니다.');

function inspect(dir) {
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const path=join(dir,item.name);
    if (item.isDirectory()) inspect(path);
    else assert.equal(infrastructureAsset(path),false,path);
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
  const name='macOS verification reads the candidate';
  const result=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-name-pattern='+name,join(pkg,'snapshot.test.mjs')],
    {env,encoding:'utf8',timeout:60000});
  if (result.error) throw result.error;
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout,/ok \d+ - macOS verification reads the candidate[^\n]*\n/u);
  assert.match(result.stdout,/# pass 1\b/u);
  assert.ok(!existsSync(endpoint));
  console.log(manifest.name+'@'+manifest.version+' macOS 설치본 통과 · Docker CLI·소켓 없이 셸, 실측, 접근 거부, 하위 프로세스 종료 확인');
} finally {rmSync(dir,{recursive:true,force:true});}
