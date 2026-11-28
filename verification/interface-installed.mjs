import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
const bin=realpathSync(process.argv[2]), space=realpathSync(mkdtempSync(join(tmpdir(),'interface-installed-')));
const {projectInterface}=await import(pathToFileURL(join(dirname(bin),'interface-handoff.mjs')));
const git=(...args)=>execFileSync('git',args,{cwd:space,encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
try {
  git('init','--template=','-q','-b','develop');
  git('config','user.name','Fixture'); git('config','user.email','f@example.invalid');
  writeFileSync(join(space,'lubyanka.json'),'{"analysisAdapter":"javascript"}');
  git('add','.'); git('commit','-qm','base');
  const head=git('rev-parse','HEAD');
  const build=(body,args='job')=>{
    writeFileSync(join(space,'queue.mjs'),'export function send('+args+'){'+body+'}\n');
    git('add','queue.mjs'); git('commit','-qm','candidate');
    const merged=git('rev-parse','HEAD');
    return projectInterface(space,{id:'TASK-01',state:'DONE',head,merged,offer:{merge:merged}},head);
  };
  const first=build('return "PRIVATE_CANARY";'), second=build('return 42;');
  assert.deepEqual(first.files,second.files);
  assert.ok(!JSON.stringify(first).includes('PRIVATE_CANARY'));
  assert.deepEqual(second.files[0].symbols[0].parameters,['job']);
  const changed=build('return 42;','job, options = "SECRET_DEFAULT"');
  const symbol=changed.files[0].symbols[0];
  assert.deepEqual(symbol.parameters,['job','options?']);
  assert.ok(!JSON.stringify(changed).includes('SECRET_DEFAULT'));
  const caller='import {'+symbol.name+'} from "./'+changed.files[0].path+'"; if ('+symbol.name+'("work")!==42) process.exit(9);';
  writeFileSync(join(space,'caller.mjs'),caller);
  execFileSync(process.execPath,['caller.mjs'],{cwd:space});
  assert.throws(()=>projectInterface(space,{state:'QUARANTINED'},head));
  console.log('Installed handoff: identical public declarations across body revisions, default expressions hidden, fresh caller executed.');
} finally {rmSync(space,{recursive:true,force:true});}
