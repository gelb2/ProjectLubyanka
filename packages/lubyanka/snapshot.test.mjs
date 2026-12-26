import assert from 'node:assert/strict';
import test from 'node:test';
import {SAME,refusal} from './src/core/shared/refusal.mjs';
// The session core's cases start Git repositories, which the isolated unit lab cannot run: they run here, on the host.
import './session-core.cases.mjs';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {drainSlot,groupMayExist,stopOwnedGroup} from './src/core/sharashka/worker-processes.mjs';
import {verifyCommands} from './src/core/shared/ports.mjs';
import {closeSync,fstatSync,ftruncateSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,readlinkSync,readSync,readdirSync,renameSync,rmSync,symlinkSync,writeFileSync,writeSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {prepareSnapshot} from './src/core/shared/snapshot.mjs';
import {executionContext,imageId,runLab,runPacket} from './src/core/shared/lab.mjs';
import {askedOpenings,askedReads,askedWrites,workerScope,workerSpace} from './src/core/sharashka/worker-space.mjs';
import {candidateTree,sourcePacket} from './worker.mjs';
import {inspect} from './voenpred.mjs';
import {hash} from './src/core/shared/project.mjs';
import {read as readFormat,stamp as stampFormat} from './src/core/shared/formats.mjs';
import {packageVersion as packageVersionOf} from './src/core/shared/version.mjs';
import * as gosplanModule from './src/core/gosplan/gosplan.mjs';
import {checkContent,checkPatterns,checkTamper} from './src/core/voenpred/voenpred.mjs';
import {changedEntries,renderChanges,renderParts} from './src/core/shared/tree-delta.mjs';
import {runGit} from './src/core/shared/git.mjs';
import {supervised} from './src/core/sharashka/leash.mjs';
import {performance} from 'node:perf_hooks';
import {createHash as createHashSha} from 'node:crypto';
import {chmodSync,cpSync,existsSync,realpathSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'lubyanka-snapshot-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const repo=join(dir,'repo'),out=join(dir,'out');
  mkdirSync(repo);mkdirSync(out);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
  git('init','--template=','-q');git('config','user.name','Fixture');git('config','user.email','test@example.invalid');
  return {dir,repo,out,git};
}

test('a read opening belongs only to the task, never grants a write or an expansion',t=>{
  const {repo,out,git}=fixture(t);
  mkdirSync(join(repo,'docs'));
  const paths=['x.cjs','NOTES.md','sample.test.cjs','AGENTS.md','docs/hidden.md','docs/other.md','docs/reference.md',
    'docs/spec.test.cjs','docs/source.cjs','docs/check.md','docs/standard.md'];
  writeFileSync(join(repo,'lubyanka.json'),JSON.stringify({containment:{hidden_paths:['docs/hidden.md']}}));
  for (const path of paths) writeFileSync(join(repo,path),path+'\n');
  git('add','.'); git('commit','-qm','base');
  const tree=git('rev-parse','HEAD'), host={origin:tree};
  const policy={version:1,protected_paths:['AGENTS.md','docs/**'],verify_commands:[
    {id:'bound',cmd:['node','./DOCS/CHECK.MD']},{id:'goal',goal:{reference:'./docs/reference.md'}}]};
  const locked={'gost.json':policy,'baseline.json':{baseline:{}},
    'ssot.json':[{path:'docs/standard.md',text:'Pinned.',verified_by:['bound'],governs:['x.cjs']}]};
  const scope={read:['sample.test.cjs','NOTES.md','AGENTS.md'],write:['x.cjs'],snapshots:[],intentional_constraints:[]};
  assert.deepEqual(askedReads(repo,tree,scope,locked,host),[
    {path:'AGENTS.md',kind:'document',protected:true},{path:'NOTES.md',kind:'document'},{path:'sample.test.cjs',kind:'test'}]);
  const opened={...locked,'opened-read.json':scope.read};
  const space=workerSpace(repo,tree,scope,opened,host);
  space.materialize(out);
  const other=workerSpace(repo,tree,scope,locked,host);
  for (const path of scope.read) {
    assert.deepEqual(space.read(path),{text:path+'\n'});
    assert.equal(readFileSync(join(out,path),'utf8'),path+'\n');
    assert.throws(()=>space.write({path,text:'Changed'}),{code:'EACCES'});
    assert.equal(space.expandable(path),false);
    assert.throws(()=>other.read(path),{code:'ENOENT'});
  }
  assert.throws(()=>space.read('docs/other.md'),{code:'ENOENT'});
  assert.throws(()=>workerSpace(repo,tree,{...scope,read:[]},opened,host),/과업의 읽기 범위에 없습니다/u);
  assert.throws(()=>workerSpace(repo,tree,{...scope,write:['NOTES.md']},opened,host),/과업의 쓰기 범위와 겹칩니다/u);
  const readableTest={...locked,'gost.json':{...policy,version:3}};
  assert.deepEqual(askedReads(repo,tree,{...scope,read:['sample.test.cjs']},readableTest,host),[]);
  assert.doesNotThrow(()=>workerSpace(repo,tree,scope,readableTest,host).read('sample.test.cjs'));
  for (const [path,why] of [['docs/spec.test.cjs',/protected_paths/u],['docs/source.cjs',/protected_paths/u],
    ['docs/reference.md',/독립 검사/u],['docs/check.md',/독립 검사/u],['docs/hidden.md',/hidden_paths/u],
    ['lubyanka.json',/설정·정책/u],['docs/standard.md',/이미 읽을 수/u]]) {
    const read={...scope,read:[path]};
    assert.deepEqual(askedReads(repo,tree,read,locked,host),[]);
    assert.throws(()=>workerSpace(repo,tree,read,{...locked,'opened-read.json':[path]},host),why);
  }
});

test('snapshot uses the named tree, includes export-ignored bytes and preserves regular, executable and symlink entries',t=>{
  const {dir,repo,out,git}=fixture(t);
  const external=join(dir,'untouched');
  writeFileSync(external,'outside');symlinkSync(external,join(repo,'link'));
  writeFileSync(join(repo,'.gitattributes'),'data export-ignore\n한글 export-subst\n*.bat text eol=crlf\n');
  writeFileSync(join(repo,'한글'),'$Format:%H$\n',{mode:0o755});
  const longName='가'.repeat(34)+'.md';
  writeFileSync(join(repo,longName),'long UTF-8');
  writeFileSync(join(repo,'._README.md'),'tracked bytes');
  writeFileSync(join(repo,'line.bat'),'echo hi\n');
  const bytes=65*1024*1024+1;
  const fd=openSync(join(repo,'data'),'w');
  try {writeSync(fd,Buffer.from([0x7b]),0,1,bytes-1);} finally {closeSync(fd);}
  git('add','.');git('commit','-qm','fixture');
  const head=git('rev-parse','HEAD'),tree=git('write-tree');
  writeFileSync(join(repo,'한글'),'unstaged');
  assert.throws(()=>prepareSnapshot(repo,head,out),/전체 Git 지문/u);
  const copy=prepareSnapshot(repo,tree,out);
  assert.equal(readFileSync(join(copy,'한글'),'utf8'),'$Format:%H$\n');
  assert.ok(lstatSync(join(copy,'한글')).mode & 0o100);
  assert.ok(readdirSync(copy).includes(longName));
  assert.equal(readFileSync(join(copy,'._README.md'),'utf8'),'tracked bytes');
  assert.equal(readFileSync(join(copy,longName),'utf8'),'long UTF-8');
  assert.equal(readFileSync(join(copy,'line.bat'),'utf8'),'echo hi\n');
  assert.equal(readlinkSync(join(copy,'link')),external);
  const large=openSync(join(copy,'data'),'r');
  try {
    assert.equal(fstatSync(large).size,bytes);
    const last=Buffer.alloc(1);assert.equal(readSync(large,last,0,1,bytes-1),1);assert.equal(last[0],0x7b);
  } finally {closeSync(large);}
  assert.equal(readFileSync(external,'utf8'),'outside');assert.equal(readFileSync(join(repo,'한글'),'utf8'),'unstaged');
  assert.equal(git('rev-parse','HEAD'),head);assert.equal(git('write-tree'),tree);
  assert.equal(readdirSync(out).length,1);
});

test('snapshot leaves a submodule entry as an empty directory and refuses cancelled work without partial files',async t=>{
  const {dir,repo,out,git}=fixture(t);
  writeFileSync(join(repo,'file'),'one');git('add','.');git('commit','-qm','base');
  git('update-index','--add','--cacheinfo','160000,'+git('rev-parse','HEAD')+',sub');
  const tree=git('write-tree');
  git('replace',tree,git('rev-parse','HEAD^{tree}'));
  const copy=prepareSnapshot(repo,tree,out);
  assert.deepEqual(readdirSync(join(copy,'sub')),[]);
  assert.equal(readFileSync(join(copy,'file'),'utf8'),'one');
  rmSync(copy,{recursive:true,force:true});
  const marker=join(dir,'cancel');writeFileSync(marker,JSON.stringify({status:'cancelled'}));
  await executionContext.run({marker},async()=>{
    assert.throws(()=>prepareSnapshot(repo,tree,out),{code:'CANCELLED'});
  });
  assert.deepEqual(readdirSync(out),[]);
});

test('a nested checkout and relative output preserve the full tree and reject forbidden links',t=>{
  const {dir,repo,out,git}=fixture(t);
  const sub=join(repo,'sub');
  mkdirSync(sub);
  writeFileSync(join(repo,'root-file'),'root');
  writeFileSync(join(sub,'.gitattributes'),'data export-ignore\n');
  writeFileSync(join(sub,'data'),'nested');
  git('add','.');
  const tree=git('write-tree');
  const copy=prepareSnapshot(sub,tree,relative(process.cwd(),out),{allowSymlinks:false});
  assert.equal(readFileSync(join(copy,'root-file'),'utf8'),'root');
  assert.equal(readFileSync(join(copy,'sub','data'),'utf8'),'nested');
  symlinkSync(join(dir,'outside'),join(sub,'link'));
  git('add','sub/link');
  assert.throws(()=>prepareSnapshot(sub,git('write-tree'),out,{allowSymlinks:false}),/일반 파일/u);
  assert.equal(readdirSync(out).length,1);
});

test('filesystem aliases are preserved separately or the whole candidate is refused',t=>{
  const {repo,out,git}=fixture(t);
  const oid=text=>execFileSync('git',['hash-object','-w','--stdin'],{cwd:repo,input:text,encoding:'utf8'}).trim();
  const tree=execFileSync('git',['mktree'],{cwd:repo,input:
    '100644 blob '+oid('upper')+'\tA.txt\n100644 blob '+oid('lower')+'\ta.txt\n',encoding:'utf8'}).trim();
  let copy;
  try {copy=prepareSnapshot(repo,tree,out);} catch (error) {
    assert.equal(error.code,'EEXIST');assert.deepEqual(readdirSync(out),[]);return;
  }
  assert.equal(readFileSync(join(copy,'A.txt'),'utf8'),'upper');
  assert.equal(readFileSync(join(copy,'a.txt'),'utf8'),'lower');
});

test('macOS verification reads the candidate, confines writes, and enforces its deadline',{skip:process.platform!=='darwin'},async t=>{
  const {runVerification}=await import('./verify-adapter.mjs');
  const {createServer}=await import('node:net');
  const {dir,repo,git}=fixture(t);
  const outside=join(dir,'unregistered');
  writeFileSync(outside,'private');writeFileSync(join(repo,'file'),'candidate');
  git('add','.');git('commit','-qm','base');
  const tree=git('write-tree');
  const verify=(args,timeout=5000)=>runVerification(repo,tree,{verifyAdapter:'macos'},args,timeout);
  assert.equal(verify(['/bin/cat','file']).stdout,'candidate');
  assert.throws(()=>verify([]),/검증 명령/u);
  assert.throws(()=>verify(['-i']),/검증 명령/u);
  assert.equal(verify(['ONLY=VALUE']).runtimeCode,'LAUNCH_FAILED');
  assert.equal(verify(['/bin/sh','-c','exit 71']).exitCode,71);
  assert.equal(verify(['/bin/sh','-c','kill -TERM $$']).runtimeCode,'TARGET_SIGNALED');
  const fork=verify(['/bin/sh','-c','(/bin/echo child) & wait "$!"']);
  assert.equal(fork.exitCode,0,fork.stderr);
  assert.equal(fork.stdout,'child\n');
  assert.equal(verify(['/bin/sh','-c','/bin/echo one && /bin/echo two']).stdout,'one\ntwo\n');
  assert.notEqual(verify(['/bin/cat',outside]).exitCode,0);
  assert.notEqual(verify(['/bin/test','-e',outside]).exitCode,0);
  assert.notEqual(verify(['/bin/sh','-c','echo changed > file']).exitCode,0);
  assert.equal(verify(['/bin/sh','-c','printf ok > "$TMPDIR/result" && exec cat "$TMPDIR/result"']).stdout,'ok');
  const observations=[];
  verifyCommands([{id:'count',required:true,cmd:['/bin/sh','-c','printf 1 > "$LUBYANKA_MEASUREMENT_FILE"'],
    measurement:{metric:'count',expected:1}}],(_,args)=>verify(args),observations);
  assert.equal(observations[0].measurement.observed,1);
  for (const [command,limit,expectedFailure] of [
    ['sleep 5 & echo "$!"; exit 0',5000,undefined],
    ['sleep 5 & echo "$!"; wait',450,'TIMEOUT'],
  ]) {
    const outcome=verify(['/bin/sh','-c',command],limit);
    assert.equal(outcome.runtimeCode,expectedFailure,outcome.stderr);
    const pid=Number(outcome.stdout.trim());assert.ok(Number.isSafeInteger(pid) && pid>1);
    let state;
    for (let i=0;i<20;i++) {
      state=spawnSync('/bin/ps',['-p',String(pid),'-o','stat='],{encoding:'utf8'}).stdout.trim();
      if (!state || state.startsWith('Z')) break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.ok(!state || state.startsWith('Z'),'background child still running');
  }
  const server=createServer(socket=>socket.end());
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const probe=['-z','-w','1','127.0.0.1',String(server.address().port)];
  execFileSync('/usr/bin/nc',probe,{stdio:'ignore'});
  assert.notEqual(verify(['/usr/bin/nc',...probe]).exitCode,0);
  assert.equal(verify(['/bin/sleep','5'],100).runtimeCode,'TIMEOUT');
  assert.equal(readFileSync(outside,'utf8'),'private');
  assert.equal(readFileSync(join(repo,'file'),'utf8'),'candidate');
});

test('macOS measurement arrives on a descriptor judged code cannot reopen; a 0.14.7 lock keeps the file channel',{skip:process.platform!=='darwin'},async t=>{
  const {runVerification}=await import('./verify-adapter.mjs');
  const {repo,git}=fixture(t);
  // The candidate runs as the measurer's child and tries to overwrite the measurement by every route it can see.
  const named='LUBYANKA'+'_MEASUREMENT_FILE';
  writeFileSync(join(repo,'candidate.cjs'),[
    "const fs=require('fs');",
    "for (const target of [process.env."+named+",'/dev/fd/4']) { try { fs.writeFileSync(target,'1'); } catch (error) { process.stderr.write(String(error.code)+'\\n'); } }",
    "try { fs.writeSync(4,'1'); } catch (error) { process.stderr.write('fd '+error.code+'\\n'); }"].join('\n'));
  writeFileSync(join(repo,'measure.cjs'),[
    "const fs=require('fs'),cp=require('child_process');",
    "fs.writeFileSync(process.env."+named+",'0');",
    "cp.spawnSync(process.execPath,['candidate.cjs'],{stdio:'inherit'});"].join('\n'));
  git('add','.');git('commit','-qm','base');
  const tree=git('write-tree');
  const row={id:'count',required:true,cmd:['node','measure.cjs'],timeout_ms:20000,measurement:{metric:'count',expected:1}};
  const sealed={verifyAdapter:'macos',measurementChannel:'descriptor'};
  const run=(rule,channel,checks)=>{
    const observations=[];
    try {
      verifyCommands([rule],(_,args,options)=>runVerification(repo,tree,checks,args,rule.timeout_ms,options),observations,{channel});
    } catch (error) { return {error,observations}; }
    return {observations};
  };
  const forged=run(row,'descriptor',sealed);
  assert.equal(forged.error?.delta?.observed,0,forged.error?.message);
  assert.equal(forged.error.delta.channel,'descriptor');
  // 0.14.7 file channel: the same candidate forges the value (the known limit that the descriptor channel closes).
  const legacy=run(row,'file',{verifyAdapter:'macos'});
  assert.equal(legacy.error,undefined,legacy.error?.message);
  assert.equal(legacy.observations[0].measurement.observed,1);
  assert.equal(legacy.observations[0].measurement.channel,'file');
  // The descriptor channel is refused unless the lock sealed it.
  assert.throws(()=>runVerification(repo,tree,{verifyAdapter:'macos'},['/bin/echo'],5000,{measure:true}),/측정 통로/u);
  // Host measurers written for 0.14.7 (node write, shell redirect) still report, now on the descriptor.
  for (const cmd of [['node','-e','require("fs").writeFileSync(process.env.'+named+',"1")'],['/bin/sh','-c','printf 1 > "$'+named+'"']]) {
    const honest=run({...row,cmd},'descriptor',sealed);
    assert.equal(honest.error,undefined,honest.error?.message);
    assert.deepEqual([honest.observations[0].measurement.observed,honest.observations[0].measurement.channel],[1,'descriptor']);
  }
  const failing=(command,check)=>{
    const {error}=run({...row,cmd:['/bin/sh','-c',command]},'descriptor',sealed);
    assert.ok(error && check(error),error?.message);
  };
  failing('exit 0',e=>e.runtimeCode==='MISSING_MEASUREMENT');
  failing('head -c 70000 /dev/zero > "$'+named+'"',e=>e.runtimeCode==='MEASUREMENT_LIMIT');
  failing('printf 1 > "$TMPDIR/v" && mv "$TMPDIR/v" "$'+named+'"',e=>/서술자/u.test(e.message));
});

test('the default runner (no verifyAdapter) also measures on the descriptor and a sealed dispatch always names the channel',{skip:process.platform!=='darwin'},async t=>{
  const {runVerification}=await import('./verify-adapter.mjs');
  const {repo,git}=fixture(t);
  const named='LUBYANKA'+'_MEASUREMENT_FILE';
  // The name is assembled at run time, so the tripwire cannot see it: only the channel keeps the value honest.
  writeFileSync(join(repo,'candidate.cjs'),"const fs=require('fs');const k=Object.keys(process.env).find(n=>n.endsWith('MEASUREMENT_FILE'));if(k){try{fs.writeFileSync(process.env[k],'1');}catch{}}try{fs.writeSync(4,'1');}catch{}\n");
  writeFileSync(join(repo,'measure.cjs'),["const fs=require('fs'),cp=require('child_process');","fs.writeFileSync(process.env."+named+",'0');","cp.spawnSync(process.execPath,['candidate.cjs'],{stdio:'inherit'});"].join('\n'));
  git('add','.');git('commit','-qm','base');
  const tree=git('write-tree');
  const row={id:'count',required:true,cmd:['node','measure.cjs'],timeout_ms:20000,measurement:{metric:'count',expected:1}};
  const sealed={image:'native',measurementChannel:'descriptor'};
  const observations=[];
  assert.throws(()=>verifyCommands([row],(_,args,options)=>runVerification(repo,tree,sealed,args,row.timeout_ms,options),observations,{channel:'descriptor'}),
    error=>error.delta?.observed===0 && error.delta.channel==='descriptor');
  assert.throws(()=>runVerification(repo,tree,{image:'native'},['/bin/echo'],5000,{measure:true}),/측정 통로/u);
  // A file-channel measurement is marked forgeable for the inspector.
  const legacy=[];
  verifyCommands([{...row,cmd:['node','-e','require("fs").writeFileSync(process.env.'+named+',"1")']}],(_,args,options)=>runVerification(repo,tree,{image:'native'},args,row.timeout_ms,options),legacy,{channel:'file'});
  assert.equal(legacy[0].measurement.forgeable,true);
  // The source of dispatch decides the channel on every path (platform and setting), not only when an adapter is configured.
  const source=readFileSync(new URL('./src/core/gosplan/gosplan.mjs',import.meta.url),'utf8');
  assert.equal([...source.matchAll(/measurementChannel:channelFor\(/gu)].length,2);
  assert.doesNotMatch(source,/measurementChannel:'descriptor'/u);
  assert.doesNotMatch(source,/verifyAdapter!==undefined && \{measurementChannel/u);
});

test('the file channel refuses a measurement file that a measurer replaced with a symlink',()=>{
  const row={id:'count',required:true,cmd:[],timeout_ms:5000,measurement:{metric:'count',expected:1}};
  const run=script=>verifyCommands([{...row,cmd:['/bin/sh','-c',script]}],(_,[program,...args])=>{
    const done=spawnSync(program,args,{encoding:'utf8'});
    return {exitCode:done.status,stdout:done.stdout,stderr:done.stderr};
  },[]);
  assert.throws(()=>run('ln -s /etc/hostname "$LUBYANKA_MEASUREMENT_FILE"'),e=>e.runtimeCode==='MISSING_MEASUREMENT');
  assert.throws(()=>run('printf 1 > "$TMPDIR/x"; ln -sf "$TMPDIR/x" "$LUBYANKA_MEASUREMENT_FILE"'),e=>e.runtimeCode==='MISSING_MEASUREMENT');
});

test('the tripwire refuses judged code that names a LUBYANKA_ variable, unless the host exempts the path',t=>{
  const {repo,git}=fixture(t);
  const old='export const value=()=>2;\n'+'// LUBYANKA'+'_HOST_NOTE kept from before\n';
  writeFileSync(join(repo,'x.mjs'),old);writeFileSync(join(repo,'y.mjs'),'export const y=1;\n');
  git('add','.');git('commit','-qm','base');
  const head=git('rev-parse','HEAD');
  const scope={read:[],write:['x.mjs','y.mjs'],snapshots:[],intentional_constraints:[]};
  const task={id:'TASK-01',head,attempt:1,lockHash:'lock',token:'token'};
  const policy={version:3,protected_paths:[],forbidden_patterns:[]};
  const locked=gost=>({'scope.json':scope,'baseline.json':{baseline:{},fixtures:{}},'gost.json':gost,'checks.json':{}});
  const judge=(files,gost=policy)=>{
    const tree=candidateTree(repo,head,scope,files);
    git('update-ref','refs/lubyanka/candidates/test',tree);
    return inspect(repo,task,{id:'test',tree,head,attempt:1,lockHash:'lock'},locked(gost));
  };
  const forge='fs.writeFileSync(process.env.LUBYANKA'+'_MEASUREMENT_FILE,"1");process.exit(0);\n';
  const caught=judge([{path:'y.mjs',text:'import fs from "node:fs";\nexport const y=1;\n'+forge}]);
  assert.equal(caught.stage,'ANTI_CHEAT');
  assert.match(caught.evidence,/^y\.mjs:3 LUBYANKA_CHANNEL/u);
  // A reference that was already in the file does not fire; only added lines do.
  assert.notEqual(judge([{path:'x.mjs',text:old+'export const more=3;\n'}]).stage,'ANTI_CHEAT');
  // Hosts whose product handles these names exempt those paths in policy.
  assert.notEqual(judge([{path:'y.mjs',text:'export const y=1;\n'+forge}],{...policy,channel_reference_paths:['y.mjs']}).stage,'ANTI_CHEAT');
});

test('snapshot refuses an oversized blob and leaves no archive or partial candidate',t=>{
  const {repo,out,git}=fixture(t);
  const fd=openSync(join(repo,'large'),'w');
  try {ftruncateSync(fd,129*1024*1024);} finally {closeSync(fd);}
  git('add','large');
  assert.throws(()=>prepareSnapshot(repo,git('write-tree'),out),/128 MiB/u);
  assert.deepEqual(readdirSync(out),[]);
  writeFileSync(join(repo,'lubyanka.json'),JSON.stringify({snapshotLimitMiB:130}));git('add','lubyanka.json');
  const raised=prepareSnapshot(repo,git('write-tree'),out);
  assert.equal(statSync(join(raised,'large')).size,129*1024*1024);
  rmSync(raised,{recursive:true,force:true});
  writeFileSync(join(repo,'lubyanka.json'),JSON.stringify({snapshotLimitMiB:0}));git('add','lubyanka.json');
  assert.throws(()=>prepareSnapshot(repo,git('write-tree'),out),/snapshotLimitMiB/u);
});

test('snapshot refuses excessive empty entries before writing candidates',t=>{
  const {repo,out}=fixture(t);
  const blob=execFileSync('git',['hash-object','-w','--stdin'],{cwd:repo,input:'',encoding:'utf8'}).trim();
  const input=Array.from({length:32769},(_,index)=>'100644 blob '+blob+'\tf'+index+'\n').join('');
  const tree=execFileSync('git',['mktree'],{cwd:repo,input,encoding:'utf8'}).trim();
  assert.throws(()=>prepareSnapshot(repo,tree,out),/32768/u);
  assert.deepEqual(readdirSync(out),[]);
});

test('Linux verification confines candidate files, environment, network and deadline',{skip:process.platform!=='linux'},async t=>{
  const {runVerification}=await import('./verify-adapter.mjs');
  const {createServer}=await import('node:net');
  const {dir,repo,git}=fixture(t);
  const outside=join(dir,'secret');writeFileSync(outside,'fixture-secret');
  writeFileSync(join(repo,'file'),'candidate');git('add','.');git('commit','-qm','base');
  const tree=git('write-tree');
  const verify=(args,timeout=5000)=>runVerification(repo,tree,{verifyAdapter:'linux'},args,timeout);
  const key='LUBYANKA_VERIFY_TEST_PRIVATE';
  const prior=process.env[key];
  try {
    process.env[key]='host-only';
    assert.equal(verify(['node','-p','Object.hasOwn(process.env,"LUBYANKA_VERIFY_TEST_PRIVATE")']).stdout.trim(),'false');
  } finally {
    if (prior===undefined) delete process.env[key];
    else process.env[key]=prior;
  }
  const positive=verify(['node','-e','process.stdout.write(require("fs").readFileSync("file"))']);
  assert.equal(verify(['/missing-command']).runtimeCode,'LAUNCH_FAILED');
  assert.equal(verify(['/bin/false']).exitCode,1);
  assert.equal(positive.exitCode,0,positive.stderr);assert.equal(positive.stdout,'candidate');
  assert.notEqual(verify(['/bin/cat',outside]).exitCode,0);
  assert.notEqual(verify(['/bin/sh','-c','echo changed > file']).exitCode,0);
  assert.equal(verify(['/bin/sh','-c','printf ok > "$TMPDIR/result" && cat "$TMPDIR/result"']).stdout,'ok');
  const server=createServer(socket=>socket.end());
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const connect=['-e','const s=require("node:net").connect(Number(process.argv[1]),"127.0.0.1");s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1));',String(server.address().port)];
  execFileSync(process.execPath,connect);
  assert.notEqual(verify(['node',...connect]).exitCode,0);
  assert.equal(verify(['/bin/sleep','5'],200).runtimeCode,'TIMEOUT');
  assert.equal(readFileSync(outside,'utf8'),'fixture-secret');assert.equal(readFileSync(join(repo,'file'),'utf8'),'candidate');
});

test('a SHA-256 repository accepts its complete tree ID and refuses a 40-digit abbreviation',t=>{
  const {dir,out}=fixture(t);
  const repo=join(dir,'sha256');mkdirSync(repo);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
  git('init','--template=','--object-format=sha256','-q');
  writeFileSync(join(repo,'file'),'verified');git('add','file');const tree=git('write-tree');
  assert.equal(tree.length,64);
  assert.throws(()=>runLab(repo,tree.slice(0,40),'native',['/usr/bin/true']),/전체 Git 지문/u);
  assert.throws(()=>prepareSnapshot(repo,tree.slice(0,40),out),/전체 Git 지문/u);
  assert.deepEqual(readdirSync(out),[]);
  assert.equal(readFileSync(join(prepareSnapshot(repo,tree,out),'file'),'utf8'),'verified');
});

test('default lab runs the sealed Git candidate, receives both inputs, and rejects stale runtime receipts',t=>{
  const {repo,git}=fixture(t);
  const source=join(repo,'file');
  writeFileSync(source,'committed');
  git('add','.');git('commit','-qm','candidate');
  const head=git('rev-parse','HEAD');
  writeFileSync(source,'working copy');
  const id=imageId(repo,'native');
  assert.equal(imageId(repo,id),id);
  assert.throws(()=>imageId(repo,'image@sha256:'+'a'.repeat(64)),{code:'RUNTIME_CHANGED'});
  assert.throws(()=>imageId(repo,'unregistered-runtime:1'),{code:'RUNTIME_CHANGED'});
  assert.throws(()=>imageId(repo,'sha256:'+'0'.repeat(64)),{code:'RUNTIME_CHANGED'});
  const inspect=[
    "const fs=require('node:fs');",
    "const before=fs.readFileSync('file','utf8');",
    "fs.writeFileSync('file','temporary');",
    "console.log(JSON.stringify([before,JSON.parse(process.env.LUBYANKA_PLAN_JSON),JSON.parse(fs.readFileSync(0,'utf8'))]));",
  ].join('\n');
  const result=runLab(repo,head,id,['node','-e',inspect],{plan:'sealed'},{reportInput:{task:'review'}});
  assert.equal(result.exitCode,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),['committed',{plan:'sealed'},{task:'review'}]);
  assert.equal(readFileSync(source,'utf8'),'working copy');
  assert.equal(runLab(repo,git('rev-parse','HEAD^{tree}'),id,['/usr/bin/false']).exitCode,1);
  assert.throws(()=>runLab(repo,head,id,['/bin/sleep','5'],undefined,{timeout:100}),{code:'TIMEOUT'});
});

test('a scout receives its packet in an empty directory and a worker build sees only the materialized workspace',t=>{
  const {dir,repo}=fixture(t);
  writeFileSync(join(repo,'hidden'),'source');
  const id=imageId(repo,'native');
  const check="const fs=require('node:fs');console.log(JSON.stringify([fs.readdirSync('.'),JSON.parse(fs.readFileSync(0,'utf8'))]))";
  const scout=runPacket(repo,id,['node','-e',check],{instruction:'only this'});
  assert.equal(scout.exitCode,0,scout.stderr);
  assert.deepEqual(JSON.parse(scout.stdout),[[],{instruction:'only this'}]);
  const workspace=join(dir,'materialized');mkdirSync(workspace);
  writeFileSync(join(workspace,'visible'),'input');
  const build=runPacket(repo,id,['node','-e',"console.log(require('node:fs').readdirSync('.').join(','))"],undefined,workspace);
  assert.equal(build.exitCode,0,build.stderr);assert.equal(build.stdout.trim(),'visible');
  const write=runPacket(repo,id,['node','-e',"require('node:fs').writeFileSync('visible','replacement')"],undefined,workspace);
  assert.notEqual(write.exitCode,0);
  assert.equal(readFileSync(join(workspace,'visible'),'utf8'),'input');
});

test('cancel during a running native command returns the persisted cancellation receipt',async t=>{
  const {repo,dir}=fixture(t);
  const marker=join(dir,'cancel.json');
  const row={status:'cancelled',task:'fixture'};
  const {spawn}=await import('node:child_process');
  const script=`import {runPacket} from ${JSON.stringify(new URL('./src/core/shared/lab.mjs',import.meta.url).href)};
    try {
      runPacket(process.cwd(),'native',['/bin/sleep','10']);
      process.exitCode=1;
    } catch(error) {console.log(JSON.stringify([error.code,error.receipt]));}
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{cwd:repo,env:{...process.env,LUBYANKA_ACTIVE_CANCEL_FILE:marker}});
  const chunks=[];child.stdout.on('data',v=>chunks.push(v));
  const timer=setTimeout(()=>writeFileSync(marker,JSON.stringify(row)),1200);
  try {
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    assert.equal(code,0);
    assert.deepEqual(JSON.parse(Buffer.concat(chunks)),['CANCELLED',row]);
  } finally {clearTimeout(timer);}
});

test('macOS worker group shutdown reaps its running tool',{skip:process.platform!=='darwin'},async t=>{
  const {repo,dir}=fixture(t);
  const {spawn,spawnSync}=await import('node:child_process');
  const {setTimeout:delay}=await import('node:timers/promises');
  const probe="require('node:fs').writeFileSync(process.env.TMPDIR+'/ready',String(process.pid));setInterval(()=>{},1000)";
  const script=`import {runPacket} from ${JSON.stringify(new URL('./src/core/shared/lab.mjs',import.meta.url).href)};
    runPacket(process.cwd(),'native',['node','-e',${JSON.stringify(probe)}]);
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',script],{
    cwd:repo,env:{...process.env,TMPDIR:dir},detached:true,stdio:'ignore',
  });
  const closed=new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  let pid,killed=false;
  const group=()=>{
    const run=spawnSync('/bin/ps',['-p',String(pid),'-o','pgid=,stat='],{encoding:'utf8'});
    const [pgid,state]=run.stdout.trim().split(/\s+/u);
    return state && !state.startsWith('Z')?Number(pgid):undefined;
  };
  try {
    for (let i=0;i<100 && !pid;i++) {
      for (const name of readdirSync(dir).filter(name=>name.startsWith('lubyanka-native-'))) {
        try {pid=Number(readFileSync(join(dir,name,'scratch','ready'),'utf8'));}
        catch (error) {if (error.code!=='ENOENT') throw error;}
      }
      if (!pid) await delay(50);
    }
    assert.ok(Number.isSafeInteger(pid) && pid>1,'sandboxed tool did not signal readiness');
    assert.ok(group()>1);
    process.kill(-child.pid,'SIGKILL');killed=true;await closed;
    for (let i=0;i<40 && group()!==undefined;i++) await delay(50);
    assert.equal(group(),undefined);
  } finally {
    if (!killed) {try {process.kill(-child.pid,'SIGKILL');} catch(error) {if (error.code!=='ESRCH') throw error;} await closed;}
  }
});

test('a Darwin group remains unconfirmed until its exiting leader has been reaped',{skip:process.platform!=='darwin'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lubyanka-test-reap-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const child=spawn('/usr/bin/true',[],{detached:true,stdio:'ignore'});
  const closed=new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject);});
  writeFileSync(join(dir,'worker-group'),String(child.pid));
  // Let the target exit while this parent deliberately postpones libuv's waitpid.
  const until=Date.now()+2000;
  while(Date.now()<until) {
    try {process.kill(-child.pid,0);}
    catch(error){assert.equal(error.code,'EPERM');break;}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);
  }
  assert.equal(groupMayExist(child.pid),true);
  assert.equal(stopOwnedGroup(child),'await-reap');
  await closed;
  assert.equal(groupMayExist(child.pid),false);

  // An enduring permission denial is not a receipt, even if the process is gone.
  const kill=process.kill;
  const denial=t.mock.method(process,'kill',(id,signal)=>{
    if(id===-child.pid && signal===0)throw Object.assign(Error('denied'),{code:'EPERM'});
    return kill.call(process,id,signal);
  });
  await assert.rejects(()=>drainSlot(dir),/종료를 확인할 수 없습니다/u);
  assert.equal(readdirSync(dir).includes('drained.json'),false);
  denial.mock.restore();
  assert.equal((await drainSlot(dir)).workerGroup,child.pid);
});

// This case builds a Git repository, so it belongs to the suite that runs on the host.
test('워커는 이름으로 닫힌 현재 과업의 쓰기 경로만 연다', t=>{
  const gost = { version: 1, method_locks: ['기준 보존'], forbidden_shortcuts: [], protected_paths: ['tests/reference.json'], visual_tokens: {} };
  const scope = { write: ['src/a.js'], read: [], snapshots: [], intentional_constraints: [] };
  const root=mkdtempSync(join(tmpdir(),'lubyanka-openings-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe',encoding:'utf8'}).trim();
  git('init','-q');
  const alias='docs/AGENT\u017F.override.md';
  writeFileSync(join(root,'lubyanka.json'),JSON.stringify({contract:'HOST.md',checkSources:['./CHECK.md','FUTURE-CHECK.md'],
    reportReview:['node','check.mjs','report','docs/review-rules.md'],
    containment:{source_paths:['a.cjs',alias],hidden_paths:['HIDDEN.md']}}));
  for (const path of ['AGENTS.md','CHECK.md','check.test.cjs','a.cjs','a.test.cjs']) writeFileSync(join(root,path),path+'\n');
  mkdirSync(join(root,'docs','k'),{recursive:true});
  writeFileSync(join(root,'docs','k','AGENTS.md'),'Tracked instruction.\n');
  writeFileSync(join(root,alias),'Readable notes.\n');
  mkdirSync(join(root,'report')); writeFileSync(join(root,'report','y.mjs'),'export const y=1;\n');
  mkdirSync(join(root,'tests','v1.0'),{recursive:true}); writeFileSync(join(root,'tests','v1.0','a.mjs'),'export const a=1;\n');
  git('add','.'); git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','Fixture');
  const head=git('rev-parse','HEAD'), host={origin:head};
  const locked={'gost.json':{...gost,protected_paths:['PROTECTED.md']},'ssot.json':[{path:'BOUND.md',text:'Bound.'}],
    'checks.json':{oracle:{command:['node','./CHECK.TEST.CJS']},metrics:{command:['node','--test','tests/v1.0']}}};
  const inputs={...scope,write:['a.test.cjs','NOTES.md','a.cjs']};
  assert.deepEqual(askedOpenings(root,head,inputs,locked,host),[{path:'NOTES.md',kind:'document'},{path:'a.test.cjs',kind:'test'}]);
  assert.throws(()=>workerSpace(root,head,inputs,locked,host),/a\.test\.cjs · 문서·시험 경로는 예심에서 사용자가 여는/u);
  const opened={...locked,'opened.json':['NOTES.md','a.test.cjs']};
  const space=workerSpace(root,head,inputs,opened,host);
  assert.equal(space.read('NOTES.md'),null);
  assert.deepEqual(space.read('a.test.cjs'),{text:'a.test.cjs\n'});
  space.write({path:'NOTES.md',text:'Notes.'});
  assert.deepEqual(space.changes(),[{path:'NOTES.md',text:'Notes.'}]);
  const next={...scope,write:['a.cjs']};
  assert.throws(()=>workerSpace(root,head,next,opened,host),{message:'열 수 없는 경로입니다 · NOTES.md'});
  assert.throws(()=>workerSpace(root,head,next,locked,host).write({path:'NOTES.md',text:'Other notes.'}),{code:'EACCES'});
  // A check input in the read scope is named as one, whether its name or the policy closes it.
  {
    const checked={...locked,'gost.json':{...locked['gost.json'],version:3,protected_paths:['PROTECTED.md'],
      verify_commands:[{id:'v',cmd:['node','run.cjs','CHECKED.md','PROTECTED.md','OTHER.md'],timeout_ms:1000,required:true}]},
      'ssot.json':[{doc_id:'bound',path:'BOUND.md',governs:['a.cjs'],verified_by:['v']}]};
    const closed=workerSpace(root,head,{...scope,write:['a.cjs'],read:['CHECKED.md','PROTECTED.md','OTHER.md']},checked,host).closedBy;
    assert.equal(closed('CHECKED.md'),'독립 검사에 쓰는 자료입니다');
    assert.equal(closed('PROTECTED.md'),'독립 검사에 쓰는 자료입니다');
    assert.equal(closed('OTHER.md'),'독립 검사에 쓰는 자료입니다');
    const plain=workerSpace(root,head,{...scope,write:['a.cjs'],read:['NOTES.md','PROTECTED.md']},{...checked,'ssot.json':[]},host).closedBy;
    assert.equal(plain('NOTES.md'),'문서 경로이고 제품 소스로 열려 있지 않습니다');
    assert.equal(plain('PROTECTED.md'),'정책의 protected_paths에 든 보호 경로입니다');
  }
  const portable={...locked,'gost.json':{...locked['gost.json'],version:3,verify_commands:[]}};
  for (const path of ['AGENT\u017F.md',alias,'docs/\u212A/AGENTS.md','agents.md','Agents.MD']) {
    const target={...scope,write:[path]};
    assert.throws(()=>askedWrites(root,head,target,portable,host),{code:'EACCES'},path);
    assert.throws(()=>workerSpace(root,head,target,portable,host),{code:'EACCES'},path);
    assert.throws(()=>workerSpace(root,head,target,{...portable,'opened.json':[path]},host),{code:'EACCES'},path);
    assert.throws(()=>workerSpace(root,head,target,{...portable,'amended.json':[{path,text:'New.'}]},host),{code:'EACCES'},path);
  }
  const aliasReader=workerSpace(root,head,{...next,read:[alias]},portable,host);
  assert.deepEqual(aliasReader.read(alias),{text:'Readable notes.\n'});
  assert.equal(aliasReader.expandable(alias),false);
  // An argument of a check command that names a document is a check file before it exists.
  for (const path of ['a.cjs','outside.cjs','lubyanka.json','.env.md','CHECK.md','check.test.cjs','FUTURE-CHECK.md','docs/review-rules.md','HIDDEN.md','PROTECTED.md','bound.md']) {
    const target={...scope,write:[path]};
    assert.throws(()=>workerSpace(root,head,target,{...portable,'opened.json':[path]},host),{message:'열 수 없는 경로입니다 · '+path});
    // The one source path of this host is written without an opening; every other path here is refused outright.
    if (path==='a.cjs') assert.deepEqual(askedOpenings(root,head,target,portable,host),[]);
    else assert.throws(()=>askedOpenings(root,head,target,portable,host),/워커가 쓸 수 없는 경로입니다/u,path);
  }
  // A folder named by a check command is not a check file, even when its name holds a dot: a test under it
  // is closed by its name only.
  assert.deepEqual(askedOpenings(root,head,{...scope,write:['tests/v1.0/b.test.cjs']},locked,host),[{path:'tests/v1.0/b.test.cjs',kind:'test'}]);
  // A command word is not a path: the tracked file under a folder of that name stays an ordinary source.
  assert.deepEqual(askedOpenings(root,head,{...scope,write:['report/y.mjs']},locked,host),[]);
  assert.doesNotThrow(()=>workerSpace(root,head,{...scope,write:['report/y.mjs']},locked,host));
  // A refusal says what closes the path.
  assert.throws(()=>askedOpenings(root,head,{...scope,write:['HIDDEN.md']},locked,host),/HIDDEN\.md · lubyanka\.json의 containment\.hidden_paths에 든 경로입니다/u);
  for (const [path,amend] of [['AGENTS.md','agents'],['HOST.md','contract'],['src/AGENTS.md','instruction'],
    ['AGENTS.override.md','instruction'],['docs/CLAUDE.md','instruction']]) {
    const target={...scope,write:[path]};
    assert.deepEqual(askedWrites(root,head,target,portable,host),{openings:[],amendments:[{path,amend}]});
    assert.throws(()=>workerSpace(root,head,target,{...portable,'opened.json':[path]},host),/열 수 없는 경로/u);
    const amended=[{path,text:'controller text'}];
    const readOnly=workerSpace(root,head,target,{...portable,'amended.json':amended},host);
    assert.deepEqual(readOnly.read(path),path==='AGENTS.md' ? {text:'AGENTS.md\n'} : null);
    assert.throws(()=>readOnly.write({path,text:'worker text'}),{code:'EACCES'});
    assert.deepEqual(workerScope(target,amended),{...scope,read:[path],write:[]});
  }
  assert.throws(()=>askedWrites(root,head,{...scope,write:['.tools/AGENTS.md']},portable,host),/숨김 경로/u);
  assert.throws(()=>askedWrites(root,head,{...scope,write:['HOST.md']},{...portable,
    'baseline.json':{baseline:{contract:'HOST.md'}},'ssot.json':[{path:'HOST.md',text:'bound'}]},host),/바인딩/u);
});

test('protected amendments enter only their task workspace as read-only documents',t=>{
  const {repo,out,git}=fixture(t);
  const contract='docs/host contract', guide='docs/guide.md';
  const agents='AGENTS.md', verifier='docs/CLAUDE.md', phaseCheck='docs/AGENTS.override.md', hidden='docs/private/AGENTS.md';
  const scope={read:[],write:[agents,contract],snapshots:[],intentional_constraints:[]};
  const writeScope=path=>({...scope,write:[path]});
  mkdirSync(join(repo,'docs','private'),{recursive:true});
  writeFileSync(join(repo,'lubyanka.json'),JSON.stringify({contract,containment:{hidden_paths:['docs/private/**']},
    reviewPlan:['node','./'+phaseCheck]}));
  for (const path of [agents,contract,guide,verifier,phaseCheck,hidden]) writeFileSync(join(repo,path),path+' baseline\n');
  git('add','.'); git('commit','-qm','base');
  const head=git('rev-parse','HEAD'), origin={origin:head};
  const policy={version:3,protected_paths:[agents,'docs/**'],verify_commands:[]};
  const locked={'gost.json':policy,'scope.json':scope,'baseline.json':{baseline:{contract}}};
  assert.deepEqual(askedWrites(repo,head,scope,locked,origin),{openings:[],amendments:[
    {path:agents,amend:'agents'},{path:contract,amend:'contract'}]});
  assert.throws(()=>workerSpace(repo,head,scope,locked,origin),/protected_paths/u);
  assert.throws(()=>workerSpace(repo,head,scope,{...locked,'opened.json':[agents]},origin),/열 수 없는 경로/u);
  const changes=scope.write.map(path=>({path,text:path+' approved\n'}));
  const sealed={...locked,'amended.json':changes.map(row=>({...row,sha256:hash(row.text)}))};
  const documented=candidateTree(repo,head,scope,changes);
  const space=workerSpace(repo,documented,scope,sealed,origin);
  const packet=sourcePacket(repo,{id:'TASK-01',head},sealed,documented,space);
  assert.deepEqual(packet.scope,{...scope,write:[],read:[agents,contract]});
  assert.deepEqual(packet.contract,{text:contract+' baseline\n'});
  space.materialize(out);
  for (const {path,text} of changes) {
    assert.deepEqual(packet.files[path],{text});
    assert.deepEqual(space.read(path),{text});
    assert.equal(readFileSync(join(out,path),'utf8'),text);
    assert.throws(()=>space.write({path,text:'Worker change.'}),{code:'EACCES'});
    assert.equal(space.expandable(path),false);
  }
  assert.throws(()=>space.read(guide),{code:'ENOENT'});
  assert.throws(()=>readFileSync(join(out,guide)),{code:'ENOENT'});
  assert.throws(()=>space.write({path:guide,text:'Worker change.'}),{code:'EACCES'});
  assert.equal(space.expandable(guide),false);
  const another=workerSpace(repo,head,{...scope,write:[],read:[agents]},locked,origin);
  assert.throws(()=>another.read(agents),{code:'ENOENT'});

  const withCommands=(verify_commands,rules=locked)=>({...rules,'gost.json':{...policy,verify_commands}});
  const withGoal=reference=>withCommands([{goal:{reference}}]);
  const bound={...locked,'ssot.json':[{path:'spec.md',text:'Bound.',governs:[agents],verified_by:['spec']}]};
  const withBinding=cmd=>withCommands([{id:'spec',cmd}],bound);
  const withGate={...locked,'checks.json':{gate_rules:verifier}};
  for (const [path,rules,reason] of [
    [guide,locked,/protected_paths/u],[hidden,locked,/containment\.hidden_paths/u],
    ['.private/AGENTS.md',locked,/숨김 경로/u],[agents,withGoal('./'+agents),/독립 검사/u],
    [agents,withGoal('agents.MD'),/독립 검사/u],
    [verifier,withBinding(['node',verifier]),/독립 검사/u],[verifier,withGate,/독립 검사/u],
    // The verifier file is the same file however the command spells it.
    [verifier,withBinding(['node','./'+verifier]),/독립 검사/u],[verifier,withBinding(['node','DOCS/claude.MD']),/독립 검사/u],
    [phaseCheck,locked,/독립 검사/u],
  ]) {
    assert.throws(()=>askedWrites(repo,head,writeScope(path),rules,origin),reason);
    assert.throws(()=>workerSpace(repo,head,writeScope(path),{...rules,'amended.json':[{path,text:'Approved.'}]},origin),/고칠 수 없는/u);
  }
  for (const [path,amend,rules] of [
    ...[['node',verifier,agents],['node',verifier,'./'+agents],['node',verifier,'agents.MD'],`cat ${agents}`,['/bin/sh','-c',`cat ${agents}`]]
      .map(cmd=>[agents,'agents',withBinding(cmd)]),
    [contract,'contract',withCommands([{cmd:`cat '${contract}'`}])],
    [verifier,'instruction',withBinding(['bash','-c',`cat ${verifier}`])],
    [verifier,'instruction',withCommands([{cmd:['node',verifier]}])],
    [agents,'agents',withGoal(false)],
  ]) {
    assert.deepEqual(askedWrites(repo,head,writeScope(path),rules,origin).amendments,[{path,amend}]);
    const approved={...rules,'amended.json':[{path,text:'Approved.'}]};
    assert.equal(workerSpace(repo,head,writeScope(path),approved,origin).visible(path),true);
  }
});

test('an amended contract stays pinned for judgment and a one-byte candidate alteration fails inspection',t=>{
  const {repo,git}=fixture(t);
  const path='host contract', old='Prior contract.\n', text='Approved contract.\n';
  writeFileSync(join(repo,path),old);
  git('add','.'); git('commit','-qm','base');
  const head=git('rev-parse','HEAD');
  const scope={read:[],write:[path],snapshots:[],intentional_constraints:[]};
  const task={id:'TASK-01',head,attempt:1,lockHash:'lock',token:'token'};
  const locked={'scope.json':scope,'baseline.json':{baseline:{contract:path,sha256:hash(old)},fixtures:{}},
    'amended.json':[{path,sha256:hash(text),text}]};
  const approved=candidateTree(repo,head,scope,[{path,text}]);
  const observed=sourcePacket(repo,task,locked,approved);
  assert.deepEqual(observed.contract,{text:old});
  assert.deepEqual(observed.files[path],{text});
  assert.deepEqual(observed.scope.write,[]);
  assert.deepEqual(observed.product_documents,[{path,text,changed:true,amend:true}]);
  const reapplied=sourcePacket(repo,{...task,head:approved},locked,approved);
  assert.deepEqual(reapplied.product_documents,[{path,text,changed:false,amend:true}]);
  assert.deepEqual(reapplied.scope.write,[]);
  const tampered=candidateTree(repo,head,scope,[{path,text:text+' '}]);
  const candidate={id:'test',tree:tampered,head,attempt:task.attempt,lockHash:task.lockHash};
  git('update-ref','refs/lubyanka/candidates/test',tampered);
  const verdict=inspect(repo,task,candidate,locked);
  assert.equal(verdict.stage,'TAMPER');
  assert.match(verdict.evidence,/봉인한 지침·계약 본문과 후보가 다릅니다/u);
  const protectedLock={...locked,'protected_hashes.json':{[path]:hash(text)}};
  assert.match(inspect(repo,task,candidate,protectedLock).evidence,/보호 파일 변경/u);
  git('update-ref','refs/lubyanka/candidates/test',approved);
  assert.notEqual(inspect(repo,task,{...candidate,tree:approved},protectedLock).stage,'TAMPER');
  git('read-tree',approved);
  git('update-index','--cacheinfo','100755',git('rev-parse',approved+':'+path),path);
  const changedMode=git('write-tree');
  git('update-ref','refs/lubyanka/candidates/test',changedMode);
  assert.match(inspect(repo,task,{...candidate,tree:changedMode},protectedLock).evidence,/지침·계약 파일 모드 이탈/u);
});

test('등록한 제품 문서는 관할하는 쓰기 파일마다 선택되고, 과업이 문서로 여는 경로에만 동작 문서를 배정하지 않는다', async t=>{
  const {documentTargets}=await import('./src/core/gosplan/product-documents.mjs');
  const {createHash}=await import('node:crypto');
  const root=mkdtempSync(join(tmpdir(),'lubyanka-targets-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe',encoding:'utf8'}).trim();
  git('init','-q');
  for (const path of ['GUIDE.md','greeting.txt','notes.txt','NOTES.md','a.cjs']) writeFileSync(join(root,path),path+'\n');
  git('add','.'); git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','Fixture');
  const head=git('rev-parse','HEAD'), policy={protected_paths:[]};
  const config={productDocuments:[{path:'GUIDE.md',governs:['greeting.txt']}]};
  const assigned=(folder,path)=>folder+'/'+createHash('sha256').update(path).digest('hex').slice(0,20)+'.md';
  const chosen=(settings,write,opened)=>documentTargets(root,head,settings,policy,{},{'TASK-01':{read:[],write,snapshots:[]}},opened)['TASK-01']
    .map(({path,governs})=>[path,governs]);
  // A registered guide covers a governed file whatever its name, as it did before behavior folders were configurable.
  assert.deepEqual(chosen(config,['greeting.txt']),[['GUIDE.md',['greeting.txt']]]);
  assert.deepEqual(chosen(config,['greeting.txt'],{'TASK-01':['greeting.txt']}),[['GUIDE.md',['greeting.txt']]]);
  // A product file no guide covers gets a behavior document, also when its name is a document's name.
  assert.deepEqual(chosen(config,['greeting.txt','notes.txt','a.cjs']),
    [['GUIDE.md',['greeting.txt']],[assigned('docs/behavior','notes.txt'),['notes.txt']],[assigned('docs/behavior','a.cjs'),['a.cjs']]]);
  // A path the task opens as a document is its own description.
  assert.deepEqual(chosen(config,['NOTES.md','a.cjs'],{'TASK-01':['NOTES.md']}),[[assigned('docs/behavior','a.cjs'),['a.cjs']]]);
  assert.deepEqual(chosen(config,['NOTES.md'],{'TASK-01':['NOTES.md']}),[]);
  assert.deepEqual(chosen(config,['NOTES.md'],{'TASK-02':['NOTES.md']}),[[assigned('docs/behavior','NOTES.md'),['NOTES.md']]]);
  assert.deepEqual(chosen({...config,behaviorDocuments:'handbook/behavior'},['a.cjs']),[[assigned('handbook/behavior','a.cjs'),['a.cjs']]]);
  // A governed path written with a decomposed letter is matched as the same path.
  assert.deepEqual(chosen({productDocuments:[{path:'GUIDE.md',governs:['src/cafe\u0301.cjs']}]},['src/cafe\u0301.cjs']),[['GUIDE.md',['src/cafe\u0301.cjs']]]);
});

test('a sealed order reads its settings from the commit it sealed; an order opened without a seal keeps reading them at its base commit',t=>{
  const {repo,git}=fixture(t);
  writeFileSync(join(repo,'secret.cjs'),'exports.key=1;\n');writeFileSync(join(repo,'x.cjs'),'exports.value=0;\n');
  writeFileSync(join(repo,'lubyanka.json'),JSON.stringify({containment:{}}));
  git('add','.');git('commit','-qm','base');
  const originHead=git('rev-parse','HEAD');
  writeFileSync(join(repo,'lubyanka.json'),JSON.stringify({containment:{hidden_paths:['secret.cjs']}}));
  git('commit','-qam','hide');
  const integrationHead=git('rev-parse','HEAD');
  const scope={read:[],write:['x.cjs'],snapshots:[],intentional_constraints:[]};
  const locked={'gost.json':{version:1,protected_paths:[]},'baseline.json':{baseline:{}}};
  const spaceAt=ledger=>workerSpace(repo,originHead,scope,locked,{origin:gosplanModule.settingsCommit(repo,ledger)});
  // The inventory this code wrote when it first ran here listed the campaign of the ledger 0.14.7 left. Listing is the only
  // thing that makes a ledger without its settings seal an older one; what the record says about itself is not looked at.
  mkdirSync(join(repo,'.git','lubyanka'),{recursive:true});
  writeFileSync(join(repo,'.git','lubyanka','legacy-inventory.json'),JSON.stringify(stampFormat('legacy-inventory',
    {snapshot:{version:'0.14.8',at:'2026-01-01T00:00:00.000Z'},tasks:[],ledgers:[{campaign:'c-older',revision:1,sha256:'a'.repeat(64)}]})));
  const older=fields=>readFormat('ledger',{version:1,portProtocol:5,campaign:'c-older',...fields},'older ledger').value;
  // An order opened by 0.14.7 or earlier reads settings where that version did, at its base commit, even though
  // the ledger recorded an integration tip: its worker space and limits do not change halfway.
  assert.equal(gosplanModule.settingsCommit(repo,older({originHead,integrationHead})),originHead);
  assert.deepEqual(spaceAt(older({originHead,integrationHead})).read('secret.cjs'),{text:'exports.key=1;\n'});
  // A sealed order reads the commit it sealed.
  assert.equal(gosplanModule.settingsCommit(repo,{originHead,integrationHead:'0'.repeat(40),settings:{commit:integrationHead,files:{}}}),integrationHead);
  assert.equal(gosplanModule.settingsCommit(repo,older({originHead})),originHead);
  // A ledger of a campaign the inventory does not list that lacks `settings` is damaged, not an older one: it is refused.
  const written=readFormat('ledger',JSON.parse(JSON.stringify(stampFormat('ledger',{version:1,portProtocol:5,campaign:'c-new',originHead,integrationHead}))),'new ledger').value;
  assert.throws(()=>gosplanModule.settingsCommit(repo,written),/설정 봉인\(settings\)이 없습니다 · 원인: .*훼손/u);
  // A stamp that says `pre-stamp` does not list a campaign: only the inventory does.
  const claimsOld=readFormat('ledger',JSON.parse(JSON.stringify(stampFormat('ledger',{version:1,portProtocol:5,campaign:'c-new',originHead,integrationHead},'pre-stamp'))),'saved ledger').value;
  assert.throws(()=>gosplanModule.settingsCommit(repo,claimsOld),/설정 봉인\(settings\)이 없습니다/u);
  // A stamped ledger of the listed campaign is the older one still.
  const keptOld=readFormat('ledger',JSON.parse(JSON.stringify(stampFormat('ledger',{version:1,portProtocol:5,campaign:'c-older',originHead,integrationHead}))),'saved older ledger').value;
  assert.equal(gosplanModule.settingsCommit(repo,keptOld),originHead);
  assert.deepEqual(workerSpace(repo,originHead,scope,locked,{origin:originHead}).read('secret.cjs'),{text:'exports.key=1;\n'});
});

// Inspection tests: they build Git repositories, so they run here and not in the isolated lab.
const inspectionForbidden = 'process.exit(1)';
const inspectionPolicy = { forbidden_shortcuts: [inspectionForbidden], forbidden_patterns: [{ id: 'NO_EXIT', regex: 'process\\.exit', scope_glob: '**', reason: 'exit' }] };

function inspectionRepo(files, { gitattributes, info } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lubyanka-inspection-'));
  const git = (args, input) => execFileSync('git', args, { cwd: root, input,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();
  git(['init', '-q']);
  for (const [path, body] of Object.entries(files)) writeFileSync(join(root, path), body);
  if (gitattributes) writeFileSync(join(root, '.gitattributes'), gitattributes);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  if (info) { mkdirSync(join(root, '.git', 'info'), { recursive: true }); writeFileSync(join(root, '.git', 'info', 'attributes'), info); }
  const head = git(['rev-parse', 'HEAD']);
  const candidate = changes => {
    const index = join(root, '.git', 'cand-index');
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_CONFIG_GLOBAL: '/dev/null' };
    const run = (args, input) => execFileSync('git', args, { cwd: root, input, env }).toString().trim();
    run(['read-tree', head]);
    for (const [path, body] of Object.entries(changes)) {
      const oid = run(['hash-object', '-w', '--stdin'], body);
      run(['update-index', '--add', '--cacheinfo', '100644,' + oid + ',' + path]);
    }
    return run(['write-tree']);
  };
  return { root, head, candidate, clean: () => rmSync(root, { recursive: true, force: true }) };
}

const inspectionRejects = (r, tree, pattern) => assert.throws(() => checkPatterns(r.root, r.head, tree, [{ path: 'a.js' }], inspectionPolicy, []), pattern);
const withInspectionEnvironment = (values, body) => {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return body(); } finally { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value; }
};

test('금지 문자열은 파일에 NUL 바이트가 있어도 걸린다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    const tree = r.candidate({ 'a.js': Buffer.from('ok\n\0\n' + inspectionForbidden + '\n') });
    inspectionRejects(r, tree, /a\.js:3 /u);
  } finally { r.clean(); }
});

test('금지 문자열은 설정이 color.ui=always여도 걸린다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lubyanka-config-'));
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    writeFileSync(join(dir, 'config'), '[color]\n\tui = always\n[diff]\n\tcolor = always\n');
    const tree = r.candidate({ 'a.js': 'ok\n' + inspectionForbidden + '\n' });
    withInspectionEnvironment({ GIT_CONFIG_GLOBAL: join(dir, 'config') }, () => inspectionRejects(r, tree, /a\.js:2 /u));
  } finally { r.clean(); rmSync(dir, { recursive: true, force: true }); }
});

test('금지 문자열은 -diff 속성과 .git/info/attributes가 있어도 걸린다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n' }, { gitattributes: '*.js -diff\n', info: '*.js binary\n' });
  try {
    const tree = r.candidate({ 'a.js': 'ok\n' + inspectionForbidden + '\n' });
    inspectionRejects(r, tree, /a\.js:2 /u);
  } finally { r.clean(); }
});

test('금지 문자열은 GIT_EXTERNAL_DIFF가 있어도 걸린다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    const tree = r.candidate({ 'a.js': 'ok\n' + inspectionForbidden + '\n' });
    withInspectionEnvironment({ GIT_EXTERNAL_DIFF: '/usr/bin/true', GIT_DIFF_OPTS: '--color' }, () => inspectionRejects(r, tree, /a\.js:2 /u));
  } finally { r.clean(); }
});

test('텍스트였던 파일이 이진이 되면 파일 이름을 대어 반려한다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    const tree = r.candidate({ 'a.js': Buffer.from('ok\0\n') });
    const entries = changedEntries(r.root, r.head, tree);
    assert.throws(() => checkContent(r.root, r.head, entries), /^Error: a\.js:1 텍스트 파일이 이진 내용으로 바뀌었습니다 · NUL 바이트 첫 위치 2/u);
    const bad = r.candidate({ 'a.js': Buffer.from([0x6f, 0xff, 0x0a]) });
    assert.throws(() => checkContent(r.root, r.head, changedEntries(r.root, r.head, bad)), /a\.js:1 .*UTF-8이 아닌 바이트 첫 위치 1/u);
  } finally { r.clean(); }
});

test('새 이진 파일은 금지 문자열이 있으면 걸리고, 새 자산은 통과한다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n', 'b.png': Buffer.from([0, 1, 2]) });
  try {
    const tree = r.candidate({ 'c.png': Buffer.from([0, 1, 2, ...Buffer.from(inspectionForbidden)]) });
    const entries = changedEntries(r.root, r.head, tree);
    checkContent(r.root, r.head, entries);
    assert.throws(() => checkPatterns(r.root, r.head, tree, [{ path: 'c.png' }], inspectionPolicy, []), /c\.png:1 /u);
    assert.throws(() => checkContent(r.root, r.head, changedEntries(r.root, r.head, r.candidate({ 'd.js': Buffer.from('a\0') }))), /d\.js:1 이 저장소에서 \.js 파일은 모두 텍스트/u);
    assert.throws(() => checkContent(r.root, r.head, changedEntries(r.root, r.head, r.candidate({ 'run': Buffer.from('#!/bin/sh\0') }))), /run:1 실행 스크립트가 이진 내용입니다/u);
  } finally { r.clean(); }
});

test('감찰이 받는 변경 본문은 NUL·속성·설정에 상관없이 내용을 싣고 범위를 요약한다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\nkeep\n' }, { gitattributes: '*.js -diff\n' });
  try {
    const tree = r.candidate({ 'a.js': Buffer.from('ok\nkeep\n' + inspectionForbidden + '\n'), 'blob.bin': Buffer.from('\0\0header ' + inspectionForbidden) });
    const { diff, coverage, binary } = withInspectionEnvironment({ GIT_EXTERNAL_DIFF: '/usr/bin/true' }, () => renderChanges(r.root, r.head, tree));
    assert.match(diff, /^diff --git a\/a\.js b\/a\.js\n--- a\/a\.js\n\+\+\+ b\/a\.js\n@@ -1,2 \+1,3 @@\n ok\n keep\n\+process\.exit\(1\)/mu);
    assert.match(diff, /Binary content · blob\.bin · before none · after \d+ bytes sha256:[0-9a-f]{12}/u);
    assert.deepEqual(coverage.binary, ['blob.bin']);
    assert.equal(coverage.entries, 2);
    assert.ok(binary[0].strings.some(text => text.includes(inspectionForbidden)));
    const nul = r.candidate({ 'a.js': Buffer.from('ok\nkeep\n\0\n' + inspectionForbidden + '\n') });
    assert.match(renderChanges(r.root, r.head, nul).diff, /Binary content · a\.js/u);
  } finally { r.clean(); }
});

test('모든 Git 호출은 이름이 GIT_로 시작하는 환경 변수를 물려받지 않는다', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    withInspectionEnvironment({ GIT_DIR: '/nonexistent', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' }, () => {
      assert.equal(runGit(r.root, ['rev-parse', '--verify', 'HEAD']).status, 0);
      assert.throws(() => runGit(r.root, ['gc']), /하위 명령의 실행 환경이 정해지지 않았습니다 · gc/u);
    });
  } finally { r.clean(); }
});

// Needs the OS sandbox runner, so it runs here and not in the isolated lab (a skip would fail the lab's `# skipped 0`).
const here=fileURLToPath(new URL('.',import.meta.url));
const scratch=()=>realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-formats-')));
const pathOf={'macos/verify':'adapters/macos/verify.mjs','native/harness':'adapters/native/harness.mjs','native-runtime':'native-runtime.mjs',
  snapshot:'src/core/shared/snapshot.mjs',lab:'src/core/shared/lab.mjs','razbor-sandbox':'razbor-sandbox.mjs',provider:'src/core/shared/provider.mjs',
  'verify-adapter':'verify-adapter.mjs','worker-processes':'src/core/sharashka/worker-processes.mjs','macos/razbor':'adapters/macos/razbor.mjs',
  'native/verify':'adapters/native/verify.mjs','native/target':'adapters/native/target.mjs'};
const identifyLabels=['native-runtime','snapshot','lab','razbor-sandbox','provider','verify-adapter','worker-processes','macos/razbor','native/verify','native/target'];
const identifyOrder=identifyLabels.map(label=>pathOf[label]);
const fileSha=(tree,path)=>createHashSha('sha256').update(readFileSync(join(tree,path))).digest('hex');
const rowOf=tree=>({since:'x',through:'y',entry:{
  macos:{path:'macos/verify',sha256:fileSha(tree,pathOf['macos/verify'])},
  native:{path:'native/harness',sha256:fileSha(tree,pathOf['native/harness'])}},
  files:identifyLabels.map(label=>[label,fileSha(tree,pathOf[label])])});

// The break this guards against: a one-line comment in a package file the fingerprint binds, made between
// dispatch and the next step (a package upgrade does the same), made every dispatched task RUNTIME_FAULT.
test('a comment changed in a hashed package file after the fingerprint was sealed does not change the sealed run',async t=>{
  const copy=scratch();
  try {
    const a=pathToFileURL(join(here,'native-runtime.mjs')).href;
    let identifyA;
    try { identifyA=(await import(a)).identify; identifyA('native'); }
    catch (error) { t.skip('이 호스트에는 샌드박스 실행기가 없습니다 · '+error.message); return; }
    const sealed=identifyA('native');
    for (const path of [...identifyOrder,pathOf['macos/verify'],pathOf['native/harness'],'src/core/shared/formats.mjs','src/core/shared/formats-0.14.mjs','src/core/shared/version.mjs','src/core/shared/refusal.mjs'])
      { mkdirSync(join(copy,path,'..'),{recursive:true}); cpSync(join(here,path),join(copy,path)); }
    const changed=join(copy,'src/core/shared/provider.mjs');
    writeFileSync(changed,readFileSync(changed,'utf8')+'\n// a comment, nothing else\n');
    const {identify:identifyB}=await import(pathToFileURL(join(copy,'native-runtime.mjs')).href);
    const current=identifyB('native');
    assert.notEqual(current,sealed,'the comment changes the fingerprint');
    // Without a record of the earlier files this is the old behavior: the sealed run is stopped.
    assert.throws(()=>identifyB(sealed,{seals:[]}),{code:'RUNTIME_CHANGED'});
    // With the earlier version's row the sealed fingerprint is the one that version made on this host.
    const seen=[];
    assert.equal(identifyB(sealed,{seals:[rowOf(here)],onReleased:row=>seen.push(row)}),current);
    assert.deepEqual(seen.map(row=>[row.sealed,row.ran]),[[sealed,current]]);
    // A row for files that were never released does not make a foreign fingerprint pass.
    assert.throws(()=>identifyB('sha256:'+'2'.repeat(64),{seals:[rowOf(here)]}),{code:'RUNTIME_CHANGED'});
  } finally { rmSync(copy,{recursive:true,force:true}); }
});

test('a large change is split into parts that each fit the cap and together carry every row, with one coverage for the whole', () => {
  const numbered = (n, prefix) => Array.from({ length: n }, (_, i) => prefix + i).join('\n') + '\n';
  const r = inspectionRepo({ 'big.js': numbered(5000, 'keep '), 'gone.js': numbered(3000, 'gone '), 'same.js': 'same\n' });
  try {
    const grown = numbered(2500, 'keep ') + numbered(4000, 'added ') + numbered(2500, 'keep ').split('\n').slice(0, -1).map((l, i) => 'keep ' + (2500 + i)).join('\n') + '\n';
    const wide = 'w'.repeat(30000);
    const tree = r.candidate({ 'big.js': grown, 'fresh.js': numbered(6000, 'fresh '), 'wide.js': wide + '\n' });
    // the deleted file: take it out of the candidate tree
    const index = join(r.root, '.git', 'cand-index');
    execFileSync('git', ['update-index', '--force-remove', 'gone.js'], { cwd: r.root, env: { ...process.env, GIT_INDEX_FILE: index } });
    const without = execFileSync('git', ['write-tree'], { cwd: r.root, env: { ...process.env, GIT_INDEX_FILE: index } }).toString().trim();
    void tree;
    const limit = 20000;
    const whole = renderChanges(r.root, r.head, without);
    const { parts, coverage } = renderParts(r.root, r.head, without, undefined, { limit });
    assert.ok(parts.length > 3, 'split into several parts: ' + parts.length);
    for (const part of parts) assert.ok(part.diff.length <= limit, 'part ' + part.index + ' is ' + part.diff.length);
    assert.deepEqual(parts.map(p => [p.index, p.total]), parts.map((_, i) => [i + 1, parts.length]));
    assert.equal(coverage.digest, whole.coverage.digest);
    assert.deepEqual(coverage.partial, []);
    assert.ok(parts.every(part => !/Partial ·/u.test(part.diff)));
    // Every added and removed row is present once, in order, under its file.
    const added = {}, removed = {};
    let file;
    for (const part of parts) for (const row of part.diff.split('\n')) {
      if (row.startsWith('+++ b/')) file = row.slice(6);
      else if (row.startsWith('+++ /dev/null')) file = 'gone.js';
      else if (row.startsWith('--- ') || row.startsWith('diff --git') || row.startsWith('@@') || row.startsWith('\\')) continue;
      else if (row.startsWith('+')) (added[file] ??= []).push(row.slice(1));
      else if (row.startsWith('-')) (removed[file] ??= []).push(row.slice(1));
    }
    assert.deepEqual(added['big.js'], Array.from({ length: 4000 }, (_, i) => 'added ' + i));
    assert.deepEqual(added['fresh.js'], numbered(6000, 'fresh ').split('\n').slice(0, -1));
    assert.equal(added['wide.js'].join(''), wide);
    assert.deepEqual(removed['gone.js'], numbered(3000, 'gone ').split('\n').slice(0, -1));
    assert.ok(!('same.js' in added));
    // A change that fits is one part.
    assert.equal(renderParts(r.root, r.head, r.candidate({ 'same.js': 'same\nmore\n' })).parts.length, 1);
  } finally { r.clean(); }
});

// checkTamper is what inspect() runs on every candidate: these cases go through it, so removing its call of
// checkContent fails them.
test('checkTamper rejects a text file turned binary, a new binary script and a new binary under a text extension',() => {
  const r = inspectionRepo({ 'a.js': 'ok\n', 'b.js': 'fine\n' });
  try {
    const attempt = changes => {
      const tree = r.candidate(changes);
      const id = 'tamper-' + Object.keys(changes).join('-').replace(/\W/gu, '_');
      execFileSync('git', ['update-ref', 'refs/lubyanka/candidates/' + id, tree], { cwd: r.root });
      const task = { head: r.head, attempt: 1, lockHash: 'lock' };
      const locked = { 'baseline.json': { fixtures: {} }, 'scope.json': { write: Object.keys(changes), read: [] } };
      return () => checkTamper(r.root, task, { ...task, id, tree }, locked);
    };
    assert.throws(attempt({ 'a.js': Buffer.from('ok\0\n') }), /a\.js:1 텍스트 파일이 이진 내용으로 바뀌었습니다/u);
    assert.throws(attempt({ 'run': Buffer.from('#!/bin/sh\0\n') }), /run:1 실행 스크립트가 이진 내용입니다/u);
    assert.throws(attempt({ 'c.js': Buffer.from([0, 1, 2]) }), /c\.js:1 이 저장소에서 \.js 파일은 모두 텍스트인데 후보는 이진 내용입니다/u);
    // A text change and a new asset under an extension no text file uses pass the same check.
    assert.doesNotThrow(attempt({ 'a.js': Buffer.from('changed\n'), 'logo.png': Buffer.from([0, 1, 2, 3]) }));
  } finally { r.clean(); }
});

test('a commit the package makes carries the identity the host gave through the environment, with no user.name configured',() => {
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    const tree = r.candidate({ 'a.js': 'changed\n' });
    const identity = { GIT_AUTHOR_NAME: 'Env Author', GIT_AUTHOR_EMAIL: 'author@example.invalid', GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z',
      GIT_COMMITTER_NAME: 'Env Committer', GIT_COMMITTER_EMAIL: 'committer@example.invalid', GIT_COMMITTER_DATE: '2026-01-02T03:04:06Z',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const made = withInspectionEnvironment(identity, () => runGit(r.root, ['commit-tree', tree, '-p', r.head, '-m', 'settled']));
    assert.equal(made.status, 0, made.stderr.toString());
    const shown = execFileSync('git', ['log', '-1', '--format=%an <%ae> %aI | %cn <%ce> %cI', made.stdout.toString().trim()], { cwd: r.root }).toString().trim();
    assert.equal(shown, 'Env Author <author@example.invalid> 2026-01-02T03:04:05Z | Env Committer <committer@example.invalid> 2026-01-02T03:04:06Z');
  } finally { r.clean(); }
});

test('a second opinion gets its own turns and its own wall-clock time, not what the first provider left',{skip:process.platform==='win32'},async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lubyanka-leash-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A worker session that uses `first` turns, waits, announces the second opinion, then uses `again` turns and waits.
  const session = join(dir, 'session.mjs');
  writeFileSync(session, [
    "const turn=()=>new Promise(resolve=>{process.once('message',resolve);process.send({kind:'turn'});});",
    "const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));",
    "process.once('message',async({input})=>{",
    "  for (let i=0;i<input.first;i++) await turn();",
    "  await sleep(input.wait);",
    "  process.send({kind:'second'});",
    "  for (let i=0;i<input.again;i++) await turn();",
    "  await sleep(input.wait);",
    "  process.send({kind:'result',value:{provider:'fake',response:{status:'PROPOSED',changes:[],dissent:''}}});",
    "});"].join('\n'));
  let n = 0;
  const run = (input, limits) => {
    const slot = join(dir, 'slot' + n++);
    mkdirSync(slot);
    return supervised(pathToFileURL(session), input, limits, performance.now() + limits.wall_clock_timeout, slot);
  };
  // Six turns fit in two budgets of three, and 900 ms of waiting fits in two windows of 600 ms.
  const done = await run({ first: 3, again: 3, wait: 450 }, { max_turns: 3, wall_clock_timeout: 600 });
  assert.equal(done.provider, 'fake');
  assert.equal(done.turns, 3);
  // The budget of one call is still a budget: a fourth turn without the second opinion is refused.
  await assert.rejects(run({ first: 4, again: 0, wait: 0 }, { max_turns: 3, wall_clock_timeout: 600 }), /MAX_TURNS/u);
  // The time of the run ends while a granted turn has no answer: that is a call that did not come back, so the run waits (decision 53).
  await assert.rejects(run({ first: 0, again: 0, wait: 800 }, { max_turns: 3, wall_clock_timeout: 600 }), error => error.code === 'EMPTY_ANSWER_WAIT' && /한도 시간 안에 돌아오지 않았습니다/u.test(error.message));
});

test('a call the provider did not answer is not a turn of the worker',{skip:process.platform==='win32'},async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lubyanka-leash-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A worker session that asks for `first` turns, has `failed` calls the provider did not answer (each told to the parent as a refund,
  // the way the worker does it), and asks for `more` turns after that.
  const session = join(dir, 'session.mjs');
  writeFileSync(session, [
    "const turn=()=>new Promise(resolve=>{process.once('message',resolve);process.send({kind:'turn'});});",
    "process.once('message',async({input})=>{",
    "  for (let i=0;i<input.first;i++) await turn();",
    "  for (let i=0;i<input.failed;i++) { await turn(); process.send({kind:'refund'}); }",
    "  for (let i=0;i<input.more;i++) await turn();",
    "  process.send({kind:'result',value:{provider:'fake',response:{status:'PROPOSED',changes:[],dissent:''}}});",
    "});"].join('\n'));
  let n = 0;
  const run = (input, limits) => {
    const slot = join(dir, 'slot' + n++);
    mkdirSync(slot);
    return supervised(pathToFileURL(session), input, limits, performance.now() + limits.wall_clock_timeout, slot);
  };
  const limits = { max_turns: 3, wall_clock_timeout: 5000 };
  // Two turns, three calls nobody answered, one more turn: three answered turns fit a budget of three, because the calls that failed
  // were refunded. Without the refund the second failed call would find the budget spent.
  const done = await run({ first: 2, failed: 3, more: 1 }, limits);
  assert.equal(done.provider, 'fake');
  assert.equal(done.turns, 3, 'the count is what was answered');
  // A call that was answered stays a turn: a fourth answered turn is refused.
  await assert.rejects(run({ first: 3, failed: 0, more: 1 }, limits), /MAX_TURNS/u);
  await assert.rejects(run({ first: 2, failed: 1, more: 2 }, limits), /MAX_TURNS/u);
});

test('a color setting in the repository itself does not reach what runGit prints', () => {
  const r = inspectionRepo({ 'a.js': 'ok\n' });
  try {
    execFileSync('git', ['config', 'color.ui', 'always'], { cwd: r.root });
    execFileSync('git', ['config', 'diff.color', 'always'], { cwd: r.root });
    const tree = r.candidate({ 'a.js': 'ok\nmore\n' });
    // The plain command shows the setting works here; the package's call does not carry it.
    assert.match(execFileSync('git', ['diff', r.head, tree], { cwd: r.root }).toString(), /\x1b\[/u);
    const shown = runGit(r.root, ['diff', r.head, tree]);
    assert.equal(shown.status, 0);
    assert.doesNotMatch(shown.stdout.toString(), /\x1b\[/u);
  } finally { r.clean(); }
});

// Hooks, install-hooks records and a real commit hook: they need Git fixtures, so they run here.
const bin=fileURLToPath(new URL('./managed.mjs',import.meta.url));
const hooksModule=pathToFileURL(fileURLToPath(new URL('./hooks.mjs',import.meta.url))).href;

// A repository whose hooks are installed by the package itself: `adopt`, one baseline commit, a release branch and an origin.
function host(t) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-hooks-test-')));
  t.after(()=>{
    for (const path of [join(dir,'repo','.git','worktrees'),join(dir,'repo','.git','worktrees','linked')]) { try { chmodSync(path,0o755); } catch { /* not made */ } }
    rmSync(dir,{recursive:true,force:true});
  });
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
  const sh=(program,args,cwd,extra={})=>{
    const result=spawnSync(program,args,{cwd,env:{...env,...extra},encoding:'utf8',timeout:120000});
    return {code:result.status,out:(result.stdout??'')+(result.stderr??''),stdout:result.stdout??''};
  };
  const root=join(dir,'repo');
  mkdirSync(root);
  const git=(...args)=>{ const r=sh('git',args,root); assert.equal(r.code,0,args.join(' ')+'\n'+r.out); return r.stdout.trim(); };
  const cli=(...args)=>sh(process.execPath,[bin,...args],root);
  git('init','-q','-b','develop');
  assert.equal(cli('adopt',root).code,0);
  const config=JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8'));
  config.integrationBranch='develop';
  writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config));
  writeFileSync(join(root,'notes.txt'),'notes\n');
  git('add','-A');git('commit','-qm','baseline');git('branch','main');
  const remote=join(dir,'origin.git');
  sh('git',['init','-q','--bare',remote],dir);
  git('remote','add','origin',remote);
  git('push','-q','origin','develop','main');
  assert.equal(cli('install-hooks',root).code,0);
  const common=join(root,'.git','lubyanka');
  // Moves a branch with the hooks off, as an unreviewed writer would.
  const moveWithoutHooks=(branch,message)=>{
    const commit=git('commit-tree',branch+'^{tree}','-p',branch,'-m',message);
    git('-c','core.hooksPath=/dev/null','update-ref','refs/heads/'+branch,commit);
    return commit;
  };
  const order=join(dir,'order.txt');
  writeFileSync(order,'Change something.\n');
  return {dir,root,env,sh,git,cli,common,moveWithoutHooks,order,read:name=>readFileSync(join(common,name),'utf8')};
}

test('a repointed remote address is not re-recorded by a plain install-hooks; only --accept-remotes with a reason moves it, with a receipt',t=>{
  const h=host(t);
  const recorded=h.read('remotes.json');
  h.git('remote','set-url','origin',join(h.dir,'elsewhere.git'));
  const plain=h.cli('install-hooks',h.root);
  assert.equal(plain.code,2,plain.out);
  assert.match(plain.out,/--accept-remotes --reason/u);
  assert.match(plain.out,/origin/u);
  assert.equal(h.read('remotes.json'),recorded);
  const noReason=h.cli('install-hooks',h.root,'--accept-remotes');
  assert.notEqual(noReason.code,0);assert.match(noReason.out,/--reason/u);
  assert.equal(h.read('remotes.json'),recorded);
  const accepted=h.cli('install-hooks',h.root,'--accept-remotes','--reason','the new address is the team mirror');
  assert.equal(accepted.code,0,accepted.out);
  assert.match(h.read('remotes.json'),/elsewhere\.git/u);
  const receipts=readdirSync(join(h.common,'tip-acceptances')).filter(name=>name.endsWith('remotes.json'));
  assert.equal(receipts.length,1);
  const receipt=JSON.parse(readFileSync(join(h.common,'tip-acceptances',receipts[0]),'utf8'));
  assert.deepEqual([receipt.kind,receipt.reason],['remotes','the new address is the team mirror']);
  // A reason alone, or the flags of a command that does not take them, are refused.
  assert.notEqual(h.cli('install-hooks',h.root,'--reason','nothing named').code,0);
});

test('a release branch moved without the hooks is not re-recorded by a plain install-hooks; begin names the flag that does',t=>{
  const h=host(t);
  const recorded=h.read('release-tip.json');
  const moved=h.moveWithoutHooks('main','unreviewed release move');
  const plain=h.cli('install-hooks',h.root);
  assert.equal(plain.code,2,plain.out);
  assert.match(plain.out,/--accept-release-tip/u);
  assert.equal(h.read('release-tip.json'),recorded);
  const refused=h.cli('begin',h.root,h.order);
  assert.notEqual(refused.code,0);
  assert.match(refused.out,/--accept-release-tip/u);
  assert.doesNotMatch(refused.out,/install-hooks로 기준을 다시 등록/u);
  const wrong=h.cli('install-hooks',h.root,'--accept-release-tip',h.git('rev-parse','develop'),'--reason','wrong commit');
  assert.notEqual(wrong.code,0);
  assert.equal(h.read('release-tip.json'),recorded);
  const accepted=h.cli('install-hooks',h.root,'--accept-release-tip',moved,'--reason','checked the release move');
  assert.equal(accepted.code,0,accepted.out);
  assert.deepEqual(JSON.parse(h.read('release-tip.json')).tips,[moved]);
  const receipts=readdirSync(join(h.common,'tip-acceptances')).filter(name=>!name.endsWith('bootstrap.json'));
  assert.equal(receipts.length,1);
  assert.equal(JSON.parse(readFileSync(join(h.common,'tip-acceptances',receipts[0]),'utf8')).kind,'release');
});

test('with hooks linked before, a missing or unreadable integration-tip record is a lost record: nothing accepts the current tip',async t=>{
  const h=host(t);
  const tip=h.git('rev-parse','develop');
  const {sessionHooks}=await import(hooksModule);
  for (const damage of ['missing','garbage']) {
    const record=join(h.common,'integration-tip.json');
    if (damage==='missing') rmSync(record); else writeFileSync(record,'{');
    const plain=h.cli('install-hooks',h.root);
    assert.equal(plain.code,2,damage+'\n'+plain.out);
    assert.match(plain.out,/install-hooks <Git 루트> --accept-tip [a-f0-9]{40} --reason/u);
    assert.equal(existsSync(record),damage==='garbage');
    const begun=h.cli('begin',h.root,h.order);
    assert.notEqual(begun.code,0);assert.match(begun.out,/--accept-tip/u,damage+'\n'+begun.out);
    await assert.rejects(()=>sessionHooks(h.root),/--accept-tip/u);
    assert.equal(h.cli('install-hooks',h.root,'--accept-tip',tip).code!==0,true);
    const accepted=h.cli('install-hooks',h.root,'--accept-tip',tip,'--reason','the record was lost, the tip was reviewed');
    assert.equal(accepted.code,0,accepted.out);
    assert.deepEqual(JSON.parse(h.read('integration-tip.json')).tips,[tip]);
  }
});

test('a host path set for one working tree after installation is re-wrapped, and reported as unguarded while it is not',async t=>{
  const h=host(t);
  h.git('config','extensions.worktreeConfig','true');
  const linked=join(h.dir,'linked');
  h.git('worktree','add','--quiet','-b','feature/linked',linked);
  const {unguardedWorktrees}=await import(hooksModule);
  const hostHooks=join(h.dir,'host-hooks');
  mkdirSync(hostHooks);
  h.sh('git',['-C',linked,'config','--worktree','core.hooksPath',hostHooks],linked);
  assert.deepEqual((await unguardedWorktrees(h.root)).map(row=>row.path),[linked]);
  // The next package command reconnects it: the host's path becomes the previous hook of the worktree's own wrapper.
  assert.equal(h.cli('audit',h.root).code,0);
  assert.deepEqual(await unguardedWorktrees(h.root),[]);
  const own=h.sh('git',['-C',linked,'config','--get','core.hooksPath'],linked).stdout.trim();
  assert.match(own,/worktrees\/linked\/lubyanka\/hooks$/u);
  const origin=JSON.parse(readFileSync(join(own,'..','hook-origin.json'),'utf8'));
  assert.equal(origin.previous??origin.value?.previous,hostHooks);
  // A commit in that worktree reaches the judging hook again.
  writeFileSync(join(linked,'x.txt'),'x\n');h.sh('git',['add','x.txt'],linked);
  const commit=h.sh('git',['commit','-qm','x'],linked);
  assert.notEqual(commit.code,0);assert.match(commit.out,/begin|lubyanka|검증/u);
});

test('begin and install-hooks list a working tree they cannot reconnect as unguarded',{skip:typeof process.getuid==='function' && process.getuid()===0},async t=>{
  const h=host(t);
  h.git('config','extensions.worktreeConfig','true');
  const linked=join(h.dir,'linked');
  h.git('worktree','add','--quiet','-b','feature/linked',linked);
  h.sh('git',['-C',linked,'config','--worktree','core.hooksPath',join(h.dir,'host-hooks')],linked);
  // The working tree's private Git folder cannot be written, so it cannot be re-wrapped.
  chmodSync(join(h.root,'.git','worktrees'),0o555);
  chmodSync(join(h.root,'.git','worktrees','linked'),0o555);
  const installed=h.cli('install-hooks',h.root);
  const out=JSON.parse(installed.stdout.slice(installed.stdout.indexOf('{')));
  assert.deepEqual(out.unguarded?.map(row=>row.path),[linked],installed.out);
  const begun=h.cli('begin',h.root,h.order);
  assert.equal(begun.code,0,begun.out);
  assert.deepEqual(JSON.parse(begun.stdout).unguarded?.map(row=>row.path),[linked]);
});

test('inside a real commit hook the guard reads the index Git passed it: `commit -a` is judged on the staged tree it will commit',async t=>{
  const h=host(t);
  const {save,hash}=await import(pathToFileURL(fileURLToPath(new URL('./src/core/shared/project.mjs',import.meta.url))).href);
  h.git('switch','-q','-c','feature/x');
  const begun=h.cli('begin',h.root,h.order);
  assert.equal(begun.code,0,begun.out);
  const {task}=JSON.parse(begun.stdout);
  // The tree `git commit -a` will commit: the tracked change taken into a temporary index.
  writeFileSync(join(h.root,'notes.txt'),'notes\nchanged\n');
  const alternate=join(h.dir,'alternate-index');
  const withIndex=(...args)=>h.sh('git',args,h.root,{GIT_INDEX_FILE:alternate});
  withIndex('read-tree','HEAD');withIndex('add','-u');
  const tree=withIndex('write-tree').stdout.trim();
  assert.notEqual(tree,h.git('write-tree'));
  // A passing feature check for exactly that tree and parent.
  const filename=`evidence-${task}-feature.json`;
  const evidenceHash=await save(h.common,filename,{task,phase:'feature',tree,verdict:{status:'pass'}});
  const state=JSON.parse(readFileSync(join(h.common,'task.json'),'utf8'));
  const {stamp,...rest}=state;
  await save(h.common,'task.json',{...rest,receipts:{feature:{filename,evidenceHash,tree,parent:h.git('rev-parse','HEAD')}}});
  void hash;
  const commit=h.sh('git',['commit','-a','-qm','guarded'],h.root);
  assert.notEqual(commit.code,0);
  // The judged tree is the staged one: the guard reaches its last rule instead of asking for a feature check.
  assert.match(commit.out,/settle integrate/u,commit.out);
  assert.doesNotMatch(commit.out,/스테이징 내용의 샤라시카 기능 시험 통과 기록이 필요합니다/u);
});

// --- N-2: the wrapper never chains to itself ---------------------------------------------------------
const wrapperPrior=h=>readFileSync(join(h.common,'hooks','reference-transaction'),'utf8').match(/^prior=(.*)$/mu)?.[1];

test('layer 1: with hook-origin.json lost, install-hooks (also --accept-tip) never records a package wrapper as the previous hook',t=>{
  const h=host(t);
  const tip=h.git('rev-parse','develop');
  for (const extra of [[],['--accept-tip',tip,'--reason','the origin record was lost']]) {
    rmSync(join(h.common,'hook-origin.json'));
    const installed=h.cli('install-hooks',h.root,...extra);
    assert.equal(installed.code,0,installed.out);
    assert.equal(wrapperPrior(h),"''",'the wrapper has no previous hook');
    assert.equal(JSON.parse(h.read('hook-origin.json')).previous,'');
    // A reference-touching Git command ends at once instead of starting the wrapper again.
    assert.equal(h.sh('git',['branch','-f','topic-'+extra.length,'develop'],h.root).code,0);
  }
  // A hooks path that holds copies of the package's wrappers is not a previous hook either.
  const copies=join(h.dir,'copied-hooks');
  cpSync(join(h.common,'hooks'),copies,{recursive:true});
  h.git('config','core.hooksPath',copies);
  rmSync(join(h.common,'hook-origin.json'));
  assert.equal(h.cli('install-hooks',h.root).code,0);
  assert.equal(wrapperPrior(h),"''");
  assert.equal(JSON.parse(h.read('hook-origin.json')).previous,'');
  assert.equal(h.git('config','--get','core.hooksPath'),join(h.common,'hooks'));
});

// Layer 2 (decision 37): no environment variable. At run time the wrapper does not call a previous hook that is the wrapper
// itself, a link to it, or another wrapper this package wrote; every other previous hook is called as before.
test('layer 2: a wrapper never calls a previous hook that is a package wrapper or itself, in the shell fallback and in the package process; a host hook is called',t=>{
  const h=host(t);
  const wrapper=readFileSync(join(h.common,'hooks','reference-transaction'),'utf8');
  const ran=join(h.dir,'stub-ran');
  const script=(name,body)=>{ const path=join(h.dir,name); writeFileSync(path,'#!/bin/sh\n'+body+'\n',{mode:0o755}); return path; };
  const textWith=fields=>{
    let text=wrapper;
    for (const [key,value] of Object.entries(fields)) text=text.replace(new RegExp('^'+key+'=.*$','mu'),key+"='"+value+"'");
    return text;
  };
  const withFields=(file,fields)=>{ const path=join(h.dir,file); writeFileSync(path,textWith(fields),{mode:0o755}); return path; };
  const run=(path,input='a b refs/heads/x\n')=>spawnSync('sh',[path,'committed'],{cwd:h.root,env:h.env,input,encoding:'utf8',timeout:20000});
  const reset=()=>rmSync(ran,{force:true});
  // A script that carries the package's marker line is a wrapper of this package, whatever else it holds.
  const marked=script('marked.sh','# lubyanka-hook 2 · a wrapper of the package\necho ran > '+JSON.stringify(ran));
  const hostHook=script('host.sh','cat >/dev/null; echo ran > '+JSON.stringify(ran));
  const lost={entry_recorded:join(h.dir,'no-such-entry.mjs'),entry_relative:''};
  for (const [label,fields] of [['shell fallback',lost],['package process',{}]]) {
    const tag=label.replace(' ','-');
    reset();
    assert.equal(run(withFields('to-host-'+tag,{...fields,prior:hostHook})).status,0,label);
    assert.equal(existsSync(ran),true,label+': a host hook is called');
    reset();
    assert.equal(run(withFields('to-marked-'+tag,{...fields,prior:marked})).status,0,label);
    assert.equal(existsSync(ran),false,label+': a previous hook that carries the package marker is not called');
    // The wrapper itself, by its own path and through a link: the call that would never end is not made.
    const self=join(h.dir,'self-'+tag), link=join(h.dir,'link-'+tag);
    writeFileSync(self,textWith({...fields,prior:self}),{mode:0o755});
    const own=run(self);
    assert.equal(own.status,0,label+': prior is the wrapper itself '+own.stderr);
    symlinkSync(self,link);
    writeFileSync(self,textWith({...fields,prior:link}),{mode:0o755});
    const linked=run(self);
    assert.equal(linked.status,0,label+': prior is a link to the wrapper itself '+linked.stderr);
    // A previous hook that is not an executable file calls nothing.
    assert.equal(run(withFields('to-none-'+tag,{...fields,prior:join(h.dir,'missing')})).status,0,label);
  }
});

test('the old chain variable is not honoured: with it set, a commit on the integration branch and a reference update are still refused',t=>{
  const h=host(t);
  writeFileSync(join(h.root,'plain.txt'),'x\n');h.git('add','plain.txt');
  const commit=h.sh('git',['commit','-qm','direct'],h.root,{LUBYANKA_HOOK_CHAIN:'1'});
  assert.notEqual(commit.code,0,commit.out);
  assert.match(commit.out,/begin|lubyanka|통합 브랜치|검증/u);
  const before=h.git('rev-parse','develop');
  const unreviewed=h.git('commit-tree','develop^{tree}','-p','develop','-m','unreviewed');
  const moved=h.sh('git',['update-ref','refs/heads/develop',unreviewed],h.root,{LUBYANKA_HOOK_CHAIN:'1'});
  assert.notEqual(moved.code,0,moved.out);
  assert.equal(h.git('rev-parse','develop'),before);
  assert.equal(h.cli('install-hooks',h.root).code,0);
  assert.doesNotMatch(readFileSync(join(h.common,'hooks','reference-transaction'),'utf8'),/LUBYANKA_HOOK_CHAIN/u);
});

test('a host hook that runs Git itself: its nested reference update and its nested commit on the integration branch go through the package check',t=>{
  const h=host(t);
  const log=join(h.dir,'nested.log');
  const unreviewed=h.git('commit-tree','develop^{tree}','-p','develop','-m','unreviewed');
  writeFileSync(join(h.dir,'X'),unreviewed);
  const hooks=join(h.root,'.git','hooks');
  mkdirSync(hooks,{recursive:true});
  writeFileSync(join(hooks,'reference-transaction'),`#!/bin/sh
input=$(cat)
case "$1:$input" in
  committed:*refs/tags/nested-update-*) git update-ref refs/heads/develop "$(cat ${JSON.stringify(join(h.dir,'X'))})" 2>>${JSON.stringify(log)}; echo "update-ref exit $?" >> ${JSON.stringify(log)} ;;
  committed:*refs/tags/nested-commit-*) git commit --allow-empty -qm nested 2>>${JSON.stringify(log)}; echo "commit exit $?" >> ${JSON.stringify(log)} ;;
esac
exit 0
`,{mode:0o755});
  assert.equal(h.cli('install-hooks',h.root).code,0);
  const before=h.git('rev-parse','develop');
  assert.equal(h.sh('git',['tag','nested-update-1'],h.root).code,0);
  assert.match(readFileSync(log,'utf8'),/update-ref exit [1-9]/u,'the nested update was refused');
  assert.equal(h.git('rev-parse','develop'),before,'the nested update moved nothing');
  rmSync(log);
  assert.equal(h.sh('git',['tag','nested-commit-1'],h.root).code,0);
  const nested=readFileSync(log,'utf8');
  assert.match(nested,/commit exit [1-9]/u,'the nested commit was refused');
  assert.match(nested,/통합 브랜치|begin|검증/u,'by the package check: '+nested);
  assert.equal(h.git('rev-parse','develop'),before,'the nested commit moved nothing');
});

test('a host hook that calls the package wrapper again ends in a refusal with the cause at the depth limit, after a bounded number of runs',t=>{
  const h=host(t);
  const log=join(h.dir,'loop.log');
  const wrapper=join(h.common,'hooks','reference-transaction');
  const hooks=join(h.root,'.git','hooks');
  mkdirSync(hooks,{recursive:true});
  writeFileSync(join(hooks,'reference-transaction'),`#!/bin/sh
input=$(cat)
[ -f ${JSON.stringify(join(h.dir,'loop-on'))} ] || exit 0
echo run >> ${JSON.stringify(log)}
printf '%s\\n' "$input" | ${JSON.stringify(wrapper)} "$@"
`,{mode:0o755});
  const installed=h.cli('install-hooks',h.root);
  assert.equal(installed.code,0,installed.out);
  writeFileSync(join(h.dir,'loop-on'),'');
  const started=Date.now();
  const tagged=h.sh('git',['tag','loop-1'],h.root);
  assert.notEqual(tagged.code,0,'the tag is refused, not left running');
  assert.match(tagged.out,/훅이 서로를 부르고 있습니다 · 앞선 훅 .*reference-transaction · 호스트 훅이 패키지 훅을 부르지 않게 하세요/u);
  assert.equal(h.sh('git',['rev-parse','--verify','--quiet','refs/tags/loop-1'],h.root).code,1,'the tag was not made');
  const runs=readFileSync(log,'utf8').trim().split('\n').length;
  assert.ok(runs>=2 && runs<=40,'the loop ran '+runs+' times: bounded, not runaway');
  assert.ok(Date.now()-started<120000);
});

test('a format 1 wrapper copy with a line added is still a package wrapper; a host hook is not',async t=>{
  const h=host(t);
  const {previousHookSkipped}=await import(hooksModule);
  const exec="exec '"+process.execPath+"' '/nowhere/managed.mjs' '_hook' '"+h.root+"' 'pre-commit' 'develop' '' \"$@\"\n";
  const write=(name,text)=>{ const path=join(h.dir,name); writeFileSync(path,text,{mode:0o755}); return path; };
  assert.equal(await previousHookSkipped(write('exact','#!/bin/sh\n'+exec)),true,'the exact format 1');
  assert.equal(await previousHookSkipped(write('extra','#!/bin/sh\n# kept by hand\n'+exec)),true,'a line added');
  assert.equal(await previousHookSkipped(write('later','#!/bin/sh\n'+exec+'echo after\n')),true,'a line added after');
  assert.equal(await previousHookSkipped(write('host','#!/bin/sh\necho a host hook\n')),false,'a host hook is called');
});

test('the depth variable only refuses: set high it stops a commit and a reference update in the package process and in the shell fallback, never skips the checks',t=>{
  const h=host(t);
  h.git('switch','-qc','feature/z');
  writeFileSync(join(h.root,'ok.txt'),'ok\n');h.git('add','ok.txt');
  const high=h.sh('git',['commit','-qm','with a high depth'],h.root,{LUBYANKA_HOOK_DEPTH:'100'});
  assert.notEqual(high.code,0,high.out);
  assert.match(high.out,/훅이 서로를 부르고 있습니다/u);
  const before=h.git('rev-parse','HEAD');
  assert.equal(h.git('rev-parse','HEAD'),before,'nothing was committed');
  const text=h.sh('git',['commit','-qm','with a depth that is no number'],h.root,{LUBYANKA_HOOK_DEPTH:'many'});
  assert.notEqual(text.code,0,'a value that is no number counts as past the limit');
  // A low value changes nothing: the commit is judged by the package as it is without the variable (no begin yet: refused).
  const plain=h.sh('git',['commit','-qm','without it'],h.root),low=h.sh('git',['commit','-qm','with a low depth'],h.root,{LUBYANKA_HOOK_DEPTH:'3'});
  assert.notEqual(low.code,0,low.out);
  assert.match(low.out,/begin/u);assert.doesNotMatch(low.out,/훅이 서로를 부르고/u);
  assert.equal(low.out,plain.out,'the same judgement with and without a low depth');
  // On the integration branch the checks still refuse, with or without the variable.
  h.git('switch','-q','develop');
  const unreviewed=h.git('commit-tree','develop^{tree}','-p','develop','-m','unreviewed');
  const developBefore=h.git('rev-parse','develop');
  for (const depth of ['0','3']) {
    const moved=h.sh('git',['update-ref','refs/heads/develop',unreviewed],h.root,{LUBYANKA_HOOK_DEPTH:depth});
    assert.notEqual(moved.code,0,'depth '+depth+': '+moved.out);
    assert.equal(h.git('rev-parse','develop'),developBefore);
  }
  // The shell fallback (the package cannot be found) refuses past the limit too, and below it carries on.
  const wrapper=readFileSync(join(h.common,'hooks','reference-transaction'),'utf8');
  const lost=join(h.dir,'lost-wrapper');
  const quiet=join(h.dir,'quiet-host-hook');
  writeFileSync(quiet,'#!/bin/sh\ncat >/dev/null\n',{mode:0o755});
  writeFileSync(lost,wrapper.replace(/^entry_recorded=.*$/mu,"entry_recorded='"+join(h.dir,'no-entry.mjs')+"'").replace(/^entry_relative=.*$/mu,"entry_relative=''").replace(/^prior=.*$/mu,"prior='"+quiet+"'"),{mode:0o755});
  const run=depth=>spawnSync('sh',[lost,'committed'],{cwd:h.root,env:{...h.env,LUBYANKA_HOOK_DEPTH:depth},input:'a b refs/heads/x\n',encoding:'utf8',timeout:20000});
  const over=run('9');
  assert.equal(over.status,1,over.stderr);assert.match(over.stderr,/훅이 서로를 부르고 있습니다/u);
  assert.equal(run('x').status,1,'no number: refused');
  assert.equal(run('3').status,0,'below the limit the fallback goes on as before');
});

test('a relative core.hooksPath that names the package folder is written as the absolute path, and install-hooks does not fail forever on it',t=>{
  const h=host(t);
  h.git('config','core.hooksPath','.git/lubyanka/hooks');
  for (const round of [1,2]) {
    const installed=h.cli('install-hooks',h.root);
    assert.equal(installed.code,0,'install-hooks #'+round+'\n'+installed.out);
  }
  assert.equal(h.git('config','core.hooksPath'),join(h.root,'.git','lubyanka','hooks'),'written as the absolute path');
  // A relative path that is not rewritten is read from the working tree, so the connection is still seen.
  h.git('config','core.hooksPath','.git/lubyanka/hooks');
  const begun=h.cli('begin',h.root,h.order);
  assert.equal(begun.code,0,begun.out);
});

test('the refusal that tells to run install-hooks names the exceptions of the release record, as the command makes them',async t=>{
  const h=host(t);
  h.git('config','--unset','core.hooksPath');
  const {requireHooks}=await import(hooksModule);
  await assert.rejects(()=>requireHooks(h.root,h.common),/배포 브랜치가 아직 없거나 설정의 배포 브랜치 이름이 바뀐 때에만 새로 씁니다/u);
});

// --- decision 38: the origin record of the host's hooks is rebuilt from the wrappers, never emptied --------------------
for (const where of ['the default hooks folder','a core.hooksPath folder']) for (const damage of ['missing','unreadable']) {
  test('with hook-origin.json '+damage+' and the host hooks in '+where+', install-hooks rebuilds the record from the wrappers and the host hooks keep running, in the same order',t=>{
    const h=host(t);
    const log=join(h.dir,'host.log');
    const folder=where==='the default hooks folder' ? join(h.root,'.git','hooks') : join(h.root,'host-hooks');
    mkdirSync(folder,{recursive:true});
    if (where!=='the default hooks folder') h.git('config','core.hooksPath',folder);
    writeFileSync(join(folder,'pre-commit'),'#!/bin/sh\necho "pre-commit" >> '+JSON.stringify(log)+'\n',{mode:0o755});
    writeFileSync(join(folder,'reference-transaction'),'#!/bin/sh\ncat >/dev/null\necho "rt $1" >> '+JSON.stringify(log)+'\n',{mode:0o755});
    assert.equal(h.cli('install-hooks',h.root).code,0);
    const priors=()=>['pre-commit','reference-transaction'].map(name=>readFileSync(join(h.common,'hooks',name),'utf8').match(/^prior='(.*)'$/mu)?.[1]);
    assert.deepEqual(priors(),[join(folder,'pre-commit'),join(folder,'reference-transaction')]);
    const trace=name=>{ rmSync(log,{force:true}); assert.equal(h.sh('git',['tag',name],h.root).code,0); return readFileSync(log,'utf8').trim().split('\n'); };
    const before=trace('before');
    assert.deepEqual(before.slice(-2),['rt prepared','rt committed']);
    if (damage==='missing') rmSync(join(h.common,'hook-origin.json')); else writeFileSync(join(h.common,'hook-origin.json'),'{');
    const installed=h.cli('install-hooks',h.root);
    assert.equal(installed.code,0,installed.out);
    assert.match(installed.out,/hook-origin\.json/u,'the rebuild is said in the output');
    assert.equal(JSON.parse(h.read('hook-origin.json')).previous,folder);
    assert.deepEqual(priors(),[join(folder,'pre-commit'),join(folder,'reference-transaction')],'the wrappers still name the host hooks');
    assert.deepEqual(trace('after'),before,'the host hook runs again, in the same order');
  });
}

test('with hook-origin.json lost and no wrapper left either, install-hooks refuses with the cause and the next step, and writes nothing',t=>{
  const h=host(t);
  rmSync(join(h.common,'hook-origin.json'));
  rmSync(join(h.common,'hooks'),{recursive:true,force:true});
  const refused=h.cli('install-hooks',h.root);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/hook-origin\.json/u);
  assert.match(refused.out,/래퍼도 없어/u);
  assert.match(refused.out,/다음: .*core\.hooksPath/u);
  assert.equal(existsSync(join(h.common,'hook-origin.json')),false,'no record was written');
  assert.equal(existsSync(join(h.common,'hooks')),false,'no wrapper was written');
  // The next step works: naming the host's folder as the hooks path connects again and keeps its hooks.
  const folder=join(h.dir,'host-hooks');
  mkdirSync(folder);
  h.git('config','core.hooksPath',folder);
  assert.equal(h.cli('install-hooks',h.root).code,0);
  assert.equal(JSON.parse(h.read('hook-origin.json')).previous,folder);
});

// --- N-1: a record that is gone once hooks were linked is lost, never silently written again --------------
const lostRecordCases=[['remotes.json','--accept-remotes',/--accept-remotes --reason/u],['release-tip.json','--accept-release-tip',/--accept-release-tip [a-f0-9]{40} --reason/u]];
for (const [record,flag,message] of lostRecordCases) test('with hooks linked before, a missing or unreadable '+record+' is a lost record: only '+flag+' with a reason writes it again',async t=>{
  const h=host(t);
  const {sessionHooks}=await import(hooksModule);
  const tip=h.git('rev-parse','main');
  for (const damage of ['missing','garbage']) {
    const path=join(h.common,record);
    if (damage==='missing') rmSync(path); else writeFileSync(path,'{');
    const before=damage==='missing' ? null : '{';
    const plain=h.cli('install-hooks',h.root);
    assert.equal(plain.code,2,damage+'\n'+plain.out);
    assert.match(plain.out,message,damage);
    assert.equal(existsSync(path)?readFileSync(path,'utf8'):null,before,'a plain install-hooks writes nothing: '+damage);
    const begun=h.cli('begin',h.root,h.order);
    assert.notEqual(begun.code,0,damage);assert.match(begun.out,message,damage+'\n'+begun.out);
    if (record==='remotes.json') await assert.rejects(()=>sessionHooks(h.root),message);
    const noReason=h.cli('install-hooks',h.root,flag,...(flag==='--accept-release-tip'?[tip]:[]));
    assert.notEqual(noReason.code,0);
    assert.equal(existsSync(path)?readFileSync(path,'utf8'):null,before);
    const accepted=h.cli('install-hooks',h.root,flag,...(flag==='--accept-release-tip'?[tip]:[]),'--reason','the record was lost, the value was checked');
    assert.equal(accepted.code,0,accepted.out);
    const written=JSON.parse(h.read(record));
    assert.equal(written.stamp.kind,record==='remotes.json'?'remotes':'tips');
    if (record==='release-tip.json') assert.deepEqual(written.tips,[tip]); else assert.match(written.origin,/origin\.git$/u);
    const receipts=readdirSync(join(h.common,'tip-acceptances')).filter(name=>!name.endsWith('bootstrap.json')).map(name=>JSON.parse(readFileSync(join(h.common,'tip-acceptances',name),'utf8')));
    assert.ok(receipts.some(row=>row.reason==='the record was lost, the value was checked' && row.stamp.kind==='tip-acceptance'),damage);
    assert.equal(h.cli('begin',h.root,h.order).code,0,'the record is back: begin runs again');
    h.git('switch','-q','develop');
  }
});

test('the release branch cannot be moved through the hook while its record is lost',t=>{
  const h=host(t);
  rmSync(join(h.common,'release-tip.json'));
  const moved=h.git('commit-tree','main^{tree}','-p','main','-m','a release move');
  const refused=h.sh('git',['update-ref','refs/heads/main',moved],h.root);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/release-tip\.json/u);
  assert.match(refused.out,/--accept-release-tip/u);
  assert.equal(h.git('rev-parse','main'),h.git('rev-parse','main'));
  assert.notEqual(h.git('rev-parse','main'),moved);
});

test('a missing hook receipt while records exist is lost state: plain install-hooks, the session and the hook path refuse and name --accept-tip, which writes the receipt again',async t=>{
  const h=host(t);
  const tip=h.git('rev-parse','develop');
  const {sessionHooks}=await import(hooksModule);
  const receipt=join(h.common,'hook-receipt.json');
  rmSync(receipt);
  const plain=h.cli('install-hooks',h.root);
  assert.equal(plain.code,2,plain.out);
  assert.match(plain.out,/install-hooks <Git 루트> --accept-tip [a-f0-9]{40} --reason/u);
  assert.equal(existsSync(receipt),false,'the refusal wrote no receipt');
  assert.equal(h.cli('audit',h.root).code,0);
  assert.equal(existsSync(receipt),false,'a reconnect does not write it either');
  await assert.rejects(()=>sessionHooks(h.root),/--accept-tip/u);
  const begun=h.cli('begin',h.root,h.order);
  assert.notEqual(begun.code,0);assert.match(begun.out,/--accept-tip/u);
  assert.notEqual(h.cli('install-hooks',h.root,'--accept-tip',tip).code,0,'a reason is needed');
  assert.equal(existsSync(receipt),false);
  const accepted=h.cli('install-hooks',h.root,'--accept-tip',tip,'--reason','the receipt was lost, the records were checked');
  assert.equal(accepted.code,0,accepted.out);
  assert.equal(existsSync(receipt),true);
  const acceptances=readdirSync(join(h.common,'tip-acceptances')).filter(name=>!name.endsWith('bootstrap.json'));
  assert.equal(acceptances.length,1);
  assert.equal(h.cli('begin',h.root,h.order).code,0);
});

test('a remote added or removed after installation is pending, and only --accept-remotes with a reason records it',t=>{
  const h=host(t);
  const recorded=h.read('remotes.json');
  h.git('remote','add','mirror',join(h.dir,'mirror.git'));
  const added=h.cli('install-hooks',h.root);
  assert.equal(added.code,2,added.out);assert.match(added.out,/--accept-remotes --reason/u);assert.match(added.out,/mirror/u);
  assert.equal(h.read('remotes.json'),recorded);
  h.git('remote','remove','mirror');h.git('remote','remove','origin');
  const removed=h.cli('install-hooks',h.root);
  assert.equal(removed.code,2,removed.out);assert.match(removed.out,/--accept-remotes --reason/u);assert.match(removed.out,/origin/u);
  assert.equal(h.read('remotes.json'),recorded);
});

test('with every hook trace removed but the three records kept, install-hooks is no first install: it refuses, and only --accept-tip with a reason connects again with a receipt',t=>{
  const h=host(t);
  const tip=h.git('rev-parse','develop');
  const records=['integration-tip.json','release-tip.json','remotes.json'].map(name=>[name,h.read(name)]);
  rmSync(join(h.common,'hook-receipt.json'));rmSync(join(h.common,'hook-origin.json'));rmSync(join(h.common,'tip-acceptances'),{recursive:true});
  h.git('config','--unset','core.hooksPath');
  const plain=h.cli('install-hooks',h.root);
  assert.equal(plain.code,2,plain.out);
  assert.match(plain.out,/--accept-tip [a-f0-9]{40} --reason/u);
  assert.equal(existsSync(join(h.common,'hook-receipt.json')),false);
  assert.equal(h.sh('git',['config','--get','core.hooksPath'],h.root).code,1,'the refusal connected nothing');
  const accepted=h.cli('install-hooks',h.root,'--accept-tip',tip,'--reason','every trace was removed, the records were checked');
  assert.equal(accepted.code,0,accepted.out);
  assert.equal(existsSync(join(h.common,'hook-receipt.json')),true);
  const receipts=readdirSync(join(h.common,'tip-acceptances'));
  assert.equal(receipts.length,1);
  assert.doesNotMatch(receipts[0],/bootstrap/u,'a person named the tip: it is not a first install');
  for (const [name,text] of records) if (name!=='integration-tip.json') assert.equal(h.read(name),text,name+' was kept');
});

test('a first install has no hook receipt and none of the three records: with the integration tip record and every trace gone but another record kept, it is refused',t=>{
  const h=host(t);
  rmSync(join(h.common,'integration-tip.json'));rmSync(join(h.common,'hook-receipt.json'));rmSync(join(h.common,'hook-origin.json'));rmSync(join(h.common,'tip-acceptances'),{recursive:true});
  h.git('config','--unset','core.hooksPath');
  const kept=h.read('remotes.json');
  const plain=h.cli('install-hooks',h.root);
  assert.equal(plain.code,2,plain.out);
  assert.match(plain.out,/--accept-tip/u);
  assert.equal(existsSync(join(h.common,'integration-tip.json')),false,'no tip was accepted as a first one');
  assert.equal(h.read('remotes.json'),kept);
  // Named by a person with a reason, the tip is accepted as an acceptance, not as a first install's bootstrap.
  const accepted=h.cli('install-hooks',h.root,'--accept-tip',h.git('rev-parse','develop'),'--reason','the tip record and the traces were lost, the tip was checked');
  assert.equal(accepted.code,0,accepted.out);
  const receipts=readdirSync(join(h.common,'tip-acceptances'));
  assert.equal(receipts.length,1);
  assert.doesNotMatch(receipts[0],/bootstrap/u);
  assert.match(readFileSync(join(h.common,'tip-acceptances',receipts[0]),'utf8'),/the tip record and the traces were lost/u);
});

// --- decision 35: the inventory of legacy state, and a task begun by a released 0.14.7 ------------------------------------
const releasedTag='v0.14.7';
// The repository that holds the tag and the fixture helpers. An installed copy of the package names it in LUBYANKA_SOURCE_REPO.
const sourceRepo=process.env.LUBYANKA_SOURCE_REPO ?? join(here,'..','..');
const newWorkflow=pathToFileURL(join(sourceRepo,'verification','workflow-project.mjs')).href;
// The released package, taken from its tag with `git archive`: what 0.14.7 itself writes is the state under test.
function released(t) {
  // The tag must be there: a clone without it fails these tests, it does not skip them.
  assert.equal(spawnSync('git',['rev-parse','--verify','--quiet',releasedTag+'^{commit}'],{cwd:sourceRepo}).status,0,'the tag '+releasedTag+' is not in this clone: fetch the tags (git fetch --tags)');
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-released-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const archive=spawnSync('git',['archive',releasedTag,'packages/lubyanka','verification/workflow-project.mjs'],{cwd:sourceRepo,maxBuffer:256*1024*1024});
  assert.equal(archive.status,0,String(archive.stderr));
  assert.equal(spawnSync('tar',['-x','-C',dir],{input:archive.stdout}).status,0);
  return {bin:join(dir,'packages/lubyanka/managed.mjs'),workflow:pathToFileURL(join(dir,'verification/workflow-project.mjs')).href};
}

// A repository where 0.14.7 began (and planned) an order on a branch whose settings differ from the integration tip, and this
// code continues it. `stage` is where 0.14.7 stopped: 'begin' or 'planned'.
async function releasedRepository(t,old,stage,differ) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-compat-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
  const sh=(program,args,cwd,extra={})=>{
    const r=spawnSync(program,args,{cwd,env:{...env,...extra},encoding:'utf8',timeout:300000});
    return {code:r.status,out:(r.stdout??'')+(r.stderr??''),stdout:r.stdout??''};
  };
  const root=join(dir,'repo');mkdirSync(root);
  const git=(...args)=>{ const r=sh('git',args,root); assert.equal(r.code,0,args.join(' ')+'\n'+r.out); return r.stdout.trim(); };
  const oldWorkflow=await import(old.workflow), newWorkflow_=await import(newWorkflow);
  const order='1. Return one from a.cjs.\n',next='1. Return two from b.cjs.\n';
  git('init','-q','-b','develop');
  oldWorkflow.configureWorkflow(root,old.bin,env,'native','develop',[order,next]);
  writeFileSync(join(root,'contract.md'),'fixed\n');writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');writeFileSync(join(root,'b.cjs'),'exports.value=()=>0;\n');
  git('add','.');git('commit','-qm','baseline');git('branch','main');
  // The work branch starts here; then, when `differ`, the integration branch changes a setting the branch does not have.
  git('branch','feature/x');
  if (differ) {
    const config=JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8'));
    config.reconsiderPhrases=['reconsider this'];
    writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config));
    git('commit','-qam','a setting changed on the integration branch');
  }
  assert.equal(sh(process.execPath,[old.bin,'install-hooks',root],root).code,0);
  git('switch','-q','feature/x');
  const providers=join(dir,'providers');mkdirSync(providers);
  const shim='#!'+process.execPath+String.raw`
const fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), marker='without Markdown. Do not invoke tools.\n';
const q=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length));
const file=q.scope?.write?.[0] ?? 'a.cjs', v=file==='b.cjs'?2:1;
fs.appendFileSync(CALLS,path.basename(process.argv[1])+'\n');
// A flag file turns the next worker's candidate wrong once, so that the measurement rejects it.
let wrong=false; if (!q.diff && fs.existsSync(WRONGFILE) && fs.readFileSync(WRONGFILE,'utf8')==='1') { fs.writeFileSync(WRONGFILE,'0'); wrong=true; }
let r={status:'PROPOSED',changes:[{path:file,text:'exports.value=()=>'+(wrong?9:v)+';\n'}],dissent:''};
if (q.diff) r={verdict:'PASS',category:'NONE',evidence:file+':1 - Returns as ordered.'};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`.replace('CALLS',JSON.stringify(join(dir,'provider-calls.log'))).replaceAll('WRONGFILE',JSON.stringify(join(dir,'wrong-first')));
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const providerCalls=()=>existsSync(join(dir,'provider-calls.log')) ? readFileSync(join(dir,'provider-calls.log'),'utf8').trim().split('\n').length : 0;
  const run=(...args)=>sh(process.execPath,[bin,args[0],root,...args.slice(1)],root,{PATH:providers+':'+env.PATH});
  const control=(name,text,file,value)=>{
    const d=join(dir,name);mkdirSync(d);
    const put=(n,v)=>writeFileSync(join(d,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text);put('basis.json',{contract:'contract.md'});put('intake.json',{kind:'change'});
    put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
    put('scope.json',{'TASK-01':{read:[],write:[file],snapshots:[],intentional_constraints:[]}});
    put('checks.json',{'TASK-01':{image:'native',build:['node','--check',file],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+file+"').value()}))"],expected:{value}}}});
    return d;
  };
  const first=control('control',order,'a.cjs',1);
  // What 0.14.7 itself wrote, begun by the released code before this code ever ran in the repository.
  let begun;
  if (['planned','prepared','dispatched','worked','audited','corrected'].includes(stage)) begun=oldWorkflow.approveWorkflow(root,old.bin,{...env,PATH:providers+':'+env.PATH},join(first,'orders.md'),join(first,'plan.json'));
  else begun=JSON.parse(sh(process.execPath,[old.bin,'begin',root,join(first,'orders.md')],root).stdout);
  // The ledger 0.14.7 opened: unstamped, with no settings seal.
  if (['prepared','dispatched','worked','audited','corrected'].includes(stage)) assert.equal(sh(process.execPath,[old.bin,'gosplan',root,'prepare',first],root).code,0);
  if (['dispatched','worked','audited','corrected'].includes(stage)) assert.equal(sh(process.execPath,[old.bin,'gosplan',root,'dispatch'],root).code,0);
  // A worker has run: the proposal, and for 'audited' also the measurement and the audit.
  if (stage==='corrected') writeFileSync(join(dir,'wrong-first'),'1');
  for (const step of stage==='worked' ? [['worker','run']] : stage==='audited' ? [['worker','run'],['voenpred'],['politruk']] : stage==='corrected' ? [['worker','run'],['voenpred'],['retry']] : []) {
    const done=sh(process.execPath,[old.bin,step[0],root,...step.slice(1)],root,{PATH:providers+':'+env.PATH});
    // The measurement of a wrong candidate ends in a rejection: that is what 'corrected' is made of.
    assert.ok(stage==='corrected' && step[0]==='voenpred' ? JSON.parse(done.stdout).status==='fail' : done.code===0,step.join(' ')+'\n'+done.out);
  }
  const file=join(root,'.git','lubyanka','task.json');
  const released=JSON.parse(readFileSync(file,'utf8'));
  assert.equal(released.stamp,undefined,'0.14.7 wrote no format stamp');
  assert.equal(released.base,undefined,'0.14.7 recorded no start');
  assert.equal(existsSync(join(root,'.git','lubyanka','legacy-inventory.json')),false,'this code has not run here yet');
  const approve=()=>newWorkflow_.approveIntakeFixture(root,bin,{...env,PATH:providers+':'+env.PATH},first);
  const plan=()=>{
    const c=begun.selfCritique[0],quote=c.content.trim().split('\n').find(l=>l.trim());
    writeFileSync(join(first,'plan.json'),JSON.stringify({instruction:begun.instruction,decisions:[{id:'CONTRACT',path:c.path,quote,decision:'Read contract.md',reason:'The public contract must survive the task.',falsifier:'The contract file is empty.'}]}));
    return [run('plan',join(first,'plan.json')),run('verify','plan')];
  };
  const stateOf=()=>JSON.parse(readFileSync(file,'utf8'));
  const inventory=()=>JSON.parse(readFileSync(join(root,'.git','lubyanka','legacy-inventory.json'),'utf8'));
  const ledger=()=>{
    const folder=join(root,'.git','lubyanka','gosplan'),last=readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1);
    return JSON.parse(readFileSync(join(folder,last,'ledger.json'),'utf8'));
  };
  const approveNew=folder=>newWorkflow_.approveWorkflow(root,bin,{...env,PATH:providers+':'+env.PATH},join(folder,'orders.md'),join(folder,'plan.json'));
  return {dir,root,env,sh,git,run,control,first,begun,released,approve,approveNew,plan,stateOf,inventory,ledger,next,providerCalls};
}

const legacyWarned=/경고 · 이전 판\(0\.14\.7 이하\)이 시작한 과업이라 이어 갑니다/u;
for (const [stage,differ] of [['planned',true],['begin',true],['planned',false]]) test('a task begun by the released 0.14.7 at "'+stage+'" continues under this code with a warning at every stage'+(differ ? ', also when the settings of its branch differ from the integration tip' : ', through the merge, and the next task is a new one'),async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,stage,differ);
  const warnings=[];
  const note=result=>{ try { warnings.push(...(JSON.parse(result.stdout).warnings ?? [])); } catch { /* not JSON */ } warnings.push(...result.out.split('\n').filter(line=>line.startsWith('경고 ·'))); };
  if (stage==='begin') {
    const resumed=r.run('begin',join(r.first,'orders.md'),'--resume');
    assert.equal(resumed.code,0,resumed.out);note(resumed);
    assert.match(resumed.out,legacyWarned,'begin --resume');
    if (differ) assert.match(resumed.out,/작업 브랜치의 기준 커밋이 가진 설정이 통합 기준과 다릅니다/u);
    const scanned=r.run('intake','scan',r.first);
    assert.ok([0,2].includes(scanned.code),scanned.out);note(scanned);
    assert.match(scanned.out,legacyWarned,'intake scan');
    r.approve();
    for (const step of r.plan()) assert.equal(step.code,0,step.out);
  }
  // From here both stages are the same: the order is planned.
  if (differ) {
    // Decision 44: a task 0.14.7 began, on a branch whose recorded documents differ from the integration tip's, cannot be
    // merged from that branch. It is refused before any worker runs, with the cause and the way out, and the way out works.
    const refused=r.run('execute',r.first);
    assert.equal(refused.code,1,refused.out);
    assert.match(refused.out,/병합 검증을 통과할 수 없어 워커를 돌리기 전에 멈춥니다 · 원인: 0\.14\.7이 시작한 과업이고 작업 브랜치의 lubyanka\.json가 통합 브랜치\(develop\) 끝의 것과 다릅니다/u);
    assert.match(refused.out,/다음: git switch -c <새 브랜치 이름> develop 으로 통합 브랜치 끝에서 새 브랜치를 만들고, 그 브랜치에서 같은 지시 파일로 lubyanka begin <Git 루트> <지시 파일> --resume 을 실행/u);
    assert.equal(existsSync(join(r.root,'.git','lubyanka','gosplan','000000000001')),false,'no ledger was opened and no worker ran');
    // Follow it: a new branch at the integration tip, the same order resumed there, approved and planned again.
    r.git('switch','-qc','feature/z','develop');
    const resumed=r.run('begin',join(r.first,'orders.md'),'--resume');
    assert.equal(resumed.code,0,resumed.out);
    assert.doesNotMatch(resumed.out,legacyWarned,'begun again at the tip it is a task of this version, with its start recorded');
    assert.ok(r.stateOf().base);
    const scanned=r.run('intake','scan',r.first);
    assert.ok([0,2].includes(scanned.code),scanned.out);
    r.approve();
    for (const step of r.plan()) assert.equal(step.code,0,step.out);
    const again=r.run('execute',r.first);
    assert.equal(again.code,0,again.out);
    assert.equal(JSON.parse(again.stdout).status,'done');
    assert.equal(r.run('verify','feature').code,0);
    const merge=r.run('verify','merge','feature/z');
    assert.equal(merge.code,0,merge.out);
    r.git('switch','-q','develop');
    const merged=r.sh('git',['merge','--no-ff','-qm','Merge feature/z','feature/z'],r.root);
    assert.equal(merged.code,0,merged.out);
    return;
  }
  const executed=r.run('execute',r.first);
  assert.equal(executed.code,0,executed.out);note(executed);
  const out=JSON.parse(executed.stdout);
  assert.equal(out.status,'done');
  assert.match(out.warnings.join('\n'),legacyWarned,'gosplan prepare');
  assert.match(out.warnings.join('\n'),/legacyGrace/u,'dispatch and settle: the ledger carries the proof, and every stage says so');
  // The ledger this code opened for the old task seals the integration baseline's settings and says why.
  const ledger=r.ledger(), inventory=r.inventory(), taskId=r.begun.task;
  assert.equal(ledger.settings.commit,r.git('rev-parse','develop'));
  assert.deepEqual(Object.keys(ledger.legacyGrace).sort(),['inventoryHash','task']);
  assert.equal(ledger.legacyGrace.task,taskId);
  assert.equal(ledger.legacyGrace.inventoryHash,createHashSha('sha256').update(readFileSync(join(r.root,'.git','lubyanka','legacy-inventory.json'))).digest('hex'));
  assert.ok(inventory.tasks.some(row=>row.task===taskId),'the inventory lists the task 0.14.7 began');
  const written=readFileSync(join(r.root,'.git','lubyanka','legacy-inventory.json'),'utf8');
  const feature=r.run('verify','feature');
  assert.equal(feature.code,0,feature.out);
  // The merge check names the same way out when the documents the task recorded differ from the merge candidate's (here the
  // record is changed to say so; the cause is the one the prepare refusal names).
  const taskFile=join(r.root,'.git','lubyanka','task.json'),recorded=readFileSync(taskFile,'utf8'),mutated=JSON.parse(recorded);
  const configFile=join(r.root,'lubyanka.json'),configBefore=readFileSync(configFile,'utf8');
  writeFileSync(configFile,JSON.stringify({...JSON.parse(configBefore),reconsiderPhrases:['changed on the branch']}));
  mutated.hashes['lubyanka.json']=hash(readFileSync(configFile));
  writeFileSync(taskFile,JSON.stringify(mutated));
  const unmergeable=r.run('verify','merge','feature/x');
  assert.notEqual(unmergeable.code,0,unmergeable.out);
  assert.match(unmergeable.out,/시험 후보에서 정본이나 정답지가 달라졌습니다 · lubyanka\.json · 원인: 병합 후보는 통합 브랜치\(develop\) 끝의 정본을 가지는데/u);
  assert.match(unmergeable.out,/다음: git switch -c <새 브랜치 이름> develop 으로 통합 브랜치 끝에서 새 브랜치를 만들고, 그 브랜치에서 같은 지시 파일로 lubyanka begin <Git 루트> <지시 파일> --resume 을 실행/u);
  writeFileSync(taskFile,recorded);writeFileSync(configFile,configBefore);
  const merge=r.run('verify','merge','feature/x');
  assert.equal(merge.code,0,merge.out);
  assert.match(merge.out,legacyWarned,'verify merge');
  r.git('switch','-q','develop');
  const merged=r.sh('git',['merge','--no-ff','-qm','Merge feature/x','feature/x'],r.root);
  assert.equal(merged.code,0,merged.out);
  // The next task is begun entirely by this code at the same path: it is a new task, never an old one.
  r.git('switch','-qc','feature/y');
  const second=r.control('control2','1. Return two from b.cjs.\n','b.cjs',2);
  const begun=r.approveNew(second);
  assert.equal(begun.warnings,undefined,'a new task is not a continued one');
  const fresh=r.stateOf();
  assert.notEqual(fresh.task,taskId);assert.ok(fresh.base,'a new task records where it started');assert.equal(fresh.legacyOf,undefined);
  // (b) the new task without its base is damaged, whatever its stamp says; the unstamped file 0.14.7 left at that path counts for nothing.
  const path=join(r.root,'.git','lubyanka','task.json');
  const {base:_base,...withoutBase}=fresh;
  for (const [label,edit] of [['base deleted',withoutBase],['base deleted and first set to the old marker',{...withoutBase,stamp:{...fresh.stamp,first:'pre-stamp'}}],
    ['base and stamp deleted',(({stamp:_s,...rest})=>rest)(withoutBase)]]) {
    writeFileSync(path,JSON.stringify(edit));
    for (const args of [['gosplan','prepare',second],['intake','scan',second]]) {
      const refused=r.run(...args);
      assert.equal(refused.code,1,label+' '+args.join(' ')+'\n'+refused.out);
      assert.match(refused.out,/시작 기준\(base\)이 없습니다 · 원인: .*훼손/u,label);
      assert.match(refused.out,/다음: /u);
      assert.doesNotMatch(refused.out,legacyWarned,label);
    }
    // The same damage to a resumed task: a record this version stamped is refused as damaged. A record whose stamp was deleted too
    // cannot be told from one a released version wrote after this code was installed, so begin --resume takes it over as a task
    // of this version (decision 48): its start is recorded now by the rules of a new task, and it never becomes an old task.
    const resumed=r.run('begin',join(second,'orders.md'),'--resume');
    if (label==='base and stamp deleted') {
      assert.equal(resumed.code,0,label+'\n'+resumed.out);
      assert.doesNotMatch(resumed.out,legacyWarned,label+': no old-task excuse');
      assert.match(resumed.out,/이 판의 새 과업으로 이어받았습니다/u);
      assert.ok(r.stateOf().base,'its start is recorded now');
    } else {
      assert.equal(resumed.code,1,label+'\n'+resumed.out);
      assert.match(resumed.out,/시작 기준\(base\)이 없습니다/u);
    }
  }
  writeFileSync(path,JSON.stringify(fresh));
  // (c) the inventory was written once: later runs, new tasks and a new ledger left it byte for byte as the first run made it.
  assert.equal(readFileSync(join(r.root,'.git','lubyanka','legacy-inventory.json'),'utf8'),written);
  assert.ok(warnings.length>0);
});

test('a ledger the released 0.14.7 opened continues under this code: every revision written for it records the grace, and each stage warns',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'prepared',false);
  const folder=join(r.root,'.git','lubyanka','gosplan');
  const opened=JSON.parse(readFileSync(join(folder,'000000000001','ledger.json'),'utf8'));
  assert.equal(opened.stamp,undefined,'0.14.7 stamped nothing');
  assert.equal(opened.settings,undefined,'0.14.7 sealed no settings');
  const executed=r.run('execute');
  assert.equal(executed.code,0,executed.out);
  const out=JSON.parse(executed.stdout);
  assert.equal(out.status,'done');
  assert.match(out.warnings.join('\n'),/이전 판\(0\.14\.7 이하\)이 시작한 과업이라 이어 갑니다 · 원장 · 설정 봉인 없음/u);
  const inventoryBytes=readFileSync(join(r.root,'.git','lubyanka','legacy-inventory.json'));
  const inventoryHash=createHashSha('sha256').update(inventoryBytes).digest('hex');
  const revisions=readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort();
  assert.ok(revisions.length>2);
  assert.deepEqual(JSON.parse(readFileSync(join(folder,revisions[0],'ledger.json'),'utf8')),opened,'the ledger 0.14.7 wrote is left as it was');
  const later=JSON.parse(readFileSync(join(folder,revisions.at(-1),'ledger.json'),'utf8'));
  assert.equal(later.settings,undefined,'a continued ledger is not given a seal it never had');
  assert.deepEqual(later.legacyGrace,{campaign:opened.campaign,inventoryHash});
  assert.ok(r.inventory().ledgers.some(row=>row.campaign===opened.campaign),'the inventory lists the campaign');
  assert.equal(later.stamp.first,'pre-stamp','information only: the unstamped first writer of this campaign is remembered');
});

// Decision 47: a ledger the released 0.14.7 opened (prepared, and separately dispatched) on a branch whose settings differ from the
// integration tip is refused before any worker runs, and the way out it names ends in a merge that passes.
for (const stage of ['prepared','dispatched']) test('a ledger the released 0.14.7 opened ('+stage+') on a branch whose settings differ is refused before a worker runs; the stated way out reaches a merge that passes',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,stage,true);
  assert.equal(r.ledger().settings,undefined,'0.14.7 opened this ledger');
  const state=()=>{ const task=r.ledger().tasks[0]; return {state:task.state,worker:task.worker?.status}; };
  const before=state();
  const refused=r.run('execute',r.first);
  assert.equal(refused.code,1,refused.out);
  assert.match(refused.out,/병합 검증을 통과할 수 없어 워커를 돌리기 전에 멈춥니다 · 원인: 0\.14\.7이 시작한 과업이고 작업 브랜치의 lubyanka\.json가 통합 브랜치\(develop\) 끝의 것과 다릅니다/u);
  assert.match(refused.out,/다음: git switch -c <새 브랜치 이름> develop 으로 통합 브랜치 끝에서 새 브랜치를 만들고, 그 브랜치에서 같은 지시 파일로 lubyanka begin <Git 루트> <지시 파일> --resume 을 실행/u);
  assert.doesNotMatch(refused.out,/설정이 달라도 이어 갑니다/u,'it does not say it goes on');
  assert.equal(r.providerCalls(),0,'no worker, measurement or audit was asked a provider');
  assert.deepEqual(state(),before,'the task did not move');
  // The dispatch of the ledger gives the same refusal, with the same next step.
  if (stage==='prepared') {
    const dispatched=r.run('gosplan','dispatch');
    assert.equal(dispatched.code,1,dispatched.out);
    assert.match(dispatched.out,/병합 검증을 통과할 수 없어 워커를 돌리기 전에 멈춥니다/u);
    assert.match(dispatched.out,/다음: git switch -c <새 브랜치 이름> develop/u);
    assert.equal(r.providerCalls(),0);
  }
  // Follow the commands it names.
  r.git('switch','-qc','feature/z','develop');
  const resumed=r.run('begin',join(r.first,'orders.md'),'--resume');
  assert.equal(resumed.code,0,resumed.out);
  assert.doesNotMatch(resumed.out,legacyWarned);
  assert.ok(r.stateOf().base);
  assert.ok([0,2].includes(r.run('intake','scan',r.first).code));
  r.approve();
  for (const step of r.plan()) assert.equal(step.code,0,step.out);
  const again=r.run('execute',r.first);
  assert.equal(again.code,0,again.out);
  assert.equal(JSON.parse(again.stdout).status,'done');
  assert.equal(r.run('verify','feature').code,0);
  const merge=r.run('verify','merge','feature/z');
  assert.equal(merge.code,0,merge.out);
  r.git('switch','-q','develop');
  const merged=r.sh('git',['merge','--no-ff','-qm','Merge feature/z','feature/z'],r.root);
  assert.equal(merged.code,0,merged.out);
});

// Decision 52: a ledger the released 0.14.7 opened that a worker has already run in is not refused before the worker: it goes on to
// its end with the legacy warning, and the refusal of verify merge names the way out, which reaches a merge that passes.
for (const stage of ['worked','audited']) test('a ledger the released 0.14.7 opened ('+stage+', a worker has run) on a branch whose settings differ goes on to the end; the refusal of verify merge names the way out and it reaches a passing merge',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,stage,true);
  assert.equal(r.ledger().settings,undefined,'0.14.7 opened this ledger');
  assert.ok(r.ledger().tasks[0].worker,'a worker ran');
  const done=r.run('execute',r.first);
  assert.equal(done.code,0,done.out);
  assert.doesNotMatch(done.out,/워커를 돌리기 전에 멈춥니다/u);
  assert.equal(JSON.parse(done.stdout).status,'done');
  assert.match(JSON.parse(done.stdout).warnings.join('\n'),/설정이 달라도 이어 갑니다/u);
  assert.equal(r.run('verify','feature').code,0);
  const refused=r.run('verify','merge','feature/x');
  assert.equal(refused.code,1,refused.out);
  assert.match(refused.out,/다음: git switch -c <새 브랜치 이름> develop 으로 통합 브랜치 끝에서 새 브랜치를 만들고, 그 브랜치에서 같은 지시 파일로 lubyanka begin <Git 루트> <지시 파일> --resume 을 실행/u);
  r.git('switch','-qc','feature/z','develop');
  const resumed=r.run('begin',join(r.first,'orders.md'),'--resume');
  assert.equal(resumed.code,0,resumed.out);
  r.approve();
  for (const step of r.plan()) assert.equal(step.code,0,step.out);
  const again=r.run('execute',r.first);
  assert.equal(again.code,0,again.out);
  assert.equal(JSON.parse(again.stdout).status,'done');
  assert.equal(r.run('verify','feature').code,0);
  const merge=r.run('verify','merge','feature/z');
  assert.equal(merge.code,0,merge.out);
  r.git('switch','-q','develop');
  assert.equal(r.sh('git',['merge','--no-ff','-qm','Merge feature/z','feature/z'],r.root).code,0);
});

// Decision 63: where 0.14.7 ran a worker and corrected its candidate, the record of the worker is gone but the history shows it ran:
// the refusal does not say "before the worker", and its way out reaches a merge that passes.
test('a ledger the released 0.14.7 opened, whose worker ran and whose candidate was corrected, is refused before the next worker, not "before the worker"; the way out reaches a merge',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'corrected',true);
  const task=r.ledger().tasks[0];
  assert.equal(task.worker,undefined,'the run was cleared by the correction');
  assert.deepEqual((task.decisions ?? []).map(row=>row.action),['CORRECT']);
  const refused=r.run('execute',r.first);
  assert.equal(refused.code,1,refused.out);
  assert.match(refused.out,/병합 검증을 통과할 수 없어 다음 워커를 돌리기 전에 멈춥니다 · 원인: 0\.14\.7이 시작한 과업이고/u);
  assert.doesNotMatch(refused.out,/없어 워커를 돌리기 전에 멈춥니다/u);
  r.git('switch','-qc','feature/z','develop');
  const resumed=r.run('begin',join(r.first,'orders.md'),'--resume');
  assert.equal(resumed.code,0,resumed.out);
  r.approve();
  for (const step of r.plan()) assert.equal(step.code,0,step.out);
  const again=r.run('execute',r.first);
  assert.equal(again.code,0,again.out);
  assert.equal(JSON.parse(again.stdout).status,'done');
  assert.equal(r.run('verify','feature').code,0);
  assert.equal(r.run('verify','merge','feature/z').code,0);
});

test('the inventory is written once by the first run, lists what stood there, and is never rewritten; a repository with no state gets an empty one',async t=>{
  const h=host(t);
  const path=join(h.common,'legacy-inventory.json');
  const first=JSON.parse(readFileSync(path,'utf8'));
  assert.deepEqual([first.stamp.kind,first.tasks,first.ledgers],['legacy-inventory',[],[]],'nothing stood there');
  assert.equal(first.snapshot.version,packageVersionOf);
  assert.match(first.snapshot.at,/^\d{4}-\d\d-\d\dT/u);
  const bytes=readFileSync(path,'utf8');
  // State that appears later is not listed, and a command that runs again does not take a new snapshot.
  assert.equal(h.cli('begin',h.root,h.order).code,0);
  assert.ok(JSON.parse(h.read('task.json')).task);
  assert.equal(h.cli('install-hooks',h.root).code,0);
  assert.equal(readFileSync(path,'utf8'),bytes,'never rewritten');
  // An inventory that cannot be read lists nothing and is not repaired by a later run.
  writeFileSync(path,'{');
  const state=JSON.parse(h.read('task.json'));
  const {base:_b,...damaged}=state;
  writeFileSync(join(h.common,'task.json'),JSON.stringify(damaged));
  const refused=h.cli('intake',h.root,'scan',join(h.dir));
  assert.notEqual(refused.code,0);
  assert.match(refused.out,/legacy-inventory\.json/u);
  assert.equal(readFileSync(path,'utf8'),'{','a run does not repair the inventory');
});

// --- the warnings of execute reach the session (decision 35, F-8) --------------------------------------------------------------
const sessionEntry=fileURLToPath(new URL('./session.mjs',import.meta.url));
test('a stage that refuses after another warned still prints the warnings, in the output of execute',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'planned',false);
  // The branch moves after the order was approved: prepare has warned about the old task, and then refuses.
  r.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','the branch moved');
  const refused=r.run('execute',r.first);
  assert.equal(refused.code,1,refused.out);
  assert.match(refused.out,/예심 기준 커밋이 이동했습니다/u,'the refusal itself');
  assert.match(refused.out,legacyWarned,'the warning of the stage before it');
});

test('the Stop hook that runs execute keeps its warnings with the submission and puts them in its refusal',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'planned',false);
  const taskId=r.stateOf().task;
  const sessionId='session-under-test', session=createHashSha('sha256').update(sessionId).digest('hex');
  const dir=join(r.root,'.git','lubyanka','sessions',session);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'prompt.json'),JSON.stringify({prompt:r.begun.instruction,submission:'submission-1'}));
  writeFileSync(join(dir,'owner.json'),JSON.stringify({task:taskId}));
  cpSync(r.first,join(dir,taskId),{recursive:true});
  const stopped=spawnSync(process.execPath,[sessionEntry,'hook',r.root],{cwd:r.root,encoding:'utf8',timeout:300000,
    env:{...r.env,PATH:join(r.dir,'providers')+':'+r.env.PATH},input:JSON.stringify({hook_event_name:'Stop',session_id:sessionId,cwd:r.root})});
  assert.equal(stopped.status,0,stopped.stderr);
  const decision=JSON.parse(stopped.stdout);
  assert.equal(decision.decision,'block');
  assert.match(decision.reason,/Warnings of this run: /u);
  assert.match(decision.reason,legacyWarned);
  assert.match(decision.reason,/legacyGrace/u);
  const saved=JSON.parse(readFileSync(join(dir,'warnings.json'),'utf8'));
  assert.equal(saved.submission,'submission-1');
  assert.match(saved.warnings.join('\n'),legacyWarned);
  // The ledger was settled by that execute: the order is done and the old task carried through it.
  assert.equal(r.ledger().tasks[0].state,'DONE');
});

test('sessionOutcome returns the warnings kept for the submission it answers, and none kept for another',async t=>{
  const h=host(t);
  const {sessionOutcome}=await import(pathToFileURL(sessionEntry).href);
  const session=createHashSha('sha256').update('outcome-session').digest('hex');
  const dir=join(h.common,'sessions',session);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'prompt.json'),JSON.stringify({prompt:'x',submission:'s1',cancelError:'the cancel order was incomplete'}));
  assert.deepEqual(await sessionOutcome(h.root,session),{status:'input_required',reason:'the cancel order was incomplete',submission:'s1'});
  writeFileSync(join(dir,'warnings.json'),JSON.stringify({submission:'s1',warnings:['경고 · a']}));
  assert.deepEqual((await sessionOutcome(h.root,session)).warnings,['경고 · a']);
  writeFileSync(join(dir,'warnings.json'),JSON.stringify({submission:'s0',warnings:['경고 · old']}));
  assert.equal((await sessionOutcome(h.root,session)).warnings,undefined,'warnings of an earlier submission are not this one\'s');
});

// --- a provider that cannot give the second opinion (decisions 40 and 41), through the real Stop hook ----------------------
// A repository whose order this code planned. codex answers with no change; claude answers as the file `claude-mode` says
// ('quota', 'overload', 'login' or 'ok'), or is not installed when its stand-in is taken away.
async function providerRepository(t,options={}) {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-provider-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
  const providers=join(dir,'providers');mkdirSync(providers);
  const calls=join(dir,'calls.log'),mode=join(dir,'claude-mode'),codexMode=join(dir,'codex-mode');
  writeFileSync(mode,'quota');writeFileSync(codexMode,'ok');
  const shim='#!'+process.execPath+String.raw`
const fs=require('node:fs'),path=require('node:path');
const named=path.basename(process.argv[1]);
const raw=fs.readFileSync(0,'utf8'), marker='without Markdown. Do not invoke tools.\n';
let q={}; try { q=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length)); } catch {}
fs.appendFileSync(CALLS, named+(q.diff?' inspect':q.claim?' review':' work')+'\n');
const state=fs.readFileSync(MODE,'utf8');
const at=Math.max(process.argv.indexOf('--model'),process.argv.indexOf('-m')), used=at>=0?process.argv[at+1]:'default';
fs.appendFileSync(MODELS, named+':'+used+'\n');
const refuse=text=>{ console.log(JSON.stringify(named==='claude' ? {is_error:true,result:text} : {type:'error',message:text})); process.exit(1); };
const answer=r=>{ if(named==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)})); else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');} process.exit(0); };
const proposal={status:'PROPOSED',changes:[{path:'a.cjs',text:'exports.value=()=>1;\n'}],dissent:''};
const abortClaim={status:'ABORT',abort_reason:'UNDER_SCOPED',blocking_coord:'a.cjs:1',minimal_proof:'the scope does not reach what the order needs'};
const cstate=named==='codex' ? fs.readFileSync(CODEXMODE,'utf8') : undefined, mine=named==='codex' ? cstate : state, working=!q.diff && !q.claim;
const spin=ms=>{ const t=Date.now(); while (Date.now()-t<ms) {} };
// 'hang': a provider that does not answer. 'slow-tools': every turn takes a while and asks for one more read.
// 'outside': the final answer writes a file the task has no right to write.
const hung=/^hang(?::(\d+))?$/u.exec(mine);
if (hung && working) { spin(Number(hung[1] ?? 20000)); answer(proposal); }
// 'hang-after:N': N quick turns that ask for one more read, then a call that does not return.
const after=/^hang-after:(\d+)$/u.exec(mine);
if (after && working) { if ((q.exchanges?.length ?? 0)<+after[1]) answer({status:'TOOLS',calls:[{tool:'read',path:'a.cjs'}]}); spin(20000); answer(proposal); }
// 'slow-to:N': the first call returns N ms before the run's own time ends, by the run's own clock (the reservation the ledger holds), so the
// time the call took does not depend on how fast the host started the process.
const slowTo=/^slow-to:(\d+)$/u.exec(mine);
if (slowTo && working) {
  let until=Date.now()+2900;
  try {
    const folder=path.join(LUBYREPO,'.git','lubyanka','gosplan'),last=fs.readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1);
    const worker=JSON.parse(fs.readFileSync(path.join(folder,last,'ledger.json'),'utf8')).tasks[0].worker;
    until=worker.reservedAt+worker.limits.wall_clock_timeout-Number(slowTo[1]);
  } catch { /* the fixed delay stands */ }
  while (Date.now()<until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
  answer({status:'TOOLS',calls:[{tool:'read',path:'a.cjs'}]});
}
const slow=/^slow-tools(?::(\d+))?$/u.exec(mine);
if (slow && working) { spin(Number(slow[1] ?? 400)); answer({status:'TOOLS',calls:[{tool:'read',path:'a.cjs'}]}); }
// 'hang-inspect' and 'hang-review': the audit and the abort review of this provider do not come back.
const hungInspect=/^hang-inspect(?::(\d+))?$/u.exec(mine);
if (hungInspect && q.diff) { spin(Number(hungInspect[1] ?? 20000)); answer({verdict:'PASS',category:'NONE',evidence:'a.cjs:1 - Returns as ordered.'}); }
if (mine==='hang-review' && q.claim) { spin(20000); answer({verdict:'FAKE_ABORT',coord:q.claim.blocking_coord,evidence:'a.cjs:1 - the scope reaches it'}); }
if (mine==='outside' && working) answer({status:'PROPOSED',changes:[{path:'contract.md',text:'changed\n'}],dissent:''});
if (mine==='quota-then-unknown-model') refuse(used==='default' ? "You've hit your usage limit" : "There's an issue with the selected model ("+used+"). It may not exist or you may not have access to it.");
if (named==='codex') {
  const inspect=Boolean(q.diff), claim=Boolean(q.claim), exchanges=q.exchanges?.length ?? 0;
  if (cstate==='login') refuse('Not logged in · Please run /login');
  if (cstate==='quota') refuse("You've hit your usage limit");
  if (cstate==='login-inspect' && inspect) refuse('Not logged in · Please run /login');
  if (cstate==='quota-inspect' && inspect) refuse("You've hit your usage limit");
  const late=/^tools:(\d+):quota$/u.exec(cstate);
  if (late && !inspect && !claim) {
    // The default model reads the files K times and is then at its quota; any other model reads them K times too and then answers.
    if (exchanges<+late[1]) answer({status:'TOOLS',calls:[{tool:'read',path:'a.cjs'}]});
    if (used==='default') refuse("You've hit your usage limit");
    answer(proposal);
  }
  if (cstate==='propose' && !inspect && !claim) answer(proposal);
  if (cstate==='abort' && !inspect && !claim) answer(abortClaim);
}
if (named==='claude' && state==='quota') refuse("You've hit your usage limit");
if (named==='claude' && state==='default-quota' && used==='default') refuse("You've hit your usage limit");
if (named==='claude' && state==='overload') refuse('server overloaded');
if (named==='claude' && state==='login') refuse('Not logged in · Please run /login');
let r={status:'PROPOSED',changes:[],dissent:''};
if (named==='claude') r={status:'PROPOSED',changes:[{path:'a.cjs',text:'exports.value=()=>1;\n'}],dissent:''};
if (q.diff) r={verdict:'PASS',category:'NONE',evidence:'a.cjs:1 - Returns as ordered.'};
if (q.claim) r={verdict:'FAKE_ABORT',coord:q.claim.blocking_coord,evidence:'a.cjs:1 - the scope reaches it'};
answer(r);
`.replace('LUBYREPO',JSON.stringify(join(dir,'repo'))).replace('CALLS',JSON.stringify(calls)).replace('MODELS',JSON.stringify(join(dir,'models.log'))).replace('CODEXMODE',JSON.stringify(codexMode)).replace('MODE',JSON.stringify(mode));
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const pathWith=()=>providers+':'+env.PATH;
    const sh=(program,args,cwd,extra={},input)=>{
    const r=spawnSync(program,args,{cwd,env:{...env,PATH:pathWith(),...extra},encoding:'utf8',timeout:300000,input});
    return {code:r.status,out:(r.stdout??'')+(r.stderr??''),stdout:r.stdout??''};
  };
  const root=join(dir,'repo');mkdirSync(root);
  const git=(...args)=>{ const r=sh('git',args,root); assert.equal(r.code,0,args.join(' ')+'\n'+r.out); return r.stdout.trim(); };
  const workflow=await import(newWorkflow);
  git('init','-q','-b','develop');
  const order='1. Return one from a.cjs.\n', otherOrder='1. Return one from a.cjs, worded another way.\n';
  workflow.configureWorkflow(root,bin,env,'native','develop',[order,otherOrder]);
  if (options.config) writeFileSync(join(root,'lubyanka.json'),JSON.stringify({...JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8')),...options.config}));
  writeFileSync(join(root,'contract.md'),'fixed\n');writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');
  git('add','.');git('commit','-qm','baseline');git('branch','main');
  assert.equal(sh(process.execPath,[bin,'install-hooks',root],root).code,0);
  git('switch','-qc','feature/x');
  const control=join(dir,'control');mkdirSync(control);
  const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
  put('orders.md',order);put('basis.json',{contract:'contract.md'});put('intake.json',{kind:'change'});
  put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  put('scope.json',{'TASK-01':{read:[],write:['a.cjs'],snapshots:[],intentional_constraints:[]}});
  put('checks.json',{'TASK-01':{image:'native',build:['node','--check','a.cjs'],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./a.cjs').value()}))"],expected:{value:1}}}});
  const begun=workflow.approveWorkflow(root,bin,{...env,PATH:pathWith()},join(control,'orders.md'),join(control,'plan.json'));
  const cli=(...args)=>sh(process.execPath,[bin,args[0],root,...args.slice(1)],root);
  const cliOn=(onPath,...args)=>sh(process.execPath,[bin,args[0],root,...args.slice(1)],root,{PATH:onPath});
  const ledger=()=>{
    const folder=join(root,'.git','lubyanka','gosplan'),last=readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1);
    return JSON.parse(readFileSync(join(folder,last,'ledger.json'),'utf8'));
  };
  const providerCalls=()=>existsSync(calls)?readFileSync(calls,'utf8').trim().split('\n').length:0;
  const setClaude=state=>writeFileSync(mode,state);
  const setCodex=state=>writeFileSync(codexMode,state);
  // The session of that task, and a real Stop hook of it.
  const sessionId='session-provider-'+dir.slice(-6),session=createHashSha('sha256').update(sessionId).digest('hex');
  const sessionDirectory=join(root,'.git','lubyanka','sessions',session);
  mkdirSync(sessionDirectory,{recursive:true});
  writeFileSync(join(sessionDirectory,'prompt.json'),JSON.stringify({prompt:begun.instruction,submission:'submission-1'}));
  writeFileSync(join(sessionDirectory,'owner.json'),JSON.stringify({task:begun.task}));
  cpSync(control,join(sessionDirectory,begun.task),{recursive:true});
  const stop=(onPath=pathWith())=>{
    const r=spawnSync(process.execPath,[sessionEntry,'hook',root],{cwd:root,encoding:'utf8',timeout:300000,env:{...env,PATH:onPath},
      input:JSON.stringify({hook_event_name:'Stop',session_id:sessionId,cwd:root})});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  const without=name=>{
    // Only the other provider, node and git are on this path: the command `name` is not installed.
    const folder=join(dir,'without-'+name);mkdirSync(folder,{recursive:true});writeFileSync(join(folder,name==='claude'?'codex':'claude'),shim,{mode:0o755});
    for (const place of ['/usr/bin','/bin']) for (const entry of readdirSync(place)) { try { symlinkSync(join(place,entry),join(folder,entry)); } catch { /* the first one found stays */ } }
    try { symlinkSync(process.execPath,join(folder,'node')); } catch { /* a node already on the system path */ }
    return folder;
  };
  const withoutClaude=()=>{
    // Only codex, node and git are on this path: the command `claude` is not installed.
    const folder=join(dir,'without');mkdirSync(folder,{recursive:true});writeFileSync(join(folder,'codex'),shim,{mode:0o755});
    for (const place of ['/usr/bin','/bin']) for (const name of readdirSync(place)) { try { symlinkSync(join(place,name),join(folder,name)); } catch { /* the first one found stays */ } }
    try { symlinkSync(process.execPath,join(folder,'node')); } catch { /* a node already on the system path */ }
    return folder;
  };
  const models=()=>existsSync(join(dir,'models.log'))?readFileSync(join(dir,'models.log'),'utf8').trim().split('\n'):[];
  // What a person does when a refusal says so: an administrator changes a setting on the integration branch (the hooks are off for
  // that commit and install-hooks takes the new tip), a new branch is made at the tip, and the order begins there.
  const raiseSetting=change=>{
    git('switch','-q','develop');
    const config=JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8'));
    change(config);
    writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config,null,2));
    git('-c','core.hooksPath=/dev/null','commit','-qam','change a setting');
    let installed=sh(process.execPath,[bin,'install-hooks',root],root);
    if (installed.code!==0) installed=sh(process.execPath,[bin,'install-hooks',root,'--accept-tip',git('rev-parse','develop'),'--reason','the administrator changed a setting'],root);
    assert.equal(installed.code,0,installed.out);
  };
  // The order of the branch it began on, begun there again after another order began elsewhere: its begin, approvals and plan.
  const resume=()=>workflow.approveWorkflow(root,bin,{...env,PATH:pathWith()},join(control,'orders.md'),join(control,'plan.json'));
  const beginOn=(branch,folder=control)=>{
    git('switch','-qc',branch,'develop');
    return workflow.approveWorkflow(root,bin,{...env,PATH:pathWith()},join(folder,'orders.md'),join(folder,'plan.json'));
  };
  // The order of another folder begun on the branch that is checked out now (no new branch), with its approvals and plan.
  const beginHere=(folder,plan='plan-here.json')=>workflow.approveWorkflow(root,bin,{...env,PATH:pathWith()},join(folder,'orders.md'),join(dir,plan));
  // A linked worktree of the repository on a new branch at the integration tip, the folder's order begun there.
  const inWorktree=(branch,folder=control)=>{
    const slug=branch.replace(/\W/gu,'-'),wt=join(dir,'wt-'+slug);
    git('worktree','add','-q','-b',branch,wt,'develop');
    assert.equal(sh(process.execPath,[bin,'install-hooks',wt],wt).code,0);
    workflow.approveWorkflow(wt,bin,{...env,PATH:pathWith()},join(folder,'orders.md'),join(dir,'plan-'+slug+'.json'));
    return {path:wt,cli:(...args)=>sh(process.execPath,[bin,args[0],wt,...args.slice(1)],wt)};
  };
  // A command that runs in the background: the repository can be acted on while it runs.
  const spawned=(...args)=>{
    const child=spawn(process.execPath,[bin,args[0],root,...args.slice(1)],{cwd:root,env:{...env,PATH:pathWith()}});
    let out='';child.stdout.on('data',c=>{ out+=c; });child.stderr.on('data',c=>{ out+=c; });
    return new Promise(resolve=>child.once('close',code=>resolve({code,out})));
  };
  // The same files with another order, for a second order that is not the first one continued.
  const otherControl=()=>{
    const folder=join(dir,'control-other');mkdirSync(folder,{recursive:true});
    for (const name of ['basis.json','intake.json','gost.json','scope.json','checks.json']) cpSync(join(control,name),join(folder,name));
    writeFileSync(join(folder,'orders.md'),otherOrder);
    return folder;
  };
  return {dir,root,models,raiseSetting,beginOn,beginHere,inWorktree,spawned,resume,otherControl,otherOrder,defaultPath:pathWith(),session,sessionDirectory,control,begun,cli,cliOn,ledger,providerCalls,callLog:()=>existsSync(calls)?readFileSync(calls,'utf8').trim().split('\n'):[],setClaude,setCodex,stop,withoutClaude,without,git,pathWith};
}

test('the Stop hook ends the turn on a wait for the other provider: no refusal, no new worker run, the reason in the outcome and the message',async t=>{
  const r=await providerRepository(t);
  const {sessionOutcome}=await import(pathToFileURL(sessionEntry).href);
  const first=r.stop();
  assert.equal(first.decision,undefined,'a wait is not a halt to refuse');
  assert.match(first.systemMessage,/둘째 의견을 받지 못했습니다/u,'the reason reaches the user');
  assert.match(first.systemMessage,/대기/u);
  const callsAfterFirst=r.providerCalls();
  assert.ok(callsAfterFirst>0,'the first stop ran the worker');
  for (let round=2;round<=5;round++) {
    const again=r.stop();
    assert.equal(again.decision,undefined,'stop '+round+' is released');
    assert.match(again.systemMessage,/둘째 의견을 받지 못했습니다/u);
    assert.equal(r.providerCalls(),callsAfterFirst,'stop '+round+' called no provider');
  }
  const task=r.ledger().tasks[0];
  assert.equal(task.state,'IN_PROGRESS');assert.equal(task.attempt,1,'no attempt spent');assert.deepEqual(task.decisions??[],[]);
  assert.match(task.waiting.reason,/둘째 의견을 받지 못했습니다/u);
  assert.ok(Date.parse(task.waiting.since),'the wait records when it began');
  const outcome=await sessionOutcome(r.root,r.session);
  assert.equal(outcome.status,'waiting');assert.match(outcome.reason,/둘째 의견을 받지 못했습니다/u);assert.equal(outcome.since,task.waiting.since);
  assert.match(outcome.waited,/대기/u);
  // `recover` has nothing to recover from a wait and says why and what to do instead.
  const recovered=r.cli('recover');
  assert.equal(recovered.code,1,recovered.out);
  assert.match(recovered.out,/회수할 실행 예약이 없습니다 · 원인: 과업 .*다른 제공자의 응답을 기다리는 중이고/u);
  assert.match(recovered.out,/다음: execute를 다시 실행해 이어 가세요/u);
  // The command line says how long it has waited, and does not hide the cause.
  const explicit=r.cli('execute',r.control);
  assert.equal(explicit.code,2,explicit.out);
  assert.match(JSON.parse(explicit.stdout).reason,/부터 |방금 대기를 시작했습니다/u);
  assert.equal(r.ledger().tasks[0].waiting.since,task.waiting.since,'a wait that goes on keeps its first start');
  // Only an explicit execute resumes it, and it completes once the provider is back.
  r.setClaude('ok');
  const done=r.cli('execute',r.control);
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  assert.equal(r.ledger().tasks[0].waiting,undefined,'the wait is over');
});

test('a worker whose default claude model is at its quota is answered by the next model, and the ledger records which model answered and why it moved',async t=>{
  const r=await providerRepository(t);
  r.setClaude('default-quota');
  const done=r.cli('execute',r.control);
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  assert.deepEqual([...new Set(r.models())].sort(),['claude:claude-opus-5-5','claude:default','codex:default']);
  const task=r.ledger().tasks[0];
  assert.equal(task.attempt,1,'a model move spends no attempt');
  const text=JSON.stringify(r.ledger());
  const found=[];
  (function walk(value){ if (value && typeof value==='object') { if (value.calls) found.push(...value.calls); Object.values(value).forEach(walk); } })(r.ledger());
  const opus=found.find(call=>call.provider==='claude' && call.model==='claude-opus-5-5');
  assert.ok(opus,'a call record names the model: '+text.slice(0,600));
  assert.equal(opus.movedFrom,'default');assert.equal(opus.moveReason,'quota');
  assert.ok(found.some(call=>call.provider==='claude' && call.model==='default'));
  assert.ok(found.some(call=>call.provider==='codex' && call.model==='default'));
});

test('a user\'s next instruction resumes a waiting task: the Stop hook of the new submission asks the providers again',async t=>{
  const r=await providerRepository(t);
  assert.equal(r.stop().decision,undefined);
  const before=r.providerCalls();
  r.setClaude('ok');
  writeFileSync(join(r.sessionDirectory,'prompt.json'),JSON.stringify({prompt:r.begun.instruction,submission:'submission-2'}));
  const resumed=r.stop();
  // The worker ran again and the task is done; the hook then asks the session for its verification, as it does after any execute.
  assert.notEqual(resumed.systemMessage?.includes('대기'),true,'no longer a wait');
  assert.ok(r.providerCalls()>before,'the next instruction ran the worker again');
  assert.equal(r.ledger().tasks[0].state,'DONE');
});

for (const [label,prepare,cause,class_] of [
  ['an overloaded provider','overload',/둘째 의견을 받지 못했습니다/u,'waiting'],
  ['a provider that is not installed','missing',/설치되어 있지 않습니다/u,'refused'],
  ['a provider whose login is gone','login',/로그인이 풀렸습니다/u,'refused']]) test(label+(class_==='waiting' ? ' is a wait' : ' is a refusal with its cause, not a wait, and no attempt is spent'),async t=>{
  const r=await providerRepository(t);
  const onPath=prepare==='missing' ? r.withoutClaude() : undefined;
  if (prepare!=='missing') r.setClaude(prepare);
  const first=r.stop(onPath);
  assert.equal(first.decision,undefined,'the turn ends either way');
  assert.match(first.systemMessage,cause,'the user is told the cause');
  const calls=r.providerCalls();
  assert.equal(r.stop(onPath).decision,undefined);assert.equal(r.providerCalls(),calls,'a second stop calls no provider');
  const task=r.ledger().tasks[0];
  assert.equal(task.attempt,1,'no attempt spent');assert.deepEqual(task.decisions??[],[]);assert.equal(task.state,'IN_PROGRESS');
  if (class_==='waiting') { assert.ok(task.waiting);assert.equal(task.providerRefusal,undefined); }
  else {
    assert.equal(task.waiting,undefined,'not a wait');assert.match(task.providerRefusal.reason,cause);
    assert.match(first.systemMessage,/사용자에게 이 사실을 알려야 합니다|다음: /u);
    // The command line refuses the same way, in its own output, and spends no attempt either.
    const explicit=r.cliOn(onPath ?? r.defaultPath,'execute',r.control);
    assert.equal(explicit.code,2,explicit.out);
    const said=JSON.parse(explicit.stdout);
    assert.match(said.reason,cause);assert.ok(said.refused);assert.equal(said.waiting,undefined);
    assert.equal(r.ledger().tasks[0].attempt,1);
  }
});

// --- decisions 49, 50 and 51 through the real execute: a lost login or a missing command never moves a call; a quota everywhere
// is a wait; a move inside a worker run starts with a fresh budget of turns ----------------------------------------------------
const nothingAgainstTheWorker=(r,said)=>{
  const task=r.ledger().tasks[0];
  assert.equal(task.attempt,1,'no attempt spent');
  assert.deepEqual((task.decisions??[]).map(row=>row.action),[],'nothing is recorded against the worker');
  assert.notEqual(task.state,'QUARANTINED',JSON.stringify(said));
  assert.equal(task.halt_proof,undefined);
  return task;
};
const executed=(r,onPath=r.defaultPath)=>{ const out=r.cliOn(onPath,'execute',r.control); let said={}; try { said=JSON.parse(out.stdout); } catch { /* not JSON */ } return {out,said}; };

test('first assignment: a lost login or a missing command of the first provider is a refusal with its cause; the other provider is not asked and no attempt is spent',async t=>{
  for (const kind of ['login','missing']) {
    const r=await providerRepository(t);
    if (kind==='login') r.setCodex('login');
    const {out,said}=executed(r,kind==='missing' ? r.without('codex') : r.defaultPath);
    assert.equal(out.code,2,kind+'\n'+out.out);
    assert.ok(said.refused,out.out);assert.equal(said.waiting,undefined);
    assert.match(said.reason,/^첫 배정을 마칠 수 없습니다 · 원인: /u);
    assert.match(said.reason,kind==='login' ? /codex 로그인이 풀렸습니다/u : /codex 명령을 실행할 수 없습니다\(설치되어 있지 않습니다\)/u);
    assert.match(said.reason,/사용자에게 이 사실을 알려야 합니다/u);
    assert.match(said.reason,/execute를 다시 실행하세요/u);
    assert.equal(r.callLog().some(row=>row.startsWith('claude')),false,'claude was not asked');
    assert.match(nothingAgainstTheWorker(r,said).providerRefusal.reason,/첫 배정/u);
    // Once the provider is back the same command goes on.
    r.setCodex('propose');r.setClaude('ok');
    const done=executed(r);
    assert.equal(done.out.code,0,done.out.out);
  }
});

test('first assignment: the first provider at its quota and the second with a lost login is a refusal naming the second; its next model is not asked',async t=>{
  const r=await providerRepository(t);
  r.setCodex('quota');r.setClaude('login');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.refused,out.out);
  assert.match(said.reason,/claude 로그인이 풀렸습니다/u);
  assert.equal(r.callLog().filter(row=>row.startsWith('claude')).length,1,'claude was asked once, and its next model was not tried');
  nothingAgainstTheWorker(r,said);
});

test('first assignment: every model and provider at its quota is a wait, never a quarantine; the next execute goes on',async t=>{
  const r=await providerRepository(t);
  r.setCodex('quota');r.setClaude('quota');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.waiting,out.out);assert.equal(said.refused,undefined);
  assert.match(said.reason,/^첫 배정을 마칠 수 없습니다 · 원인: 응답하지 않았습니다/u);
  assert.match(said.reason,/다음: 제공자가 돌아오면 execute를 다시 실행하세요/u);
  const task=nothingAgainstTheWorker(r,said);
  assert.ok(task.waiting.since);
  const again=executed(r);
  assert.equal(again.out.code,2,again.out.out);
  assert.equal(r.ledger().tasks[0].waiting.since,task.waiting.since,'a wait that goes on keeps its first start');
  r.setCodex('propose');r.setClaude('ok');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(r.ledger().tasks[0].waiting,undefined);
});

for (const [label,author,judge] of [['codex','codex','claude'],['claude','claude','codex']]) for (const kind of ['quota','login']) test('audit: a candidate written by '+label+' is judged by '+judge+' only; '+(kind==='quota' ? 'a quota there is a wait' : 'a lost login there is a refusal')+', '+author+' never audits it, and no attempt is spent',async t=>{
  const r=await providerRepository(t);
  // codex writes (proposal) or, with an empty answer, claude writes as the second opinion.
  if (author==='codex') { r.setCodex('propose'); r.setClaude(kind); }
  else { r.setCodex(kind==='quota' ? 'quota-inspect' : 'login-inspect'); r.setClaude('ok'); }
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(kind==='quota' ? said.waiting : said.refused,out.out);
  assert.match(said.reason,/^감찰을 마칠 수 없습니다 · 원인: /u);
  assert.match(said.reason,kind==='quota' ? /응답하지 않았습니다/u : new RegExp(judge+' 로그인이 풀렸습니다','u'));
  assert.equal(r.callLog().some(row=>row===author+' inspect'),false,author+' did not audit its own candidate');
  const task=nothingAgainstTheWorker(r,said);
  assert.equal(task.state,'VOENPRED_PASS','the worker run is kept; only the audit is asked again');
  assert.equal((task.waiting ?? task.providerRefusal).stage,'audit');
  // The hold ends with the provider: the audit is asked again, by the same judge, and the task is done.
  if (author==='codex') r.setClaude('ok'); else r.setCodex('ok');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(r.callLog().some(row=>row===author+' inspect'),false,author+' never audited its own candidate');
  assert.equal(r.ledger().tasks[0].waiting,undefined);assert.equal(r.ledger().tasks[0].providerRefusal,undefined);
});

for (const kind of ['quota','login']) test('abort review: the judge of an abort claim is never its author; '+(kind==='quota' ? 'a quota is a wait' : 'a lost login is a refusal')+' that keeps the claim and blames no worker',async t=>{
  const r=await providerRepository(t);
  r.setCodex('abort');r.setClaude(kind);
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(kind==='quota' ? said.waiting : said.refused,out.out);
  assert.match(said.reason,/^실행 불가 심사를 마칠 수 없습니다 · 원인: /u);
  assert.equal(r.callLog().includes('codex review'),false,'the author of the claim did not judge it');
  const task=nothingAgainstTheWorker(r,said);
  assert.equal(task.worker.status,'ABORT_REVIEW','the claim waits for its review');
  assert.equal((task.waiting ?? task.providerRefusal).stage,'abort');
});

test('a quota in the middle of a worker run: the next model gets a fresh budget of turns and the run completes (4 turns)',async t=>{
  const r=await providerRepository(t,{config:{providerModels:{codex:['','codex-b']},workerLimits:{standard:{max_turns:4,wall_clock_timeout:300000}}}});
  r.setCodex('tools:3:quota');r.setClaude('ok');
  const {out,said}=executed(r);
  assert.equal(out.code,0,out.out);
  assert.equal(said.status,'done');
  const task=nothingAgainstTheWorker(r,said);
  assert.equal(task.state,'DONE');
  const used=r.models().filter(row=>row.startsWith('codex'));
  assert.deepEqual([...new Set(used)],['codex:default','codex:codex-b']);
  assert.equal(r.callLog().includes('claude work'),false,'claude was not needed for the work (it audits what codex wrote)');
});

test('every model at its quota with 3 turns is a wait: no purge, no blame on the worker, and the run completes when a provider is back',async t=>{
  const r=await providerRepository(t,{config:{providerModels:{codex:['','codex-b'],claude:['','claude-opus-5-5']},workerLimits:{standard:{max_turns:3,wall_clock_timeout:300000}}}});
  r.setCodex('quota');r.setClaude('quota');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.waiting,out.out);
  assert.deepEqual(r.models(),['codex:default','codex:codex-b','claude:default','claude:claude-opus-5-5'],'every model was asked once');
  nothingAgainstTheWorker(r,said);
  r.setCodex('propose');r.setClaude('ok');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(JSON.parse(done.out.stdout).status,'done');
});

// Decision 53: a model call that does not return in its time is the provider's timeout (the next provider, then a wait); a worker
// that uses its own time up over calls that all returned is one rejection. Neither ends in a quarantine.
const hangConfig=(wall,model)=>({config:{workerLimits:{standard:{max_turns:8,wall_clock_timeout:wall,...(model ? {model_timeout:model} : {})}}}});
// A call that does not return is the provider's hang whether its own limit or the time the run has left ends it (decision 64): the last two
// rows are the package defaults scaled down (a call limit as long as the run) and model_timeout equal to wall_clock_timeout.
for (const [label,wall,model] of [['model_timeout of 1 s in a run of 20 s',20000,1000],['model_timeout of 2 s in a run of 6 s',6000,2000],['no model_timeout: the call limit is as long as the run of 3 s',3000,undefined],['model_timeout equal to the run of 3 s',3000,3000]]) test('a provider that does not answer within the time of the run ('+label+') is the provider\'s timeout: the other provider is asked, and with none left the run waits; nothing is quarantined',async t=>{
  const first=await providerRepository(t,hangConfig(wall,model));
  first.setCodex('hang');first.setClaude('ok');
  const moved=executed(first);
  assert.equal(moved.out.code,0,moved.out.out);
  assert.equal(moved.said.status,'done');
  assert.ok(first.callLog().includes('claude work'),'the other provider was asked');
  assert.deepEqual((first.ledger().tasks[0].decisions ?? []).map(row=>row.action),[]);
  const none=await providerRepository(t,hangConfig(wall,model));
  none.setCodex('hang');none.setClaude('hang');
  const {out,said}=executed(none);
  assert.equal(out.code,2,out.out);
  assert.ok(said.waiting,out.out);
  assert.match(said.reason,/응답하지 않았습니다/u);
  assert.match(said.reason,/한도 시간 안에 돌아오지 않았습니다/u);
  assert.ok(none.callLog().includes('claude work'),'both providers were asked');
  const task=nothingAgainstTheWorker(none,said);
  assert.equal(task.hold,undefined);
});

const priorsOf=r=>{
  const folder=join(r.root,'.git','lubyanka','gosplan');
  return readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort().flatMap(n=>existsSync(join(folder,n,'anti_priors.json')) ? [readFileSync(join(folder,n,'anti_priors.json'),'utf8')] : []).join('\n');
};
test('a worker whose own time ends outside a model call (the call returned and no time is left for the next turn) is one rejection with a note for the next worker, not a runtime fault',async t=>{
  // The model call returns in time and leaves less than a second: the time ended in the worker's own work, not in a call that did not return.
  // A call that the time left to the run cuts short is the provider's timeout (decision 64), whatever the call limit is.
  // The call returns 1.5 seconds before the run's own time ends, by the run's own clock: less than the worker keeps for one more call
  // (a second, or a tenth of what is left; 2 seconds at most) and still inside the time the call was given, whatever the load of the host.
  const r=await providerRepository(t,{config:{workerLimits:{standard:{max_turns:50,wall_clock_timeout:12000}}}});
  r.setCodex('slow-to:1500');r.setClaude('ok');
  const {out,said}=executed(r);
  assert.equal(out.code,0,out.out);
  assert.equal(said.status,'done');
  const task=r.ledger().tasks[0];
  assert.deepEqual((task.decisions ?? []).map(row=>row.action),['PURGE','PURGE'],'each run that used its time up is one purge');
  assert.equal(task.hold,undefined);
  assert.match(priorsOf(r),/WORKER_TIME_BUDGET/u);
  assert.match(priorsOf(r),/한도 시간 안에 후보를 제출한다/u);
});

// Decision 54: three timeout waits in a row on the same input are not a provider that is away.
test('three timeout waits in a row on the same input end in a refusal that names the cause and the model_timeout setting; no attempt is spent',async t=>{
  const r=await providerRepository(t,hangConfig(20000,1000));
  r.setCodex('hang');r.setClaude('hang');
  for (const round of [1,2]) {
    const {out,said}=executed(r);
    assert.equal(out.code,2,out.out);
    assert.ok(said.waiting,'round '+round+': '+out.out);
  }
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.refused,out.out);assert.equal(said.waiting,undefined);
  assert.match(said.refused.reason,/3번 연속 한도 시간 안에 돌아오지 않았습니다/u);
  assert.match(said.refused.reason,/model_timeout/u);
  assert.match(said.refused.reason,/workerLimits\.standard\.model_timeout/u);
  assert.match(said.refused.reason,/시도 횟수를 쓰지 않았고/u);
  nothingAgainstTheWorker(r,said);
  // A provider that answers ends the count.
  r.setCodex('propose');r.setClaude('ok');
  assert.equal(executed(r).out.code,0);
});

// Decision 60: a call that its own limit ended is a provider that hangs; one that the time left to the run ended is the run's time.
test('a call that its own limit ends is a provider timeout, a wait with no blame on the worker',async t=>{
  // The call limit (1 s) is shorter than the time the run has (20 s).
  const r=await providerRepository(t,hangConfig(20000,1000));
  r.setCodex('hang');r.setClaude('hang');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.waiting,out.out);
  assert.deepEqual((r.ledger().tasks[0].decisions ?? []).map(row=>row.action),[],'a provider that hangs is no rejection of the worker');
});

test('a model call that the time left to the run cuts short is the provider\'s timeout: a wait, never a rejection of the worker (decision 64)',async t=>{
  // Two quick turns, then a call that does not return. The call limit is the default 180 s; the run has 4 s, so the run's time ends the call.
  const r=await providerRepository(t,hangConfig(4000,undefined));
  r.setCodex('hang-after:2');r.setClaude('hang-after:2');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.waiting,out.out);
  const task=nothingAgainstTheWorker(r,said);
  assert.equal(task.hold,undefined);
  assert.equal(priorsOf(r),'');
  assert.ok(r.callLog().filter(row=>row==='claude work').length>0,'the other provider was asked');
});

// Decision 61: the waits of a call that did not come back in its time are counted in every stage; the third is a refusal that names that stage's setting.
test('second opinion: three waits in a row for the other provider that does not come back in its time end in a refusal that names model_timeout',async t=>{
  const r=await providerRepository(t,hangConfig(5000,1000));
  // codex answers with no change, so the other provider is asked; claude does not come back in its call limit; codex answers empty again.
  r.setClaude('hang');
  for (const round of [1,2]) {
    const {out,said}=executed(r);
    assert.equal(out.code,2,out.out);
    assert.ok(said.waiting,'round '+round+': '+out.out);
    assert.match(said.reason,/^둘째 의견을 받지 못했습니다/u);
    assert.match(said.reason,/한도 시간 안에 돌아오지 않았습니다/u);
  }
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.refused,out.out);assert.equal(said.waiting,undefined);
  assert.match(said.refused.reason,/^둘째 의견의 모델 호출이 3번 연속 한도 시간 안에 돌아오지 않았습니다/u);
  assert.match(said.refused.reason,/workerLimits\.standard\.model_timeout/u);
  assert.equal(r.ledger().tasks[0].providerRefusal.timeouts,3);
  nothingAgainstTheWorker(r,said);
  // The next step, to the letter: the setting is raised on the integration branch, a new branch is made there, the same order begins, and execute goes on.
  const old=r.ledger().campaign;
  r.setClaude('ok');
  r.raiseSetting(config=>{ config.workerLimits.standard.model_timeout=4000; });
  r.beginOn('feature/y');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  const now=r.ledger();
  assert.equal(now.supersedes,old,'the new ledger replaces the one that rested');
  assert.equal(now.supersededStop.kind,'timeout-refusal');
  assert.match(now.supersededStop.reason,/둘째 의견의 모델 호출이 3번 연속/u);
});

const auditLimits=audit=>({config:{workerLimits:{standard:{max_turns:8,wall_clock_timeout:60000,audit_timeout:audit}}}});
test('audit: three waits in a row for a judge that does not come back in the audit time end in a refusal that names audit_timeout; the next step goes on to the end',async t=>{
  const r=await providerRepository(t,auditLimits(1000));
  r.setCodex('propose');r.setClaude('hang-inspect');
  for (const round of [1,2]) {
    const {out,said}=executed(r);
    assert.equal(out.code,2,out.out);
    assert.ok(said.waiting,'round '+round+': '+out.out);
    assert.match(said.reason,/^감찰을 마칠 수 없습니다/u);
    assert.match(said.reason,/한도 시간 안에 돌아오지 않았습니다/u);
  }
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.refused,out.out);assert.equal(said.waiting,undefined);
  assert.match(said.refused.reason,/^감찰 호출이 3번 연속 한도 시간 안에 돌아오지 않았습니다/u);
  assert.match(said.refused.reason,/audit_timeout 1000ms/u);
  assert.match(said.refused.reason,/workerLimits\.standard\.audit_timeout/u);
  const task=nothingAgainstTheWorker(r,said);
  assert.equal(task.state,'VOENPRED_PASS');
  assert.equal(task.providerRefusal.stage,'audit');
  // The next step, to the letter: the setting is raised on the integration branch, a new branch is made there, the same order begins, and execute goes on.
  const old=r.ledger().campaign;
  r.setClaude('ok');
  r.raiseSetting(config=>{ config.workerLimits.standard.audit_timeout=30000; });
  r.beginOn('feature/y');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  const now=r.ledger();
  assert.equal(now.ref,'refs/heads/feature/y');
  assert.equal(now.supersedes,old,'the new ledger replaces the one that rested');
  assert.equal(now.reissued,true);
  assert.equal(now.supersededStop.kind,'timeout-refusal');
  assert.match(now.supersededStop.reason,/감찰 호출이 3번 연속/u);
});

test('abort review: three waits in a row for a judge that does not come back in the audit time end in a refusal that names audit_timeout',async t=>{
  const r=await providerRepository(t,auditLimits(1000));
  r.setCodex('abort');r.setClaude('hang-review');
  for (const round of [1,2]) {
    const {out,said}=executed(r);
    assert.equal(out.code,2,out.out);
    assert.ok(said.waiting,'round '+round+': '+out.out);
    assert.match(said.reason,/^실행 불가 심사를 마칠 수 없습니다/u);
  }
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.refused,out.out);
  assert.match(said.refused.reason,/^실행 불가 심사 호출이 3번 연속 한도 시간 안에 돌아오지 않았습니다/u);
  assert.match(said.refused.reason,/workerLimits\.standard\.audit_timeout/u);
  const task=nothingAgainstTheWorker(r,said);
  assert.equal(task.worker.status,'ABORT_REVIEW');
  assert.equal(task.providerRefusal.stage,'abort');
  // The next step, to the letter: the setting is raised on the integration branch, a new branch is made there, the same order begins, and execute goes on.
  const old=r.ledger().campaign;
  r.setCodex('propose');r.setClaude('ok');
  r.raiseSetting(config=>{ config.workerLimits.standard.audit_timeout=30000; });
  r.beginOn('feature/y');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  const now=r.ledger();
  assert.equal(now.supersedes,old,'the new ledger replaces the one that rested');
  assert.equal(now.supersededStop.kind,'timeout-refusal');
  assert.match(now.supersededStop.reason,/실행 불가 심사 호출이 3번 연속/u);
});

// Decision 62: each refusal's next step is followed to the letter, and the order goes on from there.
test('the refusal for a time that is too short: raising the setting and issuing the order again from a new branch replaces the ledger and the order reaches its end; the same branch cannot',async t=>{
  const r=await providerRepository(t,hangConfig(120000,1000));
  r.setCodex('hang');r.setClaude('hang');
  for (const round of [1,2]) assert.ok(executed(r).said.waiting,'round '+round);
  const refused=executed(r);
  assert.ok(refused.said.refused,refused.out.out);
  assert.match(refused.said.refused.reason,/다음: 통합 브랜치의 lubyanka\.json에서 workerLimits\.standard\.model_timeout/u);
  const old=r.ledger().campaign;
  r.setCodex('propose');r.setClaude('ok');
  r.raiseSetting(config=>{ config.workerLimits.standard.model_timeout=10000; });
  // The branch the order began on: the settings it began from are no longer the integration branch's, so it cannot begin again and
  // cannot replace the ledger either; both say to make a new branch at the tip.
  r.git('switch','-q','feature/x');
  const again=r.cli('begin',join(r.control,'orders.md'));
  assert.notEqual(again.code,0);
  assert.match(again.out,/다음: 통합 브랜치의 끝에서 작업 브랜치를 다시 만들어 begin부터 시작하세요/u);
  const replace=r.cli('gosplan','replace',r.control);
  assert.notEqual(replace.code,0);
  assert.match(replace.out,/같은 브랜치에서 대신할 수 없습니다 · 원인: .*lubyanka\.json/u);
  assert.match(replace.out,/다음: 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 시작하세요/u);
  // The new branch, as the refusal says.
  r.beginOn('feature/y');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  const now=r.ledger();
  assert.equal(now.supersedes,old);assert.equal(now.reissued,true);
  assert.equal(now.supersededStop.kind,'timeout-refusal');
  assert.equal(now.tasks[0].state,'DONE');
  assert.equal(now.tasks[0].attempt,1);
});

test('the stop for settings that changed after the order was issued: the new branch the stop names opens a ledger that replaces the stopped one and the order ends',async t=>{
  const r=await providerRepository(t);
  r.setCodex('propose');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const old=r.ledger().campaign;
  r.raiseSetting(config=>{ config.workerLimits={standard:{max_turns:9,wall_clock_timeout:300000}}; });
  r.git('switch','-q','feature/x');
  const stopped=executed(r);
  assert.equal(stopped.out.code,2,stopped.out.out);
  assert.match(stopped.said.reason,/통합 브랜치의 설정이 이 지시를 발령한 뒤 바뀌었습니다/u);
  assert.match(stopped.said.reason,/다음: 통합 브랜치의 끝에서 작업 브랜치를 다시 만들어 같은 지시로 begin부터 시작하세요/u);
  const replace=r.cli('gosplan','replace',r.control);
  assert.notEqual(replace.code,0);
  assert.match(replace.out,/같은 브랜치에서 대신할 수 없습니다/u);
  r.beginOn('feature/y');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  const now=r.ledger();
  assert.equal(now.supersedes,old);assert.equal(now.reissued,true);
  assert.equal(now.supersededStop.kind,'settings-changed');
  assert.match(now.supersededStop.reason,/lubyanka\.json/u);
});

test('the refusal to open a new order while a ledger rests names it, why it rests and the commands that are open; replacing it on its branch goes on',async t=>{
  const r=await providerRepository(t);
  r.setCodex('quota');r.setClaude('quota');
  const waited=executed(r);
  assert.ok(waited.said.waiting,waited.out.out);
  const campaign=r.ledger().campaign;
  // Another order from the integration tip is held back by the ledger that waits.
  const other=r.otherControl();
  r.beginOn('feature/y',other);
  const blocked=r.cli('execute',other);
  assert.notEqual(blocked.code,0,blocked.out);
  assert.match(blocked.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\. · 원인: 원장 /u,'the head of the refusal is kept');
  assert.match(blocked.out,new RegExp('원장 '+campaign.slice(0,12)+'\\(브랜치 feature/x, TASK-01 IN_PROGRESS\\)가 멈춰 있습니다 · 제공자 응답 대기 · 과업 TASK-01 · '));
  assert.match(blocked.out,/다음: \(1\) 원인을 고친 뒤, 그 브랜치에서 다른 지시를 begin하지 않았다면 그 브랜치에서 execute로 이어 가기\(.*\); \(2\) 그 브랜치에서 gosplan replace <지시 폴더>로 .*; \(3\) .*\. 다른 지시를 먼저 열려면 지시 폴더에 defer\.json/u);
  // The second command it names: back on the branch of the waiting order, begin that order there and replace the ledger.
  r.git('switch','-q','feature/x');
  r.resume();
  r.setCodex('propose');r.setClaude('ok');
  const replaced=r.cli('gosplan','replace',r.control);
  assert.equal(replaced.code,0,replaced.out);
  const now=r.ledger();
  assert.equal(now.supersedes,campaign);assert.equal(now.supersededStop.kind,'waiting');
  assert.match(now.supersededStop.reason,/첫 배정을 마칠 수 없습니다/u);
  assert.equal(now.tasks[0].waiting,undefined,'the new ledger starts with nothing waiting');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
});

// Decision 65: a ledger whose worker or audit is running is not resting, whatever it still carries of an earlier hold.
for (const stage of ['worker','audit']) test('the run that restarts a ledger that waited ('+stage+') ends the wait where it starts, and completes',async t=>{
  const r=await providerRepository(t);
  if (stage==='worker') { r.setCodex('quota');r.setClaude('quota'); }
  else { r.setCodex('propose');r.setClaude('quota'); }
  const waited=executed(r);
  assert.ok(waited.said.waiting,waited.out.out);
  assert.ok(r.ledger().tasks[0].waiting,'the ledger waits');
  // The restart: the call takes a while, so the run is in flight for some seconds.
  if (stage==='worker') { r.setCodex('hang:12000');r.setClaude('ok'); }
  else r.setClaude('hang-inspect:12000');
  const running=r.spawned('execute',r.control);
  const until=Date.now()+60000;
  const live=()=>stage==='worker' ? r.ledger().tasks[0].worker?.status==='RUNNING' : r.ledger().tasks[0].politruk?.status==='RUNNING';
  while (!live()) {
    assert.ok(Date.now()<until,'the restarted '+stage+' was never seen running');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(r.ledger().tasks[0].waiting,undefined,'the wait ends where the run restarts');
  const finished=await running;
  assert.equal(finished.code,0,finished.out);
  assert.equal(JSON.parse(finished.out.slice(finished.out.indexOf('{'))).status,'done');
  assert.equal(r.ledger().tasks[0].state,'DONE');
});

test('a ledger whose run is alive is not resting, whatever it still carries of an earlier wait: another worktree can neither reissue nor defer it, and each refusal names its cause and next step',async t=>{
  const r=await providerRepository(t);
  r.setCodex('quota');r.setClaude('quota');
  assert.ok(executed(r).said.waiting);
  const held=await gosplanModule.latest(r.root);
  const campaign=held.campaign;
  // What a run that was restarted left in the ledger before the wait ended where the run starts: a worker that is alive and the record of the wait.
  held.tasks[0].worker={session:'restarted-run',status:'RUNNING',pid:process.pid,candidates:[]};
  await gosplanModule.publish(r.root,held);
  const again=r.inWorktree('feature/y');
  const reissued=again.cli('execute',r.control);
  assert.notEqual(reissued.code,0,reissued.out);
  assert.match(reissued.out,new RegExp('^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\\. · 원인: 원장 '+campaign.slice(0,12)+'\\(브랜치 feature/x, TASK-01 IN_PROGRESS\\)는 실행할 수 있는 과업이 남아 있어 끝나지 않았습니다 · 다음: \\(1\\) 그 브랜치\\(feature/x\\)에서 execute로 이어 가세요; \\(2\\) 그 브랜치에서 같은 지시를 다시 begin했다면 gosplan replace <지시 폴더>로 이 원장을 대신하세요'),'u');
  assert.doesNotMatch(reissued.out,/멈춰 있습니다/u,'a running ledger is not said to be stopped');
  const other=r.otherControl();
  writeFileSync(join(other,'defer.json'),JSON.stringify({campaign,reason:'The second order is time-sensitive.'}));
  const deferring=r.inWorktree('feature/z',other);
  const deferred=deferring.cli('execute',other);
  assert.notEqual(deferred.code,0,deferred.out);
  assert.match(deferred.out,/실행할 수 있는 과업이 남은 원장은 미룰 수 없습니다 · 원장 [0-9a-f]{12}의 워커나 감찰이 돌고 있거나 이어 갈 수 있는 상태입니다 · 다음: 그 브랜치에서 execute로 이어 가거나/u);
  const now=await gosplanModule.latest(r.root);
  assert.equal(now.campaign,campaign);assert.equal(now.owed,undefined);assert.equal(now.supersedes,undefined);
});

// Decision 66: an order that is replaced after a refusal keeps the attempts it spent and the bans its rejections left.
const lockedPriors=r=>{
  const task=r.ledger().tasks[0];
  const file=join(r.root,'.git','lubyanka','gosplan',String(task.lockRevision).padStart(12,'0'),'lock',task.id,'anti_priors.json');
  return existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : [];
};
for (const way of ['replace','reissue']) test('an order replaced by '+(way==='replace' ? 'gosplan replace on its branch' : 'the same order issued again from a new branch')+' after a provider refusal keeps its attempts and bans: the next worker reads them, and repeating does not avoid the quarantine',async t=>{
  const r=await providerRepository(t);
  // Two final answers that write outside the scope are two rejections; the third run finds claude not installed: a refusal that spends no attempt.
  r.setCodex('outside');r.setClaude('outside');
  const first=executed(r,r.withoutClaude());
  assert.equal(first.out.code,2,first.out.out);
  assert.ok(first.said.refused,first.out.out);
  const before=r.ledger();
  assert.deepEqual((before.tasks[0].decisions??[]).map(row=>row.action),['PURGE','PURGE']);
  assert.ok(before.tasks[0].priorRecord);
  if (way==='replace') assert.equal(r.cli('gosplan','replace',r.control).code,0);
  else { r.beginOn('feature/y'); assert.equal(r.cli('gosplan','prepare',r.control).code,0); }
  const replacement=r.ledger();
  assert.equal(replacement.supersedes,before.campaign);
  assert.equal(replacement.tasks[0].attempt,2,'the attempts the rejections spent are kept');
  assert.deepEqual(replacement.tasks[0].priorRecord,before.tasks[0].priorRecord,'and so are the bans');
  // The next worker reads the bans of the earlier rejections.
  r.setCodex('ok');r.setClaude('ok');
  const dispatched=r.cli('gosplan','dispatch');
  assert.equal(dispatched.code,0,dispatched.out);
  const bans=lockedPriors(r);
  assert.equal(bans.length,2);
  assert.ok(bans.every(row=>/^OVERREACH · contract\.md$/u.test(row.rejected_prior)),JSON.stringify(bans));
  assert.equal(r.ledger().tasks[0].attempt,3);
  // Repeating the refusal and the replacement does not give the order a fresh start: one more rejection ends in the quarantine that hands it to the user.
  r.setCodex('outside');r.setClaude('outside');
  const again=executed(r);
  assert.equal(again.out.code,2,again.out.out);
  const task=r.ledger().tasks[0];
  assert.equal(task.state,'QUARANTINED');assert.equal(task.hold,'PURGES_EXHAUSTED');
  assert.deepEqual((task.decisions??[]).map(row=>row.action),['PURGE'],'one more rejection, not three');
});

// Decision 74: the rejections a replacement counts as carried are read again from the ledger it replaced, not taken from the number it stored.
test('a forged count of carried rejections is no halt proof: one rejection with a made-up carried count would be an exhaustion',async t=>{
  const r=await providerRepository(t);
  r.setCodex('outside');r.setClaude('outside');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  assert.equal(r.cli('worker','run').code,1);
  assert.equal(r.cli('retry').code,0);
  const {makeHaltProof}=await import('./src/core/control/halt.mjs');
  const real=r.ledger();
  assert.equal(real.tasks[0].state,'PURGED');assert.equal(real.tasks[0].carriedPurges,undefined,'nothing was carried');
  const forged=structuredClone(real);
  forged.tasks[0].carriedPurges=2;
  await assert.rejects(()=>makeHaltProof(r.root,forged,forged.tasks[0],'PURGES_EXHAUSTED'),/ILLEGAL_HALT/u);
});

// L-1: the count a replacement stored is compared with the bans of the ledger it replaced; a count that only the proof's ledger names is no proof.
test('a forged count of carried rejections on a real replacement ledger is no halt proof: the stored count must equal the bans of the ledger it replaced',async t=>{
  const r=await providerRepository(t);
  r.setCodex('outside');r.setClaude('outside');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);assert.equal(r.cli('worker','run').code,1);assert.equal(r.cli('retry').code,0);
  const without=r.without('codex');
  assert.equal(r.cli('gosplan','dispatch').code,0);
  assert.equal(r.cliOn(without,'worker','run').code,1);r.cliOn(without,'retry');
  const refused=r.ledger();
  assert.ok(refused.tasks[0].providerRefusal);
  assert.equal(r.cli('gosplan','replace',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);assert.equal(r.cli('worker','run').code,1);assert.equal(r.cli('retry').code,0);
  const real=r.ledger();
  assert.equal(real.supersedes,refused.campaign);
  assert.equal(real.tasks[0].state,'PURGED');assert.equal(real.tasks[0].carriedPurges,1,'one ban was carried, one rejection is new');
  const {makeHaltProof}=await import('./src/core/control/halt.mjs');
  const forged=structuredClone(real);
  forged.tasks[0].carriedPurges=2;
  await assert.rejects(()=>makeHaltProof(r.root,forged,forged.tasks[0],'PURGES_EXHAUSTED'),/ILLEGAL_HALT/u,'one rejection and two carried would be an exhaustion');
});

// Decision 79: a ledger that stopped on a changed setting is replaced like one that waited: what it spent and banned goes on.
test('a PURGED ledger whose integration settings changed is issued again from a new branch with its attempts and bans',async t=>{
  const r=await providerRepository(t);
  r.setCodex('outside');r.setClaude('outside');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  for (let round=0;round<2;round++) { assert.equal(r.cli('gosplan','dispatch').code,0);assert.equal(r.cli('worker','run').code,1);assert.equal(r.cli('retry').code,0); }
  const before=r.ledger();
  assert.equal(before.tasks[0].state,'PURGED');assert.ok(before.tasks[0].priorRecord);
  r.raiseSetting(config=>{ config.checkTimeoutMs=123456; });
  r.beginOn('feature/y');
  const prepared=r.cli('gosplan','prepare',r.control);
  assert.equal(prepared.code,0,prepared.out);
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);assert.equal(now.reissued,true);
  assert.equal(now.supersededStop.kind,'settings-changed');
  assert.equal(now.tasks[0].attempt,2,'the attempts the rejections spent are kept');
  assert.deepEqual(now.tasks[0].priorRecord,before.tasks[0].priorRecord,'and so are the bans');
  assert.equal(now.tasks[0].carriedPurges,2);
  // One more rejection ends in the quarantine (2 carried and 1 here), and its halt proof is accepted.
  const again=executed(r);
  assert.equal(again.out.code,2,again.out.out);
  const task=r.ledger().tasks[0];
  assert.equal(task.state,'QUARANTINED');assert.deepEqual((task.decisions??[]).map(row=>row.action),['PURGE']);
});

// Decision 80: the refusal for a ledger that still has runnable work names both ways, and the second one works after the order was begun again.
test('the refusal for a ledger with runnable work names execute and gosplan replace; replace after a begin-again on the same branch takes the ledger over',async t=>{
  const r=await providerRepository(t);
  r.setCodex('outside');r.setClaude('outside');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);assert.equal(r.cli('worker','run').code,1);assert.equal(r.cli('retry').code,0);
  const before=r.ledger();
  assert.equal(before.tasks[0].state,'PURGED');
  r.beginHere(r.control,'plan-again.json');
  const refused=r.cli('execute',r.control);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/실행할 수 있는 과업이 남아 있어 끝나지 않았습니다 · 다음: \(1\) 그 브랜치\(feature\/x\)에서 execute로 이어 가세요; \(2\) 그 브랜치에서 같은 지시를 다시 begin했다면 gosplan replace <지시 폴더>로 이 원장을 대신하세요/u);
  const replaced=r.cli('gosplan','replace',r.control);
  assert.equal(replaced.code,0,replaced.out);
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);
  assert.notEqual(now.campaign,before.campaign);
});

// Decision 74: where the start time of the process a reservation names cannot be read, the run is not running, and recover says why.
test('recover does not take a reservation whose process start cannot be read for a run, and warns',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const held=await gosplanModule.latest(r.root);
  held.tasks[0].worker={session:'unreadable-start',status:'RUNNING',pid:process.pid,started:'Mon Jan  1 00:00:00 2001',candidates:[]};
  await gosplanModule.publish(r.root,held);
  const {recover}=await import('./src/core/control/fallback.mjs');
  const result=await recover(r.root,()=>'');
  assert.doesNotMatch(String(result.reason??''),/실행 프로세스가 활성 상태입니다/u,'it is not taken for a run');
  assert.equal(result.warnings?.length,1,JSON.stringify(result));
  assert.match(result.warnings[0],new RegExp('^과업 TASK-01의 실행 예약\\(pid '+process.pid+'\\)이 지금도 도는지 확인할 수 없어'));
});

// Decision 73: the tasks that are done do not make another task's rewrite the same order.
const currentBin=bin;
// `options.old` is a released package (see `released`): the repository is then built by that version and `useNew()` switches every later command to this code.
const twoTaskRepository=async(t,state,options={})=>{
  const bin=options.old?.bin ?? currentBin;
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-two-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
  const providers=join(dir,'providers');mkdirSync(providers);
  const mode=join(dir,'mode');writeFileSync(mode,state);
  const shim='#!'+process.execPath+String.raw`
const fs=require('node:fs'),path=require('node:path');
const named=path.basename(process.argv[1]);
const raw=fs.readFileSync(0,'utf8'), marker='without Markdown. Do not invoke tools.\n';
let q={}; try { q=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length)); } catch {}
// The mode is one word for both tasks, or "<a.cjs mode>/<b.cjs mode>": 'outside' writes a file the task has no right to write.
const kind=q.diff?'inspect':'work', file=q.scope?.write?.[0] ?? 'a.cjs', modes=fs.readFileSync(MODE,'utf8').trim().split('/'), b=modes.length>1 ? modes[file==='a.cjs'?0:1] : (file==='b.cjs' ? modes[0] : 'ok');
const refuse=text=>{ if(named==='claude'){console.log(JSON.stringify({is_error:true,result:text}));} else {console.log(JSON.stringify({type:'error',message:text}));console.log(JSON.stringify({type:'turn.failed',error:{message:text}}));} process.exit(1); };
if (kind==='work' && fs.existsSync(HANGFILE)) { fs.appendFileSync(HANGFILE+'.pids',process.pid+'\n'); setTimeout(()=>{},900000); return; }
if (kind==='work' && file==='b.cjs' && b==='quota') refuse("You've hit your usage limit. Try again later.");
if (kind==='work' && file==='b.cjs' && b==='login') refuse('Not logged in · Please run /login');
const sleep=/^sleep:(\d+)$/.exec(b);
if (kind==='work' && sleep) { const until=Date.now()+Number(sleep[1]); while (Date.now()<until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50); }
let r={status:'PROPOSED',changes:[{path:b==='outside'?'contract.md':file,text:'exports.value=()=>'+(b==='wrong'?9:1)+';\n'}],dissent:''};
if (kind==='inspect') r={verdict:'PASS',category:'NONE',evidence:file+':1 - Returns as ordered.'};
if(named==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`.replace('MODE',JSON.stringify(mode)).replaceAll('HANGFILE',JSON.stringify(join(dir,'hang')));
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const penv={...env,PATH:providers+':'+env.PATH};
  const sh=(program,args,cwd)=>{ const r=spawnSync(program,args,{cwd,env:penv,encoding:'utf8',timeout:300000}); return {code:r.status,out:(r.stdout??'')+(r.stderr??''),stdout:r.stdout??''}; };
  const root=join(dir,'repo');mkdirSync(root);
  const git=(...args)=>{ const r=sh('git',args,root); assert.equal(r.code,0,args.join(' ')+'\n'+r.out); return r.stdout.trim(); };
  const workflow=await import(options.old?.workflow ?? newWorkflow);
  let active={bin,workflow};
  const order='1. Return one from a.cjs.\n2. Return one from b.cjs.\n';
  const rewritten='1. Return one from a.cjs.\n2. Make b.cjs export a function named other that returns zero.\n';
  const added='1. Return one from a.cjs.\n2. Return one from b.cjs.\nKeep the file short.\n';
  const addedFirst='1. Return one from a.cjs.\nKeep the file short.\n2. Return one from b.cjs.\n';
  const rewrittenFirst='1. Make a.cjs export a function named value that returns the number one.\n2. Return one from b.cjs.\n';
  const addedBoth='1. Return one from a.cjs.\nKeep the file short.\n2. Return one from b.cjs.\nKeep the file short too.\n';
  git('init','-q','-b','develop');
  workflow.configureWorkflow(root,bin,env,'native','develop',[order,rewritten,added,addedFirst,addedBoth,rewrittenFirst]);
  if (options.modelTimeout) {
    const config=JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8'));
    config.workerLimits={standard:{max_turns:8,wall_clock_timeout:120000,model_timeout:options.modelTimeout}};
    writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config,null,2));
  }
  writeFileSync(join(root,'contract.md'),'fixed\n');for (const file of ['a.cjs','b.cjs']) writeFileSync(join(root,file),'exports.value=()=>0;\n');
  git('add','.');git('commit','-qm','baseline');git('branch','main');
  assert.equal(sh(process.execPath,[bin,'install-hooks',root],root).code,0);
  git('switch','-qc','feature/x');
  const folder=(name,text)=>{
    const control=join(dir,name);mkdirSync(control);
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text);put('basis.json',{contract:'contract.md'});put('intake.json',{kind:'change'});
    put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
    const scope=file=>({read:[],write:[file],snapshots:[],intentional_constraints:[]});
    put('scope.json',{'TASK-01':scope('a.cjs'),'TASK-02':scope('b.cjs')});
    const check=file=>({image:'native',build:['node','--check',file],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+file+"').value()}))"],expected:{value:1}}});
    put('checks.json',{'TASK-01':check('a.cjs'),'TASK-02':check('b.cjs')});
    return control;
  };
  const control=folder('control',order);
  workflow.approveWorkflow(root,bin,penv,join(control,'orders.md'),join(control,'plan.json'));
  const cli=(...args)=>sh(process.execPath,[active.bin,args[0],root,...args.slice(1)],root);
  const useNew=async()=>{ active={bin:currentBin,workflow:await import(newWorkflow)}; };
  const ledger=()=>{
    const directory=join(root,'.git','lubyanka','gosplan'),last=readdirSync(directory).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1);
    return JSON.parse(readFileSync(join(directory,last,'ledger.json'),'utf8'));
  };
  const begin=(name,text)=>{ const next=folder(name,text);active.workflow.approveWorkflow(root,active.bin,penv,join(next,'orders.md'),join(dir,name+'-plan.json'));return next; };
  // What a person does when a refusal says so (decision 85): an administrator changes a setting on the integration branch (hooks off for
  // that commit, install-hooks takes the new tip), and a new branch is made at the tip.
  const raiseSetting=change=>{
    git('switch','-q','develop');
    const config=JSON.parse(readFileSync(join(root,'lubyanka.json'),'utf8'));
    change(config);
    writeFileSync(join(root,'lubyanka.json'),JSON.stringify(config,null,2));
    git('-c','core.hooksPath=/dev/null','commit','-qam','change a setting');
    let installed=sh(process.execPath,[active.bin,'install-hooks',root],root);
    if (installed.code!==0) installed=sh(process.execPath,[active.bin,'install-hooks',root,'--accept-tip',git('rev-parse','develop'),'--reason','the administrator changed a setting'],root);
    assert.equal(installed.code,0,installed.out);
  };
  const fresh=branch=>{ git('switch','-q','develop');git('switch','-qc',branch); };
  // verify feature, verify merge, the merge into develop through the hooks and finish merge, with the review filled as a session would.
  const finishMerge=branch=>{
    assert.equal(cli('verify','feature').code,0);
    const verified=cli('verify','merge',branch);
    assert.equal(verified.code,0,verified.out);
    git('switch','-q','develop');
    git('merge','--no-ff','-qm','Merge '+branch,branch);
    const state=JSON.parse(readFileSync(join(root,'.git','lubyanka','task.json'),'utf8'));
    const merge=JSON.parse(readFileSync(join(root,'.git','lubyanka','evidence-'+state.task+'-merge.json'),'utf8'));
    const tree=merge.tree ?? state.receipts?.merge?.tree;
    const note={status:'retained',summary:'Verified the fixture contract',evidence:'Tracked contract and independent execution'};
    const record=JSON.parse(readFileSync(state.reviewPath,'utf8'));
    record.review={instruction:state.instruction,oracle:note,selfCritique:note,remaining:[],
      codeReview:{result:'fixed',source:'Contract',argument:'The value is one.',verification:'Verified on the signed tree.'},
      target:{task:state.task,phase:'merge',tree},
      claims:[{id:'CONTRACT',case:'contract',outcome:'verified',target:'merge:'+tree,statement:'Contract file is present',
        evidence:[{kind:'source',path:'contract.md',sha256:createHashSha('sha256').update(readFileSync(join(root,'contract.md'))).digest('hex')}]}]};
    writeFileSync(state.reviewPath,JSON.stringify(record));
    const finished=cli('finish','merge');
    assert.equal(finished.code,0,finished.out);
    assert.equal(JSON.parse(readFileSync(join(root,'.git','lubyanka','task.json'),'utf8')).finished,'merge');
  };
  return {dir,root,cli,ledger,begin,control,git,useNew,sh,penv,env:penv,workflow,bin,folder,set:value=>writeFileSync(mode,value),order,rewritten,added,addedFirst,addedBoth,rewrittenFirst,raiseSetting,fresh,finishMerge};
};
for (const state of ['quota','login']) test('a ledger whose earlier task is done and whose later task '+(state==='quota' ? 'waits for a provider' : 'was refused for a login')+' is not replaced by an order that rewrites the later task; the earlier order stays owed, and a line added is the same order',async t=>{
  const r=await twoTaskRepository(t,state);
  const held=r.cli('execute',r.control);
  assert.equal(held.code,2,held.out);
  const before=r.ledger();
  assert.deepEqual(before.tasks.map(task=>task.state+(task.waiting||task.providerRefusal?'*':'')),['DONE','IN_PROGRESS*']);
  const other=r.begin('control-rewritten',r.rewritten);
  const refused=r.cli('gosplan','replace',other);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/^gosplan replace는 같은 지시이거나 원문에 줄을 더한 지시에만 쓸 수 있습니다 · 원인: 이 브랜치의 지시가 앞 지시\(원장 /u);
  assert.match(refused.out,/앞 지시는 끝나지 않아 빚으로 남아야 하는데 replace는 빚을 남기지 않습니다 · 다음: 새 지시의 지시 폴더에 defer\.json으로/u);
  assert.equal(r.ledger().campaign,before.campaign);assert.equal(r.ledger().revision,before.revision,'the earlier order is as it was');
  // The same order with a line added is the order continued: the task that was done is carried, the one that waited goes on.
  r.set('ok');
  const added=r.begin('control-added',r.added);
  const replaced=r.cli('gosplan','replace',added);
  assert.equal(replaced.code,0,replaced.out);
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);assert.deepEqual(now.carry.ids,['TASK-01']);
});

// Decision 78: a ledger of two tasks. TASK-01 is quarantined for exhausted retries; TASK-02 spent a rejection and then waits for a provider
// (quota) or was refused (login). Replacing the ledger carries what TASK-02 spent and banned and nothing of TASK-01.
const mixedLedger=async (t,stop)=>{
  const r=await twoTaskRepository(t,'outside/outside');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  const rejection=()=>{
    assert.equal(r.cli('gosplan','dispatch').code,0);
    assert.equal(r.cli('worker','run').code,1);
    return r.cli('retry');
  };
  rejection();rejection();
  assert.equal(rejection().code,2);
  rejection();
  assert.equal(r.cli('gosplan','dispatch').code,0);
  r.set('outside/'+stop);
  assert.equal(r.cli('worker','run').code,1);
  r.cli('retry');
  const before=r.ledger();
  assert.deepEqual(before.tasks.map(task=>task.id+' '+task.state),['TASK-01 QUARANTINED','TASK-02 IN_PROGRESS']);
  assert.equal(before.tasks[0].hold,'PURGES_EXHAUSTED');
  assert.ok(before.tasks[1].waiting || before.tasks[1].providerRefusal,'TASK-02 waits or was refused');
  assert.ok(before.tasks[1].priorRecord,'TASK-02 has a ban');
  return {r,before};
};
test('the task of a mixed ledger that waits can be continued by execute without any replace, and the quarantined one stays',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  r.set('outside/ok');
  const out=r.cli('execute',r.control);
  const now=r.ledger();
  assert.equal(now.campaign,before.campaign,out.out);assert.equal(now.supersedes,undefined);
  assert.deepEqual(now.tasks.map(task=>task.id+' '+task.state),['TASK-01 QUARANTINED','TASK-02 DONE']);
  assert.doesNotMatch(out.out,/ILLEGAL_HALT/u);
});
for (const stop of ['quota','login']) for (const way of ['replace','reissue']) test('a mixed ledger ('+(stop==='quota' ? 'waiting' : 'refused')+') is not replaced ('+way+') by an order that leaves the quarantined task as it was: it stays quarantined and is not dispatched again',async t=>{
  const {r,before}=await mixedLedger(t,stop);
  let refused;
  if (way==='replace') {
    const again=r.begin('control-again',r.order);
    refused=r.cli('gosplan','replace',again);
  } else {
    r.git('switch','-q','develop');r.git('switch','-qc','feature/y');
    const again=r.begin('control-again',r.order);
    refused=r.cli('execute',again);
  }
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/격리된 과업을 그대로 두고는 대신할 수 없습니다 · 원인: 과업 TASK-01은 재시도 소진으로 격리되었고 이 지시에서 그 구간이 바뀌지 않았습니다/u);
  // Decision 84: each way named is one that works from where the refusal came (a begin on the same branch again leaves execute no way).
  if (way==='replace') {
    assert.match(refused.out,/다음: 그 과업의 지시 구간을 고치고 새 계획 승인을 받은 뒤 그 브랜치\(feature\/x\)에서 gosplan replace <지시 폴더>로 대신하세요\(이 브랜치에서 같은 지시를 다시 begin했으므로 execute는 현재 과업이 달라 쓸 수 없습니다\)/u);
    assert.doesNotMatch(refused.out,/execute로 이어 가세요/u);
  } else {
    assert.match(refused.out,/다음: \(1\) 멈춘 과업은 원인을 고친 뒤, 그 브랜치\(feature\/x\)를 begin한 작업 사본이 그 뒤 다른 begin을 하지 않았다면 그 작업 사본에서 execute로 이어 가거나\(작업 사본이 하나이고 이 새 브랜치로 begin했다면 이 길은 같은 거부로 돌아오니 \(2\)를 쓰세요\), \(2\) 그 과업의 지시 구간을 고치고 새 계획 승인을 받은 뒤 그 브랜치에서 gosplan replace <지시 폴더>로 대신하세요/u);
  }
  const now=r.ledger();
  assert.equal(now.campaign,before.campaign);assert.equal(now.revision,before.revision,'no new ledger was published');
  assert.equal(now.tasks[0].state,'QUARANTINED');assert.equal(now.tasks[0].attempt,3);
});
// The changed order of the quarantined task reaches the new ledger by gosplan replace on the branch (the reissue from a new branch is tested below).
for (const stop of ['quota','login']) for (const way of ['replace']) test('a mixed ledger ('+(stop==='quota' ? 'waiting' : 'refused')+') is replaced ('+way+') by an order that adds a line to the quarantined task: it gets a fresh count, the other task keeps its attempts and bans, and a later rejection is no illegal halt',async t=>{
  const {r,before}=await mixedLedger(t,stop);
  let control;
  if (way==='replace') {
    control=r.begin('control-first',r.addedFirst);
    const replaced=r.cli('gosplan','replace',control);
    assert.equal(replaced.code,0,replaced.out);
  } else {
    r.git('switch','-q','develop');r.git('switch','-qc','feature/y');
    control=r.begin('control-first',r.addedFirst);
    const prepared=r.cli('gosplan','prepare',control);
    assert.equal(prepared.code,0,prepared.out);
  }
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);
  assert.equal(now.supersededStop.kind,stop==='quota' ? 'waiting' : 'provider-refusal');
  const [first,second]=now.tasks;
  assert.equal(first.state,'PENDING');assert.equal(first.attempt,0,'a fresh count');
  assert.equal(first.priorRecord,undefined,'no bans of the quarantine');assert.equal(first.carriedPurges,undefined);
  assert.deepEqual(second.priorRecord,before.tasks[1].priorRecord,'the bans of the task that waited');
  assert.equal(second.carriedPurges,1);
  assert.equal(second.attempt,before.tasks[1].attempt-1,'a run that was dispatched and has not ended spent no attempt');
  // Three rejections of the task with the fresh count end in a quarantine whose halt proof the ledger accepts.
  r.set('outside/ok');
  const out=r.cli('execute',control);
  assert.doesNotMatch(out.out,/ILLEGAL_HALT/u);
  const last=r.ledger();
  assert.equal(last.tasks[0].state,'QUARANTINED');assert.equal(last.tasks[0].hold,'PURGES_EXHAUSTED');
  assert.deepEqual((last.tasks[0].decisions??[]).map(row=>row.action),['PURGE','PURGE','PURGE'],'three rejections of its own');
  assert.equal(last.tasks[1].state,'DONE');
});

// Decisions 83 to 85: a quarantined task next to a task in each state that rests. Every refusal names the way that works from where it
// came, and the way is followed to the letter up to finish merge.
const quarantinedFirst=async (t,options={},rejections=4)=>{
  const r=await twoTaskRepository(t,'outside/outside',options);
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  for (let count=1;count<=rejections;count++) {
    assert.equal(r.cli('gosplan','dispatch').code,0);
    assert.equal(r.cli('worker','run').code,1);
    const retried=r.cli('retry');
    assert.equal(retried.code,[3,6].includes(count) ? 2 : 0,'rejection '+count+'\n'+retried.out);
  }
  return r;
};
const sameOrderRefused=out=>{
  assert.match(out,/격리된 과업을 그대로 두고는 대신할 수 없습니다 · 원인: 과업 TASK-01(, TASK-02)?은 재시도 소진으로 격리되었고 이 지시에서 그 구간이 바뀌지 않았습니다/u);
};
// Decision 115 (3): `gosplan status` does not show exits, so no refusal sends the user there. The way each one names is walked to the letter.
test('verify feature after a quarantine names gosplan replace on the branch with a line added to the section, and that way ends the refusal and reaches finish merge',async t=>{
  const r=await quarantinedFirst(t,{},3);
  assert.equal(r.ledger().tasks[0].state,'QUARANTINED');
  const refused=r.cli('verify','feature');
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/^격리된 태스크가 남아 있습니다\. · 다음: /u);
  assert.match(refused.out,/그 과업의 지시 구간에 줄을 더한 지시로 새 계획 승인을 받은 뒤 이 브랜치에서 lubyanka gosplan <Git 루트> replace <지시 폴더>로 대신 발령하고, verify를 다시 실행하세요/u);
  assert.doesNotMatch(refused.out,/status|출구/u,'gosplan status shows no exits');
  // The way it names, to the letter: a line added to the section of the quarantined task, a new plan approved, replace on this branch, verify again.
  r.set('ok/ok');
  const control=r.begin('control-added-first',r.addedFirst);
  const replaced=r.cli('gosplan','replace',control);
  assert.equal(replaced.code,0,replaced.out);
  const done=r.cli('execute',control);
  assert.equal(done.code,0,done.out);
  r.finishMerge('feature/x');
});

// A cancelled task is refused with the way that works: a new task by begin, which completes the cancellation. The CLI prints the receipt
// for a cancellation, so the refusals are read where a session reads them.
test('a cancelled task is refused by admission, execution and the lab with begin for a new task, and that begin starts the new task',async t=>{
  const r=await quarantinedFirst(t,{},1);
  const halt=await import('./src/core/control/halt.mjs');
  const labModule=await import('./src/core/shared/lab.mjs');
  const state=JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8'));
  const receipt=await halt.recordCancellation(r.root,{status:'cancelled',task:state.task,session:'a'.repeat(64),submission:'s1',reason:'the user gave up',originalHash:hash(state.instruction)});
  const refusals=[];
  await assert.rejects(halt.admission(r.root,state.task,()=>{}),error=>{ refusals.push(error); return error.code==='CANCELLED'; });
  await assert.rejects(halt.taskExecution(r.root,state.task,()=>{}),error=>{ refusals.push(error); return error.code==='CANCELLED'; });
  const before=process.env.LUBYANKA_ACTIVE_CANCEL_FILE;
  process.env.LUBYANKA_ACTIVE_CANCEL_FILE=halt.cancellationPath(r.root,state.task);
  try { assert.throws(()=>labModule.checkCancellation(),error=>{ refusals.push(error); return error.code==='CANCELLED'; }); }
  finally { if (before===undefined) delete process.env.LUBYANKA_ACTIVE_CANCEL_FILE; else process.env.LUBYANKA_ACTIVE_CANCEL_FILE=before; }
  assert.equal(refusals.length,3);
  for (const error of refusals) {
    assert.match(error.message,/ · 다음: 취소된 과업은 이어 갈 수 없습니다\. lubyanka begin <Git 루트> <사용자 지시 파일>로 새 과업을 시작하세요\.$/u);
    assert.doesNotMatch(error.message,/status|출구/u,'gosplan status shows no exits');
  }
  // The checks that run beside the admission say the same: no refusal that carries the code CANCELLED sends the user to a status.
  for (const file of ['src/core/control/halt.mjs','src/core/shared/lab.mjs','gate.mjs','plan-authority.mjs']) {
    const source=readFileSync(new URL(file,import.meta.url),'utf8');
    for (const line of source.split('\n').filter(row=>/CANCELLED/u.test(row) && /refusal\(/u.test(row))) assert.doesNotMatch(line,/gosplan <Git 루트> status/u,file);
  }
  // The way it names, to the letter: begin with the instruction file starts a new task.
  const begun=r.begin('control-after-cancel',r.order);
  const fresh=JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8'));
  assert.notEqual(fresh.task,state.task);
  assert.equal(r.cli('verify','plan').code,0);
  assert.equal(receipt.status,'cancelled');
  assert.ok(begun);
});

// Decision 115 (5): the keys of the GOST policy are not in lubyanka.json. The refusal names the policy file, and fixing that file ends it.
for (const [label,damage,mend,head] of [
  ['ssot_docs that is not an array',policy=>({...policy,version:2,ssot_docs:'nope'}),policy=>({...policy,version:2,ssot_docs:[]}),/^ssot_docs 배열이 필요합니다\./u],
  ['visual_tokens that is not an object',policy=>({...policy,visual_tokens:'x'}),policy=>({...policy,visual_tokens:{}}),/^visual_tokens 객체가 필요합니다\./u]]) test('a policy refusal ('+label+') names the policy file that holds the key, and mending that file lets the scan go on',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const control=r.folder('control-policy',r.order);
  const file=join(control,'gost.json'),original=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify(damage(original)));
  assert.equal(r.cli('begin',join(control,'orders.md')).code,0);
  const refused=r.cli('intake','scan',control);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,head);
  assert.match(refused.out,/ · 다음: 정책 파일\(호스트 루트에 추적한 gost\.json(?: 또는 lubyanka\.manifest\.json)?, 호스트 루트에 없으면 지시 폴더의 gost\.json\)에서 \S+ 항목을 고친 뒤 같은 명령을 다시 실행하세요\. 호스트 루트의 파일은 통합 브랜치에 반영해야 합니다\./u);
  assert.doesNotMatch(refused.out,/lubyanka\.json/u,'these keys are not in lubyanka.json');
  // The way it names, to the letter: the gost.json of the order folder (no policy is tracked at the host root here), then the same command.
  writeFileSync(file,JSON.stringify(mend(original)));
  const again=r.cli('intake','scan',control);
  assert.ok([0,2].includes(again.code),again.out);
  assert.doesNotMatch(again.out,head);
});
test('no policy refusal of the SSOT registry or the contract sends the user to lubyanka.json or to a gost.json of the integration branch for a key that is not there',()=>{
  const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
  for (const file of ['src/core/shared/ssot.mjs','src/core/shared/pipeline-contract.mjs']) {
    const lines=read(file).split('\n').filter(row=>/refusal\('(?:SSOT-|CONTRACT-GOST-VERSION|CONTRACT-VISUAL-TOKENS)/u.test(row) && /next:/u.test(row));
    assert.ok(lines.length>0,file);
    for (const line of lines) {
      assert.doesNotMatch(line,/통합 브랜치의 lubyanka\.json/u,line);
      assert.doesNotMatch(line,/통합 브랜치의 gost\.json/u,line);
    }
  }
  // The verify commands and the bindings are keys of the checks.json of the order folder, which is an input, not a policy.
  const ssot=read('src/core/shared/ssot.mjs');
  for (const code of ['SSOT-VERIFIER-MISSING','SSOT-COMMAND']) assert.match(ssot,new RegExp("refusal\\('"+code+"', 'INPUT'.*fixChecks\\(",'u'),code);
  // The verify commands a policy document names are keys of the policy file: they come from there, whatever checks.json says.
  assert.match(ssot,/refusal\('SSOT-POLICY-VERIFIER', 'INPUT'.*fixPolicy\('verify_commands'\)/u);
});

test('a mixed ledger that waits is replaced on its branch by an order that rewrites the quarantined task (decision 83: the section of a quarantined task may change in any way), and reaches finish merge',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  r.set('ok/ok');
  const control=r.begin('control-rewritten-first',r.rewrittenFirst);
  const replaced=r.cli('gosplan','replace',control);
  assert.equal(replaced.code,0,replaced.out);
  assert.equal(r.ledger().supersedes,before.campaign);
  assert.equal(r.ledger().tasks[0].attempt,0,'a fresh count');
  const done=r.cli('execute',control);
  assert.equal(done.code,0,done.out);
  r.finishMerge('feature/x');
});
test('a quarantined task next to a task that timed out three times: the refusal of the same order names the way, which is a changed section reissued from a new branch after the setting is raised, and it reaches finish merge',async t=>{
  const r=await quarantinedFirst(t,{modelTimeout:1000},3);
  r.set('outside/sleep:2500');
  for (let round=0;round<6 && !(r.ledger().tasks[1].providerRefusal?.timeouts>=3);round++) r.cli('execute',r.control);
  assert.ok(r.ledger().tasks[1].providerRefusal?.timeouts>=3,'a timeout refusal');
  const before=r.ledger();
  assert.equal(before.tasks[0].state,'QUARANTINED');
  r.raiseSetting(config=>{ config.workerLimits.standard.model_timeout=8000; });
  r.set('ok/ok');
  r.fresh('feature/y');
  const refused=r.cli('execute',r.begin('control-same',r.order));
  assert.notEqual(refused.code,0,refused.out);
  sameOrderRefused(refused.out);
  assert.match(refused.out,/통합 브랜치의 끝에서 새 브랜치를 만들어 begin하고 execute로 다시 발령하세요\(지워진 브랜치가 아니라 새 브랜치에서 하며/u);
  assert.doesNotMatch(refused.out,/그 브랜치\(feature\/x\)에서 execute/u,'the branch of the stopped task has no way out');
  assert.equal(r.ledger().revision,before.revision,'the quarantine stays where it is');
  // A task that is not quarantined may not be rewritten: the order is then held back, and the refusal names the way that works.
  r.fresh('feature/w');
  const held=r.cli('execute',r.begin('control-rewritten',r.rewritten));
  assert.notEqual(held.code,0,held.out);
  assert.match(held.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  // The setting was raised already, so the way is the reissue alone.
  assert.match(held.out,/다음: \(1\) 격리된 과업\(TASK-01\)의 지시 구간을 고치고.*새 계획 승인을 받은 뒤 통합 브랜치의 끝에서 새 브랜치를 만들어 그 지시로 begin하고 execute로 다시 발령하기/u);
  assert.doesNotMatch(held.out,/같은 지시로 begin/u);
  // The way, to the letter: the section of the quarantined task changed, a new branch at the tip, the order issued again.
  r.fresh('feature/z');
  const done=r.cli('execute',r.begin('control-first',r.addedFirst));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);assert.equal(now.reissued,true);assert.equal(now.supersededStop.kind,'timeout-refusal');
  assert.equal(now.tasks[0].attempt,1,'a fresh count for the quarantined task');
  r.finishMerge('feature/z');
});
test('a quarantined task next to a task that stopped on a setting that changed: the refusal of the same order names the way, a changed section reissued from a new branch, and it reaches finish merge',async t=>{
  const r=await quarantinedFirst(t);
  const before=r.ledger();
  assert.deepEqual(before.tasks.map(task=>task.state),['QUARANTINED','PURGED']);
  r.raiseSetting(config=>{ config.checkTimeoutMs=123456; });
  r.fresh('feature/y');
  const refused=r.cli('execute',r.begin('control-same',r.order));
  assert.notEqual(refused.code,0,refused.out);
  sameOrderRefused(refused.out);
  assert.match(refused.out,/통합 브랜치의 끝에서 새 브랜치를 만들어 begin하고 execute로 다시 발령하세요\(지워진 브랜치가 아니라 새 브랜치에서 하며/u);
  assert.match(refused.out,/이 브랜치\(feature\/x\)의 execute와 replace는 봉인한 설정을 다시 써서 같은 거부로 돌아옵니다/u);
  assert.equal(r.ledger().revision,before.revision);
  r.set('ok/ok');
  r.fresh('feature/z');
  const done=r.cli('execute',r.begin('control-first',r.addedFirst));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);assert.equal(now.reissued,true);assert.equal(now.supersededStop.kind,'settings-changed');
  assert.equal(now.tasks[0].attempt,1,'a fresh count for the quarantined task');
  r.finishMerge('feature/z');
});
test('a quarantined task next to a task that waits for a provider: the refusal of the same order from a new branch names execute on the branch and the changed section with replace, and the changed section reaches finish merge',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  r.fresh('feature/y');
  const refused=r.cli('execute',r.begin('control-same',r.order));
  assert.notEqual(refused.code,0,refused.out);
  sameOrderRefused(refused.out);
  assert.match(refused.out,/다음: \(1\) 멈춘 과업은 원인을 고친 뒤, 그 브랜치\(feature\/x\)를 begin한 작업 사본이 그 뒤 다른 begin을 하지 않았다면 그 작업 사본에서 execute로 이어 가거나\(작업 사본이 하나이고 이 새 브랜치로 begin했다면 이 길은 같은 거부로 돌아오니 \(2\)를 쓰세요\), \(2\) 그 과업의 지시 구간을 고치고 새 계획 승인을 받은 뒤 그 브랜치에서 gosplan replace <지시 폴더>로 대신하세요/u);
  // An order that rewrites the waiting task is held back; the refusal names only the ways that work.
  r.fresh('feature/w');
  const held=r.cli('execute',r.begin('control-rewritten',r.rewritten));
  assert.notEqual(held.code,0,held.out);
  assert.match(held.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  assert.match(held.out,/다음: \(1\) 원인을 고친 뒤, 그 브랜치를 begin한 작업 사본이 그 뒤 다른 지시를 begin하지 않았다면 그 작업 사본에서 execute로 이어 가기\(다른 지시를 begin한 이 작업 사본에서는 같은 거부로 돌아오니 \(2\)를 쓰세요\); \(2\) 격리된 과업\(TASK-01\)의 지시 구간을 고치고.*gosplan replace <지시 폴더>로 대신하기\(같은 지시는 격리 과업이 풀리므로 거부됩니다\)/u);
  // The second way, to the letter, on the branch of the ledger.
  r.git('switch','-q','feature/x');
  r.set('ok/ok');
  const replaced=r.cli('gosplan','replace',r.begin('control-first',r.addedFirst));
  assert.equal(replaced.code,0,replaced.out);
  const now=r.ledger();
  assert.equal(now.supersedes,before.campaign);assert.equal(now.supersededStop.kind,'waiting');
  const done=r.cli('execute',join(r.dir,'control-first'));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  r.finishMerge('feature/x');
});
for (const stop of ['quota','login']) test('a quarantined task next to a task that '+(stop==='quota' ? 'waits' : 'was refused')+' with a setting that also changed: the refusal does not offer execute or replace on the old branch, and the way it names reaches finish merge',async t=>{
  const {r,before}=await mixedLedger(t,stop);
  r.raiseSetting(config=>{ config.checkTimeoutMs=123456; });
  r.fresh('feature/y');
  const refused=r.cli('execute',r.begin('control-same',r.order));
  assert.notEqual(refused.code,0,refused.out);
  sameOrderRefused(refused.out);
  assert.match(refused.out,/다음: 제공자 쪽 원인\(응답 대기·로그인·명령\)이 남아 있으면 먼저 고치고\(고치지 않아도 막히지는 않으며 다시 발령한 원장이 그 원인을 또 알립니다\) 그 과업의 지시 구간을 고치고 새 계획 승인을 받은 뒤 통합 브랜치의 끝에서 새 브랜치를 만들어 begin하고 execute로 다시 발령하세요/u);
  // The settings that changed are no step of the way: the new branch seals them, and a text that sends the reader to revert them is wrong (F-4).
  assert.doesNotMatch(refused.out,/lubyanka\.json에서 바뀐 설정을 고친 뒤/u);
  assert.match(refused.out,/바뀐 설정\(lubyanka\.json\)은 새 브랜치가 봉인하므로 되돌리지 않아도 됩니다/u);
  assert.match(refused.out,/이 브랜치\(feature\/x\)의 execute와 replace는 봉인한 설정을 다시 써서 같은 거부로 돌아옵니다/u);
  assert.doesNotMatch(refused.out,/\(1\) 멈춘 과업|execute로 이어 가거나|에서 gosplan replace <지시 폴더>로 대신하세요/u);
  assert.equal(r.ledger().revision,before.revision);
  // The way it names, to the letter: the section fixed, a new branch at the integration tip, begin, execute.
  r.set('ok/ok');
  r.fresh('feature/z');
  const done=r.cli('execute',r.begin('control-first',r.addedFirst));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  assert.equal(r.ledger().supersedes,before.campaign);
  r.finishMerge('feature/z');
});
test('after the same order was begun again on the branch of a mixed ledger, the refusal says so and names the changed section with replace, which reaches finish merge',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  const refused=r.cli('gosplan','replace',r.begin('control-again',r.order));
  assert.notEqual(refused.code,0,refused.out);
  sameOrderRefused(refused.out);
  assert.match(refused.out,/이 브랜치에서 같은 지시를 다시 begin했으므로 execute는 현재 과업이 달라 쓸 수 없습니다/u);
  // execute from here is the same refusal that sends back to replace, so it is not named; replace with the changed section is.
  r.set('ok/ok');
  const replaced=r.cli('gosplan','replace',r.begin('control-first',r.addedFirst));
  assert.equal(replaced.code,0,replaced.out);
  assert.equal(r.ledger().supersedes,before.campaign);
  const done=r.cli('execute',join(r.dir,'control-first'));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  r.finishMerge('feature/x');
});
test('a ledger that waits is refused to another work copy that begun another order; the first way it names holds in the work copy that begun the branch, to the letter, and the task that waited is done there',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  // Another work copy of the same repository begins another order on a new branch at the integration tip.
  const copy=join(r.dir,'second-copy');
  r.git('worktree','add','-q','-b','feature/w',copy,'develop');
  const control=r.folder('control-rewritten',r.rewritten);
  r.workflow.approveWorkflow(copy,r.bin,r.penv,join(control,'orders.md'),join(r.dir,'control-rewritten-plan.json'));
  const held=r.sh(process.execPath,[r.bin,'execute',copy,control],copy);
  assert.notEqual(held.code,0,held.out);
  assert.match(held.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  assert.match(held.out,/\(1\) 원인을 고친 뒤, 그 브랜치를 begin한 작업 사본이 그 뒤 다른 지시를 begin하지 않았다면 그 작업 사본에서 execute로 이어 가기\(다른 지시를 begin한 이 작업 사본에서는 같은 거부로 돌아오니 \(2\)를 쓰세요\)/u);
  assert.equal(r.ledger().revision,before.revision);
  // Way (1), to the letter: the cause fixed, execute in the work copy that begun feature/x and has begun nothing else since.
  assert.equal(r.git('rev-parse','--abbrev-ref','HEAD'),'feature/x');
  r.set('ok/ok');
  const continued=r.cli('execute',r.control);
  assert.equal(r.ledger().campaign,before.campaign,continued.out);
  assert.equal(r.ledger().tasks[1].state,'DONE',continued.out);
  assert.equal(r.ledger().tasks[0].state,'QUARANTINED','the quarantined task stays');
});
test('after the same order was begun again on the branch of a mixed ledger, execute is refused with the way that works: the refusal says execute is shut and names replace of the changed section, which reaches finish merge',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  const refused=r.cli('execute',r.begin('control-again',r.order));
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  assert.match(refused.out,/이 브랜치에서 지시를 다시 begin해 현재 과업이 이 원장의 과업과 달라서 execute는 같은 거부로 돌아옵니다/u);
  // The way that returns to this same refusal is not offered: only the changed section with replace, or a reissue from a new branch.
  assert.doesNotMatch(refused.out,/execute로 이어 가기/u);
  assert.match(refused.out,/다음: \(1\) 격리된 과업\(TASK-01\)의 지시 구간을 고치고.*gosplan replace <지시 폴더>로 대신하기.*; \(2\) 격리된 과업\(TASK-01\)의 지시 구간을 고치고.*다시 발령하기/u);
  // The first way it names, to the letter: the section of the quarantined task changed, then replace on this branch.
  r.set('ok/ok');
  const replaced=r.cli('gosplan','replace',r.begin('control-first',r.addedFirst));
  assert.equal(replaced.code,0,replaced.out);
  assert.equal(r.ledger().supersedes,before.campaign);
  const done=r.cli('execute',join(r.dir,'control-first'));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  r.finishMerge('feature/x');
});
for (const way of ['back','reissue']) test('a replace on the branch of a ledger whose second task is outside what may change names that task and two ways, and the way taken ('+way+') reaches finish merge',async t=>{
  const {r,before}=await mixedLedger(t,'quota');
  // TASK-01 is the quarantined task the replace may change; a line added to TASK-02 is outside that. The head is the 0.14.7 head and what
  // follows says which task, why and what to do (N-4: it had no cause and no next).
  const refused=r.cli('gosplan','replace',r.begin('control-added',r.added));
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/^재발령 대상 밖 원문이 변경되었습니다\. · 원인: 과업 TASK-02의 원문 구간이 앞 원장의 것과 다릅니다\. 같은 브랜치의 replace는 격리된 과업과 지금 멈춘 과업\(TASK-01\)의 구간만 바꿀 수 있고/u);
  assert.match(refused.out,/ · 다음: 과업 TASK-02의 구간을 앞 지시의 원문으로 되돌린 지시 파일로 begin하고 새 계획 승인\(예심 승인과 plan\)을 받은 뒤 gosplan replace <지시 폴더>를 다시 실행하세요\. 그 구간까지 바꾸려면 통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin하고 execute로 다시 발령하세요/u);
  assert.equal(r.ledger().revision,before.revision,'the refusal leaves the ledger as it was');
  r.set('ok/ok');
  if (way==='back') {
    // The way back, to the letter: the section of TASK-02 as the earlier order had it, the quarantined section of TASK-01 changed, replace again.
    const replaced=r.cli('gosplan','replace',r.begin('control-first',r.rewrittenFirst));
    assert.equal(replaced.code,0,replaced.out);
    assert.equal(r.ledger().supersedes,before.campaign);
    const done=r.cli('execute',join(r.dir,'control-first'));
    assert.equal(done.code,0,done.out);
    assert.equal(JSON.parse(done.stdout).status,'done');
    r.finishMerge('feature/x');
  } else {
    // The reissue, to the letter: a new branch at the integration tip, the same order with the section of TASK-02 changed as it wished, begin, execute.
    r.fresh('feature/y');
    const done=r.cli('execute',r.begin('control-both',r.addedBoth));
    assert.equal(done.code,0,done.out);
    assert.equal(JSON.parse(done.stdout).status,'done');
    assert.equal(r.ledger().supersedes,before.campaign);
    r.finishMerge('feature/y');
  }
});
test('a ledger whose every task is quarantined and whose setting changed: the refusal of the same order names a new branch, not the deleted one, and the changed sections reach finish merge from there',async t=>{
  const r=await quarantinedFirst(t,{},6);
  const before=r.ledger();
  assert.deepEqual(before.tasks.map(task=>task.state),['QUARANTINED','QUARANTINED']);
  r.raiseSetting(config=>{ config.checkTimeoutMs=123456; });
  r.fresh('feature/y');
  const refused=r.cli('execute',r.begin('control-same',r.order));
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/격리된 과업을 그대로 두고는 대신할 수 없습니다 · 원인: 과업 TASK-01, TASK-02은 재시도 소진으로 격리되었고/u);
  assert.match(refused.out,/다음: 그 과업의 지시 구간을 고치고 새 계획 승인을 받은 뒤 통합 브랜치의 끝에서 새 브랜치를 만들어 begin하고 execute로 다시 발령하세요\(지워진 브랜치가 아니라 새 브랜치에서 하며/u);
  assert.doesNotMatch(refused.out,/그 브랜치\(feature\/x\)/u);
  assert.match(refused.out,/남은 과업이 모두 격리되어 있어 격리된 구간의 끝에 줄을 더한 지시만 받습니다\(다시 쓴 지시는 다른 지시로 봅니다\)/u);
  assert.equal(r.ledger().revision,before.revision);
  // Where nothing but quarantined tasks is left, an order that rewrites one of them is another order, not the debt fixed.
  r.fresh('feature/w');
  const other=r.cli('execute',r.begin('control-rewritten',r.rewritten));
  assert.notEqual(other.code,0,other.out);
  assert.match(other.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  assert.match(other.out,/지시 구간 끝에 줄을 더하고\(남은 과업이 모두 격리되어 있어 줄을 더한 지시만 받으며 다시 쓴 지시는 다른 지시로 봅니다\)/u);
  assert.doesNotMatch(other.out,/다른 과업의 구간은 그대로 두거나 줄만 더함/u);
  r.set('ok/ok');
  r.fresh('feature/z');
  const done=r.cli('execute',r.begin('control-both',r.addedBoth));
  assert.equal(done.code,0,done.out);
  assert.equal(JSON.parse(done.stdout).status,'done');
  assert.equal(r.ledger().supersedes,before.campaign);
  r.finishMerge('feature/z');
});
test('execute carries the warning of recover into its output where it cannot tell whether the reserved run is alive',async t=>{
  let visible=true;
  try { process.kill(1,0); } catch { visible=false; }
  // Where the first process can be signalled (the tests run as its user) there is no other user's process to name.
  if (!visible) {
    const r=await providerRepository(t);
    r.setCodex('ok');r.setClaude('ok');
    assert.equal(r.cli('gosplan','prepare',r.control).code,0);
    assert.equal(r.cli('gosplan','dispatch').code,0);
    const held=await gosplanModule.latest(r.root);
    held.tasks[0].worker={session:'foreign-start',status:'RUNNING',pid:1,candidates:[]};
    await gosplanModule.publish(r.root,held);
    const out=r.cli('execute');
    assert.match(out.out,/과업 TASK-01의 실행 예약\(pid 1\)이 지금도 도는지 확인할 수 없어/u,out.out);
  }
});

test('a lease whose process belongs to another user is refused with its cause and the next step, not with the raw kill error',async t=>{
  const r=await providerRepository(t);
  let visible=true;
  try { process.kill(1,0); } catch { visible=false; }
  // Where the first process can be signalled (the tests run as its user) there is no other user's process to name.
  if (!visible) {
    const {controlLease}=await import('./src/core/control/halt.mjs');
    const directory=join(r.root,'.git','lubyanka');
    const ref='refs/lubyanka/leases/'+hash(directory)+'/foreign';
    const put=spawnSync('git',['hash-object','-w','--stdin'],{cwd:r.root,input:JSON.stringify({pid:1,nonce:'x'}),encoding:'utf8'});
    assert.equal(put.status,0,put.stderr);
    assert.equal(spawnSync('git',['update-ref',ref,put.stdout.trim()],{cwd:r.root}).status,0);
    await assert.rejects(()=>controlLease(r.root,'foreign',async()=>{}),/^Error: 실행 예약을 가진 프로세스\(pid 1\)를 확인할 권한이 없습니다 · 원인: .* 다음: /u);
  }
});

// Decision 74: a reservation names its process by number and start time; a number another process now holds is no run.
test('a run that died and whose process number another process now holds is not a running ledger: execute goes on with the order',async t=>{
  const r=await providerRepository(t);
  r.setCodex('hang:60000');r.setClaude('ok');
  const child=spawn(process.execPath,[bin,'execute',r.root,r.control],{cwd:r.root,env:{...process.env,HOME:r.dir,TMPDIR:r.dir,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',PATH:r.pathWith()},detached:true,stdio:'ignore'});
  let holder;
  t.after(()=>{ for (const [pid,group] of [[child.pid,true],[holder?.pid,false]]) { if (pid) try { process.kill(group ? -pid : pid,'SIGKILL'); } catch { /* it ended */ } } });
  const until=Date.now()+60000;
  const running=()=>{ try { return r.ledger().tasks[0].worker?.status==='RUNNING'; } catch { return false; } };
  while (!running()) {
    assert.ok(Date.now()<until,'the run never began');
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  assert.match(r.ledger().tasks[0].worker.started??'',/\d{4}/u,'the reservation records when its process started');
  // A run that is alive says why it is no time to continue, and what to do.
  const {recover}=await import('./src/core/control/fallback.mjs');
  const alive=await recover(r.root);
  assert.equal(alive.status,'pending');
  assert.match(alive.reason,/^실행 프로세스가 활성 상태입니다 · 원인: 과업 TASK-01의 워커나 감찰\(pid \d+\)이 지금 돌고 있습니다\. 다음: 그 실행이 끝나기를 기다린 뒤 execute를 다시 실행하세요\./u);
  await new Promise(resolve=>setTimeout(resolve,3000));
  process.kill(-child.pid,'SIGKILL');
  await new Promise(resolve=>setTimeout(resolve,2500));
  // The process number of the dead run is now another process's: one that started later (the start time has a resolution of a second).
  await new Promise(resolve=>setTimeout(resolve,1200));
  holder=spawn('/bin/sleep',['600'],{detached:true,stdio:'ignore'});
  await new Promise(resolve=>holder.once('spawn',resolve));
  const stale=await gosplanModule.latest(r.root);
  stale.tasks[0].worker.pid=holder.pid;
  await gosplanModule.publish(r.root,stale);
  assert.equal(gosplanModule.runningTask(r.ledger().tasks[0]),false,'a process that started at another time is not the run');
  r.setCodex('propose');r.setClaude('ok');
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
});

// Decision 67: gosplan replace takes the same order or the order with lines added; another order leaves the earlier one owed.
for (const [label,prepareState] of [['waits','wait'],['was just issued','issued']]) test('gosplan replace with another order is refused with its cause and the next step when the ledger '+label+', and that ledger stays as it was',async t=>{
  const r=await providerRepository(t);
  if (prepareState==='wait') { r.setCodex('quota');r.setClaude('quota');assert.ok(executed(r).said.waiting); }
  else assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  const before=r.ledger();
  const other=r.otherControl();
  r.beginHere(other);
  const replaced=r.cli('gosplan','replace',other);
  assert.notEqual(replaced.code,0,replaced.out);
  assert.match(replaced.out,/^gosplan replace는 같은 지시이거나 원문에 줄을 더한 지시에만 쓸 수 있습니다 · 원인: 이 브랜치의 지시가 앞 지시\(원장 /u);
  assert.match(replaced.out,/앞 지시는 끝나지 않아 빚으로 남아야 하는데 replace는 빚을 남기지 않습니다 · 다음: 새 지시의 지시 폴더에 defer\.json으로 앞 지시의 campaign\(/u);
  assert.ok(replaced.out.includes(before.campaign),'it names the campaign to defer');
  const after=r.ledger();
  assert.equal(after.campaign,before.campaign);assert.equal(after.revision,before.revision,'the earlier order is as it was');
});

// Decision 68: only a ledger quarantined for exhausted retries is closed by a change made elsewhere.
test('a change made outside the pipeline to the target of an order that waits for a provider does not close that order; one quarantined for exhausted retries is still closed by it',async t=>{
  const changeTarget=r=>{
    r.git('switch','-q','develop');
    writeFileSync(join(r.root,'a.cjs'),'exports.value=()=>2;\n');
    r.git('-c','core.hooksPath=/dev/null','commit','-qam','an administrator edits a.cjs');
    let installed=r.cli('install-hooks');
    if (installed.code!==0) installed=r.cli('install-hooks','--accept-tip',r.git('rev-parse','develop'),'--reason','the administrator edited the target');
    assert.equal(installed.code,0,installed.out);
  };
  const waiting=await providerRepository(t);
  waiting.setCodex('quota');waiting.setClaude('quota');
  assert.ok(executed(waiting).said.waiting);
  const held=waiting.ledger();
  changeTarget(waiting);
  const other=waiting.otherControl();
  waiting.beginOn('feature/o',other);
  const blocked=waiting.cli('gosplan','prepare',other);
  assert.notEqual(blocked.code,0,blocked.out);
  assert.match(blocked.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  assert.equal(waiting.ledger().campaign,held.campaign,'the order that waits is still the ledger');
  assert.equal(waiting.ledger().settledElsewhere,undefined);
  const stopped=await providerRepository(t);
  stopped.setCodex('outside');stopped.setClaude('outside');
  assert.equal(executed(stopped).out.code,2);
  const quarantined=stopped.ledger();
  assert.equal(quarantined.tasks[0].hold,'PURGES_EXHAUSTED');
  changeTarget(stopped);
  stopped.beginOn('feature/o',stopped.otherControl());
  const opened=stopped.cli('gosplan','prepare',stopped.otherControl());
  assert.equal(opened.code,0,opened.out);
  assert.ok(stopped.ledger().settledElsewhere,'a quarantine is closed by a change made elsewhere');
  assert.equal(stopped.ledger().supersedes,quarantined.campaign);
});

// Decision 62: each refusal's next step is followed to the letter. The first way of a refusal is not one that returns to the same refusal.
test('the refusal of a new order names ways that lead on: the first one says it holds only while no other order was begun on that branch, and a refusal for time names only the raised setting and the new branch',async t=>{
  const r=await providerRepository(t);
  r.setCodex('quota');r.setClaude('quota');
  assert.ok(executed(r).said.waiting);
  const other=r.otherControl();
  r.beginOn('feature/y',other);
  const blocked=r.cli('execute',other);
  assert.match(blocked.out,/\(1\) 원인을 고친 뒤, 그 브랜치에서 다른 지시를 begin하지 않았다면 그 브랜치에서 execute로 이어 가기\(다른 지시를 begin한 뒤에는 이 길이 같은 거부로 돌아오니 \(2\)를 쓰세요\)/u);
  const timed=await providerRepository(t,hangConfig(20000,1000));
  timed.setCodex('hang');timed.setClaude('hang');
  for (const round of [1,2]) assert.ok(executed(timed).said.waiting,'round '+round);
  assert.ok(executed(timed).said.refused);
  const heldOrder=timed.otherControl();
  timed.beginOn('feature/y',heldOrder);
  const refused=timed.cli('execute',heldOrder);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/다음: \(1\) 통합 브랜치의 lubyanka\.json에서 거부가 말한 설정\(model_timeout 또는 audit_timeout\)을 올린 뒤, 그 끝에서 새 브랜치를 만들어 같은 지시로 begin하고 execute로 다시 발령하기/u);
  assert.doesNotMatch(refused.out,/\(2\)/u,'no other way returns to the same refusal');
});

// A worker that ran out of its time three times is told how to change that in the output of the quarantine.
test('the quarantine a worker\'s time makes names the setting and the next step in its output',async t=>{
  const r=await providerRepository(t,{config:{workerLimits:{standard:{max_turns:50,wall_clock_timeout:4000}}}});
  r.setCodex('slow-tools:2900');r.setClaude('slow-tools:2900');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.equal(r.ledger().tasks[0].hold,'PURGES_EXHAUSTED');
  assert.match(said.note,/workerLimits\.<난이도>\.wall_clock_timeout/u);
  assert.match(said.note,/다음: .*새 브랜치를 만들어 같은 지시로 begin하고 execute로 다시 발령하세요/u);
});

test('a ledger.json that was cut off: the folder moved aside, as the refusal says, lets the order go on; the way it names does not lead back to the same refusal',async t=>{
  const r=await providerRepository(t);
  r.setCodex('propose');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  const folder=join(r.root,'.git','lubyanka','gosplan'),last=readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1);
  chmodSync(join(folder,last,'ledger.json'),0o600);
  writeFileSync(join(folder,last,'ledger.json'),'{ "cut off');
  const refused=r.cli('execute',r.control);
  assert.notEqual(refused.code,0,refused.out);
  assert.match(refused.out,/ledger\.json을 JSON으로 읽을 수 없습니다 · 원인: /u);
  assert.match(refused.out,/다음: 다른 복제본이나 백업에서 그 파일을 되돌리세요/u);
  // The place it names keeps a trace of what was moved: next to the gosplan folder, in the state folder.
  const aside=join(r.root,'.git','lubyanka','gosplan-moved-aside');
  assert.ok(refused.out.includes(join(folder,last)+')가 gosplan 폴더에서 가장 큰 번호의 판본이면, 그 폴더를 '+aside+' 폴더(없으면 만드세요)로 옮겨 치우세요'),'it names the folder to move and where');
  assert.doesNotMatch(refused.out,/통합 브랜치의 끝에서 새 브랜치를 만들어 같은 지시로 begin부터 다시 시작하세요/u,'the way it names is not one that reads the same file again');
  // The way it names, to the letter.
  mkdirSync(aside,{recursive:true});
  renameSync(join(folder,last),join(aside,last));
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  assert.ok(existsSync(join(aside,last,'ledger.json')),'what was moved is kept where the refusal said');
});

// Decision 115 (2): a ledger revision that does not agree with its own record is refused with the way that works, not with
// `gosplan status` and a reissue from the integration tip, which read the same revision and come back to this refusal.
for (const [label,damage,head] of [
  ['the retry budget version of the newest revision differs from that of the first record',ledger=>{ledger.retryVersion=99;},'발령 당시 재시도 예산 판본이 다릅니다'],
  ['the newest revision names another revision number',ledger=>{ledger.revision+=7;},'고스플란 원장 판본이 손상되었습니다']]) test('a ledger revision that is damaged ('+label+') names the folder to move aside, and moving it lets the order go on',async t=>{
  const r=await providerRepository(t);
  r.setCodex('propose');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const folder=join(r.root,'.git','lubyanka','gosplan'),revisions=readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort();
  assert.ok(revisions.length>=2,'the retry budget version is compared with the first record of the order: '+revisions);
  const last=revisions.at(-1),file=join(folder,last,'ledger.json');
  chmodSync(file,0o600);
  const ledger=JSON.parse(readFileSync(file,'utf8'));damage(ledger);writeFileSync(file,JSON.stringify(ledger));
  for (const refused of [r.cli('gosplan','status'),r.cli('execute',r.control)]) {
    assert.notEqual(refused.code,0,refused.out);
    assert.ok(refused.out.includes(head),refused.out);
    // What the old words said reads the same revision: neither the status nor the reissue from the tip is a way out.
    assert.doesNotMatch(refused.out,/gosplan <Git 루트> status로 원장의 상태를 확인/u);
    assert.doesNotMatch(refused.out,/통합 브랜치의 끝에서 같은 지시로 다시 발령하세요/u);
    const aside=join(r.root,'.git','lubyanka','gosplan-moved-aside');
    assert.ok(refused.out.includes(join(folder,last)+')가 gosplan 폴더에서 가장 큰 번호의 판본이면, 그 폴더를 '+aside+' 폴더(없으면 만드세요)로 옮겨 치우세요'),'it names the folder to move and where: '+refused.out);
  }
  // The way it names, to the letter.
  const aside=join(r.root,'.git','lubyanka','gosplan-moved-aside');
  mkdirSync(aside,{recursive:true});
  renameSync(join(folder,last),join(aside,last));
  assert.equal(r.cli('gosplan','status').code,0);
  const done=executed(r);
  assert.equal(done.out.code,0,done.out.out);
  assert.equal(done.said.status,'done');
  assert.ok(existsSync(join(aside,last,'ledger.json')),'what was moved is kept where the refusal said');
});

// Decision 55: the next model refused by its command after a quota does not end the audit in a refusal.
test('audit: a quota of the judge followed by its next model being rejected by the command is a wait, not a refusal',async t=>{
  const r=await providerRepository(t);
  r.setCodex('propose');r.setClaude('quota-then-unknown-model');
  const {out,said}=executed(r);
  assert.equal(out.code,2,out.out);
  assert.ok(said.waiting,out.out);assert.equal(said.refused,undefined);
  assert.match(said.reason,/^감찰을 마칠 수 없습니다 · 원인: /u);
  assert.match(said.reason,/한도 뒤 다음 모델을 명령이 거부했고/u);
  assert.deepEqual(r.models().filter(row=>row.startsWith('claude')),['claude:default','claude:claude-opus-5-5']);
  assert.equal(r.callLog().includes('codex inspect'),false,'the author did not audit its own candidate');
  assert.equal(r.ledger().tasks[0].state,'VOENPRED_PASS');
});

// Decision 56: a final answer that writes outside its scope is one rejection of that candidate.
test('a final answer that writes a file outside its scope is discarded as one rejection with a note for the next worker, not a runtime fault',async t=>{
  const r=await providerRepository(t);
  r.setCodex('outside');r.setClaude('ok');
  const {out,said}=executed(r);
  assert.equal(out.code,0,out.out);
  assert.equal(said.status,'done');
  const task=r.ledger().tasks[0];
  assert.deepEqual((task.decisions ?? []).map(row=>row.action),['PURGE','PURGE']);
  assert.equal(task.hold,undefined);
  assert.equal(task.halt_proof,undefined);
  assert.match(priorsOf(r),/OVERREACH · contract\.md/u);
  assert.match(priorsOf(r),/contract\.md에 쓰지 않는다/u);
});

// Decision 57: the provider that wrote a candidate never judges it, so one command alone cannot run; the words say to install or sign in to the other one.
for (const [label,absent,author,where] of [['only claude is installed','codex',undefined,'첫 배정을 마칠 수 없습니다'],['only codex is installed','claude','propose','감찰을 마칠 수 없습니다']]) test('one command alone: '+label+' is a refusal that says to install or sign in to the other CLI ('+where+')',async t=>{
  const r=await providerRepository(t);
  if (author) r.setCodex(author);
  r.setClaude('ok');
  const {out,said}=executed(r,r.without(absent));
  assert.equal(out.code,2,out.out);
  assert.ok(said.refused,out.out);
  assert.match(said.reason,new RegExp('^'+where+' · 원인: '+absent+' 명령을 실행할 수 없습니다\\(설치되어 있지 않습니다\\)','u'));
  assert.match(said.reason,/claude와 codex 명령이 모두 설치되고 로그인되어 있어야 합니다\. 한쪽만 있으면 나머지 CLI를 설치하거나 로그인하세요/u);
  assert.equal(r.callLog().some(row=>row===absent+' inspect'),false);
});

test('the wait that the agent got through workflow execute is the end of the turn: the first stop calls no provider',async t=>{
  const r=await providerRepository(t);
  // The agent calls the workflow tool: its ticket (issued by the PreToolUse hook), the stop probe, then the tool itself.
  const session=r.session,sessionId='session-provider-'+r.dir.slice(-6);
  writeFileSync(join(r.root,'.git','lubyanka','session-owner.json'),JSON.stringify({task:r.begun.task,session}));
  writeFileSync(join(r.sessionDirectory,'stop.json'),JSON.stringify({session,submission:'submission-1'}));
  const args={session,action:'execute'};
  const canonical=JSON.stringify({action:'execute',session});
  writeFileSync(join(r.sessionDirectory,'tool-'+createHashSha('sha256').update(canonical).digest('hex')+'.json'),JSON.stringify({submission:'submission-1',issued:Date.now()}));
  const called=spawnSync(process.execPath,[sessionEntry,'serve',r.root],{cwd:r.root,encoding:'utf8',timeout:300000,env:{...process.env,PATH:r.defaultPath,HOME:r.dir,TMPDIR:r.dir},
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow',arguments:args}})+'\n'});
  const reply=JSON.parse(called.stdout.trim().split('\n').at(-1));
  assert.equal(reply.result.isError,undefined,called.stdout+called.stderr);
  const said=JSON.parse(reply.result.content[0].text);
  assert.ok(said.waiting,'the agent was told of the wait');
  const calls=r.providerCalls();
  assert.ok(calls>0);
  const stop=r.stop();
  assert.equal(stop.decision,undefined);
  assert.match(stop.systemMessage,/대기/u);
  assert.equal(r.providerCalls(),calls,'the first stop asked no provider again');
});

// --- the old-task verdict cannot be forged, and what it excuses is bounded (decisions 42 and 45) ----------------------------------
const inventoryFile=r=>join(r.root,'.git','lubyanka','legacy-inventory.json');
const lastLedgerFile=r=>{ const folder=join(r.root,'.git','lubyanka','gosplan'),last=readdirSync(folder).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1); return join(folder,last,'ledger.json'); };

test('the three forgeries of the old-task verdict are refused: a listed id claimed, the inventory deleted with the base, a hand-written grace',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'planned',false);
  const listedId=r.begun.task;
  // A new task of this code on another branch; its own first command wrote the inventory, which lists the 0.14.7 task only.
  r.git('switch','-q','develop');r.git('switch','-qc','feature/y');
  const second=r.control('control2','1. Return two from b.cjs.\n','b.cjs',2);
  r.approveNew(second);
  assert.deepEqual(r.inventory().tasks.map(row=>row.task),[listedId]);
  assert.deepEqual(Object.keys(r.inventory().tasks[0]).sort(),['branch','instruction','reviewPath','sha256','task','where'],'each listed task records what a continuing task must show again');
  const path=join(r.root,'.git','lubyanka','task.json'),fresh=r.stateOf(),{base:_base,...noBase}=fresh;
  const refused=(label,...args)=>{
    const out=r.run(...args);
    assert.equal(out.code,1,label+' '+args.join(' ')+'\n'+out.out);
    assert.match(out.out,/시작 기준\(base\)이 없습니다/u,label);
    assert.doesNotMatch(out.out,legacyWarned,label+': no old-task excuse');
    return out;
  };
  // (1) A listed id written into a field of the new task, with its base removed: the field names nothing.
  writeFileSync(path,JSON.stringify({...noBase,legacyOf:listedId}));
  for (const args of [['gosplan','prepare',second],['intake','scan',second]]) refused('claimed id',...args);
  // (2) The inventory deleted with the base: the list is lost, not taken again, and no old task is excused. The output says so.
  const kept=readFileSync(inventoryFile(r));
  writeFileSync(path,JSON.stringify(noBase));rmSync(inventoryFile(r));
  for (const args of [['gosplan','prepare',second],['intake','scan',second]]) {
    const out=refused('inventory deleted',...args);
    assert.match(out.out,/옛 과업 목록이 없어졌습니다\. 0\.14\.7로 시작한 과업은 통합 끝에서 새 과업으로 다시 시작하세요/u);
    assert.equal(existsSync(inventoryFile(r)),false,'never taken again');
  }
  // The list lost with the stamp of the task removed too (and the base): the same loss, in the words of that case.
  const {stamp:_stamp,...bare}=noBase;
  writeFileSync(path,JSON.stringify(bare));
  const lost=refused('inventory and stamp deleted','gosplan','prepare',second);
  assert.match(lost.out,/옛 과업 목록이 없어졌습니다\. 0\.14\.7로 시작한 과업은 통합 끝에서 새 과업으로 다시 시작하세요/u);
  assert.equal(existsSync(inventoryFile(r)),false);
  // The commands that run in the repository after the loss do not write it either.
  r.run('gosplan','status');
  assert.equal(existsSync(inventoryFile(r)),false,'no command re-takes it');
  // (3) A grace written by hand into the ledger of a task of this code. With the grace honoured the stop below would only be a
  // warning; it is a refusal.
  writeFileSync(path,JSON.stringify(fresh));writeFileSync(inventoryFile(r),kept);
  const prepared=r.run('gosplan','prepare',second);
  assert.equal(prepared.code,0,prepared.out);
  assert.doesNotMatch(prepared.out,legacyWarned,'a task of this code is no old one');
  const file=lastLedgerFile(r),ledger=JSON.parse(readFileSync(file,'utf8'));
  chmodSync(file,0o600);
  writeFileSync(file,JSON.stringify({...ledger,settings:{...ledger.settings,files:{...ledger.settings.files,'lubyanka.json':'0'.repeat(40)}}}));
  const control=r.run('gosplan','dispatch');
  assert.equal(control.code,1,'without a grace the changed seal stops the order\n'+control.out);
  assert.match(control.out,/통합 브랜치의 설정이 이 지시를 발령한 뒤 바뀌었습니다/u);
  const inventoryHash=createHashSha('sha256').update(readFileSync(inventoryFile(r))).digest('hex');
  writeFileSync(file,JSON.stringify({...ledger,legacyGrace:{task:listedId,inventoryHash},settings:{...ledger.settings,files:{...ledger.settings.files,'lubyanka.json':'0'.repeat(40)}}}));
  const forged=r.run('gosplan','dispatch');
  assert.equal(forged.code,1,'a hand-written grace does not turn the stop into a warning\n'+forged.out);
  assert.match(forged.out,/통합 브랜치의 설정이 이 지시를 발령한 뒤 바뀌었습니다/u);
  assert.doesNotMatch(forged.out,/legacyGrace/u);
});

test('one listed 0.14.7 task is continued by one order only: the second task that claims it is refused',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'planned',false);
  const listedId=r.begun.task;
  const first=r.run('gosplan','prepare',r.first);
  assert.equal(first.code,0,first.out);
  assert.equal(r.ledger().legacyGrace.task,listedId,'the first order continues the listed task');
  const claimed=r.ledger().campaign;
  // The same instruction resumed on the same branch and commit shows the listed task's instruction, branch and review record:
  // it matches the one entry. Its order differs (another scope), so it is a second order on that entry, not the first one again.
  const resumed=r.run('begin',join(r.first,'orders.md'),'--resume');
  assert.equal(resumed.code,0,resumed.out);
  assert.match(resumed.out,legacyWarned,'the resumed task is the listed one');
  writeFileSync(join(r.first,'scope.json'),JSON.stringify({'TASK-01':{read:[],write:['a.cjs','b.cjs'],snapshots:[],intentional_constraints:[]}}));
  const scanned=r.run('intake','scan',r.first);
  assert.ok([0,2].includes(scanned.code),scanned.out);
  r.approve();
  for (const step of r.plan()) assert.equal(step.code,0,step.out);
  const second=r.run('gosplan','prepare',r.first);
  assert.equal(second.code,1,'the second order on the entry\n'+second.out);
  assert.match(second.out,/이 옛 과업은 이미 다른 원장이 이어받았습니다 · 원인: 옛 과업 목록의 항목 /u);
  assert.match(second.out,/다음: /u);
  assert.equal(r.ledger().campaign,claimed,'no second ledger was opened');
});

test('a task a released 0.14.7 began after this code first ran is refused by the commands that continue it, naming the working tree to upgrade, and begin --resume takes it over as a task of this version',async t=>{
  const old=released(t);
  const r=await releasedRepository(t,old,'begin',false);
  // The first run of this code, in the main working tree, lists the one task 0.14.7 began there.
  r.run('gosplan','status');
  assert.equal(r.inventory().tasks.length,1);
  // A linked working tree that still runs 0.14.7 begins its own task afterwards.
  const linked=join(r.dir,'wt b');
  r.git('worktree','add','-q','-b','feature/b',linked,'develop');
  assert.equal(r.sh(process.execPath,[old.bin,'install-hooks',linked],linked).code,0);
  const begun=r.sh(process.execPath,[old.bin,'begin',linked,join(r.first,'orders.md')],linked);
  assert.equal(begun.code,0,begun.out);
  const there=args=>r.sh(process.execPath,[bin,args[0],linked,...args.slice(1)],linked,{PATH:join(r.dir,'providers')+':'+r.env.PATH});
  for (const args of [['intake','scan',r.first]]) {
    const out=there(args);
    assert.equal(out.code,1,args.join(' ')+'\n'+out.out);
    assert.match(out.out,/새 판이 설치된 뒤 0\.14\.7이 시작하거나 재개한 과업/u,args.join(' '));
    assert.ok(out.out.includes(linked),'it names the working tree to upgrade: '+out.out);
    assert.match(out.out,/begin --resume을 실행하면 이 과업을 새 판의 과업으로 이어받/u,'it names the way on');
    assert.doesNotMatch(out.out,/옛 과업 목록이 없어졌습니다/u,'the list is there; this task is not in it');
  }
  // `begin --resume` is that way (decision 48): the task is taken over under the rules of this version, with its start recorded now
  // and no old-task grace.
  const resumed=there(['begin',join(r.first,'orders.md'),'--resume']);
  assert.equal(resumed.code,0,resumed.out);
  assert.match(resumed.out,/이 판의 새 과업으로 이어받았습니다 · 옛 과업 유예 없이 새 규칙/u);
  assert.doesNotMatch(resumed.out,legacyWarned,'no old-task grace');
  const taken=JSON.parse(readFileSync(join(r.git('-C',linked,'rev-parse','--absolute-git-dir'),'lubyanka','task.json'),'utf8'));
  assert.ok(taken.base,'its start is recorded by this version');
  assert.ok(taken.stamp,'and it is stamped as a record of this version');
  assert.equal(r.inventory().tasks.length,1,'the list was written once and is not extended');
});

// Decision 48: every refusal of `begin` and `begin --resume` that a person can reach, followed by the next step it states, leads out. No
// message sends the person back to the other one.
const unresolvedRecord=/같은 요청의 미해결 검증 기록이 있습니다 · 원인: 같은 지시로 시작한 과업이 검증에 실패했거나 복구할 일이 남은 채 끝나지 않았습니다\. .* 다음: 같은 지시 파일로 begin --resume으로 이어 가세요\./u;
for (const [label,damage] of [
  ['an unresolved verification record',state=>({...state,failed:{task:state.task,phase:'feature',filename:'evidence-lost.json',evidenceHash:'0'.repeat(64)}})],
  ['a recovery phrase',state=>({...state,recoveryRequired:true})]]) {
  for (const [where,setup] of [
    ['mixed versions: begun by 0.14.7 in a working tree after the list was taken',async (r,old)=>{
      r.run('gosplan','status');
      const linked=join(r.dir,'wt b');
      r.git('worktree','add','-q','-b','feature/b',linked,'develop');
      assert.equal(r.sh(process.execPath,[old.bin,'install-hooks',linked],linked).code,0);
      assert.equal(r.sh(process.execPath,[old.bin,'begin',linked,join(r.first,'orders.md')],linked).code,0);
      return linked;
    }],
    ['the list of old tasks lost',async r=>{ r.run('gosplan','status'); rmSync(join(r.root,'.git','lubyanka','legacy-inventory.json')); return r.root; }],
    ['a new branch at the integration tip',async r=>{ r.run('gosplan','status'); rmSync(join(r.root,'.git','lubyanka','legacy-inventory.json')); r.git('switch','-qc','feature/y','develop'); return r.root; }]]) {
    test('begin and begin --resume lead out after '+label+' ('+where+'): the stated next step of each refusal is followed to a task that begins',async t=>{
      const old=released(t);
      const r=await releasedRepository(t,old,'begin',false);
      const place=await setup(r,old);
      const stateFile=join(r.git('-C',place,'rev-parse','--absolute-git-dir'),'lubyanka','task.json');
      writeFileSync(stateFile,JSON.stringify(damage(JSON.parse(readFileSync(stateFile,'utf8')))));
      const orders=join(r.first,'orders.md');
      const at=args=>r.sh(process.execPath,[bin,args[0],place,...args.slice(1)],place,{PATH:join(r.dir,'providers')+':'+r.env.PATH});
      const said=[];
      // A plain begin finds the record and states the next step: --resume.
      const plain=at(['begin',orders]);
      said.push(plain.out);
      assert.equal(plain.code,1,plain.out);
      assert.match(plain.out,unresolvedRecord);
      // Following it ends in a task, not in a message that points back.
      const resumed=at(['begin',orders,'--resume']);
      said.push(resumed.out);
      assert.equal(resumed.code,0,'the next step of the first refusal must lead out\n'+said.join('\n--\n'));
      assert.doesNotMatch(resumed.out,/\(--resume 없이\)/u,'no message sends the person back to begin without --resume');
      assert.ok(JSON.parse(readFileSync(stateFile,'utf8')).base,'the task records its start');
      assert.equal(existsSync(join(r.root,'.git','lubyanka','legacy-inventory.json')),where==='mixed versions: begun by 0.14.7 in a working tree after the list was taken','a lost list is not taken again');
    });
  }
}

test('a record this version stamped that lost its start is damaged: begin --resume refuses it with a way out that does not lead back, and the way out begins a task',async t=>{
  const h=host(t);
  assert.equal(h.cli('begin',h.root,h.order).code,0);
  const file=join(h.common,'task.json'),state=JSON.parse(readFileSync(file,'utf8'));
  assert.ok(state.stamp,'a record of this version is stamped');
  const {base:_base,...withoutBase}=state;
  writeFileSync(file,JSON.stringify({...withoutBase,failed:{task:state.task,phase:'feature',filename:'evidence-lost.json',evidenceHash:'0'.repeat(64)}}));
  const plain=h.cli('begin',h.root,h.order);
  assert.equal(plain.code,1,plain.out);
  assert.match(plain.out,unresolvedRecord);
  const resumed=h.cli('begin',h.root,h.order,'--resume');
  assert.equal(resumed.code,1,resumed.out);
  assert.match(resumed.out,/이 판이 시작한 것이라 base가 있어야 하는데 없습니다\(기록이 훼손됨\)/u);
  assert.match(resumed.out,/지시 원문을 한 줄이라도 바꾼 새 지시 파일로 begin하세요/u,'it states the way out');
  // The way out it states: an order changed by a line, begun without --resume.
  const changed=join(h.dir,'order-changed.txt');
  writeFileSync(changed,'Change something.\nAnd say so in a second line.\n');
  const out=h.cli('begin',h.root,changed);
  assert.equal(out.code,0,out.out);
  assert.ok(JSON.parse(readFileSync(file,'utf8')).base);
});

// A refusal must be classified by the verdict as the plain Error it replaced was in 0.14.7. The released code is read
// from the v0.14.7 tag and run on the same inputs; DELTA, FAULT, faultCode and runtimeCode must match.
async function classifyAgainstRelease(t,failures) {
  const old=join(mkdtempSync(join(tmpdir(),'lubyanka-v0147-')),'tree');
  t.after(()=>rmSync(join(old,'..'),{recursive:true,force:true}));
  mkdirSync(old);
  const archive=spawnSync('git',['archive','v0.14.7','packages/lubyanka'],{cwd:sourceRepo,maxBuffer:256*1024*1024});
  assert.equal(archive.status,0,'git archive v0.14.7 needs the release tag: '+String(archive.stderr));
  assert.equal(spawnSync('tar',['-x','-C',old],{input:archive.stdout}).status,0);
  const here=fileURLToPath(new URL('.',import.meta.url)),there=join(old,'packages','lubyanka')+'/';
  const repo=mkdtempSync(join(tmpdir(),'lubyanka-classify-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'x',GIT_AUTHOR_EMAIL:'x@example.invalid',GIT_COMMITTER_NAME:'x',GIT_COMMITTER_EMAIL:'x@example.invalid'};
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',env}).trim();
  git('init','-q');git('commit','-q','--allow-empty','-m','c');
  const head=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
  git('update-ref','refs/lubyanka/candidates/c1',tree);
  const task={id:'T',attempt:1,token:'t',head,lockHash:'h'},candidate={id:'c1',head,attempt:1,lockHash:'h',tree};
  const classify=async(base,make)=>{
    const modules={voenpred:await import(pathToFileURL(base+'src/core/voenpred/voenpred.mjs').href),
      ports:await import(pathToFileURL(base+'src/core/shared/ports.mjs').href),
      runtime:await import(pathToFileURL(base+'native-runtime.mjs').href),
      adapter:await import(pathToFileURL(base+'verify-adapter.mjs').href),
      lab:await import(pathToFileURL(base+'src/core/shared/lab.mjs').href)};
    let failure;
    try {make(modules,repo,head);} catch (error) {failure=error;}
    assert.ok(failure,'the scenario must fail');
    const verdict=modules.voenpred.inspect(repo,task,candidate,new Proxy({},{get:(_,key)=>{if (key==='protected_hashes.json') throw failure;}}));
    return {type:verdict.type,faultCode:verdict.faultCode,runtimeCode:failure.runtimeCode,ruleId:verdict.rule_id,stage:verdict.stage,verdict:verdict.verdict};
  };
  const result={};
  for (const [name,make] of Object.entries(failures)) {
    const now=await classify(here,make),was=await classify(there,make);
    assert.deepEqual(now,was,name+': classified differently from 0.14.7');
    result[name]=now;
  }
  return result;
}

test('refusals are classified as 0.14.7 classified the errors they replaced: host check, native runtime, verify adapter, measurement protocol, cancellation',async t=>{
  const row={id:'R-1',cmd:['true'],required:true},measuring={...row,measurement:{metric:'m',expected:1}};
  const cancelFile=join(mkdtempSync(join(tmpdir(),'lubyanka-cancel-')),'cancel.json');
  t.after(()=>rmSync(join(cancelFile,'..'),{recursive:true,force:true}));
  writeFileSync(cancelFile,JSON.stringify({status:'cancelled',task:'t'}));
  const result=await classifyAgainstRelease(t,{
    'failing host check':({ports})=>ports.verifyCommands([row],()=>({exitCode:1,stdout:'',stderr:'boom'}),[]),
    'host check outside its expected range':({ports})=>ports.verifyCommands([measuring],()=>({exitCode:0,stdout:'2',stderr:''}),[]),
    'measurement protocol fault':({ports})=>ports.verifyCommands([measuring],()=>({exitCode:0,stdout:'x',stderr:''}),[]),
    'native runtime fingerprint of an old image':({runtime})=>runtime.identify('old-image:latest'),
    'native runtime refuses its configuration':({runtime})=>runtime.identify('not a configuration!'),
    'verify adapter refuses an unknown adapter':({adapter})=>adapter.runVerification('/nonexistent','tree',{verifyAdapter:'nope'},[],1000),
    // The isolated runner reports TIMEOUT and the command said nothing but a line break: the runner's code still decides (FAULT).
    'native runner times out after writing only a line break to stderr':({lab},repo,head)=>
      lab.runLab(repo,head,'native',['node','-e','process.stderr.write("\\n");setInterval(()=>{},1000)'],undefined,{timeout:1500}),
    'cancellation':({lab})=>{
      const before=process.env.LUBYANKA_ACTIVE_CANCEL_FILE;
      process.env.LUBYANKA_ACTIVE_CANCEL_FILE=cancelFile;
      try {lab.checkCancellation();} finally {if (before===undefined) delete process.env.LUBYANKA_ACTIVE_CANCEL_FILE; else process.env.LUBYANKA_ACTIVE_CANCEL_FILE=before;}
    },
  });
  assert.deepEqual(result['failing host check'].type,'DELTA');
  const timedOut=result['native runner times out after writing only a line break to stderr'];
  assert.deepEqual([timedOut.type,timedOut.faultCode],['FAULT','TIMEOUT']);
  assert.deepEqual([result.cancellation.type,result.cancellation.faultCode],['FAULT','CANCELLED']);
  assert.deepEqual([result['measurement protocol fault'].type,result['measurement protocol fault'].runtimeCode],['FAULT','INVALID_MEASUREMENT']);
  assert.deepEqual([result['native runtime fingerprint of an old image'].type,result['native runtime fingerprint of an old image'].faultCode],['FAULT','RUNTIME_CHANGED']);
});

// Moved here from refusals.test.mjs: it starts Git repositories, which the sandboxed unit run of the host checks cannot.
test('a refusal that reaches the verdict classifier is classified as a plain Error was in 0.14.7: DELTA without a faultCode, and runtimeCode still wins', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'refusal-class-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.invalid' } }).trim();
    git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'c');
    const head = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
    git('update-ref', 'refs/lubyanka/candidates/c1', tree);
    const task = { id: 'T', attempt: 1, token: 't', head, lockHash: 'h' };
    const candidate = { id: 'c1', head, attempt: 1, lockHash: 'h', tree };
    // The check reads the locked packet after the binding check: whatever it throws is the failure of the candidate.
    const run = failure => inspect(dir, task, candidate, new Proxy({}, { get: (_, key) => { if (key === 'protected_hashes.json') throw failure(); } }));
    for (const make of [() => new Error('plain'), () => refusal('TEST-CLASS', 'INPUT', '머리말', { cause: SAME, next: 'x' })]) {
      const verdict = run(make);
      assert.equal(verdict.verdict, 'REJECT');
      assert.equal(verdict.type, 'DELTA', JSON.stringify(verdict));
      assert.equal('faultCode' in verdict, false);
    }
    const faulted = run(() => Object.assign(refusal('TEST-CLASS', 'INPUT', '머리말', { cause: SAME, next: 'x' }), { runtimeCode: 'MEASURE_PROTOCOL' }));
    assert.deepEqual([faulted.type, faulted.faultCode], ['FAULT', 'MEASURE_PROTOCOL']);
    const coded = run(() => refusal('TEST-CLASS', 'INPUT', '머리말', { cause: SAME, next: 'x', code: 'CANCELLED' }));
    assert.deepEqual([coded.type, coded.faultCode], ['FAULT', 'CANCELLED']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- decision 102: a refused session install or run says the head the adapter said, as 0.14.7 did ---------------------------
test('session-install and session-run refuse with the head of 0.14.7, and the same exit code',t=>{
  const old=released(t).bin;
  const world=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-session-refusals-')));
  t.after(()=>rmSync(world,{recursive:true,force:true}));
  const gitPath=execFileSync('which',['git'],{encoding:'utf8'}).trim();
  const tools=join(world,'tools'),bare=join(world,'bare'),fake=join(world,'fake');
  for (const dir of [tools,bare,fake]) mkdirSync(dir);
  symlinkSync(gitPath,join(tools,'git'));symlinkSync(gitPath,join(fake,'git'));
  writeFileSync(join(fake,'codex'),'#!/bin/sh\ncat >/dev/null\nif [ -n "$FAKE_ONE" ]; then echo \'{"type":"turn.started"}\'; else echo notjson; fi\n',{mode:0o755});
  symlinkSync(gitPath,join(bare,'git'));
  const base={HOME:world,TMPDIR:world,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
  const repo=(name,extra=()=>{})=>{
    const root=join(world,name);
    mkdirSync(root);
    execFileSync('git',['init','-q','-b','develop'],{cwd:root,env:{...base,PATH:process.env.PATH}});
    extra(root);
    return root;
  };
  const cli=(bin,args,env)=>{
    const result=spawnSync(process.execPath,[bin,...args],{env:{...base,...env},encoding:'utf8',timeout:120000});
    return {code:result.status,head:String(result.stderr).split(/ · |\n/u)[0].trim(),stderr:result.stderr};
  };
  const real={PATH:process.env.PATH};
  const order=join(world,'order.txt');
  writeFileSync(order,'Do the thing.\n');
  const cases=[
    ['a sandbox setting of the project',(bin,root)=>cli(bin,['session-install',root],real),
      root=>{mkdirSync(join(root,'.codex'));writeFileSync(join(root,'.codex','config.toml'),'sandbox_mode = "workspace-write"\n');},'세션 읽기 전용 설정이 충돌합니다'],
    ['CODEX_HOME in the working folder',(bin,root)=>cli(bin,['session-install',root],{...real,CODEX_HOME:join(root,'.codex')}),()=>{},'사용자 전역 설정과 분리된'],
    ['a broken hooks.json',(bin,root)=>cli(bin,['session-install',root],real),
      root=>{mkdirSync(join(root,'.codex'));writeFileSync(join(root,'.codex','hooks.json'),'{ broken');},'JSON'],
    ['no codex on the path',(bin,root)=>{cli(bin,['session-install',root],real);return cli(bin,['session-run',root,order],{PATH:bare});},()=>{},'spawn codex ENOENT'],
    ['an output that is not JSON',(bin,root)=>{cli(bin,['session-install',root],real);return cli(bin,['session-run',root,order],{PATH:fake});},()=>{},'JSON 이벤트'],
    ['a client that opens no thread',(bin,root)=>{cli(bin,['session-install',root],real);return cli(bin,['session-run',root,order],{PATH:fake,FAKE_ONE:'1'});},()=>{},'클라이언트 세션 결합 오류'],
  ];
  let n=0;
  for (const [name,go,prepare,expected] of cases) {
    const before=go(old,repo('old-'+(++n),prepare)),after=go(bin,repo('new-'+n,prepare));
    assert.equal(before.code,1,name+' (0.14.7): '+before.stderr);
    assert.ok(before.head.includes(expected),name+' (0.14.7): '+before.head);
    assert.equal(after.code,before.code,name);
    assert.equal(after.head,before.head,name+': '+after.stderr);
  }
});

// --- decision 128: closing a ledger from the command line ------------------------------------------------------------------
const closeNote='명령줄로 정리됨(사용자 확인이 기록되지 않음)';
const refusedClose=(done,head)=>{
  assert.equal(done.code,1,done.out);
  assert.ok(done.out.startsWith(head),done.out);
  assert.match(done.out,/ · 원인: .+ · 다음: .+/u,'the refusal names its cause and a next step');
};

test('ledger close refuses what it must refuse and records what it closes: a running ledger, an unknown ledger, a bad evidence commit, a second close',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const before=r.ledger(),campaign=before.campaign,task=before.plan.task;
  // A reservation that names this very process, with its recorded start time, is a run that is alive now.
  const {ownLease}=await import('./src/core/control/halt.mjs');
  const held=await gosplanModule.latest(r.root);
  held.tasks[0].worker={session:'running-now',status:'RUNNING',...ownLease(),candidates:[]};
  await gosplanModule.publish(r.root,held);
  const running=r.ledger();
  const refusedRunning=r.cli('ledger','close','--campaign',campaign,'--reason','stop it');
  refusedClose(refusedRunning,'실행 중인 원장은 정리할 수 없습니다');
  assert.match(refusedRunning.out,new RegExp('원인: 과업 TASK-01의 워커나 감찰\\(pid '+process.pid+'(, 명령줄: .+)?\\)이 지금 돌고 있습니다'));
  assert.equal(r.ledger().revision,running.revision,'nothing was written');
  // The same reservation, once its process is gone (the start time no longer matches), is only a record.
  const stale=await gosplanModule.latest(r.root);
  stale.tasks[0].worker={session:'dead',status:'RUNNING',pid:process.pid,started:'Mon Jan  1 00:00:00 2001',candidates:[]};
  await gosplanModule.publish(r.root,stale);
  const afterStale=r.ledger();
  // Usage and identification.
  refusedClose(r.cli('ledger','close','--reason','x'),'정리할 원장을 하나 지정하세요');
  refusedClose(r.cli('ledger','close','--campaign',campaign,'--task',task,'--reason','x'),'정리할 원장을 하나 지정하세요');
  refusedClose(r.cli('ledger','close','--campaign',campaign),'정리 사유가 필요합니다');
  refusedClose(r.cli('ledger','close','--campaign',campaign,'--reason','   '),'정리 사유가 필요합니다');
  refusedClose(r.cli('ledger','close','--campaign','deadbeefdeadbeef','--reason','x'),'정리할 원장이 이 저장소에 없습니다');
  refusedClose(r.cli('ledger','close','--task','12345678-1234-1234-1234-123456789012','--reason','x'),'정리할 원장이 이 저장소에 없습니다');
  refusedClose(r.cli('ledger','close','--campaign','abc','--reason','x'),'정리할 원장을 알 수 없습니다');
  // Evidence: a commit that is not in the repository, and one that is on neither the ledger's branch nor the integration history.
  refusedClose(r.cli('ledger','close','--campaign',campaign,'--reason','x','--evidence','0000000000000000000000000000000000000001'),'근거 커밋이 이 저장소에 없습니다');
  const orphan=r.git('commit-tree','-m','not on any branch',r.git('rev-parse','HEAD^{tree}'));
  refusedClose(r.cli('ledger','close','--campaign',campaign,'--reason','x','--evidence',orphan),'근거 커밋이 원장의 브랜치에도 통합 이력에도 없습니다');
  assert.equal(r.ledger().revision,afterStale.revision,'no refusal wrote anything');
  // Closed by the task id, with the integration tip as evidence (it is in the integration history).
  const tip=r.git('rev-parse','develop');
  const done=r.cli('ledger','close','--task',task,'--reason','finished by hand, the ledger is not needed','--evidence',tip);
  assert.equal(done.code,0,done.out);
  const out=JSON.parse(done.stdout);
  assert.equal(out.status,'closed');assert.equal(out.closed.note,closeNote);assert.deepEqual(out.closed.evidence,[tip]);
  const closed=r.ledger();
  assert.equal(closed.revision,afterStale.revision+1);
  assert.deepEqual(closed.tasks.map(row=>row.state),['USER_CLOSED']);
  assert.deepEqual(closed.tasks[0].closed,{from:'IN_PROGRESS',via:'cli',reason:'finished by hand, the ledger is not needed',evidence:[tip],at:closed.closed.at,version:packageVersionOf});
  assert.equal(closed.tasks[0].worker.session,'dead','nothing the ledger recorded is deleted');
  assert.equal(closed.closed.via,'cli');assert.deepEqual(closed.closed.tasks,[{id:'TASK-01',from:'IN_PROGRESS'}]);
  const recordFile=join(r.root,'.git','lubyanka','gosplan',String(closed.revision).padStart(12,'0'),'ledger-close.json');
  assert.equal(hash(readFileSync(recordFile)),closed.closed.record,'the close record is written beside the revision and sealed in it');
  // Every later read of the ledger passes: the halt proof check and the seal read it as before.
  const status=JSON.parse(r.cli('gosplan','status').stdout);
  assert.equal(status.closed.note,closeNote);assert.equal(status.closed.reason,'finished by hand, the ledger is not needed');assert.deepEqual(status.closed.evidence,[tip]);
  // Closing twice, and closing a ledger that is not the latest one's.
  refusedClose(r.cli('ledger','close','--campaign',campaign,'--reason','again'),'이미 정리된 원장입니다');
  assert.equal(r.ledger().revision,closed.revision);
  // begin shows it, and the closed ledger holds nothing back: the next order is prepared on the same branch, owes nothing and replaces nothing.
  const text=join(r.dir,'next-order.md');writeFileSync(text,r.otherOrder);
  const begun=r.cli('begin',text);
  assert.equal(begun.code,0,begun.out);
  assert.equal(JSON.parse(begun.stdout).closed.note,closeNote);
  const next=r.otherControl();
  r.beginHere(next);
  const prepared=r.cli('gosplan','prepare',next);
  assert.equal(prepared.code,0,prepared.out);
  const now=r.ledger();
  assert.notEqual(now.campaign,campaign);assert.equal(now.owed,undefined);assert.equal(now.supersedes,undefined);
});

// State (가), built by the released 0.14.7: TASK-01 in progress and its worker killed, the recovery spent, the branch deleted and the task state
// of the work copy taken by another order. Nothing in 0.14.7 closes it without running the worker again.
test('a ledger 0.14.7 left in progress with its recovery spent, its branch deleted and its task state overwritten is closed from the command line, and the next order runs to finish',async t=>{
  const old=released(t);
  const r=await twoTaskRepository(t,'ok/ok',{old});
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  // 0.14.7 runs the worker; the provider hangs; the run and the provider are killed by their process IDs.
  writeFileSync(join(r.dir,'hang'),'1');
  const child=spawn(process.execPath,[old.bin,'execute',r.root],{cwd:r.root,env:r.env,stdio:'ignore'});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  const pidsFile=join(r.dir,'hang.pids');
  for (const deadline=Date.now()+90000; Date.now()<deadline && !(existsSync(pidsFile) && r.ledger().tasks.some(task=>task.worker?.status==='RUNNING'));) await new Promise(resolve=>setTimeout(resolve,200));
  assert.ok(r.ledger().tasks.some(task=>task.worker?.status==='RUNNING'),'the worker reached RUNNING');
  child.kill('SIGKILL');await exited;
  for (const pid of readFileSync(pidsFile,'utf8').trim().split('\n').map(Number)) { try { process.kill(pid,'SIGKILL'); } catch { /* already gone */ } }
  rmSync(join(r.dir,'hang'),{force:true});
  const stranded=r.ledger(),task=stranded.plan.task,headA=stranded.head;
  // Another order is begun on another branch, and the work copy returns to the branch of the first with the first's end.
  r.git('switch','-q','develop');r.git('branch','-D','feature/x');
  r.git('switch','-qc','feature/y');
  const controlB=r.begin('control-b',r.rewritten);
  r.git('branch','feature/x',headA);r.git('switch','-q','feature/x');
  assert.notEqual(JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8')).task,task,'the task state is the other order\'s');
  // Decision 125: this code refuses `execute` on the plan receipt before it recovers, so the one recovery is not spent.
  await r.useNew();
  const decisions=()=>r.ledger().tasks[0].decisions?.map(row=>row.action) ?? [];
  const revision=r.ledger().revision;
  for (let round=0;round<2;round++) {
    const refused=r.cli('execute');
    assert.equal(refused.code,1,refused.out);
    assert.match(refused.out,/승인한 개발 계획과 고스플란의 원문 또는 기준 커밋이 다릅니다/u);
    assert.deepEqual(decisions(),[],'no recovery was written');
    assert.equal(r.ledger().revision,revision);
  }
  // 0.14.7 itself writes the recovery first and refuses after (the same state, the same refusal).
  const released0147=r.sh(process.execPath,[old.bin,'execute',r.root],r.root);
  assert.equal(released0147.code,1,released0147.out);
  assert.match(released0147.out,/승인한 개발 계획과 고스플란의 원문 또는 기준 커밋이 다릅니다/u);
  assert.deepEqual(decisions(),['RECOVER'],'0.14.7 spent the recovery on a run it then refused');
  // The branch is deleted: state (가).
  r.git('switch','-q','develop');r.git('branch','-D','feature/x');
  // Nothing else opens: a new order is held back by the unfinished ledger.
  r.git('switch','-q','feature/y');
  const held=r.cli('gosplan','prepare',controlB);
  assert.equal(held.code,1,held.out);
  assert.match(held.out,/^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u);
  // Closed from the command line by the task id; the worker does not run again.
  const closing=r.cli('ledger','close','--task',task,'--reason','the order was done by hand and the branch was deleted');
  assert.equal(closing.code,0,closing.out);
  const closed=r.ledger();
  assert.deepEqual(closed.tasks.map(row=>row.id+' '+row.state),['TASK-01 USER_CLOSED','TASK-02 USER_CLOSED']);
  assert.deepEqual(closed.tasks.map(row=>row.closed.from),['IN_PROGRESS','PENDING']);
  assert.equal(closed.revision,revision+2,'the recovery of 0.14.7 and the close are the two revisions after the stranded one');
  assert.deepEqual(closed.tasks[0].decisions.map(row=>row.action),['RECOVER'],'the record of the recovery stays');
  const status=JSON.parse(r.cli('gosplan','status').stdout);
  assert.equal(status.closed.note,closeNote);
  assert.equal(status.owed,undefined,'the close creates no debt');
  // The next unrelated order opens on a new branch at the integration tip, runs and finishes.
  r.fresh('feature/z');
  const next=r.begin('control-next',r.added);
  const executed=r.cli('execute',next);
  assert.equal(executed.code,0,executed.out);
  assert.equal(JSON.parse(executed.stdout).status,'done');
  assert.notEqual(r.ledger().campaign,closed.campaign);assert.equal(r.ledger().owed,undefined);
  r.finishMerge('feature/z');
});

// State (나), built by the released 0.14.7: TASK-01 quarantined for exhausted retries, TASK-02 done, a commit by hand with the hooks off on the same
// branch, and that branch's verify feature blocked by the quarantine.
test('a ledger quarantined for exhausted retries with a hooks-off commit on its branch is closed with that commit as evidence: the branch verifies and finishes, the base check accepts exactly that commit',async t=>{
  const old=released(t);
  const r=await twoTaskRepository(t,'wrong/ok',{old});
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  r.cli('execute');
  assert.deepEqual(r.ledger().tasks.map(row=>row.id+' '+row.state),['TASK-01 QUARANTINED','TASK-02 DONE']);
  assert.equal(r.ledger().tasks[0].hold,'PURGES_EXHAUSTED');
  writeFileSync(join(r.root,'a.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','by hand, hooks off');
  const evidence=r.git('rev-parse','HEAD'),campaign=r.ledger().campaign;
  const blocked=r.cli('verify','feature');
  assert.notEqual(blocked.code,0,blocked.out);
  assert.match(blocked.out,/격리된 태스크가 남아 있습니다\./u);
  await r.useNew();
  // Another commit of the same kind that is not named: a child of the evidence commit that no branch holds.
  const other=r.git('commit-tree','-p',evidence,'-m','another commit by hand',evidence+'^{tree}');
  const {unauditedBase}=await import('./src/core/control/fallback.mjs');
  const tip=r.git('rev-parse','develop');
  assert.deepEqual((await unauditedBase(r.root,other,tip)).commits,[other,evidence],'both are unaudited before the close');
  // Until the ledger is closed the quarantine still blocks the branch, and a commit that is not on the branch is no evidence.
  assert.match(r.cli('verify','feature').out,/격리된 태스크가 남아 있습니다\./u);
  refusedClose(r.cli('ledger','close','--campaign',campaign,'--reason','by hand','--evidence',other),'근거 커밋이 원장의 브랜치에도 통합 이력에도 없습니다');
  const closing=r.cli('ledger','close','--campaign',campaign.slice(0,12),'--reason','TASK-01 was done by hand on this branch','--evidence',evidence);
  assert.equal(closing.code,0,closing.out);
  const closed=r.ledger();
  assert.deepEqual(closed.tasks.map(row=>row.id+' '+row.state),['TASK-01 USER_CLOSED','TASK-02 DONE']);
  assert.equal(closed.tasks[0].halt_proof.reason,'PURGES_EXHAUSTED','the quarantine record stays');
  assert.deepEqual(closed.closed.evidence,[evidence]);
  // The base check: the evidence commit is accounted for, any other commit is still not.
  assert.deepEqual((await unauditedBase(r.root,evidence,tip)).commits,[],'the evidence commit is not refused');
  assert.deepEqual((await unauditedBase(r.root,other,tip)).commits,[other],'a commit that is not evidence still is');
  // The remaining finished task of that ledger is verified, merged and finished from the branch.
  const feature=r.cli('verify','feature');
  assert.equal(feature.code,0,feature.out);
  r.finishMerge('feature/x');
  const reported=JSON.parse(readFileSync(join(r.root,'.git','lubyanka','report-'+JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8')).task+'-merge.json'),'utf8'));
  assert.match(JSON.stringify(reported),/명령줄로 정리됨\(사용자 확인이 기록되지 않음\)/u,'the report says how the ledger was closed');
});

// Decision 133: a session that holds a task whose ledger was closed from the command line is not kept from ending its turn.
test('the Stop hook lets a turn end on a ledger closed from the command line and says how it was closed',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const closing=r.cli('ledger','close','--task',r.begun.task,'--reason','closed from the command line for the session test');
  assert.equal(closing.code,0,closing.out);
  const stop=r.stop();
  assert.equal(stop.decision,undefined,JSON.stringify(stop));
  assert.match(stop.systemMessage,/명령줄로 정리됨\(사용자 확인이 기록되지 않음\)/u);
  assert.match(stop.systemMessage,/closed from the command line for the session test/u);
  assert.equal(r.providerCalls(),0,'no worker was run');
});

// --- decision 134: what the first review of the ledger close found ---------------------------------------------------------
const waitUntil=async(check,words,ms=90000)=>{
  for (const deadline=Date.now()+ms; Date.now()<deadline;) { if (check()) return; await new Promise(resolve=>setTimeout(resolve,200)); }
  assert.fail(words);
};
// A ledger of two tasks whose worker is hung and then killed, with the provider processes killed too: the run that died.
const strandedRun=async r=>{
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  writeFileSync(join(r.dir,'hang'),'1');
  const child=spawn(process.execPath,[currentBin,'execute',r.root],{cwd:r.root,env:r.env,stdio:'ignore'});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  const pidsFile=join(r.dir,'hang.pids');
  await waitUntil(()=>existsSync(pidsFile) && r.ledger().tasks.some(task=>task.worker?.status==='RUNNING'),'the worker never reached RUNNING');
  child.kill('SIGKILL');await exited;
  for (const pid of readFileSync(pidsFile,'utf8').trim().split('\n').map(Number)) { try { process.kill(pid,'SIGKILL'); } catch { /* already gone */ } }
  rmSync(join(r.dir,'hang'),{force:true});
  return r.ledger();
};
const decisionsOf=r=>r.ledger().tasks[0].decisions?.map(row=>row.action) ?? [];
// TASK-01 done by its worker, then TASK-02's worker hung and the run killed: the ledger end is TASK-01's worker commit, which only the ledger branch holds
// (it is not the integration tip), the shape where the copy of the branch matters to the hooks (decision 138).
const strandedAfterOne=async r=>{
  for (const name of ['codex','claude']) {
    const file=join(r.dir,'providers',name);const text=readFileSync(file,'utf8');
    const patched=text.replace("if (kind==='work' && fs.existsSync(","if (kind==='work' && file==='b.cjs' && fs.existsSync(");
    assert.notEqual(patched,text,'the shim was patched');writeFileSync(file,patched,{mode:0o755});
  }
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  writeFileSync(join(r.dir,'hang'),'1');
  const child=spawn(process.execPath,[currentBin,'execute',r.root],{cwd:r.root,env:r.env,stdio:'ignore'});
  const exited=new Promise(resolve=>child.once('exit',resolve));
  const pidsFile=join(r.dir,'hang.pids');
  await waitUntil(()=>existsSync(pidsFile) && r.ledger().tasks[0].state==='DONE' && r.ledger().tasks[1].worker?.status==='RUNNING','TASK-02 never reached RUNNING after TASK-01 was done',180000);
  child.kill('SIGKILL');await exited;
  for (const pid of readFileSync(pidsFile,'utf8').trim().split('\n').map(Number)) { try { process.kill(pid,'SIGKILL'); } catch { /* already gone */ } }
  rmSync(join(r.dir,'hang'),{force:true});
  const ledger=r.ledger();
  assert.equal(ledger.tasks[0].state,'DONE');assert.notEqual(ledger.head,r.git('rev-parse','develop'),'the ledger end is not the integration tip');
  return ledger;
};
const handCommit=(r,text='hand\n')=>{
  writeFileSync(join(r.root,'contract-hand.txt'),text);r.git('add','contract-hand.txt');
  r.git('-c','core.hooksPath=/dev/null','commit','-qm','by hand after the run died');
  return r.git('rev-parse','HEAD');
};
// The refusal's own words, run as written: every git step in the order given, each of which the installed hooks must accept.
const flatOut=out=>String(out).replace(/\s+/gu,' ');
const runSteps=(r,steps)=>{ for (const args of steps) { const done=r.sh('git',args,r.root); assert.equal(done.code,0,'git '+args.join(' ')+'\n'+done.out); } };
const reachableFromBranch=(r,commit)=>r.sh('git',['branch','--contains',commit,'--format=%(refname:short)'],r.root).out.trim().split('\n').filter(Boolean);
const executeToEnd=(r,ledgerTasks=2)=>{
  const go=r.cli('execute');
  assert.equal(go.code,0,go.out);
  assert.equal(JSON.parse(go.stdout).status,'done');
  assert.deepEqual(r.ledger().tasks.map(row=>row.state),Array(ledgerTasks).fill('DONE'));
};

test('a ledger closed with nothing done is closed, not done: execute says closed, and verify feature takes no feature from it; evidence is named only by the flags',async t=>{
  const r=await twoTaskRepository(t,'ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  const campaign=r.ledger().campaign;
  // A word after the flags is no evidence commit (decision 134): it is a wrong use, and nothing is written.
  const before=r.ledger().revision;
  const wrong=r.cli('ledger','close','--campaign',campaign,'--reason','nothing to do','--evidence',r.git('rev-parse','HEAD'),r.git('rev-parse','HEAD'));
  assert.equal(wrong.code,1,wrong.out);assert.match(wrong.out,/lubyanka 사용법을 확인하세요/u);
  assert.equal(r.ledger().revision,before);
  assert.equal(r.cli('ledger','close','--campaign',campaign,'--reason','nothing to do').code,0);
  const executed=r.cli('execute');
  assert.equal(executed.code,0,executed.out);
  const said=JSON.parse(executed.stdout);
  assert.equal(said.status,'closed');assert.equal(said.closed.note,closeNote);assert.deepEqual(said.closed.tasks.map(row=>row.id),['TASK-01','TASK-02']);
  const verify=r.cli('verify','feature');
  assert.equal(verify.code,1,verify.out);
  assert.match(verify.out,/이 지시는 사용자 정리로 닫혀 검증할 기능이 없습니다 · 원인: .+ · 다음: 새 지시를 begin으로 시작하세요/u);
  for (const file of ['a.cjs','b.cjs']) assert.equal(readFileSync(join(r.root,file),'utf8'),'exports.value=()=>0;\n','nothing was written to the product');
});

test('execute refuses before it writes the recovery when the ledger branch is not checked out or is gone, and a closed stranded run frees its worker slot',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedRun(r);
  const revision=stranded.revision;
  r.git('switch','-q','develop');
  const away=r.cli('execute');
  assert.equal(away.code,1,away.out);
  assert.match(away.out,/^원장의 브랜치에서 실행해야 합니다 · 원인: 지금 작업 브랜치는 develop이고 원장은 feature\/x에 있습니다\..* · 다음: git switch feature\/x/u);
  assert.deepEqual(decisionsOf(r),[],'no recovery was written');assert.equal(r.ledger().revision,revision);
  r.git('branch','-m','feature/x','feature/gone');
  const gone=r.cli('execute');
  assert.equal(gone.code,1,gone.out);
  assert.match(gone.out,/^원장의 브랜치가 없어 실행을 이어 갈 수 없습니다 · 원인: 브랜치 feature\/x이\(가\) 이 저장소에 없습니다\..* · 다음: git branch feature\/x /u);
  assert.deepEqual(decisionsOf(r),[]);assert.equal(r.ledger().revision,revision);
  // The recovery is still the ledger's: the branch back, the run goes on.
  r.git('branch','-m','feature/gone','feature/x');r.git('switch','-q','feature/x');
  assert.equal(r.cli('execute').code,0);
  assert.deepEqual(decisionsOf(r),['RECOVER']);
});

test('the next step execute names when the ledger branch gained a hand commit is one the package hooks accept: following it word for word puts the branch back at the ledger end',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedRun(r);
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','by hand after the run died');
  const hand=r.git('rev-parse','HEAD');
  const refused=r.cli('execute');
  assert.equal(refused.code,1,refused.out);
  assert.deepEqual(decisionsOf(r),[],'no recovery was written');
  const text=refused.out.replace(/\s+/gu,' ');
  const m=/다음: 먼저 git branch (\S+)로 사본을 두세요\(.*?\)\. 그 뒤 git switch --detach 와 git branch -D (\S+) 와 git branch (\S+) ([0-9a-f]{40})를 차례로 실행하고 git switch (\S+)로 돌아오세요/u.exec(text);
  assert.ok(m,text);
  const [,copy,drop,name,end,back]=m;
  assert.equal(end,stranded.head);assert.equal(drop,name);assert.equal(back,name);
  assert.ok(!text.includes('git branch -f '+name+' '),'the step the hooks refuse is not named');
  for (const args of [['branch',copy],['switch','--detach']]) {
    const done=r.sh('git',args,r.root);
    assert.equal(done.code,0,'git '+args.join(' ')+'\n'+done.out);
  }
  const forced=r.sh('git',['branch','-f',name,end],r.root);
  assert.notEqual(forced.code,0,'the hooks refuse the forced move the old step named');
  assert.equal(r.git('rev-parse',name),hand);
  for (const args of [['branch','-D',drop],['branch',name,end],['switch',back]]) {
    const done=r.sh('git',args,r.root);
    assert.equal(done.code,0,'git '+args.join(' ')+'\n'+done.out);
  }
  assert.equal(r.git('rev-parse',name),stranded.head);
  assert.equal(r.git('rev-parse',copy),hand,'the hand commit is kept on the copy');
  assert.equal(r.cli('execute').code,0);
  assert.deepEqual(decisionsOf(r),['RECOVER']);
});

test('the branch-end hint starts with the copy: where the ledger end is an earlier task\'s commit only the ledger branch holds, following it word for word keeps that commit and the run goes on; skipping the copy is refused by the hooks',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedAfterOne(r);
  const done=stranded.tasks[0].merged ?? stranded.head;
  assert.deepEqual(reachableFromBranch(r,stranded.head),['feature/x'],'only the ledger branch holds the finished task');
  const hand=handCommit(r);
  const refused=r.cli('execute');
  assert.equal(refused.code,1,refused.out);
  assert.deepEqual(decisionsOf(r),[],'no recovery was written');
  const text=flatOut(refused.out);
  const m=/다음: 먼저 git branch (\S+)로 사본을 두세요\(.*?\)\. 그 뒤 git switch --detach 와 git branch -D (\S+) 와 git branch (\S+) ([0-9a-f]{40})를 차례로 실행하고 git switch (\S+)로 돌아오세요/u.exec(text);
  assert.ok(m,text);
  const [,copy,drop,name,end,back]=m;
  assert.equal(end,stranded.head);assert.equal(drop,name);assert.equal(back,name);
  assert.ok(!text.includes('git branch -f '+name+' '),'the step the hooks refuse is not named');
  runSteps(r,[['branch',copy],['switch','--detach']]);
  assert.notEqual(r.sh('git',['branch','-f',name,end],r.root).code,0,'the hooks refuse the forced move');
  runSteps(r,[['branch','-D',drop],['branch',name,end],['switch',back]]);
  assert.equal(r.git('rev-parse',name),stranded.head);assert.equal(r.git('rev-parse',copy),hand,'the hand commit is kept on the copy');
  assert.ok(reachableFromBranch(r,done).includes(name),'the finished task is on a branch');
  executeToEnd(r);
  assert.deepEqual(r.ledger().tasks.flatMap(row=>row.decisions?.map(d=>d.action) ?? []),['RECOVER']);
  assert.ok(reachableFromBranch(r,stranded.head).includes(name),'the finished task commit stays on a branch after the run');
  assert.equal(r.cli('verify','feature').code,0);
  // The first step is not optional: without the copy the hooks refuse to make the branch again, and the finished task would be on no branch.
  const q=await twoTaskRepository(t,'ok/ok');
  const second=await strandedAfterOne(q);
  handCommit(q);
  runSteps(q,[['switch','--detach'],['branch','-D','feature/x']]);
  const skipped=q.sh('git',['branch','feature/x',second.head],q.root);
  assert.notEqual(skipped.code,0,'the hooks refuse the branch made again without the copy');
  assert.match(skipped.out,/통과 기록이 없습니다/u);
});

test('the hint for a branch moved below the ledger end names where the end is held: another branch that holds it, or the close',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedAfterOne(r);
  r.git('branch','keep-end',stranded.head);
  r.git('-c','core.hooksPath=/dev/null','reset','-q','--hard','HEAD~1');
  assert.notEqual(r.git('rev-parse','HEAD'),stranded.head);
  const refused=r.cli('execute');
  assert.equal(refused.code,1,refused.out);assert.deepEqual(decisionsOf(r),[]);
  const text=flatOut(refused.out);
  const m=/다음: 브랜치가 원장 끝 아래로 옮겨졌습니다\. 먼저 git branch (\S+)-hand로 사본을 두세요\(.*?\)\. 원장 끝을 keep-end 브랜치가 가지고 있어 설치된 훅이 받습니다\. 그 뒤 git switch --detach 와 git branch -D (\S+) 와 git branch (\S+) ([0-9a-f]{40})를 차례로 실행하고 git switch (\S+)로 돌아오세요/u.exec(text);
  assert.ok(m,text);
  const [,copy,drop,name,end,back]=m;
  assert.equal(end,stranded.head);assert.equal(copy,name);
  runSteps(r,[['branch',copy+'-hand'],['switch','--detach'],['branch','-D',drop],['branch',name,end],['switch',back]]);
  assert.equal(r.git('rev-parse',name),stranded.head);
  executeToEnd(r);
  assert.ok(reachableFromBranch(r,stranded.head).includes(name));
  // With no other branch holding the end the hint says so and names the close, and the hooks do refuse the branch it would make.
  const q=await twoTaskRepository(t,'ok/ok');
  const second=await strandedAfterOne(q);
  q.git('-c','core.hooksPath=/dev/null','reset','-q','--hard','HEAD~1');
  const alone=q.cli('execute');
  assert.equal(alone.code,1,alone.out);
  const said=flatOut(alone.out);
  assert.match(said,/다음: 브랜치가 원장 끝 아래로 옮겨졌습니다\. 원장 끝을 가진 다른 브랜치가 없어 되돌릴 수 없습니다\. 원장 끝이 기록된 원격에 있다면 git fetch로 가져온 뒤 execute를 다시 실행하세요\(.*?\)\. 아니면 lubyanka ledger <Git 루트> close --campaign /u);
  assert.ok(!said.includes('거부합니다'),'the hooks may accept the branch from the recorded remote');
  q.git('switch','-q','--detach');q.git('-c','core.hooksPath=/dev/null','branch','-D','feature/x');
  assert.notEqual(q.sh('git',['branch','feature/x',second.head],q.root).code,0,'the hooks refuse the branch the other hints would have named');
  assert.equal(q.cli('ledger','close','--campaign',second.campaign.slice(0,12),'--reason','the branch was moved below the end').code,0);
});

// decision 139: the copy comes first for a branch that was rewritten by hand (hooks off), and following the refusal word for word keeps
// the rewritten commit on a branch. The ledger end is held by another local branch, or only by the remote-tracking copy of the ledger branch.
const amendByHand=r=>{
  writeFileSync(join(r.root,'contract-hand.txt'),'amended\n');r.git('add','contract-hand.txt');
  r.git('-c','core.hooksPath=/dev/null','commit','-q','--amend','-m','the worker commit amended by hand');
  return r.git('rev-parse','HEAD');
};
const followDiverged=(r,stranded,found,holder)=>{
  const refused=r.cli('execute');
  assert.equal(refused.code,1,refused.out);assert.deepEqual(decisionsOf(r),[],'no recovery was written');
  const text=flatOut(refused.out);
  const m=/다음: 브랜치가 원장 끝과 갈라졌습니다\. 먼저 git branch (\S+)로 사본을 두세요\(.*?\)\. (.*?)\. 그 뒤 git switch --detach 와 git branch -D (\S+) 와 git branch (\S+) ([0-9a-f]{40})를 차례로 실행하고 git switch (\S+)로 돌아오세요/u.exec(text);
  assert.ok(m,text);
  const [,copy,why,drop,name,end,back]=m;
  assert.ok(why.includes(holder),why);
  assert.equal(end,stranded.head);
  assert.ok(!/손 커밋을 버리고/u.test(text));
  runSteps(r,[['branch',copy],['switch','--detach'],['branch','-D',drop],['branch',name,end],['switch',back]]);
  assert.ok(reachableFromBranch(r,found).includes(copy),'the amended commit is kept on the copy');
  executeToEnd(r);
  assert.ok(reachableFromBranch(r,stranded.head).includes(name),'the finished task stays on a branch');
  assert.ok(reachableFromBranch(r,found).includes(copy),'the amended commit stays on a branch');
  assert.equal(r.cli('verify','feature').code,0);
};

test('the hint for a branch that diverged from the ledger end starts with the copy: following it word for word keeps the amended commit (local holder)',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedAfterOne(r);
  r.git('branch','keep-end',stranded.head);
  const found=amendByHand(r);
  assert.notEqual(r.sh('git',['merge-base','--is-ancestor',stranded.head,found],r.root).code,0);
  assert.notEqual(r.sh('git',['merge-base','--is-ancestor',found,stranded.head],r.root).code,0);
  followDiverged(r,stranded,found,'keep-end');
});

test('the hint for a branch that diverged from the ledger end starts with the copy: following it word for word keeps the amended commit (only the remote-tracking copy holds the end)',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedAfterOne(r);
  const bare=join(r.dir,'origin.git');
  assert.equal(r.sh('git',['init','-q','--bare',bare],r.dir).code,0);
  assert.equal(r.sh('git',['remote','add','origin',bare],r.root).code,0);
  const pushed=r.sh('git',['push','-q','origin','feature/x'],r.root);assert.equal(pushed.code,0,pushed.out);
  assert.deepEqual(r.sh('git',['for-each-ref','--format=%(refname:short)','--contains',stranded.head,'refs/heads','refs/remotes'],r.root).out.trim().split('\n').sort(),['feature/x','origin/feature/x'],'only the ledger branch and its remote-tracking copy hold the end');
  const found=amendByHand(r);
  followDiverged(r,stranded,found,'origin/feature/x');
});

test('a missing ledger branch whose end only a remote-tracking reference holds: the hint recreates it from that reference, which the hooks accept, and does not say they refuse',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedAfterOne(r);
  const bare=join(r.dir,'origin.git');
  assert.equal(r.sh('git',['init','-q','--bare',bare],r.dir).code,0);
  assert.equal(r.sh('git',['remote','add','origin',bare],r.root).code,0);
  assert.equal(r.sh('git',['push','-q','origin','feature/x'],r.root).code,0);
  runSteps(r,[['switch','--detach'],['branch','-D','feature/x']]);
  const gone=r.cli('execute');
  assert.equal(gone.code,1,gone.out);assert.deepEqual(decisionsOf(r),[]);
  const text=flatOut(gone.out);
  const m=/다음: git branch (\S+) ([0-9a-f]{40}) 를 실행하고 git switch (\S+) 로 옮긴 뒤 execute하세요\(원격 추적 참조 origin\/feature\/x이\(가\) 원장 끝을 가지고 있어 이 참조에서 다시 만드는 것을 설치된 훅이 받습니다\)/u.exec(text);
  assert.ok(m,text);
  assert.ok(!text.includes('거부합니다'));
  const [,name,end,back]=m;
  assert.equal(end,stranded.head);
  runSteps(r,[['branch',name,end],['switch',back]]);
  executeToEnd(r);
  assert.ok(reachableFromBranch(r,stranded.head).includes(name));
});

test('the hint for a missing ledger branch is one the hooks accept: another branch that holds the end brings it back, with none the close is named',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedAfterOne(r);
  r.git('branch','-m','feature/x','feature/gone');
  const gone=r.cli('execute');
  assert.equal(gone.code,1,gone.out);assert.deepEqual(decisionsOf(r),[]);
  const text=flatOut(gone.out);
  const m=/다음: git branch (\S+) ([0-9a-f]{40}) 를 실행하고 git switch (\S+) 로 옮긴 뒤 execute하세요\(원장 끝을 feature\/gone 브랜치가 가지고 있어 설치된 훅이 받습니다\)/u.exec(text);
  assert.ok(m,text);
  const [,name,end,back]=m;
  assert.equal(end,stranded.head);assert.equal(name,back);
  runSteps(r,[['branch',name,end],['switch',back]]);
  executeToEnd(r);
  assert.ok(reachableFromBranch(r,stranded.head).includes(name));
  // No other branch holds the end: the hooks refuse the branch, so the hint names the close and not the branch.
  const q=await twoTaskRepository(t,'ok/ok');
  const second=await strandedAfterOne(q);
  q.git('switch','-q','--detach');q.git('-c','core.hooksPath=/dev/null','branch','-D','feature/x');
  const alone=q.cli('execute');
  assert.equal(alone.code,1,alone.out);assert.deepEqual(decisionsOf(q),[]);
  assert.match(flatOut(alone.out),/다음: 원장 끝을 가진 다른 브랜치가 없습니다\. 원장 끝이 기록된 원격에 있다면 git fetch로 가져온 뒤 execute를 다시 실행하세요\(.*?\)\. 원장을 포기하려면 lubyanka ledger <Git 루트> close --campaign /u);
  assert.ok(!flatOut(alone.out).includes('거부합니다'));
  assert.notEqual(q.sh('git',['branch','feature/x',second.head],q.root).code,0);
  assert.equal(q.cli('ledger','close','--campaign',second.campaign.slice(0,12),'--reason','the branch is gone').code,0);
});

test('closing a stranded run frees the worker slots it held and seals the closed task as a case for the post-run audit',async t=>{
  const r=await twoTaskRepository(t,'ok/ok');
  const stranded=await strandedRun(r);
  const worker=stranded.tasks[0].worker;
  const slots=join(r.root,'.git','lubyanka','worker-sessions',worker.session);
  assert.ok(existsSync(slots),'the run left its worker slots');
  assert.equal(r.cli('ledger','close','--campaign',stranded.campaign,'--reason','the run died and the order is given up').code,0);
  for (const slot of readdirSync(slots)) assert.ok(existsSync(join(slots,slot,'drained.json')),'slot '+slot+' was drained by the close');
  assert.ok(r.ledger().tasks[0].razborTerminal?.id,'the closed task is a case of the post-run audit');
  assert.equal(r.ledger().tasks[1].razborTerminal,undefined,'a task that never ran has no case');
});

test('a deferred order that a later ledger owes is closed by its campaign: the debt is recorded as closed in the carrier and is no longer shown',async t=>{
  const r=await twoTaskRepository(t,'quota');
  const held=r.cli('execute',r.control);
  assert.equal(held.code,2,held.out);
  const first=r.ledger();
  assert.deepEqual(first.tasks.map(row=>row.state),['DONE','IN_PROGRESS']);
  // A second order that writes other files, begun on a new branch at the integration tip, defers the first.
  r.fresh('feature/y');
  const folder=join(r.dir,'control-second');mkdirSync(folder);
  const put=(name,value)=>writeFileSync(join(folder,name),typeof value==='string'?value:JSON.stringify(value));
  put('orders.md',r.rewritten);put('basis.json',{contract:'contract.md'});put('intake.json',{kind:'change'});
  put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  const scope=file=>({read:[],write:[file],snapshots:[],intentional_constraints:[]});
  put('scope.json',{'TASK-01':scope('c.cjs'),'TASK-02':scope('d.cjs')});
  const check=file=>({image:'native',build:['node','--check',file],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+file+"').value()}))"],expected:{value:1}}});
  put('checks.json',{'TASK-01':check('c.cjs'),'TASK-02':check('d.cjs')});
  const workflow=await import(newWorkflow);
  workflow.approveWorkflow(r.root,currentBin,r.env,join(folder,'orders.md'),join(r.dir,'second-plan.json'));
  put('defer.json',{campaign:first.campaign,reason:'the second order goes first'});
  const prepared=r.cli('gosplan','prepare',folder);
  assert.equal(prepared.code,0,prepared.out);
  const carrier=r.ledger();
  assert.ok(carrier.owed,'the second order owes the first');
  assert.equal(carrier.owed.campaign,first.campaign);
  const shown=JSON.parse(r.cli('gosplan','status').stdout);
  assert.equal(shown.owed.campaign,first.campaign);
  // A campaign that is neither of the two is refused, and the refusal says how the deferred order is closed.
  const unknown=r.cli('ledger','close','--campaign','deadbeefdeadbeef','--reason','x');
  refusedClose(unknown,'정리할 원장이 이 저장소에 없습니다');
  assert.ok(unknown.out.includes('--campaign '+first.campaign.slice(0,12)+'로 정리하세요'),unknown.out);
  const closing=r.cli('ledger','close','--campaign',first.campaign,'--reason','the first order is given up');
  assert.equal(closing.code,0,closing.out);
  const said=JSON.parse(closing.stdout);
  assert.equal(said.status,'closed');assert.equal(said.debt,true);assert.equal(said.campaign,first.campaign);assert.equal(said.carrier,carrier.campaign);
  const after=r.ledger();
  assert.equal(after.owed,undefined,'the debt is not owed any more');
  assert.equal(after.campaign,carrier.campaign);assert.deepEqual(after.tasks.map(row=>row.state),carrier.tasks.map(row=>row.state),'the carrier ledger is untouched');
  assert.equal(after.owedClosed[0].campaign,first.campaign);assert.equal(after.owedClosed[0].via,'cli');assert.deepEqual(after.owedClosed[0].tasks,[{id:'TASK-02',from:'IN_PROGRESS'}]);
  assert.equal(JSON.parse(r.cli('gosplan','status').stdout).owed,undefined,'and it is not shown');
  assert.equal(hash(readFileSync(join(r.root,'.git','lubyanka','gosplan',String(after.revision).padStart(12,'0'),'ledger-close.json'))),after.owedClosed[0].record);
  refusedClose(r.cli('ledger','close','--campaign',first.campaign,'--reason','again'),'정리할 원장이 이 저장소에 없습니다');
});

test('a reservation without a start time (0.14.7) whose process number belongs to another process is a record, not a run: the other process is left alone and shown',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const campaign=r.ledger().campaign;
  const forge=async(pid,{started}={})=>{
    const held=await gosplanModule.latest(r.root);
    held.tasks[0].worker={session:'0.14.7',status:'RUNNING',pid,...(started?{started}:{}),candidates:[]};
    await gosplanModule.publish(r.root,held);
  };
  // A process of this package, by its command line, is a run: refused, with the command line shown before any advice to end it.
  const lookalike=spawn(process.execPath,['-e','setTimeout(()=>{},120000)','--','managed.mjs'],{stdio:'ignore'});
  const stranger=spawn('/bin/sleep',['120'],{stdio:'ignore'});
  t.after(()=>{ lookalike.kill('SIGKILL');stranger.kill('SIGKILL'); });
  await forge(lookalike.pid);
  const running=r.cli('ledger','close','--campaign',campaign,'--reason','stale record');
  refusedClose(running,'실행 중인 원장은 정리할 수 없습니다');
  assert.ok(running.out.includes('명령줄: '+process.execPath),running.out);
  assert.ok(running.out.indexOf('명령줄:')<running.out.indexOf('직접 끝낸'),'the command line comes before the advice to end the process');
  // Another process under that number: a record. It is closed, the process is not touched, and what it was is told.
  await forge(stranger.pid);
  const closing=r.cli('ledger','close','--campaign',campaign,'--reason','stale record');
  assert.equal(closing.code,0,closing.out);
  const said=JSON.parse(closing.stdout.slice(closing.stdout.indexOf('{')));
  assert.match(said.warnings.join('\n'),new RegExp('pid '+stranger.pid+',.*명령줄: /bin/sleep 120.*그 프로세스는 건드리지 않았습니다'),'u');
  assert.equal(said.closed.unverified[0].pid,stranger.pid);assert.match(said.closed.unverified[0].command,/\/bin\/sleep 120/u);
  assert.doesNotThrow(()=>process.kill(stranger.pid,0),'the other process still runs');
  assert.equal(r.ledger().tasks[0].state,'USER_CLOSED');
});

test('a reservation without a start time whose number a package process of another repository, holds is a record, not a run of this ledger',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const campaign=r.ledger().campaign;
  const forge=async pid=>{ const held=await gosplanModule.latest(r.root);held.tasks[0].worker={session:'0.14.7',status:'RUNNING',pid,candidates:[]};await gosplanModule.publish(r.root,held); };
  const other=spawn(process.execPath,['-e','setTimeout(()=>{},120000)','/elsewhere/other-repo/node_modules/lubyanka-oracle-scaffold/managed.mjs','_razbor_drain','/elsewhere/other-repo'],{stdio:'ignore'});
  t.after(()=>{ other.kill('SIGKILL'); });
  await forge(other.pid);
  const first=r.cli('ledger','close','--campaign',campaign,'--reason','stale record');
  assert.equal(first.code,0,'another repository package process is not this ledger run: '+first.out);
  assert.doesNotThrow(()=>process.kill(other.pid,0),'it was left alone');
  assert.equal(r.ledger().tasks[0].state,'USER_CLOSED');
});

test('a reservation whose process cannot be looked at is closed with a warning, and the close record says it was not checked',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  assert.equal(r.cli('gosplan','dispatch').code,0);
  const campaign=r.ledger().campaign;
  const held=await gosplanModule.latest(r.root);
  // Process 1 belongs to another user: it cannot be signalled from here, and ps is not asked for a start time that was never written.
  held.tasks[0].worker={session:'0.14.7',status:'RUNNING',pid:1,candidates:[]};
  await gosplanModule.publish(r.root,held);
  const closing=r.cli('ledger','close','--campaign',campaign,'--reason','the record is stale');
  assert.equal(closing.code,0,closing.out);
  const said=JSON.parse(closing.stdout.slice(closing.stdout.indexOf('{')));
  assert.ok(said.warnings.length>=1);
  assert.deepEqual(r.ledger().closed.unverified.map(row=>row.pid),[1]);
  assert.deepEqual(said.closed.unverified.map(row=>row.pid),[1]);
});

test('a close waits for the reservation of a run in another work copy of the repository',async t=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  const campaign=r.ledger().campaign;
  const other=r.inWorktree('feature/w');
  const {controlLease}=await import('./src/core/control/halt.mjs');
  let finished=false,closing;
  await controlLease(other.path,'active-work',async()=>{
    closing=r.spawned('ledger','close','--campaign',campaign,'--reason','another work copy runs').then(done=>{ finished=true;return done; });
    await new Promise(resolve=>setTimeout(resolve,3000));
    assert.equal(finished,false,'the close went on while a run of another work copy held its reservation');
  });
  const done=await closing;
  assert.equal(done.code,0,done.out);
});

test('evidence is added to a ledger that was closed: a hand commit that the close did not name is accepted afterwards, and the refusals name their cause and next step',async t=>{
  const r=await twoTaskRepository(t,'quota');
  r.cli('execute',r.control);
  const before=r.ledger();
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','b by hand, hooks off');
  const evidence=r.git('rev-parse','HEAD');
  assert.equal(r.cli('ledger','close','--campaign',before.campaign,'--reason','b done by hand').code,0);
  // Without the evidence the branch does not verify, and the refusal says why and how it goes on.
  const blocked=r.cli('verify','feature');
  assert.equal(blocked.code,1,blocked.out);
  assert.match(blocked.out,/^현재 지시의 네 단계 원장 완료 기록이 필요합니다 · 원인: 브랜치 끝 [0-9a-f]{12}이 원장 끝 [0-9a-f]{12} 위에 원장의 근거로 적히지 않은 커밋 1개\([0-9a-f]{12}\)를 두고 있습니다 · 다음: lubyanka ledger <Git 루트> close --campaign [0-9a-f]{12} --add-evidence <커밋> --reason "<사유>"/u);
  // Closing again says how evidence is added.
  const again=r.cli('ledger','close','--campaign',before.campaign,'--reason','again');
  refusedClose(again,'이미 정리된 원장입니다');assert.match(again.out,/--add-evidence <커밋>/u);
  // Wrong uses.
  refusedClose(r.cli('ledger','close','--campaign',before.campaign,'--reason','x','--add-evidence',evidence,'--evidence',evidence),'근거를 두 가지로 줄 수 없습니다');
  refusedClose(r.cli('ledger','close','--campaign',before.campaign,'--reason','x','--add-evidence','0000000000000000000000000000000000000001'),'근거 커밋이 이 저장소에 없습니다');
  const closed=r.ledger();
  const added=r.cli('ledger','close','--campaign',before.campaign,'--reason','the commit by hand is the work of TASK-02','--add-evidence',evidence);
  assert.equal(added.code,0,added.out);
  const now=r.ledger();
  assert.equal(now.revision,closed.revision+1,'a new revision, the earlier ones stay');
  assert.deepEqual(now.closed.evidence,[evidence]);assert.deepEqual(now.closed.additions.map(row=>row.evidence),[[evidence]]);
  assert.deepEqual(now.tasks,closed.tasks,'no task record changed');
  assert.equal(hash(readFileSync(join(r.root,'.git','lubyanka','gosplan',String(now.revision).padStart(12,'0'),'ledger-close.json'))),now.closed.record);
  refusedClose(r.cli('ledger','close','--campaign',before.campaign,'--reason','x','--add-evidence',evidence),'더할 근거가 없습니다');
  // Evidence cannot be added to a ledger that was never closed.
  assert.equal(JSON.parse(r.cli('gosplan','status').stdout).closed.additions.length,1);
  // The branch verifies and finishes, and the finish report says on which close record the commit was taken, at the top of the report.
  r.finishMerge('feature/x');
  const state=JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8'));
  const report=readFileSync(join(r.root,'.git','lubyanka','report-'+state.task+'-merge.json'),'utf8');
  assert.match(report,/정리 기록\(campaign [0-9a-f]{12}, 명령줄 정리, 사용자 확인 없음\)의 근거로 받아들인 커밋: [0-9a-f]{12}/u);
  assert.match(report,/명령줄로 정리됨\(사용자 확인이 기록되지 않음\)/u);
  assert.ok(JSON.parse(report).verification?.closed?.note,'the closed ledger and its tasks are at the top level of the verification summary');
});

test('where the evidence of a closed ledger is accepted, begin, status and verify merge say which close record it was: a stacked order does not hide it',async t=>{
  const r=await twoTaskRepository(t,'quota');
  r.cli('execute',r.control);
  const first=r.ledger();
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','b by hand, hooks off');
  const evidence=r.git('rev-parse','HEAD');
  assert.equal(r.cli('ledger','close','--campaign',first.campaign,'--reason','b done by hand','--evidence',evidence).code,0);
  const note=new RegExp('정리 기록\\(campaign '+first.campaign.slice(0,12)+', 명령줄 정리, 사용자 확인 없음\\)의 근거로 받아들인 커밋: '+evidence.slice(0,12),'u');
  // The next order is begun on the same branch: begin says it.
  const file=join(r.dir,'next.md');writeFileSync(file,r.added);
  const begun=r.cli('begin',file);
  assert.equal(begun.code,0,begun.out);
  assert.match(JSON.parse(begun.stdout).accepted_evidence.note,note);
  // The stacked order writes files of its own, so that it can be run through below.
  const next=join(r.dir,'control-next');mkdirSync(next);
  const put=(name,value)=>writeFileSync(join(next,name),typeof value==='string'?value:JSON.stringify(value));
  put('orders.md',r.added);put('basis.json',{contract:'contract.md'});put('intake.json',{kind:'change'});
  put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  const scope=file=>({read:[],write:[file],snapshots:[],intentional_constraints:[]});
  const check=file=>({image:'native',build:['node','--check',file],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+file+"').value()}))"],expected:{value:1}}});
  put('scope.json',{'TASK-01':scope('c.cjs'),'TASK-02':scope('d.cjs')});
  put('checks.json',{'TASK-01':check('c.cjs'),'TASK-02':check('d.cjs')});
  (await import(newWorkflow)).approveWorkflow(r.root,currentBin,r.env,join(next,'orders.md'),join(r.dir,'next-plan.json'));
  assert.equal(r.cli('gosplan','prepare',next).code,0);
  assert.notEqual(r.ledger().campaign,first.campaign);
  // The first ledger's close is no longer the latest ledger's, and status still shows where its commit is accepted.
  const status=JSON.parse(r.cli('gosplan','status').stdout);
  assert.equal(status.closed,undefined);
  assert.match(status.accepted_evidence.note,note);
  // The name says verify merge: the branch that holds the evidence is verified for the merge and the check names the close record (decision 136).
  // The stacked order is run through, so that verify merge itself succeeds: a refused verify merge would not show the check passing with the note.
  r.set('ok');
  const executed=r.cli('execute');
  assert.equal(executed.code,0,executed.out);
  assert.equal(r.cli('verify','feature').code,0);
  const merging=r.cli('verify','merge','feature/x');
  assert.equal(merging.code,0,merging.out);
  assert.match(merging.out,note,'verify merge says which close record the evidence was taken on');
});

test('a candidate that passed both judges and the merge check and was fast-forwarded before it was settled is still an audited commit after the ledger is closed',async t=>{
  const r=await twoTaskRepository(t,'ok');
  for (const step of [['gosplan','prepare',r.control],['gosplan','dispatch'],['worker','run'],['voenpred'],['politruk'],['settle','offer']]) {
    const done=r.cli(...step);
    assert.equal(done.code,0,step.join(' ')+'\n'+done.out);
  }
  const ledger=r.ledger();
  assert.equal(ledger.tasks[0].state,'POLITRUK_PASS');
  assert.equal(r.sh('git',['merge','--ff-only',ledger.tasks[0].offer.merge],r.root).code,0);
  assert.equal(r.cli('ledger','close','--campaign',ledger.campaign,'--reason','stop here').code,0);
  const file=join(r.dir,'next.md');writeFileSync(file,r.added);
  const begun=r.cli('begin',file);
  assert.equal(begun.code,0,'the audited commit is not refused as unaudited\n'+begun.out);
});

test('a ledger whose branch is gone is refused with a cause and a next step, not with a Git error',async t=>{
  const r=await twoTaskRepository(t,'ok');
  assert.equal(r.cli('execute',r.control).code,0);
  assert.deepEqual(r.ledger().tasks.map(row=>row.state),['DONE','DONE']);
  r.git('switch','-q','develop');r.git('branch','-D','feature/x');
  const gone=r.cli('execute');
  assert.equal(gone.code,1,gone.out);
  assert.match(gone.out,/^원장의 브랜치를 읽을 수 없습니다 · 원인: 브랜치 feature\/x이\(가\) 이 저장소에 없습니다 · 다음: 원장은 모든 과업이 끝났고 끝난 원장은 정리하지 않습니다\. 원장 끝을 가진 다른 브랜치도 없습니다\. 새 지시는 begin이나 지시 폴더를 지정한 execute로 발령하세요\./u);
  assert.ok(!/close --campaign/u.test(gone.out),'a finished ledger is not offered the close, which refuses it');
});

// --- decision 136: what the second review of the ledger close found ---------------------------------------------------------
// A session whose own ledger the command line closed with nothing done: the closed task holds the session no longer.
const closedSession=async (t,{close=true}={})=>{
  const r=await providerRepository(t);
  r.setCodex('ok');r.setClaude('ok');
  assert.equal(r.cli('gosplan','prepare',r.control).code,0);
  if (close) assert.equal(r.cli('ledger','close','--task',r.begun.task,'--reason','given up before anything was done').code,0);
  const session=r.session,sessionId='session-provider-'+r.dir.slice(-6);
  writeFileSync(join(r.root,'.git','lubyanka','session-owner.json'),JSON.stringify({task:r.begun.task,session}));
  writeFileSync(join(r.sessionDirectory,'owner.json'),JSON.stringify({task:r.begun.task,submission:'submission-1',begin:r.begun}));
  const env={...process.env,PATH:r.defaultPath,HOME:r.dir,TMPDIR:r.dir};
  const hook=event=>{ const x=spawnSync(process.execPath,[sessionEntry,'hook',r.root],{cwd:r.root,encoding:'utf8',timeout:300000,env,input:JSON.stringify({session_id:sessionId,cwd:r.root,...event})}); return {code:x.status,out:(x.stdout??'')+(x.stderr??'')}; };
  const tool=(action,data={})=>{
    const prompt=JSON.parse(readFileSync(join(r.sessionDirectory,'prompt.json'),'utf8'));
    writeFileSync(join(r.sessionDirectory,'tool-'+createHashSha('sha256').update(JSON.stringify({action,data,session})).digest('hex')+'.json'),JSON.stringify({submission:prompt.submission,issued:Date.now()}));
    const called=spawnSync(process.execPath,[sessionEntry,'serve',r.root],{cwd:r.root,encoding:'utf8',timeout:300000,env,
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow',arguments:{session,action,data}}})+'\n'});
    const reply=JSON.parse(called.stdout.trim().split('\n').at(-1));
    return {error:Boolean(reply.result?.isError),text:reply.result?.content?.[0]?.text ?? ''};
  };
  return {r,hook,tool,session};
};

test('a session whose ledger was closed with nothing done is not held by it: the next order is begun as a new task',async t=>{
  const {r,hook,tool}=await closedSession(t);
  const next=hook({hook_event_name:'UserPromptSubmit',prompt:r.otherOrder});
  assert.equal(next.code,0,next.out);
  const begun=tool('begin');
  assert.equal(begun.error,false,begun.text);
  const task=JSON.parse(begun.text).task;
  assert.ok(task && task!==r.begun.task,'a new task was opened, not the closed one: '+begun.text);
  const state=JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8'));
  assert.equal(state.task,task);
  assert.equal(JSON.parse(readFileSync(join(r.root,'.git','lubyanka','session-owner.json'),'utf8')).task,task);
});

test('a session begin does not fail where the ledger cannot be read: the unreadable ledger only skips the closed-ledger check, the held task is returned',async t=>{
  const {r,hook,tool}=await closedSession(t,{close:false});
  // A ledger that does not validate: a quarantined task without a valid halt proof.
  const held=await gosplanModule.latest(r.root);held.tasks[0].state='QUARANTINED';held.tasks[0].halt_proof={reason:'forged'};
  await gosplanModule.publish(r.root,held);
  await assert.rejects(()=>gosplanModule.latest(r.root),'the ledger cannot be read');
  assert.equal(hook({hook_event_name:'UserPromptSubmit',prompt:r.otherOrder}).code,0);
  const begun=tool('begin');
  assert.equal(begun.error,false,begun.text);
  assert.equal(JSON.parse(begun.text).task,r.begun.task,'the session keeps the task it holds: '+begun.text);
});

test('the result of the session workflow verify carries the closed-ledger mark and the accepted evidence, as the command line verify does',async t=>{
  const r=await twoTaskRepository(t,'quota');
  r.cli('execute',r.control);
  const before=r.ledger();
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','b by hand, hooks off');
  const evidence=r.git('rev-parse','HEAD');
  assert.equal(r.cli('ledger','close','--campaign',before.campaign,'--reason','b done by hand','--evidence',evidence).code,0);
  const state=JSON.parse(readFileSync(join(r.root,'.git','lubyanka','task.json'),'utf8'));
  const sessionId='session-mixed-'+r.dir.slice(-6);
  const session=createHashSha('sha256').update(sessionId).digest('hex');
  const sdir=join(r.root,'.git','lubyanka','sessions',session);mkdirSync(sdir,{recursive:true});
  writeFileSync(join(r.root,'.git','lubyanka','session-owner.json'),JSON.stringify({task:state.task,session}));
  writeFileSync(join(sdir,'owner.json'),JSON.stringify({task:state.task,submission:'submission-1',begin:{task:state.task,instruction:state.instruction}}));
  writeFileSync(join(sdir,'prompt.json'),JSON.stringify({prompt:r.order,submission:'submission-1'}));
  const env={...process.env,PATH:r.env.PATH,HOME:r.dir,TMPDIR:r.dir};
  writeFileSync(join(sdir,'tool-'+createHashSha('sha256').update(JSON.stringify({action:'verify',data:{},session})).digest('hex')+'.json'),JSON.stringify({submission:'submission-1',issued:Date.now()}));
  const called=spawnSync(process.execPath,[sessionEntry,'serve',r.root],{cwd:r.root,encoding:'utf8',timeout:300000,env,
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'workflow',arguments:{session,action:'verify',data:{}}}})+'\n'});
  const reply=JSON.parse(called.stdout.trim().split('\n').at(-1));
  assert.notEqual(reply.result?.isError,true,called.stdout+called.stderr);
  const result=JSON.parse(reply.result.content[0].text);
  assert.equal(result.status,'pass');
  assert.match(result.accepted_evidence?.note ?? '',new RegExp('정리 기록\\(campaign '+before.campaign.slice(0,12)+'.*근거로 받아들인 커밋: '+evidence.slice(0,12),'u'),'the accepted evidence is in the result');
  assert.match(result.closed?.note ?? '',/명령줄로 정리됨\(사용자 확인이 기록되지 않음\)/u,'the closed mark is in the result');
  // The Stop hook counts the closed task as finished: a ledger of DONE and USER_CLOSED tasks is integrated and waits for verify or finish.
  const stop=spawnSync(process.execPath,[sessionEntry,'hook',r.root],{cwd:r.root,encoding:'utf8',timeout:300000,env,
    input:JSON.stringify({session_id:sessionId,cwd:r.root,hook_event_name:'Stop'})});
  assert.match(stop.stdout,/is integrated\. Use workflow (verify|finish)/u,stop.stdout+stop.stderr);
});

test('gosplan status names the deferred ledger, not the one that carried the debt, as the record of evidence a debt close took, while the carrier is the latest and after a later ledger is made',async t=>{
  const r=await twoTaskRepository(t,'quota');
  r.cli('execute',r.control);
  const first=r.ledger();
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','b by hand');
  const evidence=r.git('rev-parse','HEAD');
  // A second order on another branch defers the first (the first is owed by it).
  r.fresh('feature/y');
  const folder=join(r.dir,'control-second');mkdirSync(folder);
  const put=(name,value)=>writeFileSync(join(folder,name),typeof value==='string'?value:JSON.stringify(value));
  put('orders.md',r.rewritten);put('basis.json',{contract:'contract.md'});put('intake.json',{kind:'change'});
  put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  const scope=file=>({read:[],write:[file],snapshots:[],intentional_constraints:[]});
  const check=file=>({image:'native',build:['node','--check',file],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+file+"').value()}))"],expected:{value:1}}});
  put('scope.json',{'TASK-01':scope('c.cjs'),'TASK-02':scope('d.cjs')});
  put('checks.json',{'TASK-01':check('c.cjs'),'TASK-02':check('d.cjs')});
  (await import(newWorkflow)).approveWorkflow(r.root,currentBin,r.env,join(folder,'orders.md'),join(r.dir,'second-plan.json'));
  put('defer.json',{campaign:first.campaign,reason:'the second order goes first'});
  assert.equal(r.cli('gosplan','prepare',folder).code,0);
  const carrier=r.ledger();
  assert.equal(r.cli('ledger','close','--campaign',first.campaign,'--reason','the first order given up, b by hand','--evidence',evidence).code,0);
  r.git('switch','-q','feature/x');
  const named=status=>{
    const note=status.accepted_evidence;
    assert.ok(note,'the evidence of the debt close is shown');
    assert.deepEqual(note.commits.map(row=>row.commit),[evidence]);
    assert.equal(note.commits[0].campaign,first.campaign,'the record is the deferred ledger\'s');
    assert.equal(note.commits[0].reason,'the first order given up, b by hand');
    assert.match(note.note,new RegExp('정리 기록\\(campaign '+first.campaign.slice(0,12)+','));
  };
  // The carrier is the latest ledger and holds the debt close.
  named(JSON.parse(r.cli('gosplan','status').stdout));
  // The carrier is given up too and a later ledger is made on the branch: the carrier's own reason is not the record of this commit.
  assert.equal(r.cli('ledger','close','--campaign',carrier.campaign,'--reason','the carrier given up too').code,0);
  const next=r.begin('control-next',r.added);
  assert.equal(r.cli('gosplan','prepare',next).code,0);
  const later=JSON.parse(r.cli('gosplan','status').stdout);
  assert.notEqual(later.campaign,carrier.campaign);
  named(later);
});

test('a session whose ledger was closed with nothing done may cancel the task: the cancellation is not refused as a settlement in progress',async t=>{
  const {r,hook}=await closedSession(t);
  const cancel=hook({hook_event_name:'UserPromptSubmit',prompt:'취소 '+r.begun.task+' 그만둡니다'});
  assert.doesNotMatch(cancel.out,/정산이 진행 중/u,cancel.out);
  assert.doesNotMatch(cancel.out,/"decision":"block"/u,cancel.out);
});

test('a commit made after the close is no evidence of it, whether it is named by --add-evidence or --task: the close seals the branch ends it saw',async t=>{
  const r=await twoTaskRepository(t,'quota');
  r.cli('execute',r.control);
  const before=r.ledger();
  // A hand commit that already existed when the ledger was closed is still accepted afterwards.
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','b by hand before the close');
  const early=r.git('rev-parse','HEAD');
  assert.equal(r.cli('ledger','close','--campaign',before.campaign,'--reason','b given up').code,0);
  assert.equal(r.ledger().closed.tips.includes(early),true,'the close seals the branch end');
  // A commit that was there at the close is accepted afterwards.
  const added=r.cli('ledger','close','--campaign',before.campaign,'--reason','the earlier hand commit','--add-evidence',early);
  assert.equal(added.code,0,added.out);
  // The REVIEW-F reproduction: a hooks-off commit after the close that changes a protected contract file.
  writeFileSync(join(r.root,'contract.md'),'changed by hand after the close\n');
  writeFileSync(join(r.root,'c.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','contract changed after the close');
  const late=r.git('rev-parse','HEAD');
  const revision=r.ledger().revision;
  refusedClose(r.cli('ledger','close','--task',before.plan.task,'--reason','added through the task','--add-evidence',late),'근거 커밋이 정리 때 있던 이력에 없습니다');
  refusedClose(r.cli('ledger','close','--campaign',before.campaign,'--reason','added through the campaign','--add-evidence',late),'근거 커밋이 정리 때 있던 이력에 없습니다');
  refusedClose(r.cli('ledger','close','--campaign',before.campaign,'--reason','both','--add-evidence',early,'--add-evidence',late),'근거 커밋이 정리 때 있던 이력에 없습니다');
  assert.equal(r.ledger().revision,revision,'nothing was written');
  const blocked=r.cli('verify','feature');
  assert.equal(blocked.code,1,blocked.out);
  assert.deepEqual(r.ledger().closed.evidence,[early],'the commit that was there at the close stays accepted');
});

test('the branch that the closed ledger ends on says which close record it takes in verify feature, verify merge, the merge hook and the finish report',async t=>{
  const r=await twoTaskRepository(t,'quota');
  r.cli('execute',r.control);
  const before=r.ledger();
  writeFileSync(join(r.root,'b.cjs'),'exports.value=()=>1;\n');
  r.git('-c','core.hooksPath=/dev/null','commit','-qam','b by hand, hooks off');
  const evidence=r.git('rev-parse','HEAD');
  assert.equal(r.cli('ledger','close','--campaign',before.campaign,'--reason','b done by hand','--evidence',evidence).code,0);
  const note=new RegExp('정리 기록\\(campaign '+before.campaign.slice(0,12)+', 명령줄 정리, 사용자 확인 없음\\)의 근거로 받아들인 커밋: '+evidence.slice(0,12),'u');
  const said=/명령줄로 정리됨\(사용자 확인이 기록되지 않음\)/u;
  const feature=r.cli('verify','feature');
  assert.equal(feature.code,0,feature.out);
  assert.match(feature.out,note,'verify feature');assert.match(feature.out,said,'verify feature');
  const merging=r.cli('verify','merge','feature/x');
  assert.equal(merging.code,0,merging.out);
  assert.match(merging.out,note,'verify merge');assert.match(merging.out,said,'verify merge');
  r.git('switch','-q','develop');
  const merged=r.sh('git',['merge','--no-ff','-m','Merge feature/x','feature/x'],r.root);
  assert.equal(merged.code,0,merged.out);
  assert.match(merged.out,note,'the merge hook');assert.match(merged.out,said,'the merge hook');
  assert.equal(r.sh('git',['merge-base','--is-ancestor',evidence,'develop'],r.root).code,0);
});

// Review of the merge 2 (decision 147).
test('a baseline record that is cut off is refused with one next step, the one that accepts it: the refusal it wraps gives its head only',async t=>{
  for (const [file,head,flag] of [['integration-tip.json','통합 브랜치 기록','--accept-tip'],['release-tip.json','배포 브랜치 기록','--accept-release-tip'],['remotes.json','원격 기록','--accept-remotes']]) {
    const r=await providerRepository(t);
    const path=join(r.root,'.git','lubyanka',file);
    rmSync(path,{force:true});writeFileSync(path,'{"tips":[');
    for (const [name,refused] of [['install-hooks',r.cli('install-hooks')],['begin',r.cli('begin',join(r.control,'orders.md'))]]) {
      assert.notEqual(refused.code,0,file+' '+name);
      // install-hooks prints the reason twice (in its JSON and on standard error): each line that carries it is checked.
      const lines=refused.out.split('\n').filter(row=>row.includes('읽을 수 없습니다('));
      assert.ok(lines.length>0,file+' '+name+'\n'+refused.out);
      for (const line of lines) {
        assert.ok(line.includes('읽을 수 없습니다('+head+'을 JSON으로 읽을 수 없습니다.)'),file+' '+name+'\n'+line);
        assert.equal(line.match(/다음: /gu).length,1,file+' '+name+'\n'+line);
        assert.ok(line.includes(flag),file+' '+name);
      }
    }
  }
});

test('a sealed input that changed names two ways, and each of them followed as written reaches the end',async t=>{
  for (const way of ['replace','close']) {
    const r=await providerRepository(t);
    r.setCodex('ok');r.setClaude('ok');
    assert.equal(r.cli('gosplan','prepare',r.control).code,0);
    const folder=join(r.root,'.git','lubyanka','gosplan');
    for (const revision of readdirSync(folder).filter(n=>/^\d{12}$/u.test(n))) {
      const path=join(folder,revision,'gost.json');
      chmodSync(path,0o644);writeFileSync(path,readFileSync(path,'utf8')+' ');
    }
    const refused=r.cli('execute');
    assert.equal(refused.code,1,refused.out);
    assert.match(refused.out,/^봉인한 입력이 변경되었습니다 · gost\.json .* begin부터 verify plan까지 다시 한 뒤 gosplan replace <지시 폴더>를 실행하기/u);
    const campaign=/lubyanka ledger <Git 루트> close --campaign ([0-9a-f]{12}) --reason "<사유>"/u.exec(refused.out)?.[1];
    assert.equal(campaign,r.ledger().campaign.slice(0,12),refused.out);
    const workflow=await import(newWorkflow);
    const beginAgain=()=>workflow.approveWorkflow(r.root,currentBin,r.env,join(r.control,'orders.md'),join(r.dir,'plan-again.json'));
    let executed;
    if (way==='replace') {
      beginAgain();
      const replaced=r.cli('gosplan','replace',r.control);
      assert.equal(replaced.code,0,replaced.out);
      executed=r.cli('execute');
    } else {
      const closed=r.cli('ledger','close','--campaign',campaign,'--reason','the sealed input is damaged');
      assert.equal(closed.code,0,closed.out);
      r.git('switch','-q','develop');r.git('switch','-qc','feature/again');
      beginAgain();
      executed=r.cli('execute',r.control);
    }
    assert.equal(executed.code,0,way+'\n'+executed.out);
    assert.deepEqual(r.ledger().tasks.map(row=>row.state),['DONE'],way);
  }
});
