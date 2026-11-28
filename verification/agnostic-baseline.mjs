// Measure historical package behavior on a host with no UI or Vasari configuration.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { configureWorkflow } from './workflow-project.mjs';

const producer = fileURLToPath(new URL('../', import.meta.url));
const versions = ['74be3c2', '31e5a7e', '01107b8', '33577a5','06bedfd', ...process.argv.slice(2)];
if (versions.some(v=>!/^[a-f0-9]{7,40}$/u.test(v))) throw Error('비교할 Git 커밋 해시가 필요합니다.');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-portability-')));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const run = (exe, args, cwd) => execFileSync(exe, args, {cwd, env, encoding:'utf8'});
try {
  for (const revision of versions) {
    const dir = join(scratch, revision);
    const host = join(dir, 'queue-service');
    mkdirSync(host, {recursive:true});
    const source = 'notes-research/oracle-scaffold';
    const archive = join(dir, 'source.tar');
    run('git', ['archive','--output',archive,revision,source], producer);
    run('tar', ['-xf',archive], dir);
    const [packed] = JSON.parse(run('npm', ['pack','--ignore-scripts','--offline','--pack-destination',dir,'--json'], join(dir, source)));
    run('npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund',join(dir,packed.filename)],dir);
    const pkg = join(dir,'node_modules',packed.name);
    const cli = join(pkg,'managed.mjs');
    run('git',['init','--template=','-q','-b','develop'],host);
    const request = 'Check the durability of acknowledged jobs.';
    writeFileSync(join(host,'contract.md'),request);
    configureWorkflow(host,cli,env,'node:22-bookworm-slim','develop',[request]);
    const adopted = readFileSync(join(host,'AGENTS.md'),'utf8');
    const browserLimit = adopted.includes('테스트용 복제본은 2개 이하');
    const portable=!!JSON.parse(readFileSync(join(pkg,'package.json'))).files.includes('src/core');
    assert.equal(browserLimit, !portable && revision !== '74be3c2');
    run('git',['add','.'],host);
    run('git',['-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','-qm','queue'],host);
    const input = join(dir,'request.txt');
    writeFileSync(input,request);
    run(process.execPath,[cli,'begin',host,input],dir);
    const draft = join(dir,'draft.txt');
    function review(text) {
      writeFileSync(draft,text);
      const result = spawnSync(process.execPath,[cli,'review-draft',host,draft],{env,encoding:'utf8'});
      assert.ok(result.stdout, result.stderr);
      return [result.status, JSON.parse(result.stdout).status];
    }
    const english = review('I retract the earlier result.');
    const korean = review('이전 결과를 철회합니다.');
    const { judgeScenarios } = await import(pathToFileURL(join(pkg,'sharashka.mjs')));
    const target = {task:'delivery',phase:'feature',tree:'fixture'};
    function judge(mode, count) {
      const scenario = {id:'QUEUE', target:'job-queue',input:'one job', mode,
        assertions:[{metric:'deliveries',operator:'eq',expected:1}]};
      const row = {id:'QUEUE',mode,target:'job-queue',entry:'enqueue',actions:['submit','consume'],
        result:'acknowledged',measurements:{deliveries:count}};
      return judgeScenarios({version:1, scenarios:[scenario]}, {target, observations:[row]}, target).status;
    }
    assert.equal(judge('recovery',1),'pass');
    assert.equal(judge('recovery',2),'fail');
    if (portable) {
      assert.equal(judge('redelivery',1),'pass');assert.equal(judge('redelivery',2),'fail');
    } else assert.throws(()=>judge('redelivery',1),/계약 오류/);
    assert.deepEqual(english,[0,'clear']);
    assert.deepEqual(korean,portable?[0,'clear']:[1,'fail']);
    console.log(JSON.stringify({revision,version:packed.version,integrity:packed.integrity,browserLimit,english,korean,
      queueRecovery:'pass',duplicateDelivery:'fail',hostModeRedelivery:portable?'pass':'contract-error'}));
  }
} finally {
  rmSync(scratch,{recursive:true,force:true});
}
