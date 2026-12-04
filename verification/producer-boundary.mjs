import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const bin=realpathSync(process.argv[2]), image=process.argv[3], pkg=dirname(bin);
const {inspect}=await import(pathToFileURL(join(pkg,'voenpred.mjs')));
const {candidateTree}=await import(pathToFileURL(join(pkg,'worker.mjs')));
const root=realpathSync(mkdtempSync(join(tmpdir(),'producer-boundary-')));
const producer=fileURLToPath(new URL('../',import.meta.url));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
try {
  mkdirSync(join(root,'verification'));mkdirSync(join(root,'notes-research'));
  cpSync(pkg,join(root,'packages/lubyanka'),{recursive:true});
  cpSync(join(producer,'verification/architecture-boundary.mjs'),join(root,'verification/architecture-boundary.mjs'));
  git('init','--template=','-q','-b','develop');git('add','.');
  git('-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','-qm','producer baseline');
  const head=git('rev-parse','HEAD'),path='packages/lubyanka/src/core/probe.mjs';
  const scope={write:[path]},task={id:'TASK-01',head,token:'token',lockHash:'locked',attempt:1};
  const policy=JSON.parse(readFileSync(join(producer,'gost.json')));
  const locked={'gost.json':policy,'scope.json':scope,'protected_hashes.json':{},'baseline.json':{fixtures:{}},'checks.json':{image}};
  function measure(text) {
    const tree=candidateTree(root,head,scope,[{path,text}]),candidate={id:'boundary',tree,head,lockHash:task.lockHash,attempt:1};
    git('update-ref','refs/lubyanka/candidates/boundary',tree);
    return inspect(root,task,candidate,locked);
  }
  assert.equal(measure('export const check=code=>code===0;\n').verdict,'PASS');
  for (const code of ['export const check=host=>host==="react-native";', "export {mount} from 'svelte';", "readFileSync(join(root,'package.json'));", "spawnSync('docker',['run']);", "spawn('/usr/bin/bwrap',args);", "spawnSync('npm',['test']);", "spawnSync('npx',['tool']);", "join(root,'node_modules');", "if(file.endsWith('.tsx')) run();"]) {
    const rejected=measure(code+'\n');
    assert.equal(rejected.verdict,'REJECT');assert.equal(rejected.rule_id,'ARCHITECTURE_VIOLATION');
    assert.ok(rejected.evidence.includes(path+':1'));
  }
  console.log('Producer Voenpred: generic core accepted; framework-specific branch rejected with its path and line.');
} finally {rmSync(root,{recursive:true,force:true});}
