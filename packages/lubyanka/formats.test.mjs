import {strict as assert} from 'node:assert';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {FormatError,acceptedRuntimeSeal,algorithms,damagedLedger,damagedTask,firstOfRecord,floorProblem,instructionDigest,inventoryLost,inventoryOf,kindOfFile,kinds,legacyEntryOf,legacyLedger,legacyShape,legacyTask,originOf,peek,preStamp,read,releasedRuntimeId,runtimeSeals,stamp,takenOverTask} from './src/core/shared/formats.mjs';
import {packageVersion} from './src/core/shared/version.mjs';
import {readLedgerFile} from './src/core/shared/ledger-paths.mjs';
import {hooksPathFailure} from './hooks.mjs';
import {loadState,save} from './src/core/shared/project.mjs';
import {haltProofMethods,validateHalts} from './src/core/control/halt.mjs';
import {acceptsProtocol,portProtocol} from './src/core/shared/ports.mjs';

const here=fileURLToPath(new URL('.',import.meta.url));
const scratch=()=>realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-formats-')));
const sha=hex=>/^[0-9a-f]{64}$/u.test(hex);

// What 0.14.0 through 0.14.7 wrote, one sample per kind (fields as the released versions held them).
const unstamped={
  task:{root:'/r',task:'t1',kind:'development',intakeVersion:1,instruction:'x',hashes:{},receipts:{}},
  ledger:{version:1,portProtocol:4,retryVersion:2,revision:3,inputRevision:1,tasks:[{id:'TASK-01',state:'PENDING'}],intakeSeal:'s'},
  evidence:{task:'t1',phase:'plan',tree:'abc',verdict:{status:'pass'}},
  'draft-recheck':{task:'t1',draftHash:'h',triggers:['a']},
  report:{instruction:'x',verification:{}},
  'hook-receipt':{'pre-commit':'a'.repeat(64),'reference-transaction':'b'.repeat(64)},
  'hook-origin':{previous:'/hooks'},
  tips:{tips:['c'.repeat(40)]},
  remotes:{origin:'git@example.invalid:o/r.git'},
  cancel:{status:'cancelled',task:'t1',session:'d'.repeat(64)},
};

// Kinds no released version wrote: only the stamped form exists.
const unreleased={
  'policy-pin':{policy:'a'.repeat(64),build:'b'.repeat(64),builds:['[\"npm\"]'],since:'2026-01-01T00:00:00.000Z',task:'t1'},
  'policy-pin-pending':{digest:'c'.repeat(64),pin:{policy:'a'.repeat(64),build:'b'.repeat(64),builds:[],since:'2026-01-01T00:00:00.000Z',task:'t1'},gost:'{}'},
  'legacy-inventory':{snapshot:{version:'0.14.8',at:'2026-01-01T00:00:00.000Z'},tasks:[{task:'t1',where:'.',sha256:'a'.repeat(64)}],ledgers:[{campaign:'c1',revision:1,sha256:'b'.repeat(64)}]},
  'tip-acceptance':{kind:'integration',branch:'develop',previous:['d'.repeat(40)],accepted:'e'.repeat(40),commits:[],reason:'first install',entry:'cli',user:'u',pid:1,at:'2026-01-01T00:00:00.000Z'},
};

test('every kind: an unstamped 0.14.x record is read as it was, a stamped newest record is read, a newer writer is refused by name',()=>{
  assert.deepEqual([...Object.keys(unstamped),...Object.keys(unreleased)].sort(),Object.keys(kinds).sort());
  for (const [kind,value] of Object.entries(unstamped)) {
    const old=read(kind,value,'/where/'+kind);
    assert.deepEqual(old.value,value,kind);
    assert.equal(old.origin.v,0);assert.equal(old.origin.by,null);assert.match(old.origin.shape,new RegExp('^'+kind+'/'));
    const written=stamp(kind,value);
    assert.deepEqual(written.stamp,{kind,v:kinds[kind],by:packageVersion,first:packageVersion});
    assert.equal(Object.keys(written)[0],'stamp');
    const current=read(kind,JSON.parse(JSON.stringify(written)),'/where/'+kind);
    assert.deepEqual(current.value,value,'the reader sees the shape it always saw: '+kind);
    assert.equal(current.origin.v,kinds[kind]);
    const newer={...written,stamp:{kind,v:kinds[kind]+1,by:'9.9.9'}};
    assert.throws(()=>read(kind,newer,'/where/'+kind),error=>error instanceof FormatError && error.code==='FORMAT_NEWER' &&
      error.message.includes('9.9.9') && error.message.includes('/where/'+kind) && error.message.includes(packageVersion) &&
      error.format.by==='9.9.9' && error.format.v===kinds[kind]+1,kind);
    assert.throws(()=>read(kind,{...written,stamp:{kind:'other',v:1,by:'0.14.7'}},'/w'),{code:'FORMAT_KIND'},kind);
  }
});

test('a record that is neither stamped nor any shape this version knows is refused as unknown, never defaulted',()=>{
  for (const [kind,bad] of [['task',{foo:1}],['task',[]],['ledger',{version:2,portProtocol:4}],['ledger',{version:1,portProtocol:9}],
      ['tips',{tips:'x'}],['hook-origin',{}],['cancel',{status:'open'}],['evidence',null]]) {
    assert.throws(()=>read(kind,bad,'/w'),error=>error.code==='FORMAT_UNKNOWN' && error.message.includes('/w'),kind+JSON.stringify(bad));
  }
  // The read-only path names the unreadable record instead of throwing.
  assert.deepEqual(peek('task',{foo:1},'/w').unreadable,{path:'/w',kind:'task'});
  assert.equal(peek('task',{...stamp('task',unstamped.task),stamp:{kind:'task',v:2,by:'0.20.0'}},'/w').unreadable.by,'0.20.0');
});

test('a value read from an older shape is written in the newest, and a copy made by spreading is current',()=>{
  const {value}=read('ledger',unstamped.ledger,'/l');
  assert.equal(originOf(value).shape,'ledger/L4');
  assert.equal(originOf({...value}),undefined);
  assert.equal(stamp('ledger',{...value}).stamp.v,kinds.ledger);
  assert.throws(()=>stamp('ledger',[1]),/객체/u);
  assert.throws(()=>stamp('nothing',{}),/알 수 없는/u);
});

test('the floor is 0.14.0: older ledgers are history, 4 and 5 are continued',()=>{
  assert.equal(legacyShape('ledger',{version:1}),'ledger/L0');
  assert.equal(legacyShape('ledger',{version:1,portProtocol:3}),'ledger/L0');
  assert.equal(legacyShape('ledger',{version:1,portProtocol:4}),'ledger/L4');
  assert.equal(floorProblem({version:1,tasks:[]}),'portProtocol 없음');
  assert.equal(floorProblem({version:1,portProtocol:2}),'portProtocol 2');
  assert.equal(floorProblem(unstamped.ledger),undefined);
  assert.equal(portProtocol,5);
  assert.ok(acceptsProtocol(4) && acceptsProtocol(5) && !acceptsProtocol(3) && !acceptsProtocol(6) && !acceptsProtocol(undefined));
});

test('the version constant is the package version',()=>{
  assert.equal(packageVersion,JSON.parse(readFileSync(join(here,'package.json'),'utf8')).version);
});

test('state files: an older task and ledger are read, saved in the newest shape with the old bytes kept once, a newer writer is refused',async()=>{
  const dir=scratch();
  try {
    writeFileSync(join(dir,'task.json'),JSON.stringify(unstamped.task));
    assert.deepEqual(await loadState(dir),unstamped.task);
    await save(dir,'task.json',{...unstamped.task,instruction:'y'});
    const after=JSON.parse(readFileSync(join(dir,'task.json'),'utf8'));
    // The record was written before stamps: its first writer is the fixed marker, and it stays so on every later save.
    assert.deepEqual(after.stamp,{kind:'task',v:1,by:packageVersion,first:preStamp});
    const kept=join(dir,'pre-upgrade','task.json.task-L2');
    assert.deepEqual(JSON.parse(readFileSync(kept,'utf8')),unstamped.task);
    await save(dir,'task.json',{...unstamped.task,instruction:'z'});
    assert.deepEqual(JSON.parse(readFileSync(kept,'utf8')),unstamped.task,'the first copy is not replaced');
    assert.deepEqual(readdirSync(join(dir,'pre-upgrade')),['task.json.task-L2']);
    assert.equal((await loadState(dir)).instruction,'z');
    assert.equal(JSON.parse(readFileSync(join(dir,'task.json'),'utf8')).stamp.first,preStamp,'the first writer does not change');
    // A state this version cannot place is kept as it was when a new one replaces it.
    writeFileSync(join(dir,'task.json'),JSON.stringify({something:'else'}));
    await save(dir,'task.json',unstamped.task);
    assert.deepEqual(JSON.parse(readFileSync(join(dir,'pre-upgrade','task.json.unrecognized'),'utf8')),{something:'else'});
    // Evidence is written once and carries the stamp; a record from a newer writer stops the command that reads it.
    await save(dir,'evidence-t1-plan.json',unstamped.evidence);
    assert.equal(JSON.parse(readFileSync(join(dir,'evidence-t1-plan.json'),'utf8')).stamp.kind,'evidence');
    assert.ok(!existsSync(join(dir,'pre-upgrade','evidence-t1-plan.json.evidence-L1')));
    writeFileSync(join(dir,'task.json'),JSON.stringify({...stamp('task',unstamped.task),stamp:{kind:'task',v:2,by:'0.15.0'}}));
    await assert.rejects(loadState(dir),error=>error.code==='FORMAT_NEWER' && error.message.includes('0.15.0') && error.message.includes(join(dir,'task.json')));
    assert.equal(JSON.parse(readFileSync(join(dir,'task.json'),'utf8')).stamp.v,2,'the record is not touched');

    const rev=join(dir,'000000000001');mkdirSync(rev);
    writeFileSync(join(rev,'ledger.json'),JSON.stringify(unstamped.ledger));
    assert.deepEqual(await readLedgerFile(rev),unstamped.ledger);
    writeFileSync(join(rev,'ledger.json'),JSON.stringify(stamp('ledger',unstamped.ledger)));
    assert.deepEqual(await readLedgerFile(rev),unstamped.ledger);
    writeFileSync(join(rev,'ledger.json'),JSON.stringify({...stamp('ledger',unstamped.ledger),stamp:{kind:'ledger',v:3,by:'1.0.0'}}));
    await assert.rejects(readLedgerFile(rev),{code:'FORMAT_NEWER'});
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a halt proof is checked with the method of the format that wrote the ledger',async()=>{
  const ledger={tasks:[{id:'T',state:'QUARANTINED',halt_proof:{reason:'RUNTIME_FAULT',made:'by A0'}}]};
  const A0=async(_root,_ledger,_task,reason)=>({reason,made:'by A0'});
  const A1=async(_root,_ledger,_task,reason)=>({reason,made:'by A1'});
  const table={haltProof:[{name:'A0',fromV:0},{name:'A1',fromV:1}],select:algorithms.select};
  const methods={A0,A1};
  // Written before stamping: the old method confirms the proof, so the quarantine stands.
  const old=read('ledger',{...unstamped.ledger,tasks:ledger.tasks},'/l').value;
  await validateHalts('/r',old,{methods,table});
  // Written under the format of the new method: the new method decides, and the old proof does not stand.
  const current=read('ledger',stamp('ledger',{...unstamped.ledger,tasks:ledger.tasks}),'/l').value;
  await assert.rejects(validateHalts('/r',current,{methods,table}),/ILLEGAL_HALT/u);
  // A proof its own method does not confirm is an illegal halt.
  await assert.rejects(validateHalts('/r',old,{methods:{A0:A1},table}),/ILLEGAL_HALT/u);
  assert.equal(algorithms.select('haltProof',{v:0}),'A0');
  assert.equal(algorithms.select('haltProof',undefined),'A0');
  assert.deepEqual(Object.keys(haltProofMethods),['A0']);
});

const pathOf={'macos/verify':'adapters/macos/verify.mjs','native/harness':'adapters/native/harness.mjs','native-runtime':'native-runtime.mjs',
  snapshot:'src/core/shared/snapshot.mjs',lab:'src/core/shared/lab.mjs','razbor-sandbox':'razbor-sandbox.mjs',provider:'src/core/shared/provider.mjs',
  'verify-adapter':'verify-adapter.mjs','worker-processes':'src/core/sharashka/worker-processes.mjs','macos/razbor':'adapters/macos/razbor.mjs',
  'native/verify':'adapters/native/verify.mjs','native/target':'adapters/native/target.mjs'};
const identifyLabels=['native-runtime','snapshot','lab','razbor-sandbox','provider','verify-adapter','worker-processes','macos/razbor','native/verify','native/target'];
const identifyOrder=identifyLabels.map(label=>pathOf[label]);
const fileSha=(tree,path)=>createHash('sha256').update(readFileSync(join(tree,path))).digest('hex');
const rowOf=tree=>({since:'x',through:'y',entry:{
  macos:{path:'macos/verify',sha256:fileSha(tree,pathOf['macos/verify'])},
  native:{path:'native/harness',sha256:fileSha(tree,pathOf['native/harness'])}},
  files:identifyLabels.map(label=>[label,fileSha(tree,pathOf[label])])});

test('the release table: every row is a list of SHA-256 in the order the fingerprint binds them',()=>{
  for (const row of runtimeSeals) {
    assert.ok(sha(row.entry.macos.sha256) && sha(row.entry.native.sha256));
    assert.deepEqual(row.files.map(([label])=>label),identifyLabels);
    for (const [,hex] of row.files) assert.ok(sha(hex));
  }
  for (const version of ['0.14.7','0.14.8']) {
    const tag=(()=>{try {return execFileSync('git',['rev-parse','--verify','--quiet','v'+version+'^{commit}'],{cwd:here,encoding:'utf8'}).trim();} catch {return '';}})();
    if (!tag) continue; // a clone without tags cannot check the table against the release
    const released=label=>createHash('sha256').update(execFileSync('git',['show','v'+version+':packages/lubyanka/'+pathOf[label]],{cwd:here,maxBuffer:1<<26})).digest('hex');
    const row=runtimeSeals.find(item=>item.through===version);
    assert.equal(row.entry.macos.sha256,released('macos/verify'),version);
    assert.equal(row.entry.native.sha256,released('native/harness'),version);
    for (const [path,hex] of row.files) assert.equal(hex,released(path),version+' '+path);
  }
});

test('a fingerprint a released version sealed is accepted from the table, one that no row gives is not',()=>{
  const host=[1,2,3].map(n=>createHash('sha256').update('host'+n).digest());
  const context={platform:'macos',arch:'arm64',release:'25.0.0',host};
  const row=runtimeSeals[0];
  const sealed=releasedRuntimeId(row,context);
  const accepted=acceptedRuntimeSeal(sealed,'sha256:'+'0'.repeat(64),context);
  assert.equal(accepted.sealed,sealed);assert.equal(accepted.sealedBy,'0.13.9–0.14.7');
  assert.equal(acceptedRuntimeSeal(sealed,'x',{...context,host:[host[0],host[1],createHash('sha256').update('else').digest()]}),undefined,'another /bin/sh');
  assert.equal(acceptedRuntimeSeal(sealed,'x',{...context,release:'26.0.0'}),undefined,'another operating system');
  assert.equal(acceptedRuntimeSeal('sha256:'+'1'.repeat(64),'x',context),undefined);
  assert.notEqual(releasedRuntimeId(row,{...context,platform:'native'}),sealed);
});

test('policy pins and tip-acceptance receipts are written stamped, read through read, and have no unstamped form',()=>{
  for (const [kind,value] of Object.entries(unreleased)) {
    const written=stamp(kind,value);
    assert.deepEqual(written.stamp,{kind,v:kinds[kind],by:packageVersion,first:packageVersion});
    const back=read(kind,JSON.parse(JSON.stringify(written)),'/where/'+kind);
    assert.deepEqual(back.value,value,kind);
    assert.equal(back.origin.v,kinds[kind]);
    assert.throws(()=>read(kind,value,'/where/'+kind),error=>error.code==='FORMAT_UNKNOWN' && error.message.includes('/where/'+kind),kind);
    assert.throws(()=>read(kind,{...written,stamp:{kind,v:kinds[kind]+1,by:'9.9.9'}},'/w'),{code:'FORMAT_NEWER'},kind);
    assert.throws(()=>read(kind,{...written,stamp:{kind:'task',v:1,by:'0.14.7'}},'/w'),{code:'FORMAT_KIND'},kind);
  }
  for (const [name,kind] of [['/x/.git/lubyanka/policy-pin.json','policy-pin'],['policy-pin.pending.json','policy-pin-pending'],
      ['/x/lubyanka/tip-acceptances/2026-01-01T00-00-00-000Z-abc.json','tip-acceptance'],['policy-pin.gost.json',undefined]]) {
    assert.equal(kindOfFile(name),kind,name);
  }
});

test('save writes the policy pin records stamped',async()=>{
  const dir=scratch();
  try {
    await save(dir,'policy-pin.json',unreleased['policy-pin']);
    const text=readFileSync(join(dir,'policy-pin.json'),'utf8');
    assert.equal(JSON.parse(text).stamp.kind,'policy-pin');
    assert.deepEqual(read('policy-pin',JSON.parse(text),'p').value,unreleased['policy-pin']);
    await save(dir,'policy-pin.pending.json',unreleased['policy-pin-pending']);
    assert.equal(JSON.parse(readFileSync(join(dir,'policy-pin.pending.json'),'utf8')).stamp.kind,'policy-pin-pending');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('an older task or ledger is one the inventory lists; any other record missing its field is damaged; `first` decides nothing',async()=>{
  const dir=scratch();
  try {
    const old={...unstamped.task,kind:'development',baseline:'a'.repeat(40),branch:'feature/x',reviewPath:'/r/review-t1.json'};
    const oldLedger={...unstamped.ledger,campaign:'c-old'};
    delete oldLedger.settings;
    const listed={task:old.task,instruction:instructionDigest(old.instruction),branch:old.branch,reviewPath:old.reviewPath};
    const inventory=inventoryOf({tasks:[listed],ledgers:[{campaign:'c-old'}]});
    // A listed task continues without its base; a task of its own (another review record) is damaged.
    const unrelated={...old,task:'t-new',reviewPath:'/r/review-t-new.json'};
    assert.equal(legacyTask(old,inventory),true);
    assert.equal(damagedTask(old,inventory),undefined,'a listed task without base is not damaged');
    assert.equal(legacyTask({...unrelated},inventory),false);
    assert.match(damagedTask({...unrelated},inventory),/base/u);
    assert.match(damagedTask({...unrelated},inventory),/begin/u);
    assert.equal(damagedTask({...unrelated,base:{integration:'a'.repeat(40)}},inventory),undefined);
    // What a record says about itself is not evidence: a stamp edited to the old marker, or a stamp deleted, changes nothing.
    assert.match(damagedTask({...unrelated,stamp:{kind:'task',v:1,by:packageVersion,first:preStamp}},inventory),/base/u);
    // A resumed task is the listed one only when its instruction, branch and review record all match one entry (decision 42):
    // no field it carries names a listed id, so no id can be claimed.
    assert.equal(legacyTask({...old,task:'t-resumed'},inventory),true);
    assert.equal(legacyEntryOf({...old,task:'t-resumed',instruction:old.instruction+'\n'},inventory).task,old.task,'the digest ignores white space around the instruction');
    for (const change of [{instruction:'another order'},{branch:'feature/y'},{reviewPath:'/r/review-t2.json'},{instruction:undefined},{branch:undefined},{reviewPath:undefined}]) {
      assert.equal(legacyTask({...old,task:'t-resumed',...change},inventory),false,JSON.stringify(change));
      assert.match(damagedTask({...old,task:'t-resumed',...change},inventory),/base/u);
    }
    assert.equal(legacyTask({...old,task:'t-resumed',legacyOf:old.task,reviewPath:'/r/other.json'},inventory),false,'a field naming a listed id counts for nothing');
    assert.equal(legacyTask({...old,task:'t-resumed',base:{integration:'a'.repeat(40)}},inventory),false,'a task that records its start is no old one');
    const twice=inventoryOf({tasks:[listed,{...listed,task:'t-copy'}],ledgers:[]});
    assert.equal(legacyTask({...old,task:'t-resumed'},twice),false,'two entries that match are none');
    // Told by who wrote the record: no stamp is a record of 0.14.7 or earlier. With no inventory it is lost state, with one that
    // does not list it, a task a released version began after this code first ran.
    const unwritten=read('task',{...unrelated,task:'t-late'},'/w/task.json').value;
    assert.match(damagedTask(unwritten,inventory,'/w/second'),/새 판이 설치된 뒤 0\.14\.7이 시작하거나 재개한 과업/u);
    assert.match(damagedTask(unwritten,inventory,'/w/second'),/\/w\/second/u,'it names the working tree to upgrade');
    assert.match(damagedTask(unwritten,null),new RegExp(inventoryLost,'u'));
    assert.doesNotMatch(damagedTask(unrelated,inventory),/새 판이 설치된 뒤/u,'a record with a stamp is not one a released version wrote');
    // `begin --resume` takes over what has no stamp, no start and is not listed (decision 48), with or without the list; a record
    // with a stamp that lost its start is damaged and never taken over; and the refusals of the commands that cannot take it over
    // name begin --resume as the way on, not the other way round.
    assert.equal(takenOverTask(unwritten,inventory),true);
    assert.equal(takenOverTask(unwritten,null),true,'also when the list is lost');
    assert.equal(takenOverTask({...unwritten,base:{integration:'a'.repeat(40)}},inventory),false,'a task that records its start needs no taking over');
    assert.equal(takenOverTask(read('task',{...old},'/w/task.json').value,inventory),false,'a listed task continues as an old one');
    assert.equal(takenOverTask({...unrelated,stamp:{kind:'task',v:1,by:packageVersion,first:packageVersion}},inventory),false,'a stamped record without its start is damaged, not taken over');
    for (const message of [damagedTask(unwritten,inventory,'/w/second'),damagedTask(unwritten,null)]) {
      assert.match(message,/begin --resume을 실행하면 이 과업을 새 판의 과업으로 이어받/u);
      assert.doesNotMatch(message,/\(--resume 없이\)/u);
    }
    assert.doesNotMatch(damagedTask(unrelated,inventory),/이어받습니다/u,'a damaged record of this version is not taken over by --resume');
    // An inventory that is missing or unreadable excuses nothing, and the refusal says so.
    assert.equal(inventoryOf('garbage'),null);
    assert.equal(legacyTask(old,null),false);
    assert.match(damagedTask(old,null),/legacy-inventory\.json/u);
    assert.equal(damagedTask({...old,base:{integration:'a'.repeat(40)}},null),undefined);
    // `first` follows the task, not the file name: another task saved over a file keeps nothing of it.
    writeFileSync(join(dir,'task.json'),JSON.stringify(old));
    assert.deepEqual(await loadState(dir),old);
    await save(dir,'task.json',{...old,instruction:'y'});
    assert.equal(JSON.parse(readFileSync(join(dir,'task.json'),'utf8')).stamp.first,preStamp,'the same task keeps its first writer');
    await save(dir,'task.json',{...old,task:'t-new',base:{integration:'a'.repeat(40)}});
    assert.equal(JSON.parse(readFileSync(join(dir,'task.json'),'utf8')).stamp.first,packageVersion,'another task starts at this version');
    // Ledgers are listed by campaign. A ledger without its settings seal is damaged unless its campaign is listed.
    assert.equal(legacyLedger(oldLedger,inventory),true);
    assert.equal(damagedLedger(oldLedger,inventory),undefined);
    assert.match(damagedLedger({...oldLedger,campaign:'c-new'},inventory),/settings/u);
    assert.match(damagedLedger({...oldLedger,campaign:'c-new'},inventory),/gosplan replace/u);
    assert.match(damagedLedger(oldLedger,null),/legacy-inventory\.json/u);
    assert.equal(damagedLedger({...oldLedger,campaign:'c-new',settings:{commit:'b'.repeat(40),files:{}}},inventory),undefined);
    const ledgerPath=join(dir,'000000000001');mkdirSync(ledgerPath);
    writeFileSync(join(ledgerPath,'ledger.json'),JSON.stringify(stamp('ledger',{...oldLedger,campaign:'c-new'})));
    assert.match(damagedLedger(await readLedgerFile(ledgerPath),inventory),/settings/u);
    writeFileSync(join(ledgerPath,'ledger.json'),JSON.stringify(stamp('ledger',oldLedger,preStamp)));
    assert.equal(damagedLedger(await readLedgerFile(ledgerPath),inventory),undefined);
    assert.match(damagedLedger(await readLedgerFile(ledgerPath),inventoryOf({tasks:[],ledgers:[]})),/settings/u,'listed by campaign, not by the stamp');
    // The words do not call a ledger an earlier version opened one this version issued.
    const unlisted=damagedLedger(await readLedgerFile(ledgerPath),inventoryOf({tasks:[],ledgers:[]}));
    assert.match(unlisted,/형식 표지가 없어 0\.14\.7 이하가 발령한 것으로 보이지만/u);
    assert.doesNotMatch(unlisted,/이 판이 발령한 것이라/u);
    writeFileSync(join(ledgerPath,'ledger.json'),JSON.stringify(stamp('ledger',{...oldLedger,campaign:'c-new'})));
    assert.match(damagedLedger(await readLedgerFile(ledgerPath),inventory),/이 판이 발령한 것이라 settings가 있어야 하는데 없고/u,'a ledger of this version is still called damaged');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('records written at the same moment by several writers do not meet on one temporary file',async()=>{
  const dir=scratch();
  try {
    await Promise.all(Array.from({length:24},(_,round)=>save(dir,'hook-receipt.json',{'pre-commit':'a'.repeat(64),'reference-transaction':String(round%10).repeat(64)})));
    assert.equal(JSON.parse(readFileSync(join(dir,'hook-receipt.json'),'utf8')).stamp.kind,'hook-receipt');
    assert.deepEqual(readdirSync(dir).filter(name=>name.endsWith('.new')),[],'no temporary file is left');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('refusals that stood without a cause or a next step now say both: a damaged ledger file, the hook path git cannot read',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'lubyanka-words-'));
  try {
    writeFileSync(join(dir,'ledger.json'),'{ "cut off');
    await assert.rejects(readLedgerFile(dir),error=>/^ledger\.json을 JSON으로 읽을 수 없습니다 · 원인: 원장 파일\(.*ledger\.json\)이 잘렸거나 손상됐습니다/u.test(error.message) && /다음: 다른 복제본이나 백업에서 그 파일을 되돌리세요/u.test(error.message));
  } finally { rmSync(dir,{recursive:true,force:true}); }
  const said=hooksPathFailure('--global',{status:128,stderr:Buffer.from('fatal: bad config line 1\nmore')});
  assert.match(said,/^기존 Git 훅 경로를 확인할 수 없습니다 · 원인: git config --global core\.hooksPath가 종료 코드 128로 끝났습니다\(fatal: bad config line 1\)/u);
  assert.match(said,/다음: git 설정 파일이 읽히는지 확인한 뒤 lubyanka install-hooks <Git 루트>를 다시 실행하세요/u);
});
