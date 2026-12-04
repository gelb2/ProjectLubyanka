// The gate's check commands read the host's registered tool directory and obey its time limit.
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const src=fileURLToPath(new URL('../',import.meta.url));
const bin=resolve(process.argv[2]);
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const cache=join(homedir(),'.cache','lubyanka-host-limits');
mkdirSync(cache,{recursive:true});
const tools=mkdtempSync(join(cache,'tools-'));
writeFileSync(join(tools,'marker'),'registered');
const reader=['node','-e',"require('node:fs').readFileSync(process.argv[1]);console.log('{}')",join(tools,'marker')];
const files=['lubyanka.json','lubyanka-oracle.json','AGENTS.md','LUBYANKA-SELF-CRITIQUE.md','governance/LUBYANKA.md',
  'notes-research/manuscripts','packages/lubyanka','verification/producer-basis.json','verification/producer-check.mjs',
  'verification/manuscript-inventory.mjs','verification/architecture-boundary.mjs','gost.json'];

function trial(change) {
  const space=mkdtempSync(join(tmpdir(),'lubyanka-host-limits-')),root=join(space,'repo');
  try {
    mkdirSync(root);
    for (const file of files) {
      let tracked;
      try { tracked=execFileSync('git',['ls-files','-z','--',file],{cwd:src,encoding:'utf8',stdio:['ignore','pipe','ignore']}).split('\0').filter(Boolean); }
      catch { tracked=undefined; }
      if (!tracked) { const dest=join(root,file); mkdirSync(dirname(dest),{recursive:true}); cpSync(join(src,file),dest,{recursive:true,filter:p=>!p.endsWith('/node_modules')}); continue; }
      for (const path of tracked) { const dest=join(root,path); mkdirSync(dirname(dest),{recursive:true}); cpSync(join(src,path),dest); }
    }
    const config=JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8'));
    change(config);
    writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config,null,2)+'\n');
    const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
    git('init','--template=','-q','-b','develop');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
    git('add','.');git('commit','-qm','host limits');
    const cli=(action,args=[])=>spawnSync(process.execPath,[bin,action,root,...args],{env,encoding:'utf8',timeout:200000});
    const instruction='접수한 원고 전체의 지문과 공용 패키지 단위 시험 결과를 확인한다.';
    const request=join(space,'request');writeFileSync(request,instruction);
    const begun=cli('begin',[request,'--kind','answer']);
    assert.equal(begun.status,0,begun.stderr);
    const rules=JSON.parse(readFileSync(join(root,'lubyanka-oracle.json'),'utf8')).executionProfiles.producer.requirements;
    const sources=['notes-research/manuscripts/README.md','packages/lubyanka/package.json'];
    const decisions=rules.map((r,i)=>({id:r.requirementId,orderQuote:instruction,path:'LUBYANKA-SELF-CRITIQUE.md',
      quote:'실제 행동을 검사하는 입력과 그 결론을 뒤집는 관측을 먼저 정한다.',decision:sources[i]+'의 기준에서 실측한다.',
      reason:r.inputs,falsifier:'불일치'}));
    const plan=join(space,'plan.json');
    writeFileSync(plan,JSON.stringify({instruction,decisions,coverage:[{quote:instruction,ids:decisions.map(d=>d.id)}]}));
    const planned=cli('plan',[plan]);
    // An invalid host setting is refused before any check runs.
    if (planned.status!==0) return {status:planned.status,result:{reason:planned.stderr}};
    const verified=cli('verify',['plan']);
    return {status:verified.status,result:JSON.parse(verified.stdout)};
  } finally { rmSync(space,{recursive:true,force:true}); }
}

try {
  const short=trial(config=>{config.checkTimeoutMs=1000;});
  assert.equal(short.status,1,JSON.stringify(short.result));
  assert.match(short.result.reason,/TIMEOUT/u);
  const hidden=trial(config=>{config.checks.plan.unshift(reader);});
  assert.equal(hidden.status,1,JSON.stringify(hidden.result));
  assert.match(hidden.result.reason,/종료 코드 1/u);
  const registered=trial(config=>{config.checks.plan.unshift(reader);config.verifyTools=[{directory:tools}];config.checkTimeoutMs=300000;});
  assert.equal(registered.status,0,JSON.stringify(registered.result));
  assert.equal(registered.result.status,'pass');
  const invalid=trial(config=>{config.checkTimeoutMs=10;});
  assert.equal(invalid.status,1,JSON.stringify(invalid.result));
  assert.match(invalid.result.reason,/checkTimeoutMs/u);
  console.log('Host limits: a one-second check limit stopped the check, an unregistered directory was unreadable, the registered directory and a longer limit passed.');
} finally { rmSync(tools,{recursive:true,force:true}); }
