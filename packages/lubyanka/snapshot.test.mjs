import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {drainSlot,groupMayExist,stopOwnedGroup} from './src/core/sharashka/worker-processes.mjs';
import {verifyCommands} from './src/core/shared/ports.mjs';
import {closeSync,fstatSync,ftruncateSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,readlinkSync,readSync,readdirSync,rmSync,symlinkSync,writeFileSync,writeSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {prepareSnapshot} from './src/core/shared/snapshot.mjs';
import {executionContext,imageId,runLab,runPacket} from './src/core/shared/lab.mjs';
import {askedOpenings,askedReads,askedWrites,workerScope,workerSpace} from './src/core/sharashka/worker-space.mjs';
import {candidateTree,sourcePacket} from './worker.mjs';
import {inspect} from './voenpred.mjs';
import {hash} from './src/core/shared/project.mjs';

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
