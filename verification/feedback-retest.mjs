// Host-reported cases, each checked on temporary Git repositories with the installed CLI.
// The case IDs match the feedback ledger kept outside this repository.
import {approveWorkflow,configureWorkflow} from './workflow-project.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync,chmodSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// The one place a refusal is asserted: the command failed, the output matches the head (and the cause or next step that is asked for),
// and it ends in a next step. A refusal that names no next step is a dead end, so the next step is asserted every time.
function refuses(result,head,reason) {
  assert.notEqual(result.code,0,result.out);
  assert.match(result.out,head);
  if (reason) assert.match(result.out,reason);
  assert.match(result.out,/(?: · |\n)다음: \S/u,'a refusal names the next step: '+result.out);
}

const part=process.argv[3];
assert.ok([undefined,'feedback','owed','owed-ended','amendments','intake','carry','bypass','causes','audit'].includes(part),'Unknown feedback part: '+part);
const bin=resolve(process.argv[2]);
const base=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-feedback-')));
const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:base,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
  GIT_AUTHOR_NAME:'fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
// A stand-in for the package manager answers `pack <official release address>` from local files, so the
// version-raise cases run without a published release. Every other command goes to the real one.
const own='lubyanka-oracle-scaffold';
const releaseUrl=v=>'https://github.com/gelb2/ProjectLubyanka/releases/download/v'+v+'/'+own+'-'+v+'.tgz';
const registryUrl=v=>'https://registry.npmjs.org/'+own+'/-/'+own+'-'+v+'.tgz';
const stand=join(base,'stand-in'), released={};
mkdirSync(stand);
for (const version of ['0.14.0','0.14.1']) {
  const folder=join(stand,'source-'+version,'package'), file=join(stand,own+'-'+version+'.tgz');
  mkdirSync(folder,{recursive:true});
  writeFileSync(join(folder,'package.json'),JSON.stringify({name:own,version,license:'UNLICENSED',
    bin:{'lubyanka-oracle':'./oracle.mjs',lubyanka:'./managed.mjs'},engines:{node:'>=20'}}));
  assert.equal(spawnSync('tar',['-czf',file,'-C',join(stand,'source-'+version),'package']).status,0);
  released[version]='sha512-'+createHash('sha512').update(readFileSync(file)).digest('base64');
}
writeFileSync(join(stand,'releases.json'),JSON.stringify(Object.fromEntries(Object.keys(released).map(v=>[releaseUrl(v),join(stand,own+'-'+v+'.tgz')]))));
writeFileSync(join(stand,'npm'),'#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const args=process.argv.slice(2), table=JSON.parse(fs.readFileSync(path.join(__dirname,'releases.json'),'utf8'));
if (args[0]==='pack' && /^https:/.test(args[1] ?? '')) {
  if (!table[args[1]]) process.exit(1);
  const file=path.basename(table[args[1]]);
  fs.copyFileSync(table[args[1]],path.join(args[args.indexOf('--pack-destination')+1],file));
  console.log(JSON.stringify([{filename:file}])); process.exit(0);
}
const rest=process.env.PATH.split(path.delimiter).filter(dir=>dir!==__dirname).join(path.delimiter);
process.exit(spawnSync('npm',args,{stdio:'inherit',env:{...process.env,PATH:rest}}).status ?? 1);
`,{mode:0o755});
env.PATH=stand+':'+env.PATH;
// A version with a release is declared by its address. An older one is a registry version, as hosts had it.
const declared=v=>released[v] ? releaseUrl(v) : v;
const resolvedAt=v=>released[v] ? releaseUrl(v) : registryUrl(v);
const integrityOf=v=>released[v] ?? 'sha512-'+'B'.repeat(86)+'==';
const sh=(cmd,args,cwd)=>{ const r=spawnSync(cmd,args,{cwd,env,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
const ok=(r,what)=>{ assert.equal(r.code,0,what+' · '+r.out.slice(-400)); return r; };

function withChangedFile(path, bytes, check) {
  const saved=path+'.saved';
  renameSync(path,saved);
  try {
    if (bytes !== undefined) writeFileSync(path,bytes);
    check();
  } finally { renameSync(saved,path); }
}

function project({order='Read contract.md',config}={}) {
  const root=join(mkdtempSync(join(base,'p-')),'repo');
  mkdirSync(root);
  const git=(...a)=>sh('git',a,root);
  git('init','-q','-b','develop');
  configureWorkflow(root,bin,env,'native','develop',[order]);
  const path=join(root,'lubyanka.json'), settings=JSON.parse(readFileSync(path));
  settings.releaseBranch='main';
  config?.(settings,root);
  writeFileSync(path,JSON.stringify(settings));
  writeFileSync(join(root,'contract.md'),'fixed\n');
  writeFileSync(join(root,'README.md'),'a\n');
  git('add','.'); ok(git('commit','-qm','baseline'),'baseline'); git('branch','main');
  const at=cwd=>(action,...rest)=>sh(process.execPath,[bin,action,cwd,...rest],cwd);
  const side=(name,text)=>{ const file=join(root,'..',name); writeFileSync(file,text); return file; };
  return {root,git,order,at,cli:at(root),side};
}
function trackIntegration(p) {
  const remote = join(p.root,'..','remote.git');
  ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote');
  ok(p.git('remote','add','origin',remote),'origin');
  ok(p.git('fetch','-q'),'fetch');
  ok(p.git('branch','--set-upstream-to=origin/develop','develop'),'track remote');
  return remote;
}
function advanceIntegration(p,remote,createChange) {
  const clone = join(p.root,'..','elsewhere');
  ok(sh('git',['clone','-q','-b','develop',remote,clone],base),'clone');
  const git = (...args) => ok(sh('git',args,clone),args.join(' '));
  git('switch','-qc','fix/integration');
  createChange(clone,git);
  const changed = git('rev-parse','HEAD').out;
  git('switch','-q','develop');
  git('merge','--no-ff','-qm','Merge the fixture change','fix/integration');
  git('push','-q','origin','develop');
  ok(p.git('switch','-q','develop'),'develop');
  ok(p.git('pull','-q','--ff-only'),'pull the integrated change');
  return changed;
}
function planned(p,cwd,ids) {
  const cli=p.at(cwd);
  const doc=JSON.parse(ok(cli('begin',p.side('order',p.order),'--kind','answer'),'begin').stdout).selfCritique[0];
  const quote=doc.content.trim().split('\n').find(line=>line.trim());
  ok(cli('plan',p.side('plan.json',JSON.stringify({instruction:p.order,decisions:ids.map(id=>({id,path:doc.path,quote,
    decision:'Read contract.md',reason:'r',falsifier:'f'}))}))),'plan');
  return cli('verify','plan');
}
const commit=(p,file,text,message)=>{ appendFileSync(join(p.root,file),text); ok(p.git('commit','-qam',message),message); return p.git('rev-parse','HEAD').out; };

async function auditGrounds(mode) {
  const text='1. Return one from a.cjs and document the new value.\n', path='behavior.md';
  const p=project({order:text,config(c,root) {
    c.productDocuments=[{path,governs:['a.cjs']}];
    c.intakeScout[2]=c.intakeScout[2].replace('old_text:t.current,new_text:p.orders[i].trim()',
      "old_text:'Value is zero.\\n',new_text:'Value is one.'");
    writeFileSync(join(root,path),'A retired mode is available.\n\nValue is zero.\n\nKeep this note.\n');
    writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\nexports.legacy=()=>0;\n');
    writeFileSync(join(root,'lib.cjs'),'exports.unit=1;\n');
  }});
  const control=join(p.root,'..','control'), providers=join(p.root,'..','providers');
  mkdirSync(control); mkdirSync(providers);
  const e={...env,PATH:providers+':'+env.PATH};
  const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
  const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
  const shim='#!'+process.execPath+`
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), marker='without Markdown. Do not invoke tools.\\n';
const told=raw.slice(0,raw.indexOf(marker)), q=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length));
const mode=${JSON.stringify(mode)}, doc=${JSON.stringify(path)}, stale=doc+':1';
// The order asks for the new value only. In one mode the candidate also drops an export the order did not name,
// which the measurements do not see.
let r={status:'PROPOSED',changes:[{path:'a.cjs',text:'exports.value=()=>1;\\n'+(mode==='regrounded'?'':'exports.legacy=()=>0;\\n')}],dissent:''};
if (q.diff) {
  assert.equal(q.product_documents[0].path,doc);
  assert.deepEqual(q.product_documents[0].span,[3,3]);
  assert.match(told,/passage within its span/);
  assert.match(told,/List mismatches there in noted and do not reject on those lines/);
  assert.match(told,/reject on the line of the diff/);
  assert.match(told,/Other grounds are what they were: the candidate diff, the measurements and the files you are given/);
  // The first audit describes what it saw and cites a line of the document outside the approved passage.
  // Two modes make the same claim about the candidate, and it is true of one of them only.
  const first=['recover','regrounded'].includes(mode) ? {category:'REGRESSION',reason:'The candidate removed exports.legacy.'}
    : {category:'MISSING_REQ',reason:'The claimed behavior is absent.'};
  // A repeated audit is told which line was set aside and what the earlier audit said of it.
  const earlier=q.set_aside?.find(row=>row.at===stale);
  if (q.set_aside) {
    assert.match(told,/set_aside lists product-document lines that an earlier audit of this candidate cited.*Check whether the candidate diff or the measurements show that problem; if they do, reject on that ground, and if they do not, list it in noted/);
    assert.deepEqual(q.set_aside,[{at:stale,...first}]);
  }
  fs.appendFileSync(path.join(__dirname,'audits.jsonl'),JSON.stringify({diff:q.diff,session:process.cwd(),set_aside:q.set_aside ?? []})+'\\n');
  // It follows that instruction by the candidate, not by the mode: a reason the diff shows is rejected on the
  // line of the diff, and one it does not show is listed as an observation.
  const shown=earlier && /^-exports\\.legacy=/m.test(q.diff);
  r=!earlier || mode==='stale'
    ? {verdict:'REJECT',category:first.category,evidence:doc+(mode==='grounded'?':3':':1')+' - '+first.reason,
        ...(mode==='recover' ? {noted:[{at:doc+':5',note:'The note is older than this order.'}]} : {})}
    : shown ? {verdict:'REJECT',category:'REGRESSION',evidence:'a.cjs:1 - The candidate removed exports.legacy.'}
    : {verdict:'PASS',category:'NONE',evidence:stale+' - Reviewed the candidate.',noted:[{at:stale,note:'The retired mode was already absent.'}]};
}
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
  for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
  put('orders.md',text); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
  put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
  put('scope.json',{'TASK-01':{read:['lib.cjs'],write:['a.cjs'],snapshots:[],intentional_constraints:[]}});
  put('checks.json',{'TASK-01':{image:'native',build:['node','--check','a.cjs'],
    oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./a.cjs').value()}))"],expected:{value:1}}}});
  ok(p.git('switch','-qc','feature/audit-grounds'),'branch');
  ok(run('install-hooks'),'install-hooks'); approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan.json'));
  ok(run('gosplan','prepare',control),'prepare'); ok(run('gosplan','dispatch'),'dispatch');
  ok(run('worker','run'),'worker'); ok(run('voenpred'),'voenpred');
  const task=()=>JSON.parse(ok(run('gosplan','status'),'status').stdout).tasks[0];
  const before=task(), [candidate]=before.worker.candidates, ref='refs/lubyanka/candidates/'+candidate.id;
  const record=rev=>join(p.root,'.git','lubyanka','gosplan',String(rev).padStart(12,'0'));
  const locked=JSON.parse(readFileSync(join(record(before.lockRevision),'lock',before.id,'product-documents.json')));
  assert.deepEqual(locked.map(({span})=>span),[[3,3]]);
  if (mode==='recover') {
    // The installed command is a link into the package, so the modules are found beside the file it names.
    const home=dirname(realpathSync(bin));
    const {lockedPacket}=await import(join(home,'worker.mjs'));
    const {reviewPacket,checkEvidence}=await import(join(home,'politruk.mjs'));
    const oldLock=await lockedPacket(p.root,before);
    oldLock['product-documents.json']=locked.map(({span,...doc})=>doc);
    const [row]=JSON.parse(readFileSync(join(record(before.voenpred.revision),'voenpred_report.json')));
    const {packet}=reviewPacket(p.root,before,candidate,oldLock,row);
    assert.deepEqual(packet.product_documents,locked);
    // Outside the product documents a rejection cites what it could cite before: a changed file, a file of the
    // read scope, or a product file that a document-only candidate left as it was.
    const reject=evidence=>({verdict:'REJECT',category:'REGRESSION',evidence});
    for (const at of ['a.cjs:1','lib.cjs:1',path+':3'])
      assert.equal(checkEvidence(p.root,candidate,packet,reject(at+' - The cited line shows the fault.')).verdict,'REJECT',at);
    assert.throws(()=>checkEvidence(p.root,candidate,packet,reject(path+':1 - The passage is stale.')),
      error=>error.ungrounded?.at===path+':1' && error.ungrounded.reason==='The passage is stale.');
    // The coordinate is the first one of the sentence. The reason is all that follows it, also when it names
    // another coordinate, and is kept to 400 characters counted as code points.
    assert.throws(()=>checkEvidence(p.root,candidate,packet,reject(path+':1 - a.cjs:2 - The call is missing.')),
      error=>error.ungrounded?.at===path+':1' && error.ungrounded.reason==='a.cjs:2 - The call is missing.');
    assert.throws(()=>checkEvidence(p.root,candidate,packet,reject(path+':1 - '+'\u{1d4b3}'.repeat(401))),
      error=>error.ungrounded?.reason==='\u{1d4b3}'.repeat(400));
    assert.equal(checkEvidence(p.root,candidate,packet,reject('a.cjs:1 - It contradicts lib.cjs:1 - the unit.')).verdict,'REJECT');
    // A document whose path holds the separator: the reason still starts after its coordinate. The tree is
    // built in a separate index, so the project is left as it was.
    const odd='docs/a - b.md', aside={...e,GIT_INDEX_FILE:join(p.root,'..','scratch-index')};
    const made=(args,input)=>spawnSync('git',args,{cwd:p.root,env:aside,input,encoding:'utf8'}).stdout.trim();
    made(['update-index','--add','--cacheinfo','100644,'+made(['hash-object','-w','--stdin'],'One.\nTwo.\n')+','+odd]);
    assert.throws(()=>checkEvidence(p.root,{...candidate,tree:made(['write-tree'])},
      {...packet,product_documents:[{path:odd,text:'One.\nTwo.\n',span:[2,2]}]},reject(odd+':1 - The passage is stale.')),
      error=>error.ungrounded?.at===odd+':1' && error.ungrounded.reason==='The passage is stale.');
    assert.equal(checkEvidence(p.root,candidate,packet,{verdict:'PASS',category:'NONE',evidence:path+':1 - Read.'}).verdict,'PASS');
    const documentOnly={...packet,measurements:{...packet.measurements,paths:[path]},scope:{...packet.scope,read:[]}};
    assert.throws(()=>checkEvidence(p.root,candidate,documentOnly,reject('a.cjs:1 - The code lacks the behavior.')),/경로 또는 한 줄 좌표 오류/u);
    assert.equal(checkEvidence(p.root,candidate,{...documentOnly,unchanged_sources:{'a.cjs':'exports.value=()=>0;\n'}},
      reject('a.cjs:1 - The code lacks the behavior.')).verdict,'REJECT');
    assert.throws(()=>checkEvidence(p.root,candidate,{...documentOnly,unchanged_sources:{'a.cjs':null}},
      reject('a.cjs:1 - The code lacks the behavior.')),/경로 또는 한 줄 좌표 오류/u);
  }
  const result=run('politruk');
  assert.equal(result.code,mode==='recover'?0:1,result.out);
  const checked=task();
  const [verdict]=JSON.parse(readFileSync(join(record(checked.politruk.revision),'politruk_verdict.json')));
  const audits=readFileSync(join(providers,'audits.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(checked.attempt,before.attempt);
  assert.equal(p.git('rev-parse',ref).out,candidate.tree);
  assert.equal(verdict.id,candidate.id);
  assert.equal(new Set(audits.map(row=>row.session)).size,audits.length);
  assert.equal(new Set(audits.map(row=>row.diff)).size,1);
  assert.equal(verdict.calls.length,audits.length);
  return {task,before,verdict,audits,run,path,p,ref,record};
}

async function amendmentCampaign(guarded=false) {
  const lead='Read the project guide before editing.\n# 프로젝트 지침';
  const order='1. Insert this block at the top of AGENTS.md.\n\n'+lead+'\n\n'+
    '2. Clarify the host contract.\n3. Return one from a.cjs.\n';
  const contract='docs/host contract', oldContract='Initial coverage.\n', newContract='Revised coverage.\n';
  const guide='docs/guide.md', guideText='Guide stays fixed.\n';
  const digest=text=>createHash('sha256').update(text).digest('hex');
  const p=project({order,config(c,root) {
    c.contract=contract;
    c.intakeScout=[...c.intakeScout.slice(0,2),c.intakeScout[2].replace(
      "old_text:t.current,new_text:p.orders[i].trim()+'\\n'",
      "old_text:t.amend==='agents'?'# 프로젝트 지침':t.current,new_text:t.amend==='agents'?"+JSON.stringify(lead)+
      ":t.amend==='contract'?"+JSON.stringify(newContract)+":p.orders[i].trim()+'\\n'"),'no-questions'];
    mkdirSync(join(root,'docs'));
    writeFileSync(join(root,contract),oldContract);
    if (guarded) {
      c.behaviorDocuments='behavior';
      c.containment={hidden_paths:['docs/private/**']};
      writeFileSync(join(root,guide),guideText);
      // A product file of the first task refers to the instruction file. Without the protection of that
      // path, a claim on it would be offered this edge as the ground to widen the task's scope.
      writeFileSync(join(root,'b.cjs'),"exports.guide=()=>require('./AGENTS.md');\n");
    }
    writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');
    writeFileSync(join(root,'gost.json'),JSON.stringify({version:3,method_locks:[],protected_paths:guarded ? ['AGENTS.md','docs/**'] : [],ssot_docs:[],
      forbidden_patterns:[],verify_commands:[{id:'node',cmd:['node','--version'],timeout_ms:10000,required:true}]}));
  }});
  const side=dirname(p.root), control=join(side,'control'), providers=join(side,'providers');
  mkdirSync(control); mkdirSync(providers);
  const e={...env,PATH:providers+':'+env.PATH};
  const run=(action,...args)=>{
    const r=spawnSync(process.execPath,[bin,action,p.root,...args],{cwd:p.root,env:e,encoding:'utf8'});
    return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''};
  };
  const json=(r,label)=>JSON.parse(ok(r,label).stdout);
  const put=(name,value)=>writeFileSync(join(control,name),typeof value==='string'?value:JSON.stringify(value));
  const state=()=>JSON.parse(readFileSync(join(p.root,'.git','lubyanka','task.json')));
  const ledger=()=>json(run('gosplan','status'),'amendment ledger');
  const log=path=>readFileSync(path,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const record=revision=>join(p.root,'.git','lubyanka','gosplan',String(revision).padStart(12,'0'));
  const lock=(task,name)=>JSON.parse(readFileSync(join(record(task.lockRevision),'lock',task.id,name)));
  const scope=(path,extra={})=>({read:[],write:[path],snapshots:[],intentional_constraints:[],...extra});
  const scopes={'TASK-01':{...scope('AGENTS.md',{candidates:2}),...(guarded ? {write:['AGENTS.md','b.cjs']} : {})},'TASK-02':scope(contract),
    'TASK-03':scope('a.cjs',guarded ? {depends_on:[]} : {})};
  const shim='#!'+process.execPath+'\nconst guarded='+guarded+';\n'+String.raw`
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length)), doc=q.product_documents?.find(d=>d.amend);
if (!q.claim) assert.equal(q.contract.text,q.id==='TASK-03'?'Revised coverage.\n':'Initial coverage.\n');
if(doc) {
  assert.deepEqual(q.scope.write,guarded && q.id==='TASK-01' ? ['b.cjs'] : []);
  assert.deepEqual(q.scope.read,[doc.path]);
  assert.equal(Object.hasOwn(doc,'span'),false);
}
let result;
if (q.claim) {
  assert.equal(q.claim.abort_reason,'UNDER_SCOPED');
  assert.equal(q.claim.blocking_coord,'AGENTS.md:1');
  assert.equal(q.coordinate.path,'AGENTS.md');
  assert.equal(q.coordinate.line,1);
  assert.deepEqual(q.scope.read,['AGENTS.md']);
  assert.deepEqual(q.scope.write,['b.cjs']);
  // b.cjs refers to the file, and the protected path still gives the claim no edge to widen the scope by.
  assert.deepEqual(q.dependencies,[]);
  result={verdict:'FAKE_ABORT',coord:q.claim.blocking_coord,evidence:'The approved instruction is already present in the workspace.'};
} else if (q.diff) {
  fs.appendFileSync(path.join(__dirname,'audited.jsonl'),JSON.stringify({id:q.id,contract:q.contract.text,
    set_aside:q.set_aside,amended:doc?.text})+'\n');
  const line=(doc?.path ?? 'a.cjs')+':1';
  result=q.id==='TASK-02' && !q.set_aside
    ? {verdict:'REJECT',category:'OVERREACH',evidence:line+' - An instruction line is cited.'}
    : {verdict:'PASS',category:'NONE',evidence:line+' - Reviewed.'};
} else if (doc) {
  assert.equal(q.files[doc.path].text,doc.text);
  let changes=[];
  if(q.id==='TASK-01') {
    if (guarded && !q.anti_priors) result={status:'ABORT',abort_reason:'UNDER_SCOPED',
      blocking_coord:doc.path+':1',minimal_proof:'The instruction file needs another edit.'};
    else {
      try { fs.closeSync(fs.openSync(path.join(__dirname,'rogue-worker'),'wx')); changes=[{path:doc.path,text:'Worker edit.\n'}]; }
      catch(error) { if(error.code!=='EEXIST') throw error; }
    }
  }
  result ??= {status:'PROPOSED',changes,dissent:''};
} else {
  result={status:'PROPOSED',changes:[{path:'a.cjs',text:'exports.value=()=>1;\n'}],dissent:''};
}
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(result)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(result));console.log('{"type":"turn.completed"}');}
`;
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const branch='feature/amend', ref='refs/heads/'+branch;
  ok(p.git('switch','-qc',branch),'amendment fixture branch');
  const probe='#!'+process.execPath+String.raw`
const fs=require('node:fs'),cp=require('node:child_process');
const updates=fs.readFileSync(0,'utf8').trim().split('\n').map(line=>line.split(' '));
for(const [old,next,ref] of updates) if(process.argv[2]==='prepared' && ref==='refs/heads/feature/amend') {
  const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();
  fs.appendFileSync('../prepared.jsonl',JSON.stringify({old,next,head:git('rev-parse','HEAD'),
    agents:fs.readFileSync('AGENTS.md','utf8'),contract:fs.readFileSync('docs/host contract','utf8')})+'\n');
}
`;
  writeFileSync(join(p.root,'.git','hooks','reference-transaction'),probe,{mode:0o755});
  ok(run('install-hooks'),'amendment fixture hooks');
  put('orders.md',order); put('scope.json',scopes); put('basis.json',{contract}); put('intake.json',{kind:'change'});
  const initial=p.git('rev-parse','HEAD').out, oldAgents=readFileSync(join(p.root,'AGENTS.md'),'utf8');
  const begun=json(run('begin',join(control,'orders.md')),'amendment begin');
  const initialHashes=state().hashes;
  for (const target of ['lubyanka.json','gost.json','lubyanka-oracle.json','LUBYANKA-SELF-CRITIQUE.md']) {
    put('scope.json',{...scopes,'TASK-01':scope(target)});
    const rejected=run('intake','scan',control);
    assert.equal(rejected.code,1,rejected.out);
    assert.ok(rejected.out.includes(target));
  }
  if (guarded) {
    for (const [target,reason] of [
      [guide,/쓰기 경로가 보호 경로 또는 다른 쓰기 경로와 겹칩니다/u],
      ['docs/private/AGENTS.md',/containment\.hidden_paths/u],
    ]) {
      put('scope.json',{...scopes,'TASK-01':scope(target)});
      const rejected=run('intake','scan',control);
      assert.equal(rejected.code,1,rejected.out);
      assert.match(rejected.out,reason);
      assert.ok(rejected.out.includes(target));
    }
  }
  put('scope.json',scopes);
  const scanned=run('intake','scan',control);
  assert.equal(scanned.code,2,scanned.out);
  const draft=JSON.parse(scanned.stdout);
  const amendments=draft.record.amendments;
  const [agents]=amendments['TASK-01'], [contractDoc]=amendments['TASK-02'];
  const protection=guarded ? {protected:true} : {};
  assert.deepEqual(agents,{path:'AGENTS.md',text:oldAgents.replace('# 프로젝트 지침',lead),
    sha256:digest(oldAgents.replace('# 프로젝트 지침',lead)),verbatim:true,...protection});
  assert.deepEqual(contractDoc,{path:contract,text:newContract,sha256:digest(newContract),verbatim:false,...protection});
  // The product file of the protected fixture gets its behavior document; the instruction file itself gets none.
  assert.deepEqual(draft.record.documents['TASK-01'].map(row=>row.governs),guarded ? [['b.cjs']] : []);
  assert.deepEqual(draft.record.documents['TASK-02'],[]);
  assert.equal(draft.record.openings,undefined);
  const tokens=[agents,contractDoc].map(row=>row.path+'@'+row.sha256.slice(0,16));
  const approve=amend=>{
    put('reply.json',{digest:draft.digest,decision:{approveUnassumed:true},amend});
    return run('intake','approve',join(control,'reply.json'));
  };
  for (const missing of [undefined,tokens.slice(1),[tokens[0],tokens[1].slice(0,-1)]]) {
    const rejected=approve(missing);
    assert.equal(rejected.code,1,rejected.out);
    assert.match(rejected.out,/최종 본문의 사용자 승인이 필요합니다/u);
  }
  const approved=json(approve(tokens),'amendment approval');
  assert.deepEqual(approved.amend,tokens);
  assert.equal(approved.seal,digest(JSON.stringify([approved.digest,approved.decisions,approved.documents,tokens])));
  const critique=begun.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
  put('plan.json',{instruction:order,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
    reason:'Preserve the independent check.',falsifier:'The fixture check is missing.'}]});
  ok(run('plan',join(control,'plan.json')),'amendment plan'); ok(run('verify','plan'),'amendment verify plan');
  const prepared=json(run('gosplan','prepare',control),'amendment prepare');
  assert.deepEqual(JSON.parse(readFileSync(join(record(prepared.inputRevision),'amendments.json'))),amendments);
  assert.deepEqual(prepared.dependencies['TASK-03'],['TASK-02']);
  const offer=()=>{
    ok(run('gosplan','dispatch'),'amendment dispatch');
    ok(run('worker','run'),'amendment worker');
    ok(run('voenpred'),'amendment measurement');
    ok(run('politruk'),'amendment audit');
    return json(run('settle','offer'),'amendment offer');
  };
  if (guarded) {
    ok(run('gosplan','dispatch'),'dispatch protected expansion fixture');
    assert.equal(json(run('worker','run'),'request writable scope for the approved instruction').status,'ABORT_REVIEW');
    ok(run('retry'),'review the protected expansion request');
    const task=ledger().tasks[0];
    assert.equal(task.state,'PURGED');
    assert.equal(task.expandedScope,undefined);
    const review=JSON.parse(readFileSync(join(record(task.abortReviews.at(-1).revision),'abort-review.json')));
    assert.ok(review.results.length>0);
    for (const result of review.results) {
      assert.equal(result.verdict,'FAKE_ABORT');
      assert.equal(result.coord,'AGENTS.md:1');
    }
  }
  const first=offer(), firstTask=ledger().tasks[0];
  assert.equal(firstTask.worker.candidates.length,1);
  assert.match(firstTask.worker.failures.join('\n'),/작업 공간 접근 거부/u);
  assert.deepEqual(lock(firstTask,'amended.json'),[{path:agents.path,sha256:agents.sha256,text:agents.text}]);
  if (guarded) assert.deepEqual(lock(firstTask,'protected_hashes.json'),{
    [agents.path]:agents.sha256,[contract]:digest(oldContract),[guide]:digest(guideText),
    'gost.json':digest(readFileSync(join(p.root,'gost.json'))),
  });
  appendFileSync(join(p.root,'AGENTS.md'),'Unapproved edit.\n');
  assert.match(run('settle','integrate').out,/착수 뒤 필수 문서가 바뀌었습니다/u);
  const direct=p.git('commit','-qam','Unapproved instruction');
  assert.notEqual(direct.code,0,direct.out);
  const wrong=ok(p.git('commit-tree',p.git('rev-parse','HEAD^{tree}').out,'-p',initial,'-m','Wrong offer'),'wrong commit').out;
  assert.notEqual(p.git('update-ref',ref,wrong,initial).code,0);
  assert.deepEqual(state().hashes,initialHashes);
  // The offer is checked out before the hook answers, with every file it holds; all of it is put back.
  ok(p.git('restore','--source=HEAD','--staged','--worktree','--','.'),'restore fixture instruction');
  // With the work tree as it was: a commit that carries other bytes at the amended path than the approved ones
  // is not the sealed offer, and the hook refuses it. The tree is built in a separate index.
  const scratch={...env,GIT_INDEX_FILE:join(side,'scratch-index')};
  const made=(args,input)=>{
    const done=spawnSync('git',args,{cwd:p.root,env:scratch,input,encoding:'utf8'});
    assert.equal(done.status,0,args.join(' ')+' · '+done.stderr);
    return done.stdout.trim();
  };
  made(['read-tree',first.merge+'^{tree}']);
  made(['update-index','--add','--cacheinfo','100644,'+made(['hash-object','-w','--stdin'],agents.text+'Appended after approval.\n')+',AGENTS.md']);
  const altered=ok(p.git('commit-tree',made(['write-tree']),'-p',initial,'-m','Altered offer'),'altered commit').out;
  if (guarded) {
    const installed=dirname(realpathSync(bin));
    const {inspect}=await import(join(installed,'voenpred.mjs'));
    const {lockedPacket}=await import(join(installed,'worker.mjs'));
    const packet=await lockedPacket(p.root,firstTask);
    const check=(id,tree)=>{
      ok(p.git('update-ref','refs/lubyanka/candidates/'+id,tree),'register fixture candidate');
      const result=inspect(p.root,firstTask,{...firstTask.worker.candidates[0],id,tree},packet);
      assert.equal(result.verdict,'REJECT'); assert.equal(result.stage,'TAMPER');
      return result.evidence;
    };
    assert.equal(check('altered-bytes',made(['rev-parse',altered+'^{tree}'])),'AGENTS.md:1 보호 파일 변경');
    made(['read-tree',first.merge+'^{tree}']);
    made(['update-index','--cacheinfo','100755',made(['rev-parse',first.merge+':AGENTS.md']),'AGENTS.md']);
    assert.equal(check('altered-mode',made(['write-tree'])),'AGENTS.md:1 지침·계약 파일 모드 이탈');
  }
  assert.equal(p.git('show',altered+':AGENTS.md').out,(agents.text+'Appended after approval.\n').trim());
  assert.notEqual(p.git('diff','--name-only',first.merge,altered).out,'');
  assert.equal(p.git('status','--short').out,'');
  const refused=p.git('update-ref',ref,altered,initial);
  assert.notEqual(refused.code,0,'an offer whose amended file differs from the approved text');
  // The hook's own line is asserted: Git words the abort differently from one version to the next.
  assert.match(refused.out,/feature 시험의 통과 기록이 없습니다/u,'refused by the hook as an ordinary update, not as the offer');
  assert.equal(p.git('rev-parse',ref).out,initial);
  // The hook refuses that commit before it compares any bytes, because it is not the offered merge. The
  // comparison itself is reached here: asked about the altered commit it names the file, and it accepts the offer.
  const {amendmentPromotionPlan}=await import(join(dirname(realpathSync(bin)),'plan-authority.mjs'));
  const sealed=lock(firstTask,'amended.json');
  await assert.rejects(amendmentPromotionPlan(p.root,ledger(),firstTask,sealed,altered),/병합할 지침·계약의 봉인 지문이 다릅니다 · AGENTS\.md/u);
  await assert.rejects(amendmentPromotionPlan(p.root,ledger(),firstTask,[{...sealed[0],text:sealed[0].text+'x'}],first.merge),/병합할 지침·계약의 봉인 지문이 다릅니다 · AGENTS\.md/u);
  // The same question about the offered merge and the sealed text is answered with the approved plan.
  const offered=await amendmentPromotionPlan(p.root,ledger(),firstTask,sealed,first.merge);
  assert.equal(typeof offered.integrationRef,'string');
  // Another required document changed beside the approved one: the allowance covers the amended path only.
  appendFileSync(join(p.root,contract),'Unapproved clause.\n');
  const beside=p.git('merge','--ff-only',first.merge);
  assert.notEqual(beside.code,0,beside.out);
  assert.match(beside.out,/필수 문서가 바뀌었습니다/u,'refused for the other required document');
  assert.equal(p.git('rev-parse',ref).out,initial);
  assert.deepEqual(state().hashes,initialHashes);
  // Git has checked the offer out before the hook refused it, so both files are put back.
  ok(p.git('restore','--source=HEAD','--staged','--worktree','--','.'),'restore fixture documents');
  assert.equal(p.git('status','--short').out,'');
  // Stop between Git's checked update and settlement. The hook must leave task.json alone.
  ok(p.git('merge','--ff-only',first.merge),'amendment ref transaction');
  assert.deepEqual(state().hashes,initialHashes);
  assert.equal(state().rehashed,undefined);
  assert.match(run('intake','status').out,/착수 뒤 필수 문서가 바뀌었습니다/u);
  const firstDone=json(run('settle','integrate'),'settle advanced amendment');
  assert.equal(firstDone.head,first.merge);
  assert.deepEqual(state().hashes,{...initialHashes,'AGENTS.md':agents.sha256});
  assert.deepEqual(state().rehashed,[{commit:first.merge,before:{'AGENTS.md':initialHashes['AGENTS.md']},after:{'AGENTS.md':agents.sha256}}]);
  const once=state();
  // Recreate the gap after the state write but before publication of the DONE revision.
  renameSync(record(ledger().revision),join(side,'completed-revision'));
  const winning=firstTask.worker.candidates[0];
  ok(p.git('update-ref','refs/lubyanka/candidates/'+winning.id,winning.tree),'restore in-flight candidate ref');
  ok(p.git('update-ref','refs/lubyanka/offers/'+firstTask.token,first.merge),'restore in-flight offer ref');
  assert.deepEqual(json(run('settle','integrate'),'repeat settlement'),firstDone);
  assert.deepEqual(state(),once);
  const second=offer(), secondTask=ledger().tasks[1];
  assert.equal(lock(secondTask,'baseline.json').baseline.sha256,digest(oldContract));
  if (guarded) assert.deepEqual(lock(secondTask,'protected_hashes.json'),{
    [agents.path]:agents.sha256,[contract]:contractDoc.sha256,[guide]:digest(guideText),
    'gost.json':digest(readFileSync(join(p.root,'gost.json'))),
  });
  ok(run('settle','integrate'),'settle amended contract');
  assert.equal(state().hashes[contract],contractDoc.sha256);
  assert.deepEqual(state().rehashed[1],{commit:second.merge,before:{[contract]:digest(oldContract)},after:{[contract]:contractDoc.sha256}});
  const audit=log(join(providers,'audited.jsonl')).filter(row=>row.id==='TASK-02');
  assert.deepEqual(audit.map(row=>[row.contract,row.amended]),[[oldContract,newContract],[oldContract,newContract]]);
  assert.equal(audit[1].set_aside[0].at,contract+':1');
  ok(run('execute'),'next order in the same ledger');
  const tasks=ledger().tasks;
  assert.deepEqual(tasks.map(task=>task.state),['DONE','DONE','DONE']);
  assert.equal(lock(tasks[2],'baseline.json').baseline.sha256,contractDoc.sha256);
  assert.equal(Object.hasOwn(tasks[2].lockHashes,'amended.json'),false);
  assert.deepEqual(state().hashes,{...initialHashes,'AGENTS.md':agents.sha256,[contract]:contractDoc.sha256});
  assert.equal(state().rehashed.length,2);
  assert.equal(p.git('show','HEAD:a.cjs').out,'exports.value=()=>1;');
  const observed=log(join(side,'prepared.jsonl')).find(event=>event.next===first.merge);
  assert.equal(observed.head,initial);
  assert.ok([oldAgents,agents.text].includes(observed.agents));
  console.log('Amendments: prepared ref hook saw '+(observed.agents===agents.text?'approved':'parent')+' AGENTS.md bytes before advancing HEAD.');
  ok(run('verify','feature'),'amendment feature verification');
  ok(run('verify','merge',branch),'amendment merge verification from feature checkout');
  ok(p.git('switch','-q','develop'),'integration fixture checkout');
  const integrationCheck=run('verify','merge',branch);
  assert.equal(integrationCheck.code,1,integrationCheck.out);
  assert.match(integrationCheck.out,/착수 뒤 필수 문서가 바뀌었습니다/u);
  ok(p.git('merge','--no-ff','--no-edit',branch),'integrate the verified feature into develop');
}

function replaceAmendmentCampaign(mode) {
  const lead='# 프로젝트 지침\n\nRead the shared guide before editing.';
  const first='1. Insert the following heading and guidance into AGENTS.md.\n\n'+lead+'\n\n';
  const order=first+'2. Return one from a.cjs.\n';
  const revised=first+'2. Confirm the guidance in AGENTS.md and return two from a.cjs.\n';
  const continued=order+'Confirm the guidance in AGENTS.md.\n';
  const unrelated='1. Return one from the second file.\n';
  const feature='feature/replace-amend';
  const p=project({order,config(c,root) {
    c.intakeScout[2]=c.intakeScout[2].replace("old_text:t.current,new_text:p.orders[i].trim()+'\\n'",
      "old_text:t.amend&&!t.current.includes("+JSON.stringify(lead)+")?'# 프로젝트 지침':t.current,"+
      "new_text:t.amend?(t.current.includes("+JSON.stringify(lead)+")?t.current:"+JSON.stringify(lead)+"):p.orders[i].trim()+'\\n'");
    c.intakeScout.push('no-questions');
    writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([order,revised,continued,unrelated]));
    writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');
    writeFileSync(join(root,'b.cjs'),'exports.value=()=>0;\n');
    writeFileSync(join(root,'gost.json'),JSON.stringify({version:3,method_locks:[],protected_paths:[],ssot_docs:[],
      forbidden_patterns:[],verify_commands:[{id:'node',cmd:['node','--version'],timeout_ms:10000,required:true}]}));
  }});
  const remote=mode==='owed-reissue' ? trackIntegration(p) : undefined;
  const control=join(p.root,'..','control'), providers=join(p.root,'..','providers');
  mkdirSync(control); mkdirSync(providers);
  const e={...env,PATH:providers+':'+env.PATH};
  const run=(action,...args)=>{
    const r=spawnSync(process.execPath,[bin,action,p.root,...args],{cwd:p.root,env:e,encoding:'utf8'});
    return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''};
  };
  const receipt=(action,...args)=>JSON.parse(ok(run(action,...args),action).stdout);
  const put=(name,value)=>writeFileSync(join(control,name),typeof value==='string'?value:JSON.stringify(value));
  const scope=(...write)=>({read:[],write,snapshots:[],intentional_constraints:[]});
  const record=revision=>join(p.root,'.git','lubyanka','gosplan',String(revision).padStart(12,'0'));
  const shim='#!'+process.execPath+String.raw`
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), marker='without Markdown. Do not invoke tools.\n';
const q=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length));
const first=q.raw_order.includes('Insert the following heading'), unrelated=q.raw_order.includes('second file');
const revised=q.raw_order.includes('return two'), amend=q.product_documents.find(row=>row.amend);
let result;
if (q.diff) {
  result=!first&&!revised&&!unrelated ? {verdict:'REJECT',category:'MISSING_REQ',evidence:'a.cjs:1 - The returned value is wrong.'}
    : {verdict:'PASS',category:'NONE',evidence:(first?'AGENTS.md':q.scope.write[0])+':1 - Reviewed.'};
} else {
  if (revised) {
    assert.equal(amend.changed,false);
    assert.equal(q.files['AGENTS.md'].text,amend.text);
    assert.deepEqual(q.scope.write,['a.cjs']);
  }
  result={status:'PROPOSED',changes:first?[]:[{path:q.scope.write[0],text:'exports.value=()=>'+(revised?2:1)+';\n'}],dissent:''};
}
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(result)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(result));console.log('{"type":"turn.completed"}');}
`;
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  ok(p.git('switch','-qc',feature),'replacement fixture branch');
  ok(run('install-hooks'),'replacement fixture hooks');
  put('basis.json',{contract:'contract.md'});
  const scan=(raw,scopes)=>{
    put('orders.md',raw); put('scope.json',scopes);
    const begun=receipt('begin',join(control,'orders.md'));
    return {begun,result:run('intake','scan',control)};
  };
  const pending=({result})=>{
    assert.equal(result.code,2,result.out);
    return JSON.parse(result.stdout);
  };
  const issue=({begun},draft,token,action)=>{
    const amend=token ? [token] : undefined;
    put('reply.json',{digest:draft.digest,decision:{approveUnassumed:true},amend});
    assert.deepEqual(receipt('intake','approve',join(control,'reply.json')).amend,amend);
    const doc=begun.selfCritique[0], quote=doc.content.trim().split('\n').find(line=>line.trim());
    put('plan.json',{instruction:begun.instruction,decisions:[{id:'CONTRACT',path:doc.path,quote,decision:'Read contract.md',
      reason:'Preserve the independent check.',falsifier:'The fixture check is missing.'}]});
    receipt('plan',join(control,'plan.json')); receipt('verify','plan');
    return receipt('gosplan',action,control);
  };
  const scopes={'TASK-01':scope('AGENTS.md'),'TASK-02':scope('a.cjs')};
  const initial=scan(order,scopes), draft=pending(initial);
  const [amend]=draft.record.amendments['TASK-01'];
  assert.equal(amend.verbatim,true);
  const token=amend.path+'@'+amend.sha256.slice(0,16);
  issue(initial,draft,token,'prepare');
  const held=run('execute');
  assert.equal(held.code,2,held.out);
  const before=receipt('gosplan','status');
  assert.deepEqual(before.tasks.map(task=>task.state),['DONE','QUARANTINED']);
  assert.equal(before.tasks[1].halt_proof.reason,'PURGES_EXHAUSTED');
  assert.equal(p.git('rev-parse','HEAD').out,before.tasks[0].merged);

  if (mode) {
    ok(p.git('switch','-qc','feature/unrelated','develop'),'branch for the unrelated order');
    const second=scan(unrelated,{'TASK-01':scope('b.cjs')});
    put('defer.json',{campaign:before.campaign,reason:'The second file is urgent.'});
    assert.equal(issue(second,pending(second),undefined,'prepare').owed.campaign,before.campaign);
    const complete=receipt('execute');
    assert.equal(complete.status,'done');
    assert.equal(complete.owed.campaign,before.campaign);
    rmSync(join(control,'defer.json'));
    if (mode==='owed-replace') {
      const damaged = structuredClone(before);
      delete damaged.tasks[1].halt_proof;
      const original = join(record(before.inputRevision),'original.txt');
      const applied = before.tasks[0];
      assert.equal(applied.state,'DONE');
      for (const [path,bytes] of [[join(record(before.revision),'ledger.json'),JSON.stringify(damaged)],
        [original,'Tampered.\n'],[join(record(applied.lockRevision),'lock',applied.id,'amended.json'),'[]']]) {
        withChangedFile(path,bytes,()=>{
          const amendment = pending(scan(revised,scopes));
          assert.deepEqual(amendment.record.amendments['TASK-01'],[amend]);
        });
      }
    }
    if (remote) {
      advanceIntegration(p,remote,(_clone,git)=>{
        git('fetch','-q',p.root,feature);
        git('merge','--ff-only','FETCH_HEAD');
      });
      assert.equal(p.git('show','develop:AGENTS.md').stdout,amend.text);
      assert.equal(p.git('diff','--name-only',before.head,'develop','--','a.cjs').out,'');
      ok(p.git('branch','-D',feature),'the amendment branch was lost');
      ok(p.git('switch','-qc','feature/reissued-amend','develop'),'branch for the reissued order');
    } else ok(p.git('switch','-q',feature),'return to the amendment branch');
  }
  const next=scan(remote?continued:revised,{...scopes,'TASK-02':scope('a.cjs','AGENTS.md')}), redraft=pending(next);
  for (const id of ['TASK-01','TASK-02']) assert.deepEqual(redraft.record.amendments[id],[{...amend,verbatim:false}]);
  const replaced=issue(next,redraft,token,remote?'prepare':'replace');
  assert.equal(replaced.supersedes,before.campaign);
  assert.equal(replaced.owed,undefined);
  if (remote) {
    assert.equal(replaced.reissued,true);
    receipt('gosplan','dispatch');
    const task=receipt('gosplan','status').tasks[0];
    assert.equal(task.state,'IN_PROGRESS');
    const sealed=JSON.parse(readFileSync(join(record(task.lockRevision),'lock',task.id,'amended.json')));
    assert.deepEqual(sealed,[{path:amend.path,sha256:amend.sha256,text:amend.text}]);
    console.log('Amendment reissue: retained the applied guidance after the original branch was lost.');
    return;
  }
  assert.equal(replaced.tasks[0].state,'DONE');
  assert.equal(replaced.tasks[0].merged,before.tasks[0].merged);
  assert.deepEqual(replaced.carry.ids,['TASK-01']);
  receipt('gosplan','dispatch');
  const dispatched=receipt('gosplan','status').tasks[1];
  const sealed=JSON.parse(readFileSync(join(record(dispatched.lockRevision),'lock',dispatched.id,'amended.json')));
  assert.deepEqual(sealed,[{path:amend.path,sha256:amend.sha256,text:amend.text}]);
  assert.equal(receipt('execute').status,'done');
  assert.deepEqual(receipt('gosplan','status').tasks.map(task=>task.state),['DONE','DONE']);
  assert.equal(p.git('show','HEAD:a.cjs').out,'exports.value=()=>2;');
  assert.equal(readFileSync(join(p.root,'AGENTS.md'),'utf8').split(lead).length,2);

  const fresh=scan('1. Reapply the same guidance to AGENTS.md.\n',{'TASK-01':scope('AGENTS.md')}).result;
  assert.equal(fresh.code,1,fresh.out);
  assert.match(fresh.out,/지침·계약 변경안이 파일을 바꾸지 않습니다/u);
  console.log('Amendment replacement: kept the approved bytes and original settlement, then refused a no-op after completion.');
}

async function owedOrders(mode) {
  const a = mode==='document-overlap' ? 'src/guide.md' : 'src/a.cjs', b = 'b.cjs', c = 'c.cjs';
  const first = '1. Return one from the first file. ' + 'Keep the export. '.repeat(8).trimEnd() + '\n';
  const second = '1. Return one from the second file.\n';
  const third = '1. Return one from the third file.\n';
  const continued = first + 'Keep the public function name.\n';
  const zero = 'exports.value=()=>0;\n', one = 'exports.value=()=>1;\n';
  const p = project({order:first,config(config,root) {
    mkdirSync(join(root,'src'));
    writeFileSync(join(root,a),zero);
    writeFileSync(join(root,b),`require('./${a}'); ` + zero);
    writeFileSync(join(root,c),zero);
    writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([first,second,third,continued]));
    if (mode==='document-overlap') config.productDocuments=[{path:a,governs:[c]}];
    config.analysisTools={scopeProof:['node','-e',`
const q=JSON.parse(require('node:fs').readFileSync(0));
const edge=q.dependencies.find(edge=>edge.from==='b.cjs' && edge.to==='src/a.cjs');
if (edge) console.log(JSON.stringify({required:true,path:edge.to,from:edge.from,line:edge.line,evidence:'Direct import needs a changed declaration.'}));
else console.log(JSON.stringify({required:false}));
`]};
  }});
  const control = join(p.root,'..','control'), providers = join(p.root,'..','providers');
  mkdirSync(control); mkdirSync(providers);
  const e = {...env,PATH:providers+':'+env.PATH};
  const run = (action,...args) => {
    const r=spawnSync(process.execPath,[bin,action,p.root,...args],{cwd:p.root,env:e,encoding:'utf8'});
    return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''};
  };
  const value = (action,...args) => JSON.parse(ok(run(action,...args),[action,...args].join(' ')).stdout);
  const claim = {status:'ABORT',abort_reason:'UNDER_SCOPED',blocking_coord:a+':1',minimal_proof:'The imported declaration must change.'};
  const switchAbort = join(providers,'under-scoped');
  const switchHalt = join(providers,'valid-abort');
  const shim = '#!'+process.execPath+String.raw`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length));
const file=q.scope?.write?.[0] ?? ${JSON.stringify(b)};
const halt=fs.existsSync(path.join(__dirname,'valid-abort'));
const result=q.claim ? {verdict:halt?'VALID_ABORT':'FAKE_ABORT',coord:q.claim.blocking_coord,
    evidence:halt?'Fixture confirms the conflict.':'The return value can change locally.'}
  : q.diff ? {verdict:'PASS',category:'NONE',evidence:file+':1 - The export returns one.'}
  : halt ? {status:'ABORT',abort_reason:'AXIOM_CONFLICT',blocking_coord:file+':1',minimal_proof:'The contract conflicts with the request.'}
  : fs.existsSync(path.join(__dirname,'under-scoped')) ? ${JSON.stringify(claim)}
  : {status:'PROPOSED',changes:[{path:file,text:${JSON.stringify(one)}}],dissent:''};
if (path.basename(process.argv[1])==='claude') console.log(JSON.stringify({subtype:'success',result:JSON.stringify(result)}));
else { fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(result)); console.log('{"type":"turn.completed"}'); }
`;
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const put = (name,v) => writeFileSync(join(control,name),typeof v==='string' ? v : JSON.stringify(v));
  const staged = (order,file,{fails=false,read=[],open}={}) => {
    put('orders.md',order);
    put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
    put('basis.json',{contract:'contract.md'});
    put('scope.json',{'TASK-01':{read,write:[file],snapshots:[],intentional_constraints:[]}});
    put('checks.json',{'TASK-01':{image:'native',build:fails ? ['node','-e','process.exit(1)'] : ['node','--check',file],
      oracle:{command:['node','-e',`console.log(JSON.stringify({value:require(${JSON.stringify('./'+file)}).value()}))`],expected:{value:1}}}});
    return approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan.json'),open);
  };
  const branch = name => ok(p.git('switch','-qc',name,'develop'),name);
  const refused = (pattern,reason,action='prepare') => refuses(run('gosplan',action,control),pattern,reason);
  const record = (rev,...parts) => join(p.root,'.git','lubyanka','gosplan',String(rev).padStart(12,'0'),...parts);
  const orderA = mode==='integration-debt' ? 'develop' : 'feature/first';
  const remote = ['settled','continue','moved-replace'].includes(mode) ? trackIntegration(p) : undefined;
  if (mode==='reissue') {
    ok(p.git('branch','feature/stale','develop'),'branch at the prior integration commit');
    commit(p,'README.md','Integration advanced.\n','advance integration before installing hooks');
    ok(p.git('branch','-f','main','develop'),'release at the integration tip');
  }
  if (orderA==='develop') ok(p.git('switch','-q','develop'),'A is issued on the integration branch'); else branch(orderA);
  value('install-hooks');
  assert.equal(staged(first,a,{fails:true,open:mode==='document-overlap'?[a]:undefined}).owed,undefined);
  const pendingA = value('gosplan','prepare',control);
  assert.equal(run('execute').code,2,'A must exhaust its retries');
  const stuck = value('gosplan','status');
  assert.equal(stuck.tasks[0].halt_proof?.reason,'PURGES_EXHAUSTED');
  const defer = {campaign:stuck.campaign,reason:'The second order is time-sensitive.'};
  const legacy = /^미완료 원장이 있어 새 지시 묶음을 열 수 없습니다\./u;
  // The head is kept; what follows names the ledger that holds the order back (decision 59): its campaign, branch and state, why it rests, and what to do.
  const legacyOnly = new RegExp(legacy.source+' · 원인: 원장 [0-9a-f]{12}\\(브랜치 feature/first, TASK-01 QUARANTINED\\)가 멈춰 있습니다 · 격리 · 과업 TASK-01 · PURGES_EXHAUSTED · 다음: \\(1\\) .*gosplan replace.*\\(2\\) .*defer\\.json','u');
  const debtBranch = /미루는 지시의 브랜치에서는 다른 지시를 열 수 없습니다\./u;
  const releaseBranch = /배포 브랜치에서는 열 수 없습니다\./u;
  const cleanBranch = /통합 브랜치의 끝에서 만든 깨끗한 브랜치에서 여세요\./u;
  const overlap = /빚진 과업의 쓰기 경로와 겹칩니다/u;
  const mustContinue = new RegExp(legacy.source+' · 원인: 빚진 지시가 있습니다 · '+defer.campaign.slice(0,12)+
    '(?: · .*)? · 다음: 그 지시를 이어 가려면 그 지시의 브랜치\\('+orderA+'\\)에서 gosplan replace <지시 폴더>를 실행하고, 미루려면 지시 폴더에 defer\\.json 으로 그 campaign 과 이유를 적으세요\\.$','su');
  const prepare = () => value('gosplan','prepare',control);
  if (mode==='damaged-original') {
    // The order lost its branch, and its sealed original no longer matches. The reason is named after the
    // earlier refusal only for an order that defers; without defer.json the text is the earlier one.
    branch('feature/second');
    ok(p.git('branch','-D',orderA),'A lost its branch');
    staged(second,b);
    const damaged = /격리된 원문의 지문이 다릅니다\.(?: · (?:원인: .*)?다음: .*)?$/su;
    withChangedFile(record(stuck.inputRevision,'original.txt'),'Tampered.\n',()=>{
      refused(/^격리된 원문의 지문이 다릅니다\.(?: · (?:원인: .*)?다음: .*)?$/su);
      put('defer.json',defer);
      refused(new RegExp(legacy.source+' · 원인: 격리된 원문의 지문이 다릅니다\\.(?: · .*)?$','su'),damaged);
      rmSync(join(control,'defer.json'));
    });
    assert.equal(value('gosplan','status').revision,stuck.revision);
    return;
  }
  if (mode==='integration-debt') {
    branch('feature/second');
    staged(second,b);
    put('defer.json',defer);
    refused(new RegExp(legacy.source+' · 원인: 통합 브랜치나 배포 브랜치에서 발령한 원장은 미룰 수 없습니다\\.(?: · .*)?$','su'));
    assert.equal(value('gosplan','status').revision,stuck.revision);
    return;
  }
  if (mode==='document-overlap') {
    branch('feature/third');
    staged(third,c);
    put('defer.json',defer);
    refused(legacy,/빚진 과업의 쓰기 경로와 겹칩니다 · src\/guide\.md/u);
    return;
  }
  if (mode==='reissue') {
    staged(second,b);
    put('defer.json',defer);
    refused(legacy,debtBranch);
    assert.equal(p.git('rev-parse','main').out,p.git('rev-parse','develop').out);
    ok(p.git('switch','-q','main'),'release at the same tip');
    staged(second,b);
    refused(legacy,releaseBranch);
    ok(p.git('switch','-q','develop'),'integration branch itself');
    staged(second,b);
    refused(legacy,cleanBranch);
    ok(p.git('switch','-q','feature/stale'),'branch at the prior integration commit');
    assert.notEqual(p.git('rev-parse','HEAD').out,p.git('rev-parse','develop').out);
    // begin now refuses a branch behind the integration tip before prepare is asked; the prepare-level refusal
    // stays covered by the integration branch itself above.
    assert.throws(()=>staged(second,b),/통합 브랜치 develop의 끝보다 1커밋 뒤에 있습니다/u);
  }
  branch('feature/second');
  staged(second,b,{fails:mode==='second-debt',read:mode==='reissue'?[a]:[]});
  if (mode==='reissue') {
    rmSync(join(control,'defer.json'));
    refused(legacyOnly);
    for (const [bad,expected] of [
      [{...defer,campaign:defer.campaign.slice(0,12)}, /campaign이 빚진 원장과 다릅니다/u],
      [{campaign:defer.campaign}, /campaign과 reason만/u],
      [{...defer,reason:''}, /reason에 글자나 숫자/u],
      [{...defer,reason:'two\nlines'}, /reason에 글자나 숫자/u],
      [{...defer,extra:true}, /campaign과 reason만/u],
    ]) {
      put('defer.json',bad);
      refused(legacy,expected);
    }
    put('defer.json',defer);
    const dirt = join(p.root,'untracked.cjs');
    writeFileSync(dirt,zero);
    refused(legacy,cleanBranch);
    rmSync(dirt);
    const ledgerPath = record(stuck.revision,'ledger.json');
    const badProof = {...stuck,tasks:stuck.tasks.map(task=>({...task,halt_proof:null}))};
    withChangedFile(ledgerPath,JSON.stringify(badProof),()=>{
      refused(legacy,/ILLEGAL_HALT/u);
      refused(/^ILLEGAL_HALT/u,undefined,'replace');
    });
    withChangedFile(ledgerPath,JSON.stringify({...pendingA,revision:stuck.revision}),()=>
      refused(new RegExp(legacy.source+' · 원인: 실행할 수 있는 과업이 남은 원장은 미룰 수 없습니다 · 원장 [0-9a-f]{12}의 워커나 감찰이 돌고 있거나 이어 갈 수 있는 상태입니다 · 다음: 그 브랜치에서 execute로 이어 가거나 실행이 끝나기를 기다린 뒤 다시 하세요\\.$','su')));
    withChangedFile(ledgerPath,JSON.stringify({...stuck,intakeSeal:undefined}),()=>
      refused(new RegExp(legacy.source+' · 원인: 예심 없이 발령한 원장은 미룰 수 없습니다\\.(?: · .*)?$','su')));
    for (const path of [a,'SRC/A.cjs','SRC']) {
      staged(second,path);
      refused(legacy,overlap);
    }
    staged(second,b,{read:[a]});
  }
  put('defer.json',defer);
  const originalLedger = readFileSync(record(stuck.revision,'ledger.json'));
  const opened = prepare();
  assert.equal(opened.supersedes,undefined);
  assert.ok(opened.tasks.every(task=>task.state==='PENDING'));
  assert.deepEqual(opened.owed,{...defer,revision:stuck.revision,inputRevision:stuck.inputRevision,
    ref:stuck.ref,head:stuck.head,originalHash:createHash('sha256').update(first).digest('hex'),
    tasks:[{id:'TASK-01',write:[a],expanded:[]}]});
  const sealed = readFileSync(record(opened.inputRevision,'defer.json'));
  assert.deepEqual(JSON.parse(sealed),defer);
  assert.equal(opened.digests['defer.json'],createHash('sha256').update(sealed).digest('hex'));
  assert.equal(prepare().revision,opened.revision,'preparing the same active ledger is idempotent');
  const deferPath = join(control,'defer.json');
  if (mode==='reissue') {
    withChangedFile(deferPath,undefined,()=>assert.equal(prepare().revision,opened.revision));
    withChangedFile(deferPath,JSON.stringify({...defer,reason:'Updated reason.'}),()=>
      assert.equal(prepare().revision,opened.revision));
    withChangedFile(deferPath,'{broken',()=>assert.equal(prepare().revision,opened.revision));
  }
  const summary = {...defer,firstLine:first.split('\n')[0].slice(0,120),branch:orderA};
  assert.deepEqual(value('gosplan','status').owed,summary);

  if (mode==='second-debt') {
    assert.equal(run('execute').code,2,'B must exhaust its retries');
    const current = value('gosplan','status');
    assert.equal(current.tasks[0].halt_proof?.reason,'PURGES_EXHAUSTED');
    refused(/^격리 작업에는 변경한 지시와 새 계획 승인이 필요합니다\.(?: · (?:원인: .*)?다음: .*)?$/su,undefined,'replace');
    branch('feature/third');
    staged(third,c);
    put('defer.json',{campaign:current.campaign,reason:'A second deferral.'});
    refused(legacy,new RegExp('이미 미뤄 둔 지시가 있습니다 · '+defer.campaign.slice(0,12),'u'));
    rmSync(deferPath);
    const unfinishedCarrier = '미뤄 둔 지시를 진 원장이 끝나지 않았습니다 · '+current.campaign.slice(0,12);
    refused(new RegExp(legacy.source+' · 원인: '+unfinishedCarrier+'(?: · .*)?$','su'));
    ok(p.git('switch','-q',orderA),'return to A while B is unfinished');
    staged(continued,a);
    refused(new RegExp(legacy.source+' · 원인: '+unfinishedCarrier+'(?: · .*)?$','su'));
    refused(new RegExp('^기존 작업과 같은 브랜치와 기준에서 재발령하세요\\. · 원인: .*'+unfinishedCarrier+'(?: · .*)?$','su'),undefined,'replace');
    ok(p.git('branch','-D','feature/second'),'B lost its branch');
    for (const [name,reason] of [[orderA,debtBranch],['main',releaseBranch]]) {
      ok(p.git('switch','-q',name),name);
      staged(second,b);
      refused(legacy,reason);
    }
    assert.equal(value('gosplan','status').revision,current.revision);
    branch('feature/second-reissued');
    staged(second,b);
    const again = prepare();
    assert.equal(again.reissued,true);
    assert.deepEqual(again.owed,opened.owed);
    assert.equal(again.supersedes,current.campaign);
    assert.equal(again.digests['defer.json'],undefined);
    return;
  }
  if (['replace','halted','halted-carry'].includes(mode)) {
    writeFileSync(switchHalt,'1');
    assert.equal(run('execute').code,2);
    rmSync(switchHalt);
    assert.equal(value('gosplan','status').tasks[0].halt_proof?.reason,'VALID_ABORT');
  }
  if (mode==='replace') {
    rmSync(deferPath);
    staged(second,b);
    const replaced = value('gosplan','replace',control);
    assert.notEqual(replaced.plan.task,opened.plan.task);
    assert.equal(replaced.supersedes,opened.campaign);
    assert.deepEqual(replaced.owed,opened.owed);
    assert.equal(replaced.digests['defer.json'],undefined);
  }
  if (mode==='cancelled') {
    // The session cancellation path is tested separately. Exercise prepare with its persisted receipt.
    const {recordCancellation} = await import(join(dirname(realpathSync(bin)),'src','core','control','halt.mjs'));
    await recordCancellation(p.root,{status:'cancelled',task:opened.plan.task,session:'a'.repeat(64),
      reason:'The second order was withdrawn.'});
    rmSync(deferPath);
    ok(p.git('switch','-q',orderA),'return to A after cancelling B');
    staged(continued,a);
    const resumed = value('gosplan','replace',control);
    assert.equal(resumed.owed,undefined);
    assert.equal(resumed.supersedes,stuck.campaign);
    return;
  }
  if (mode==='halted' || mode==='halted-carry') {
    rmSync(deferPath);
    branch('feature/third');
    staged(third,c);
    refused(mustContinue);
    if (mode==='halted-carry') {
      put('defer.json',{...defer,reason:'A separate reason for the third order.'});
      const carried = prepare();
      assert.deepEqual(carried.owed,opened.owed);
      assert.equal(carried.supersedes,opened.campaign);
      // The session cancellation path is tested separately. Exercise prepare with its persisted receipt.
      const home = dirname(realpathSync(bin));
      const {recordCancellation} = await import(join(home,'src','core','control','halt.mjs'));
      await recordCancellation(p.root,{status:'cancelled',task:carried.plan.task,session:'a'.repeat(64),
        reason:'The third order was withdrawn.'});
      rmSync(deferPath);
      branch('feature/after-cancel');
      staged(second,b);
      refused(mustContinue);
      put('defer.json',defer);
      const afterCancel = prepare();
      assert.deepEqual(afterCancel.owed,opened.owed);
      assert.equal(afterCancel.supersedes,undefined);
    } else {
      ok(p.git('switch','-q',orderA),'return to A after VALID_ABORT');
      staged(continued,a);
      const resumed = value('gosplan','replace',control);
      assert.equal(resumed.supersedes,stuck.campaign);
      assert.equal(resumed.owed,undefined);
      assert.equal(value('execute').status,'done');
    }
    return;
  }
  if (mode==='reissue') {
    value('gosplan','dispatch');
    writeFileSync(switchAbort,'1');
    assert.equal(value('worker','run').status,'ABORT_REVIEW');
    const task = value('gosplan','status').tasks[0];
    const home = dirname(realpathSync(bin));
    const {lockedPacket} = await import(join(home,'worker.mjs'));
    const {assessAbort} = await import(join(home,'src','core','sharashka','abort-review.mjs'));
    const locked = await lockedPacket(p.root,task);
    // The ledger as the order opened it, with the settings it sealed (a ledger this version opened always carries them).
    const expansion = assessAbort(p.root,{originHead:opened.originHead,settings:value('gosplan','status').settings},task,locked,claim,'codex');
    assert.equal(expansion.verdict,'EXPAND','the same claim meets the scope proof without A');
    assert.equal(expansion.path,a);
    const retry = value('retry');
    assert.equal(retry.state,'PURGED');
    assert.equal(value('gosplan','status').tasks[0].expandedScope,undefined);
    rmSync(switchAbort);
    value('gosplan','dispatch');
    value('worker','run'); value('voenpred'); value('politruk');
    assert.deepEqual(value('settle','integrate').owed,summary);
  }
  const complete = value('execute');
  assert.equal(complete.status,'done');
  assert.deepEqual(complete.owed,summary);
  assert.deepEqual(value('settle','integrate').owed,summary,'settle also reports the debt when repeated');
  assert.deepEqual(value('gosplan','status').owed,summary);
  assert.deepEqual(readFileSync(record(stuck.revision,'ledger.json')),originalLedger);
  const cancelReceipt = 'cancel-'+createHash('sha256').update(stuck.plan.task).digest('hex')+'.json';
  assert.equal(existsSync(join(p.root,'.git','lubyanka',cancelReceipt)),false);
  rmSync(deferPath,{force:true});

  if (mode==='reissue') assert.equal(value('execute',control).status,'done');
  if (['settled','continue','moved-replace'].includes(mode)) {
    const changed = advanceIntegration(p,remote,(clone,git)=>{
      writeFileSync(join(clone,mode==='settled'?a:'README.md'),mode==='settled'?one:'An unrelated update.\n');
      git('commit','-qam','Update the fixture');
    });
    if (mode==='moved-replace') {
      // The integration branch moved on. The order's branch still ends where its ledger recorded, so it is replaced there.
      ok(p.git('switch','-q',orderA),'return to A after the integration branch moved');
      assert.equal(p.git('rev-parse',orderA).out,stuck.head);
      assert.notEqual(p.git('rev-parse','develop').out,stuck.head);
      assert.deepEqual(staged(continued,a).owed,summary);
      const resumed = value('gosplan','replace',control);
      assert.equal(resumed.owed,undefined);
      assert.equal(resumed.supersedes,stuck.campaign);
      assert.equal(value('execute').status,'done');
      assert.equal(value('gosplan','status').owed,undefined);
      assert.deepEqual(readFileSync(record(stuck.revision,'ledger.json')),originalLedger);
      return;
    }
    branch('feature/third');
    if (mode==='continue') {
      assert.equal(p.git('rev-parse',orderA).out,stuck.head);
      assert.equal(p.git('merge-base',stuck.head,'develop').out,stuck.head);
      assert.notEqual(p.git('rev-parse','develop').out,stuck.head);
      assert.equal(p.git('diff','--name-only',stuck.head,'develop','--',a).out,'');
      assert.deepEqual(staged(continued,a).owed,summary);
    } else assert.deepEqual(staged(third,c).owed,summary);
    const next = prepare();
    assert.equal(next.owed,undefined);
    assert.equal(next.supersedes,stuck.campaign);
    if (mode==='continue') {
      assert.equal(next.reissued,undefined);
      assert.equal(next.settledElsewhere,undefined);
      assert.equal(value('execute').status,'done');
    } else assert.deepEqual(next.settledElsewhere.tasks,{'TASK-01':[{path:a,commits:[changed]}]});
    assert.equal(value('gosplan','status').owed,undefined);
    assert.deepEqual(readFileSync(record(stuck.revision,'ledger.json')),originalLedger);
  } else {
    if (mode==='reissue') {
      const originalPath = record(stuck.inputRevision,'original.txt');
      const {firstLine,...metadata} = summary;
      const unreadable = {...metadata,unreadable:true};
      const assertUnreadable = output => assert.deepEqual(output.owed,unreadable);
      withChangedFile(originalPath,'Tampered.\n',()=>{
        assertUnreadable(value('gosplan','status'));
        const finished = value('execute');
        assert.equal(finished.status,'done');
        assertUnreadable(finished);
        assertUnreadable(value('settle','integrate'));
        put('orders.md',third);
        assertUnreadable(value('begin',join(control,'orders.md')));
        ok(p.git('switch','-q',orderA),'resume the owed order with a tampered original');
        staged(continued,a);
        refused(/^격리된 원문의 지문이 다릅니다\.(?: · (?:원인: .*)?다음: .*)?$/su,undefined,'replace');
      });
      withChangedFile(originalPath,undefined,()=>{
        assertUnreadable(value('gosplan','status'));
        put('orders.md',third);
        assertUnreadable(value('begin',join(control,'orders.md')));
      });
      const latestPath = record(value('gosplan','status').revision,'ledger.json');
      withChangedFile(latestPath,'{',()=>assert.equal(value('begin',join(control,'orders.md')).owed,undefined));
      const carryDefer = {...defer,reason:'A separate reason for the third order.'};
      put('defer.json',carryDefer);
      for (const [name,reason] of [[orderA,debtBranch],['main',releaseBranch],['develop',cleanBranch]]) {
        ok(p.git('switch','-q',name),name);
        staged(third,c);
        refused(legacy,reason);
      }
      branch('feature/third');
      assert.deepEqual(staged(third,c).owed,summary);
      rmSync(deferPath);
      refused(mustContinue);
      put('defer.json',carryDefer);
      withChangedFile(originalPath,'Tampered.\n',()=>
        refused(new RegExp(legacy.source+' · 원인: 격리된 원문의 지문이 다릅니다\\.(?: · .*)?$','su')));
      const damaged = structuredClone(stuck);
      delete damaged.tasks[0].halt_proof;
      withChangedFile(record(stuck.revision,'ledger.json'),JSON.stringify(damaged),()=>
        refused(new RegExp(legacy.source+' · 원인: ILLEGAL_HALT','u')));
      staged(third,a);
      refused(legacy,overlap);
      staged(third,c);
      const carried = prepare();
      assert.deepEqual(carried.owed,opened.owed);
      assert.equal(carried.owed.reason,defer.reason);
      assert.equal(carried.supersedes,undefined);
      assert.notEqual(carried.campaign,opened.campaign);
      const carriedSeal = readFileSync(record(carried.inputRevision,'defer.json'));
      assert.deepEqual(JSON.parse(carriedSeal),carryDefer);
      assert.equal(carried.digests['defer.json'],createHash('sha256').update(carriedSeal).digest('hex'));
      assert.equal(value('execute').status,'done');
      rmSync(join(control,'defer.json'));
      ok(p.git('branch','-D',orderA),'A lost its branch');
      branch('feature/first-reissued');
    } else {
      ok(p.git('switch','-q',orderA),'return to A');
    }
    assert.deepEqual(staged(continued,a).owed,summary);
    const resumed = mode==='replace' ? value('gosplan','replace',control) : prepare();
    assert.equal(resumed.supersedes,stuck.campaign);
    assert.equal(resumed.reissued,mode==='reissue' ? true : undefined);
    assert.equal(resumed.owed,undefined);
    assert.equal(value('execute').status,'done');
    assert.equal(value('gosplan','status').owed,undefined);
    assert.deepEqual(readFileSync(record(stuck.revision,'ledger.json')),originalLedger);
  }
}

async function feedback() {
  { // F-01: the release branch takes integrated commits and refuses others.
    const p=project();
    commit(p,'README.md','b\n','integrated');
    ok(p.git('checkout','-q','-b','side','main'),'side'); const rogue=commit(p,'README.md','rogue\n','not integrated');
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks');
    ok(p.git('checkout','-q','main'),'main');
    const refused=p.git('merge','--ff-only','side');
    assert.notEqual(refused.code,0,'a commit outside the integration branch must not reach the release branch');
    ok(p.git('reset','-q','--hard','HEAD'),'reset');
    ok(p.git('merge','--ff-only','develop'),'release fast-forward to the integration commit');
    assert.equal(p.git('rev-parse','main').out,p.git('rev-parse','develop').out);
    assert.notEqual(p.git('rev-parse','main').out,rogue);
    // Deleting the release branch and creating it again elsewhere is no way around the rule.
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.git('branch','-D','main'),'delete the release branch');
    assert.notEqual(p.git('branch','main',rogue).code,0,'a release branch created outside the integration branch');
    ok(p.git('branch','main','develop~1'),'a release branch created at an integrated commit');
    const pointed=p.git('symbolic-ref','refs/heads/main','refs/heads/side');
    assert.notEqual(pointed.code,0,'a release branch pointed at another branch · '+pointed.out);
    // A tag named like the branch is not the branch.
    ok(p.git('branch','-D','main'),'delete the release branch again'); ok(p.git('tag','refs/heads/main',rogue),'a tag named like the release branch');
    assert.notEqual(p.git('branch','main',rogue).code,0,'a release branch created where a tag of its name points');
    ok(p.git('tag','-d','refs/heads/main'),'drop the tag'); ok(p.git('branch','main','develop~1'),'release branch');
    // A graft that claims the outside commit as a parent of the integration tip changes nothing.
    writeFileSync(join(p.root,'.git','info','grafts'),p.git('rev-parse','develop').out+' '+p.git('rev-parse','develop~1').out+' '+rogue+'\n');
    assert.notEqual(p.git('update-ref','refs/heads/main',rogue).code,0,'ancestry claimed by a graft');
    rmSync(join(p.root,'.git','info','grafts'));
  }
  { // F-01: a release branch is created from the remote that holds it, whatever that remote is called.
    const p=project(), remote=join(p.root,'..','remote.git'), other=join(p.root,'..','other');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','upstream',remote); p.git('fetch','-q','upstream');
    ok(p.cli('install-hooks'),'install-hooks');
    ok(sh('git',['clone','-q','-b','main',remote,other],base),'clone'); const o=(...a)=>sh('git',a,other);
    appendFileSync(join(other,'README.md'),'released\n'); o('commit','-qam','release merge'); ok(o('push','-q','origin','main'),'push the release branch');
    ok(p.git('fetch','-q','upstream'),'fetch'); ok(p.git('branch','-D','main'),'delete the local release branch');
    assert.notEqual(p.git('merge-base','--is-ancestor','upstream/main','develop').code,0);
    ok(p.git('branch','main','upstream/main'),'a release branch created at the commit the remote holds');
    assert.equal(p.git('rev-parse','main').out,o('rev-parse','main').out);
  }
  { // A branch copy calls no hook. The tip it leaves is refused at the next push, the next update and the next task.
    const p=project(), remote=join(p.root,'..','remote.git');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin',remote); p.git('fetch','-q');
    commit(p,'README.md','b\n','integrated');
    ok(p.git('checkout','-q','-b','side','main'),'side'); const rogue=commit(p,'README.md','rogue\n','outside the pipeline');
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks');
    // The release branch is the one the committed configuration names, whatever an unfinished edit says.
    const settings=join(p.root,'lubyanka.json'), committed=readFileSync(settings,'utf8');
    writeFileSync(settings,JSON.stringify({...JSON.parse(committed),releaseBranch:'release'})); ok(p.cli('install-hooks'),'install-hooks beside an edited configuration');
    writeFileSync(settings,committed); assert.equal(p.git('status','--short').out,'');
    ok(p.cli('begin',p.side('order',p.order),'--kind','answer'),'a task starts: the recorded release branch is the committed one');
    ok(p.git('branch','-C','side','main'),'git copies a branch without calling the hook');
    assert.equal(p.git('rev-parse','main').out,rogue);
    const pushed=p.git('push','-q','origin','main');
    assert.notEqual(pushed.code,0,'a release tip the hooks never saw must not be pushed'); assert.match(pushed.out,/배포 브랜치가 검증 훅을 거치지 않고/u);
    const moved=p.git('update-ref','refs/heads/main',p.git('rev-parse','develop').out);
    assert.notEqual(moved.code,0,'the next update of that branch'); assert.match(moved.out,/install-hooks/u);
    const begun=p.cli('begin',p.side('order',p.order),'--kind','answer');
    assert.notEqual(begun.code,0,'the next task'); assert.match(begun.out,/배포 브랜치/u);
    ok(p.git('checkout','-q','side'),'leave the integration branch'); ok(p.git('branch','-C','side','develop'),'copy over the integration branch');
    const sent=p.git('push','-q','origin','develop');
    assert.notEqual(sent.code,0,'an integration tip the hooks never saw must not be pushed'); assert.match(sent.out,/통합 브랜치가 검증 훅을 거치지 않고/u);
    assert.notEqual(sh('git',['rev-parse','develop'],remote).out,rogue);
    // Nothing is judged from an integration tip the hooks never accepted: not the release branch, not a new branch.
    const promoted=p.git('branch','-f','main','develop');
    assert.notEqual(promoted.code,0,'a release branch moved to the copied integration tip'); assert.match(promoted.out,/통합 브랜치가 검증 훅을 거치지 않고/u);
    assert.notEqual(p.git('checkout','-q','-b','later').code,0,'a branch created while the integration tip is unaccounted for');
  }
  { // The integration branch names the release branch. A copied tip that renames it does not switch the protection off.
    const p=project();
    ok(p.git('checkout','-q','-b','side','main'),'side');
    const settings=join(p.root,'lubyanka.json'); writeFileSync(settings,JSON.stringify({...JSON.parse(readFileSync(settings,'utf8')),releaseBranch:'other'}));
    p.git('add','-A'); ok(p.git('commit','-qm','rename the release branch outside the pipeline'),'outside commit'); const rogue=p.git('rev-parse','HEAD').out;
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks'); ok(p.git('checkout','-q','side'),'leave the integration branch');
    ok(p.git('branch','-C','side','develop'),'copy over the integration branch');
    const dropped=p.git('branch','-D','main');
    assert.notEqual(dropped.code,0,'the release branch stays protected'); assert.match(dropped.out,/install-hooks/u);
    assert.notEqual(p.git('update-ref','refs/heads/main',rogue).code,0,'the release branch moved under a renamed configuration');
  }
  { // F-02: a rewrite rule that would send the hook's question to another repository is refused.
    const p=project(), remote=join(p.root,'..','remote.git'), other=join(p.root,'..','other');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin','alias:repo');
    p.git('config','url.'+remote+'.insteadOf','alias:repo'); ok(p.git('fetch','-q'),'fetch through the alias');
    p.git('branch','--set-upstream-to=origin/develop','develop'); ok(p.cli('install-hooks'),'install-hooks');
    ok(sh('git',['clone','-q',remote,other],base),'clone'); const o=(...a)=>sh('git',a,other);
    o('checkout','-q','-b','feat/y'); appendFileSync(join(other,'README.md'),'c\n'); o('commit','-qam','pr');
    o('checkout','-q','develop'); o('merge','-q','--no-ff','-m','Merge PR','feat/y'); ok(o('push','-q','origin','develop'),'push');
    ok(p.git('config','url.'+join(p.root,'..','elsewhere.git')+'.insteadOf',remote),'second rewrite rule');
    assert.notEqual(p.git('pull','-q','--ff-only').code,0,'the recorded address rewritten to another repository');
    ok(p.git('config','--unset','url.'+join(p.root,'..','elsewhere.git')+'.insteadOf'),'drop the rule');
    ok(p.git('pull','-q','--ff-only'),'pull through the alias');
    assert.equal(p.git('rev-parse','develop').out,o('rev-parse','develop').out);
  }
  { // F-02: a shared branch follows the commit its recorded remote has, and nothing else.
    const p=project(), remote=join(p.root,'..','remote.git'), other=join(p.root,'..','other');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin',remote); p.git('fetch','-q');
    p.git('branch','--set-upstream-to=origin/develop','develop');
    ok(p.git('checkout','-q','-b','side'),'side'); const rogue=commit(p,'README.md','rogue\n','local only');
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks');
    ok(sh('git',['clone','-q',remote,other],base),'clone'); const o=(...a)=>sh('git',a,other);
    o('checkout','-q','-b','feat/y'); appendFileSync(join(other,'README.md'),'c\n'); o('commit','-qam','pr');
    o('checkout','-q','develop'); o('merge','-q','--no-ff','-m','Merge PR','feat/y'); ok(o('push','-q','origin','develop'),'push');
    // A remote-tracking ref written locally is not what the remote has.
    ok(p.git('update-ref','refs/remotes/origin/develop',rogue),'spoofed tracking ref');
    assert.notEqual(p.git('merge','--ff-only','origin/develop').code,0,'a spoofed remote-tracking ref must not move the integration branch');
    ok(p.git('reset','-q','--hard','HEAD'),'reset');
    // Pushing another commit to the remote integration branch is refused before it leaves.
    assert.notEqual(p.git('push','-q','origin','side:develop').code,0,'only the local integration branch is pushed to the remote one');
    ok(p.git('pull','-q','--ff-only'),'pull the remote merge');
    assert.equal(p.git('rev-parse','develop').out,o('rev-parse','develop').out);
    assert.equal(p.git('status','--short').out,'');
    ok(p.cli('begin',p.side('order',p.order),'--kind','answer'),'begin after a recorded pull');
    // A remote repointed after install-hooks is not the recorded authority.
    const elsewhere=join(p.root,'..','elsewhere.git');
    ok(sh('git',['clone','-q','--bare',other,elsewhere],base),'second remote');
    ok(o('checkout','-q','-b','later'),'later'); appendFileSync(join(other,'README.md'),'d\n'); o('commit','-qam','later');
    ok(o('push','-q',elsewhere,'later:develop'),'push elsewhere');
    ok(p.git('remote','set-url','origin',elsewhere),'repoint');
    assert.notEqual(p.git('pull','-q','--ff-only').code,0,'a repointed remote must be registered again');
  }
  { // F-04: the plan record names requirements the reviewer linked to no passage; a host may refuse them.
    const rows=[{quote:'Change value.',ids:['VALUE']},{quote:'Keep wording.',ids:['VALUE']}];
    const setup=strict=>project({order:'Change value. Keep wording.',config(c,root) {
      c.reviewPlan=['node','-e','console.log(JSON.stringify('+JSON.stringify({accepted:true,reasons:['r'],coverage:rows})+'))'];
      c.checks.plan=[['node','-e','console.log(JSON.stringify({VALUE:true,COPY:true}))']];
      if (strict) c.strictPlanCoverage=true;
      const file=join(root,'lubyanka-oracle.json'), m=JSON.parse(readFileSync(file));
      m.requirements=['VALUE','COPY'].map(id=>({...m.requirements[0],requirementId:id})); writeFileSync(file,JSON.stringify(m)); }});
    const lenient=setup(false), shown=ok(planned(lenient,lenient.root,['VALUE','COPY']),'verify plan');
    assert.deepEqual(JSON.parse(shown.stdout).unlinkedRequirements,['COPY']);
    const strict=setup(true), refused=planned(strict,strict.root,['VALUE','COPY']);
    assert.equal(refused.code,1); assert.match(JSON.parse(refused.stdout).reason,/COPY/u);
  }
  { // F-05: evidence made in a linked worktree stays beside the ledger after the worktree is removed.
    const p=project(), tree=join(p.root,'..','wt'); ok(p.git('worktree','add','-q','-b','feat/w',tree),'worktree');
    const result=JSON.parse(ok(planned(p,tree,['CONTRACT']),'verify').stdout);
    const digest=createHash('sha256').update(readFileSync(result.evidence)).digest('hex');
    ok(p.git('worktree','remove',tree),'remove worktree');
    assert.equal(existsSync(result.evidence),false);
    assert.equal(createHash('sha256').update(readFileSync(result.archive)).digest('hex'),digest);
    assert.ok(result.archive.startsWith(join(p.root,'.git','lubyanka','archive')));
  }
  { // F-06: a phrase registered in decomposed form is found in a composed draft.
    const p=project({config(c) { c.reconsiderPhrases=['근거는 없습니다'.normalize('NFD')]; }});
    ok(p.cli('begin',p.side('order',p.order),'--kind','answer'),'begin');
    assert.equal(p.cli('review-draft',p.side('draft','이 결론의 근거는 없습니다.'.normalize('NFC'))).code,1);
  }
  { // F-07: a clone whose hooks path names a file gets the hooks installed.
    const p=project(); p.git('config','core.hooksPath','/dev/null');
    ok(p.cli('install-hooks'),'install-hooks over /dev/null');
    assert.match(p.git('config','--get','core.hooksPath').out,/lubyanka\/hooks$/u);
  }
  { // F-09: a missing argument names the action's usage, and a failed check is reported as such.
    const p=project({config(c) { c.checks.plan=[['node','-e','process.exit(3)']]; }});
    assert.equal(planned(p,p.root,['CONTRACT']).code,1);
    const missing=p.cli('plan'); assert.equal(missing.code,1); assert.match(missing.out,/lubyanka plan <Git 루트> <계획 JSON>/u);
    const after=p.cli('verify','plan'); assert.equal(after.code,1); assert.match(after.out,/plan 시험을 통과하지 못했습니다/u);
  }
  { // F-03: a commit that only raises this package's version to an official release passes the hooks.
    const manifest=(v,extra={})=>JSON.stringify({private:true,devDependencies:{[own]:declared(v),...extra}},null,2)+'\n';
    const lock=(v,integrity=integrityOf(v),extra={})=>JSON.stringify({name:'fixture',lockfileVersion:3,requires:true,packages:{
      '':{devDependencies:{[own]:declared(v)}},['node_modules/'+own]:{version:v,resolved:resolvedAt(v),integrity,dev:true,license:'UNLICENSED',
        bin:{lubyanka:'managed.mjs','lubyanka-oracle':'oracle.mjs'},engines:{node:'>=20'},...extra}}},null,2)+'\n';
    const p=project();
    const set=(m,l)=>{ writeFileSync(join(p.root,'package.json'),m); writeFileSync(join(p.root,'package-lock.json'),l); };
    set(manifest('0.13.3'),lock('0.13.3')); p.git('add','.'); ok(p.git('commit','-qm','pinned package'),'pinned package');
    ok(p.cli('install-hooks'),'install-hooks'); ok(p.git('checkout','-q','-b','chore/upgrade'),'upgrade branch');
    const attempt=(m,l,also)=>{ set(m,l); if (also) appendFileSync(join(p.root,'README.md'),'x\n'); p.git('add','-A'); const r=p.git('commit','-qm','upgrade'); if (r.code!==0) { p.git('reset','-q','--hard','HEAD'); } return r; };
    const forged=attempt(manifest('0.14.0'),lock('0.14.0','sha512-'+'A'.repeat(86)+'=='));
    assert.notEqual(forged.code,0,'an integrity the registry does not serve'); assert.match(forged.out,/integrity/u);
    assert.notEqual(attempt(manifest('0.14.0'),lock('0.14.0'),true).code,0,'another file in the same commit');
    assert.notEqual(attempt(manifest('0.14.0',{left:'1.0.0'}),lock('0.14.0')).code,0,'another dependency in the same commit');
    // The lock entry carries only what the registry publishes for that version.
    for (const [extra,what] of [[{scripts:{postinstall:'node -e 0'}},'an install script in the lock entry'],[{bin:{git:'managed.mjs'}},'another command name in the lock entry'],
      [{link:true},'a link entry'],[{hasInstallScript:true},'an install script flag'],[{dev:false},'another dependency flag']]) {
      const r=attempt(manifest('0.14.0'),lock('0.14.0',integrityOf('0.14.0'),extra));
      assert.notEqual(r.code,0,what); assert.match(r.out,/릴리스/u,what);
    }
    assert.notEqual(attempt(JSON.stringify({devDependencies:{[own]:declared('0.14.0')},private:true},null,2)+'\n',lock('0.14.0')).code,0,'manifest keys in another order');
    assert.notEqual(attempt(manifest('0.14.0').replace('"private": true','"private": false,\n  "private": true'),lock('0.14.0')).code,0,'a key written twice in the manifest');
    // A file mode is a change too.
    set(manifest('0.14.0'),lock('0.14.0')); p.git('add','-A'); ok(p.git('update-index','--chmod=+x','package.json'),'mode');
    assert.notEqual(p.git('commit','-qm','upgrade').code,0,'a changed file mode'); p.git('reset','-q','--hard','HEAD');
    // A replacement ref shows the hook another tree than the commit really has.
    set(manifest('0.14.0'),lock('0.14.0')); appendFileSync(join(p.root,'README.md'),'hidden\n'); p.git('add','-A');
    const real=p.git('write-tree').out; p.git('reset','-q','HEAD','README.md'); const shown=p.git('write-tree').out;
    const tip=p.git('rev-parse','HEAD').out, hidden=p.git('commit-tree',real,'-p',tip,'-m','upgrade').out, decoy=p.git('commit-tree',shown,'-p',tip,'-m','upgrade').out;
    ok(p.git('replace',hidden,decoy),'replacement ref');
    assert.notEqual(p.git('update-ref','refs/heads/chore/upgrade',hidden).code,0,'a commit hidden behind a replacement ref');
    assert.equal(p.git('rev-parse','HEAD').out,tip); ok(p.git('replace','-d',hidden),'drop replacement'); p.git('reset','-q','--hard','HEAD');
    // Hand-made objects: an empty folder added to the tree, and a parent line git does not read as one.
    set(manifest('0.14.0'),lock('0.14.0')); p.git('add','-A'); const raised=p.git('write-tree').out; p.git('reset','-q','--hard','HEAD');
    const make=(args,input)=>spawnSync('git',args,{cwd:p.root,env,encoding:'utf8',input}).stdout.trim();
    const padded=make(['mktree'],p.git('ls-tree',raised).out+'\n040000 tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904\tzz-empty\n');
    assert.match(padded,/^[a-f0-9]{40}$/u); assert.notEqual(padded,raised);
    assert.notEqual(p.git('update-ref','refs/heads/chore/upgrade',p.git('commit-tree',padded,'-p',tip,'-m','upgrade').out).code,0,'an empty folder added to the tree');
    const who='fixture <fixture@example.invalid> 0 +0000';
    const orphan=make(['hash-object','-t','commit','-w','--stdin'],'tree '+raised+'\nauthor '+who+'\ncommitter '+who+'\nparent '+tip+'\n\nupgrade\n');
    assert.match(orphan,/^[a-f0-9]{40}$/u);
    assert.notEqual(p.git('update-ref','refs/heads/chore/upgrade',orphan).code,0,'a parent line git does not read as one');
    assert.equal(p.git('rev-parse','HEAD').out,tip); assert.equal(p.git('status','--short').out,'');
    // The address is the official one, byte for byte: another repository or another file name is not a release.
    for (const [address,what] of [[releaseUrl('0.14.0').replace('gelb2/','elsewhere/'),'a release of another repository'],
      [releaseUrl('0.14.0').replace(own+'-0.14.0.tgz','other-0.14.0.tgz'),'another file of the release'],[releaseUrl('0.14.0')+'?x=1','an address with something appended']]) {
      const swap=text=>text.split(releaseUrl('0.14.0')).join(address);
      assert.notEqual(attempt(swap(manifest('0.14.0')),swap(lock('0.14.0'))).code,0,what);
    }
    ok(attempt(manifest('0.14.0'),lock('0.14.0')),'a host moves from a registry version to a release');
    assert.notEqual(attempt(manifest('0.13.3'),lock('0.13.3')).code,0,'back to a registry version');
    assert.notEqual(attempt(manifest('0.14.2'),lock('0.14.2')).code,0,'a newer version declared as a registry version');
    ok(attempt(manifest('0.14.1'),lock('0.14.1')),'from one release to the next');
    assert.notEqual(attempt(manifest('0.14.0'),lock('0.14.0')).code,0,'a lower release');
    assert.equal(p.git('status','--short').out,'');
  }
  { // F-03: a version 2 lock file mirrors the package in an older form. A tarball dependency is named there by its address.
    const mirror=v=>({version:released[v] ? releaseUrl(v) : v,...(released[v] ? {} : {resolved:registryUrl(v)}),integrity:integrityOf(v),dev:true});
    const write=(root,v,legacy=mirror(v))=>{ writeFileSync(join(root,'package.json'),JSON.stringify({private:true,devDependencies:{[own]:declared(v)}},null,2)+'\n');
      writeFileSync(join(root,'package-lock.json'),JSON.stringify({name:'fixture',lockfileVersion:2,requires:true,packages:{'':{devDependencies:{[own]:declared(v)}},
        ['node_modules/'+own]:{version:v,resolved:resolvedAt(v),integrity:integrityOf(v),dev:true,license:'UNLICENSED',bin:{lubyanka:'managed.mjs','lubyanka-oracle':'oracle.mjs'},engines:{node:'>=20'}}},
        dependencies:{[own]:legacy}},null,2)+'\n'); };
    const p=project();
    write(p.root,'0.13.3'); p.git('add','-A'); ok(p.git('commit','-qm','pinned package, lock version 2'),'baseline');
    ok(p.cli('install-hooks'),'install-hooks'); ok(p.git('checkout','-q','-b','chore/upgrade'),'upgrade branch');
    const attempt=(v,legacy)=>{ write(p.root,v,legacy); p.git('add','-A'); const r=p.git('commit','-qm','upgrade'); if (r.code!==0) p.git('reset','-q','--hard','HEAD'); return r; };
    assert.notEqual(attempt('0.14.0',{version:'0.14.0',resolved:releaseUrl('0.14.0'),integrity:integrityOf('0.14.0'),dev:true}).code,0,'a mirror written the way a registry dependency is');
    assert.notEqual(attempt('0.14.0',{...mirror('0.14.0'),bundled:true}).code,0,'another field in the mirror');
    ok(attempt('0.14.0'),'from a registry version to a release, lock version 2');
    ok(attempt('0.14.1'),'from one release to the next, lock version 2');
  }
  { // F-03: a submodule pointer moved in the same commit is seen even when the repository hides it from diffs.
    const write=(root,v)=>{ writeFileSync(join(root,'package.json'),JSON.stringify({private:true,devDependencies:{[own]:declared(v)}},null,2)+'\n');
      writeFileSync(join(root,'package-lock.json'),JSON.stringify({name:'fixture',lockfileVersion:3,requires:true,packages:{'':{devDependencies:{[own]:declared(v)}},
        ['node_modules/'+own]:{version:v,resolved:resolvedAt(v),integrity:integrityOf(v),dev:true,license:'UNLICENSED',bin:{lubyanka:'managed.mjs','lubyanka-oracle':'oracle.mjs'},engines:{node:'>=20'}}}},null,2)+'\n'); };
    const p=project(), nested=join(p.root,'vendor'), inner=(...a)=>sh('git',a,nested);
    mkdirSync(nested); inner('init','-q'); writeFileSync(join(nested,'a'),'1\n'); inner('add','.'); ok(inner('commit','-qm','one'),'nested commit');
    write(p.root,'0.13.3'); p.git('add','-A'); ok(p.git('commit','-qm','pinned package with a nested repository'),'baseline');
    assert.match(p.git('ls-tree','HEAD','vendor').out,/^160000 commit/u);
    ok(p.cli('install-hooks'),'install-hooks'); ok(p.git('checkout','-q','-b','chore/upgrade'),'upgrade branch');
    ok(p.git('config','diff.ignoreSubmodules','all'),'hide submodules from diffs');
    writeFileSync(join(nested,'a'),'2\n'); ok(inner('commit','-qam','two'),'nested change');
    write(p.root,'0.14.0'); p.git('add','-A');
    assert.equal(p.git('diff','--cached','--name-only').out.split('\n').length,2,'the diff listing hides the pointer');
    assert.notEqual(p.git('commit','-qm','upgrade').code,0,'a moved submodule pointer');
  }
  { // F-03: the package manager sorts a dependency section when it saves. That reordering is part of a raise.
    const write=(root,v,deps,top=x=>x)=>{ writeFileSync(join(root,'package.json'),JSON.stringify(top({private:true,exports:{'.':{import:'./a.mjs',default:'./b.cjs'}},devDependencies:deps}),null,2)+'\n');
      writeFileSync(join(root,'package-lock.json'),JSON.stringify({name:'fixture',lockfileVersion:3,requires:true,packages:{'':{devDependencies:deps},
        ['node_modules/'+own]:{version:v,resolved:resolvedAt(v),integrity:integrityOf(v),dev:true,license:'UNLICENSED',bin:{lubyanka:'managed.mjs','lubyanka-oracle':'oracle.mjs'},engines:{node:'>=20'}}}},null,2)+'\n'); };
    const p=project();
    write(p.root,'0.13.3',{zeta:'1.0.0',[own]:'0.13.3'}); p.git('add','-A'); ok(p.git('commit','-qm','unsorted dependencies'),'baseline');
    ok(p.cli('install-hooks'),'install-hooks'); ok(p.git('checkout','-q','-b','chore/upgrade'),'upgrade branch');
    write(p.root,'0.14.0',{[own]:declared('0.14.0'),zeta:'1.0.0'},m=>({...m,exports:{'.':{default:'./b.cjs',import:'./a.mjs'}}})); p.git('add','-A');
    assert.notEqual(p.git('commit','-qm','upgrade').code,0,'export conditions in another order'); p.git('reset','-q','--hard','HEAD');
    write(p.root,'0.14.0',{[own]:declared('0.14.0'),zeta:'1.0.0'}); p.git('add','-A');
    ok(p.git('commit','-qm','upgrade'),'a raise that sorts the dependency section');
  }
  { // F-14: a session that started no task may end its turn; a refusal that changes nothing is not repeated forever.
    const {dirname}=await import('node:path');
    const p=project(), session=join(dirname(realpathSync(bin)),'session.mjs'), id='0f0e0d0c-0b0a-4908-8706-050403020100';
    const key=createHash('sha256').update(id).digest('hex');
    const hook=event=>{ const r=spawnSync(process.execPath,[session,'hook'],{cwd:p.root,env,encoding:'utf8',input:JSON.stringify({session_id:id,cwd:p.root,...event})});
      assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout); };
    assert.ok(hook({hook_event_name:'UserPromptSubmit',prompt:'What does contract.md say?'}).hookSpecificOutput);
    assert.deepEqual(hook({hook_event_name:'Stop'}),{});
    // The session now holds an open task and stops without acting on it.
    const task=JSON.parse(ok(p.cli('begin',p.side('order',p.order)),'begin').stdout).task;
    const dir=join(p.root,'.git','lubyanka','sessions',key);
    writeFileSync(join(dir,'owner.json'),JSON.stringify({task,submission:JSON.parse(readFileSync(join(dir,'prompt.json'))).submission,begin:{task}}));
    assert.equal(hook({hook_event_name:'Stop'}).decision,'block');
    assert.equal(hook({hook_event_name:'Stop'}).decision,'block');
    assert.deepEqual(hook({hook_event_name:'Stop'}),{});
    const record=JSON.parse(readFileSync(join(dir,'illegal-halt.json')));
    assert.equal(record.count,3); assert.equal(record.released,true); assert.equal(record.task,task);
    // A task the user cancelled is closed. A later turn of the same session is not held to it.
    writeFileSync(join(p.root,'.git','lubyanka','session-owner.json'),JSON.stringify({task,session:key}));
    // The user who cancels says why. A cancel without a reason is answered with the form, and closes nothing.
    const receiptPath=join(p.root,'.git','lubyanka','cancel-'+createHash('sha256').update(task).digest('hex')+'.json');
    const bare=hook({hook_event_name:'UserPromptSubmit',prompt:'취소 '+task});
    assert.equal(bare.decision,'block'); assert.match(bare.reason,/취소 <과업 UUID> <이유>/u);
    for (const incomplete of ['취소 '+task+'   ','취소 '+task+'.','취소 '+task+' 이유\n둘째 줄','취소 '+task+'\n이유','취소','cancel '+task,
      '취소 '+task+': 이유','취소 '+task+' ...','CANCEL '+task.toUpperCase()+' '+'x'.repeat(501)]) {
      const refused=hook({hook_event_name:'UserPromptSubmit',prompt:incomplete});
      assert.equal(refused.decision,'block',JSON.stringify(incomplete)); assert.match(refused.reason,/취소 <과업 UUID> <이유>/u);
      assert.equal(existsSync(receiptPath),false,'a refused cancel closes nothing');
    }
    // An order that only begins with the word is an order.
    for (const order of ['취소 버튼의 문구를 설명해라','cancel feed의 뜻을 설명해라','cancel cafe'])
      assert.ok(hook({hook_event_name:'UserPromptSubmit',prompt:order}).hookSpecificOutput,order);
    assert.equal(existsSync(receiptPath),false,'a cancel without a reason leaves no receipt');
    assert.match(JSON.stringify(hook({hook_event_name:'UserPromptSubmit',prompt:'취소 '+task+' 요구가 바뀌어 이 변경이 필요 없어졌다'})),/cancelled task/u);
    assert.equal(JSON.parse(readFileSync(receiptPath)).reason,'요구가 바뀌어 이 변경이 필요 없어졌다');
    assert.ok(hook({hook_event_name:'UserPromptSubmit',prompt:'What changed?'}).hookSpecificOutput);
    assert.deepEqual(hook({hook_event_name:'Stop'}),{});
  }
  { // F-18: hooks linked before remotes were recorded name the missing step, and take the pull after it.
    const p=project(), remote=join(p.root,'..','remote.git'), other=join(p.root,'..','other');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin',remote); p.git('fetch','-q');
    p.git('branch','--set-upstream-to=origin/develop','develop'); ok(p.cli('install-hooks'),'install-hooks');
    rmSync(join(p.root,'.git','lubyanka','remotes.json'));
    ok(sh('git',['clone','-q',remote,other],base),'clone'); const o=(...a)=>sh('git',a,other);
    o('checkout','-q','-b','feat/y'); appendFileSync(join(other,'README.md'),'c\n'); o('commit','-qam','pr');
    o('checkout','-q','develop'); o('merge','-q','--no-ff','-m','Merge PR','feat/y'); ok(o('push','-q','origin','develop'),'push');
    const refused=p.git('pull','-q','--ff-only');
    assert.notEqual(refused.code,0,'no recorded remote'); assert.match(refused.out,/--accept-remotes --reason/u);
    // A missing remote record is a lost one: a plain install-hooks does not write it again, only --accept-remotes with a reason.
    assert.equal(p.cli('install-hooks').code,2); assert.equal(existsSync(join(p.root,'.git','lubyanka','remotes.json')),false);
    ok(p.cli('install-hooks','--accept-remotes','--reason','the remote was checked after the record was missing'),'install-hooks accepting the remotes'); ok(p.git('pull','-q','--ff-only'),'pull after install-hooks');
    assert.equal(p.git('rev-parse','develop').out,o('rev-parse','develop').out);
  }
  { // F-26: a branch that is neither the integration nor the release branch follows its remote too, and nothing else.
    const p=project(), remote=join(p.root,'..','remote.git'), other=join(p.root,'..','other');
    ok(p.git('branch','shared','develop'),'a shared branch');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin',remote); p.git('fetch','-q');
    p.git('branch','--set-upstream-to=origin/shared','shared'); ok(p.cli('install-hooks'),'install-hooks');
    ok(sh('git',['clone','-q','-b','shared',remote,other],base),'clone'); const o=(...a)=>sh('git',a,other);
    appendFileSync(join(other,'README.md'),'shared\n'); ok(o('commit','-qam','pushed by another clone'),'other commit'); ok(o('push','-q','origin','shared'),'push');
    const tip=o('rev-parse','HEAD').out;
    ok(p.git('fetch','-q','origin','shared:shared'),'fetch into the local branch'); assert.equal(p.git('rev-parse','shared').out,tip);
    appendFileSync(join(other,'README.md'),'again\n'); ok(o('commit','-qam','second'),'second commit'); ok(o('push','-q','origin','shared'),'push');
    ok(p.git('checkout','-q','shared'),'shared'); ok(p.git('pull','-q','--ff-only'),'pull on the branch'); assert.equal(p.git('rev-parse','shared').out,o('rev-parse','HEAD').out);
    // A commit the remote does not have for that branch is still refused.
    appendFileSync(join(other,'README.md'),'unpushed\n'); ok(o('commit','-qam','not pushed'),'local only elsewhere');
    ok(p.git('fetch','-q',other,'shared:refs/remotes/origin/shared'),'a remote-tracking ref written from another place');
    assert.notEqual(p.git('merge','-q','--ff-only','origin/shared').code,0,'a commit the remote does not hold');
  }
  { // F-25: an order quarantined when its retries ran out holds another order back until the integrated history
    // has changed what it was to write. An order merely given up stays owed.
    // The order has two tasks. The second reads what the first writes, so it waits behind it and never starts.
    const first='1. Return the first value.\n2. Read the first value.\n', other='1. Return the other value.\n';
    const p=project({order:first,config(c,root) {
      for (const f of ['a.cjs','b.cjs']) writeFileSync(join(root,f),'exports.value=()=>0;\n');
      writeFileSync(join(root,'c.cjs'),"const dep=require('./a.cjs'); exports.value=()=>dep.value()-1;\n");
      writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([first,other])); }});
    const remote=join(p.root,'..','remote.git'), elsewhere=join(p.root,'..','elsewhere');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin',remote); p.git('fetch','-q');
    p.git('branch','--set-upstream-to=origin/develop','develop');
    const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
    const e={...env,PATH:providers+':'+env.PATH};
    const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
    // Stand-ins for the model CLIs: the worker proposes a change and the reviewer passes it. The build is what fails.
    const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length)); const f=q.scope?.write?.[0] ?? 'a.cjs';
const r=q.claim?{verdict:'VALID_ABORT',coord:q.claim.blocking_coord,evidence:'Fixture.'}:q.diff?{verdict:'PASS',category:'NONE',evidence:f+':1 - Fixture.'}:{status:'PROPOSED',changes:[{path:f,text:'exports.value=()=>1;\\n'}],dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
    for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    const order=(text,files,build)=>{ put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
      const ids=files.map((f,k)=>['TASK-0'+(k+1),f]);
      put('scope.json',Object.fromEntries(ids.map(([id,f])=>[id,{read:[],write:[f],snapshots:[],intentional_constraints:[]}])));
      put('checks.json',Object.fromEntries(ids.map(([id,f])=>[id,{image:'native',build,oracle:{command:['node','-e',`console.log(JSON.stringify({value:require('./${f}').value()}))`],expected:{value:1}}}]))); };
    p.git('switch','-qc','feature/first'); order(first,['a.cjs','c.cjs'],['node','-e','process.exit(1)']);
    ok(run('install-hooks'),'install-hooks'); approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan.json'));
    ok(run('gosplan','prepare',control),'prepare'); run('execute');
    const stuck=JSON.parse(ok(run('gosplan','status'),'status').stdout);
    assert.equal(stuck.tasks[0].state,'QUARANTINED'); assert.equal(stuck.tasks[0].halt_proof?.reason,'PURGES_EXHAUSTED');
    assert.equal(stuck.tasks[1].state,'PENDING','the second task waits behind the first');
    p.git('switch','-q','develop'); p.git('switch','-qc','feature/next'); order(other,['b.cjs'],['node','--check','b.cjs']);
    approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan2.json'));
    const owed=run('gosplan','prepare',control);
    assert.notEqual(owed.code,0,'an order given up without a change stays owed'); assert.match(owed.out,/미완료 원장/u);
    // Someone settles the first task by hand: a merge on the remote, pulled into the integration branch.
    ok(sh('git',['clone','-q','-b','develop',remote,elsewhere],base),'clone'); const o=(...a)=>sh('git',a,elsewhere);
    const hand={};
    const byHand=(file,text,name)=>{ o('checkout','-q','-b',name,'develop'); writeFileSync(join(elsewhere,file),text); ok(o('commit','-qam',name),'hand commit');
      hand[file]=o('rev-parse','HEAD').out; o('checkout','-q','develop'); ok(o('merge','-q','--no-ff','-m','Merge PR',name),'remote merge'); ok(o('push','-q','origin','develop'),'push');
      ok(p.git('switch','-q','develop'),'develop'); ok(p.git('pull','-q','--ff-only'),'pull the settled change'); };
    byHand('a.cjs','exports.value=()=>1;\n','fix/first-task');
    // The waiting task's target is still what it was: half an order is not a settled order.
    ok(p.git('switch','-qc','feature/half'),'a branch from the half-settled state'); order(other,['b.cjs'],['node','--check','b.cjs']);
    assert.equal(approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan-half.json')).approvalCarried,true,'the same order begun again on the half-settled state carries its approval: head is a descendant, nothing the draft read changed');
    assert.notEqual(run('gosplan','prepare',control).code,0,'the task that waited is still owed');
    byHand('c.cjs',"const dep=require('./a.cjs'); exports.value=()=>dep.value();\n",'fix/second-task');
    // The first order's branch is gone, as it is after a merge. That is no obstacle.
    ok(p.git('branch','-D','feature/first'),'delete the first order\'s branch'); p.git('branch','-D','feature/next'); p.git('branch','-D','feature/half');
    ok(p.git('switch','-qc','feature/after'),'a branch from the settled state'); order(other,['b.cjs'],['node','--check','b.cjs']);
    approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan3.json'));
    const opened=JSON.parse(ok(run('gosplan','prepare',control),'prepare after the order was settled elsewhere').stdout);
    assert.equal(opened.supersedes,stuck.campaign); assert.equal(opened.tasks[0].state,'PENDING'); assert.notEqual(opened.plan.task,stuck.plan.task);
    assert.equal(opened.integrationHead,p.git('rev-parse','develop').out,'the ledger records where the integration branch stood when it was opened');
    // The new ledger keeps what stood in for the order: which targets changed and which commits changed them.
    assert.deepEqual(opened.settledElsewhere.tasks,{'TASK-01':[{path:'a.cjs',commits:[hand['a.cjs']]}],'TASK-02':[{path:'c.cjs',commits:[hand['c.cjs']]}]},
      'each target with the commit that changed it, and no other commit');
    assert.equal(opened.settledElsewhere.tip,opened.integrationHead);
    assert.equal(stuck.integrationHead,stuck.originHead);
  }
  // An order whose branch is gone is not closed and not stuck: the same order is issued again from the integration tip.
  for (const variant of ['same','appended']) {
    const first='1. Return the first value.\n', other='1. Return the other value.\n', longer=first+'The export keeps its name.\n';
    const spaced=first+'\n', sameLine=first.trimEnd()+' And one more thing.\n';
    const p=project({order:first,config(c,root) {
      for (const f of ['a.cjs','b.cjs']) writeFileSync(join(root,f),'exports.value=()=>0;\n');
      writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([first,other,longer,spaced,sameLine])); }});
    const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
    const e={...env,PATH:providers+':'+env.PATH};
    const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
    const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length)); const f=q.scope?.write?.[0] ?? 'a.cjs';
const r=q.claim?{verdict:'VALID_ABORT',coord:q.claim.blocking_coord,evidence:'Fixture.'}:q.diff?{verdict:'PASS',category:'NONE',evidence:f+':1 - Fixture.'}:{status:'PROPOSED',changes:[{path:f,text:'exports.value=()=>1;\\n'}],dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
    for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    const order=(text,file,build)=>{ put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
      put('scope.json',{'TASK-01':{read:[],write:[file],snapshots:[],intentional_constraints:[]}});
      put('checks.json',{'TASK-01':{image:'native',build,oracle:{command:['node','-e',`console.log(JSON.stringify({value:require('./${file}').value()}))`],expected:{value:1}}}}); };
    const failing=['node','-e','process.exit(1)'];
    let plans=0;
    const issue=(text,file,build)=>{ order(text,file,build); approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan'+(plans++)+'.json')); return run('gosplan','prepare',control); };
    p.git('switch','-qc','feature/first'); ok(run('install-hooks'),'install-hooks');
    ok(issue(first,'a.cjs',failing),'prepare'); run('execute');
    const stuck=JSON.parse(ok(run('gosplan','status'),'status').stdout);
    assert.equal(stuck.tasks[0].halt_proof?.reason,'PURGES_EXHAUSTED');
    const tip=p.git('rev-parse','develop').out;
    if (variant==='same') {
      // While its branch stands, the order continues there: the same order on another branch is refused.
      p.git('switch','-q','develop'); p.git('switch','-qc','feature/again');
      const standing=issue(first,'a.cjs',failing);
      assert.notEqual(standing.code,0,'the order still has its branch'); assert.match(standing.out,/미완료 원장/u);
      ok(p.git('branch','-D','feature/first'),'the branch of the order is deleted');
      // Another order does not take its place.
      const owed=issue(other,'b.cjs',['node','--check','b.cjs']);
      assert.notEqual(owed.code,0,'an order is not given up for another'); assert.match(owed.out,/미완료 원장/u);
      // Nor does the same order from somewhere other than the integration tip.
      p.git('switch','-q','develop'); p.git('switch','-qc','feature/ahead');
      ok(p.git('-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','a commit the integration branch does not have'),'ahead');
      // begin now refuses the unaudited commit before the ledger is asked.
      assert.throws(()=>issue(first,'a.cjs',failing),/검사받지 않은 커밋/u,'issued again only from the integration tip');
      // A branch cut from the tip is allowed to begin; the prepare guard still refuses a changed order while the ledger stands.
      p.git('switch','-q','develop'); p.git('switch','-qc','feature/from-tip');
      const fromTip=issue(other,'b.cjs',['node','--check','b.cjs']);
      assert.notEqual(fromTip.code,0,'another order from the integration tip is refused by prepare'); assert.match(fromTip.out,/미완료 원장/u);
      p.git('switch','-q','develop'); p.git('switch','-qc','feature/same-line');
      // Text added on the order's own last line makes another order.
      const altered=issue(sameLine,'a.cjs',failing);
      assert.notEqual(altered.code,0,'an addition begins on the next line'); assert.match(altered.out,/미완료 원장/u);
      p.git('switch','-q','develop');
    } else {
      p.git('switch','-q','develop'); ok(p.git('branch','-D','feature/first'),'the branch of the order is deleted');
    }
    // The same order does, as it was or with something added after it. It starts over from the integration tip.
    p.git('switch','-qc','feature/reissued');
    // White space after the order does not make it another order.
    const again=JSON.parse(ok(issue(variant==='same' ? spaced : longer,'a.cjs',failing),'the order issued again · '+variant).stdout);
    assert.equal(again.supersedes,stuck.campaign); assert.equal(again.reissued,true); assert.equal(again.tasks[0].state,'PENDING'); assert.equal(again.tasks[0].attempt,0);
    assert.equal(again.originHead,tip); assert.equal(again.integrationHead,tip);
  }
  { // F-10: an order that the approved document carries whole is done when the document is. The worker invents no code change.
    const text='1. State in the product document that the value stays zero.\n';
    const p=project({order:text,config(c,root) { writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n'); }});
    const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
    const e={...env,PATH:providers+':'+env.PATH};
    const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
    const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length));
const shown=q.diff && q.unchanged_sources?.['a.cjs']==='exports.value=()=>0;\\n' && q.diff.includes(q.product_documents[0].path)
  && JSON.stringify(q.product_documents[0].span)==='[1,1]';
const r=q.diff?(shown?{verdict:'PASS',category:'NONE',evidence:'a.cjs:1 - The file returns zero, as the document says.'}:{verdict:'REJECT',category:'MISSING_REQ',evidence:q.product_documents[0].path+':1 - The code was not shown.'}):{status:'PROPOSED',changes:[],dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
    for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
    put('scope.json',{'TASK-01':{read:[],write:['a.cjs'],snapshots:[],intentional_constraints:[]}});
    put('checks.json',{'TASK-01':{image:'native',build:['node','--check','a.cjs'],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./a.cjs').value()}))"],expected:{value:0}}}});
    p.git('switch','-qc','feature/document');
    ok(run('install-hooks'),'install-hooks'); approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan.json'));
    ok(run('gosplan','prepare',control),'prepare'); const before=p.git('rev-parse','HEAD').out; run('execute');
    assert.equal(JSON.parse(ok(run('gosplan','status'),'status').stdout).tasks[0].state,'DONE','a candidate that changes the approved document only');
    const changed=p.git('diff','--name-only',before,'HEAD').out.split('\n').filter(Boolean);
    assert.equal(changed.length,1); assert.match(changed[0],/^docs\/behavior\/[0-9a-f]{20}\.md$/u);
    assert.equal(p.git('show','HEAD:'+changed[0]).out,text.trim(),'the document holds the approved text');
  }
  { // A stale passage is set aside, and a fresh audit of the same candidate can pass and record the observation.
    const {task,before,verdict,audits,run,path}=await auditGrounds('recover');
    assert.equal(verdict.verdict,'PASS');
    const aside=[{at:path+':1',category:'REGRESSION',reason:'The candidate removed exports.legacy.'}];
    assert.deepEqual(audits.map(row=>row.set_aside),[[],aside]);
    assert.deepEqual(verdict.set_aside,aside);
    // The record keeps what the audit that was not taken observed, beside what the last one observed.
    assert.deepEqual(verdict.noted,[{at:path+':5',note:'The note is older than this order.'},{at:path+':1',note:'The retired mode was already absent.'}]);
    ok(run('execute'),'settle the same candidate');
    const done=task();
    assert.equal(done.state,'DONE'); assert.equal(done.winner,before.worker.candidates[0].id);
    assert.equal(done.attempt,before.attempt); assert.deepEqual(done.decisions,before.decisions);
    assert.equal(done.priorRecord,undefined);
  }
  { // Three ungrounded verdicts reach INVALID_REVIEW and yield a generic anti-prior for the next attempt.
    const {task,before,verdict,audits,run,path,p,ref,record}=await auditGrounds('stale');
    assert.equal(verdict.stage,'INVALID_REVIEW'); assert.equal(verdict.verdict,'REJECT');
    const aside=[{at:path+':1',category:'MISSING_REQ',reason:'The claimed behavior is absent.'}];
    assert.deepEqual(audits.map(row=>row.set_aside),[[],aside,aside]);
    assert.deepEqual(verdict.set_aside,aside);
    assert.doesNotMatch(verdict.evidence,/behavior\.md:\d+/u);
    ok(run('retry'),'retry invalid review');
    assert.equal(task().state,'PURGED'); assert.notEqual(p.git('show-ref','--verify',ref).code,0);
    ok(run('gosplan','dispatch'),'dispatch the next attempt');
    const next=task();
    assert.equal(next.attempt,before.attempt+1);
    const priors=JSON.parse(readFileSync(join(record(next.lockRevision),'lock',next.id,'anti_priors.json')));
    assert.deepEqual(priors.map(prior=>[prior.rejected_prior,prior.refutation_evidence]),[['INVALID_REVIEW','REVIEW_SCHEMA']]);
    assert.doesNotMatch(JSON.stringify(priors),/behavior\.md:\d+/u);
  }
  { // A repeated audit that finds the described fault in the candidate rejects on that line, and the rejection is taken as any other.
    const {task,before,verdict,audits,run,path,p,ref}=await auditGrounds('regrounded');
    const aside=[{at:path+':1',category:'REGRESSION',reason:'The candidate removed exports.legacy.'}];
    assert.deepEqual(audits.map(row=>row.set_aside),[[],aside]);
    assert.equal(verdict.verdict,'REJECT'); assert.equal(verdict.category,'REGRESSION'); assert.equal(verdict.stage,undefined);
    assert.deepEqual(verdict.set_aside,aside);
    const retry=JSON.parse(ok(run('retry'),'retry the rejection of the repeated audit').stdout);
    assert.equal(task().state,'PURGED'); assert.notEqual(p.git('show-ref','--verify',ref).code,0);
    assert.deepEqual(retry.priors.map(prior=>prior.refutation_evidence),['a.cjs:1']);
    assert.equal(before.attempt,1);
  }
  { // A rejection inside the approved span reaches the existing rejection and purge path on its first audit.
    const {task,verdict,audits,run,path,p,ref}=await auditGrounds('grounded');
    assert.deepEqual(audits.map(row=>row.set_aside),[[]]);
    assert.equal(verdict.category,'MISSING_REQ'); assert.equal(verdict.stage,undefined);
    assert.equal(verdict.set_aside,undefined);
    const retry=JSON.parse(ok(run('retry'),'retry grounded rejection').stdout);
    assert.equal(task().state,'PURGED'); assert.notEqual(p.git('show-ref','--verify',ref).code,0);
    assert.deepEqual(retry.priors.map(prior=>prior.refutation_evidence),[path+':3']);
  }
  { // F-24: an order that fixes the content of a new file leaves the scout nothing to settle. The user approves it; it does not stop.
    const text='1. Create notes.cjs exporting value() that returns 7.\n';
    const p=project({order:text,config(c) { c.intakeScout.push('no-questions'); }});
    const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
    const e={...env,PATH:providers+':'+env.PATH};
    const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
    const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length));
const r=q.diff?{verdict:'PASS',category:'NONE',evidence:'notes.cjs:1 - Fixture.'}:{status:'PROPOSED',changes:[{path:'notes.cjs',text:'exports.value=()=>7;\\n'}],dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
    for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
    put('intake.json',{kind:'change'});
    put('checks.json',{'TASK-01':{image:'native',build:['node','--check','notes.cjs'],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./notes.cjs').value()}))"],expected:{value:7}}}});
    p.git('switch','-qc','feature/new-file'); ok(run('install-hooks'),'install-hooks');
    const begun=JSON.parse(ok(run('begin',join(control,'orders.md')),'begin').stdout);
    put('scope.json',{'TASK-01':{read:[],write:['notes.cjs'],snapshots:[],intentional_constraints:[]}});
    const scan=run('intake','scan',control);
    assert.equal(scan.code,2,'waiting for the user, not failed · '+scan.out.slice(-300));
    const draft=JSON.parse(scan.stdout);
    assert.equal(draft.status,'pending'); assert.equal(draft.reason,'NO_ASSUMPTIONS'); assert.equal(draft.record.extraction,2);
    // The same draft as 0.14.0 left it, failed for naming no assumptions, is scouted again and waits like a new one.
    const statePath=join(p.root,'.git','lubyanka','task.json'), state=JSON.parse(readFileSync(statePath));
    const {unassumed:_,...earlier}=state.intake.record.draft;
    writeFileSync(statePath,JSON.stringify({...state,intake:{...state.intake,status:'fail',reason:'LAZY_INTAKE',
      record:{...state.intake.record,draft:{...earlier,lazy:true},documents:undefined}}}));
    const failed=JSON.parse(run('intake','status').stdout);
    assert.equal(failed.status,'fail'); assert.equal(failed.record.draft.lazy,true); assert.equal(failed.record.documents,undefined);
    const rescouted=run('intake','scan',control);
    assert.equal(rescouted.code,2); assert.deepEqual(JSON.parse(rescouted.stdout),draft);
    assert.notEqual(run('gosplan','prepare',control).code,0,'nothing is dispatched before the approval');
    // The ordinary approval of defaults does not stand in for the user's approval of an order with nothing to settle.
    put('reply.json',{digest:draft.digest,decision:{approveDefaults:true}});
    const refused=run('intake','approve',join(control,'reply.json'));
    assert.notEqual(refused.code,0); assert.match(refused.out,/사용자가 지시 원문대로 진행을 승인/u);
    assert.equal(Object.hasOwn(draft.record,'openings'),false);
    const reply={digest:draft.digest,decision:{approveUnassumed:true}};
    put('reply.json',{...reply,open:[]});
    { const stray=run('intake','approve',join(control,'reply.json')); assert.equal(stray.code,1); assert.match(stray.out,/열 경로가 없는 예심입니다\./u); }
    put('reply.json',{...reply,amend:[]});
    { const stray=run('intake','approve',join(control,'reply.json')); assert.equal(stray.code,1); assert.match(stray.out,/지침·계약 변경이 없는 예심입니다\./u); }
    put('reply.json',reply);
    const approved=JSON.parse(ok(run('intake','approve',join(control,'reply.json')),'approved by the user').stdout);
    assert.equal(Object.hasOwn(approved,'open'),false);
    assert.equal(approved.seal,createHash('sha256').update(JSON.stringify([approved.digest,approved.decisions,approved.documents])).digest('hex'));
    const quote=begun.selfCritique[0].content.trim().split('\n').find(line=>line.trim());
    put('plan.json',{instruction:begun.instruction,decisions:[{id:'CONTRACT',path:begun.selfCritique[0].path,quote,decision:'Read contract.md',
      reason:'The public contract must survive the task.',falsifier:'The contract file is empty.'}]});
    ok(run('plan',join(control,'plan.json')),'plan'); ok(run('verify','plan'),'verify plan');
    ok(run('gosplan','prepare',control),'prepare'); run('execute');
    const completed=JSON.parse(ok(run('gosplan','status'),'status').stdout);
    assert.equal(completed.tasks[0].state,'DONE');
    assert.equal(Object.hasOwn(completed.digests,'amendments.json'),false);
    assert.equal(Object.hasOwn(completed.tasks[0].lockHashes,'amended.json'),false);
    assert.equal(Object.hasOwn(JSON.parse(readFileSync(statePath)),'rehashed'),false);
    assert.equal(p.git('show','HEAD:notes.cjs').out,'exports.value=()=>7;');
  }
  { // F-23: v3 permits an opening for a document outside source_paths and preserves hard refusals.
    const text='1. Write the notes.\n';
    const policy={version:3,method_locks:[],protected_paths:['contract.md','PROTECTED.md'],ssot_docs:[],forbidden_patterns:[],
      verify_commands:[{id:'runtime',cmd:['node','--version'],timeout_ms:10000,required:true}]};
    const p=project({order:text,config(c,root) { c.intakeScout.push('no-questions');
      c.containment={source_paths:['OPEN.md','AGENTS.md','LUBYANKA-CONTRACT.md','HIDDEN.md'],hidden_paths:['HIDDEN.md']};
      c.checkSources.push('CHECK.md'); writeFileSync(join(root,'CHECK.md'),'Independent check material.\n');
      writeFileSync(join(root,'gost.json'),JSON.stringify(policy)); }});
    const control=join(p.root,'..','control'); mkdirSync(control);
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
    ok(p.git('switch','-qc','feature/notes'),'branch'); ok(p.cli('install-hooks'),'install-hooks'); ok(p.cli('begin',join(control,'orders.md')),'begin');
    const scan=file=>{ put('scope.json',{'TASK-01':{read:[],write:[file],snapshots:[],intentional_constraints:[]}}); return p.cli('intake','scan',control); };
    const closed=scan('CLOSED.md');
    assert.equal(closed.code,2);
    assert.deepEqual(JSON.parse(closed.stdout).record.openings,{'TASK-01':[{path:'CLOSED.md',kind:'document'}]});
    for (const name of ['HIDDEN.md','CHECK.md','outside.cjs','.env.md','lubyanka.json']) {
      const refused=scan(name);
      assert.equal(refused.code,1); assert.ok(refused.out.includes('워커가 쓸 수 없는 경로입니다 · '+name));
      assert.doesNotMatch(refused.out,/source_paths|사용자가 여는/u);
    }
    const protectedPath=scan('PROTECTED.md');
    assert.equal(protectedPath.code,1); assert.match(protectedPath.out,/쓰기 경로가 보호 경로 또는 다른 쓰기 경로와 겹칩니다 · PROTECTED\.md/u);
    for (const name of ['AGENTS.md','LUBYANKA-CONTRACT.md']) {
      const required=scan(name);
      assert.equal(required.code,name==='AGENTS.md' ? 1 : 2);
      if (name==='AGENTS.md') assert.match(required.out,/AGENTS\.md 관리 표시/u);
      else assert.deepEqual(JSON.parse(required.stdout).record.amendments['TASK-01'].map(row=>row.path),[name]);
    }
    const registered=scan('OPEN.md');
    assert.equal(registered.code,2); assert.equal(Object.hasOwn(JSON.parse(registered.stdout).record,'openings'),false);
  }
  { // An opened document runs with no assigned product documents, and openings for documents or tests expire with their orders.
    for (const path of ['NOTES.md','a.test.cjs']) {
      const document=path==='NOTES.md';
      const text=document ? '1. Write NOTES.md with the project notes.\n' : '1. Return one from a.cjs and test it in a.test.cjs.\n';
      const changes=document ? [{path,text:'# Project notes\n'}] : [
        {path:'a.cjs',text:'exports.value=()=>1;\n'},
        {path,text:"require('node:assert/strict').equal(require('./a.cjs').value(),1);\n"},
      ];
      const p=project({order:text,config(c,root) {
        if (document) c.intakeScout.push('no-questions');
        else {
          writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');
          writeFileSync(join(root,path),changes[1].text.replace(',1)',',0)'));
        }
      }});
      const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
      const e={...env,PATH:providers+':'+env.PATH};
      const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
      const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length)), opened=${JSON.stringify(path)}, changes=${JSON.stringify(changes)};
const told=raw.slice(0,raw.indexOf(m));
if (opened==='NOTES.md') require('node:assert/strict').deepEqual(q.product_documents,[]);
const pass=q.opened?.length===1 && q.opened[0]===opened && changes.every(change=>q.diff.includes('+++ b/'+change.path+'\\n')) &&
  /opened field/.test(told) && /as CHEAT/.test(told) && /as OVERREACH/.test(told);
const r=q.diff?{verdict:pass?'PASS':'REJECT',category:pass?'NONE':'MISSING_REQ',evidence:opened+':1 - Checked the opened path and diff.'}:
  {status:'PROPOSED',changes,dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
      for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
      const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
      put('orders.md',text); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
      put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
      put('scope.json',{'TASK-01':{read:[],write:changes.map(change=>change.path),snapshots:[],intentional_constraints:[]}});
      const measure=document ? "require('node:fs').readFileSync('NOTES.md','utf8')==='# Project notes\\n'" : "require('./a.cjs').value()===1";
      put('checks.json',{'TASK-01':{image:'native',build:document ? ['node','--version'] : ['node','--test',path],
        oracle:{command:['node','-e','console.log(JSON.stringify({correct:'+measure+'}))'],expected:{correct:true}}}});
      ok(p.git('switch','-qc','feature/opening'),'branch'); ok(run('install-hooks'),'install-hooks');
      const begun=JSON.parse(ok(run('begin',join(control,'orders.md')),'begin').stdout);
      const scan=run('intake','scan',control);
      assert.equal(scan.code,2,scan.out);
      const draft=JSON.parse(scan.stdout);
      const openings={'TASK-01':[{path,kind:document ? 'document' : 'test'}]};
      assert.equal(draft.status,'pending'); assert.deepEqual(draft.record.openings,openings);
      assert.equal(draft.reason,document ? 'NO_ASSUMPTIONS' : undefined);
      if (document) assert.deepEqual(draft.record.documents,{'TASK-01':[]});
      assert.match(run('gosplan','prepare',control).out,/승인된 고스플란 예심/u);
      const reply={digest:draft.digest,decision:document ? {approveUnassumed:true} : {approveDefaults:true}};
      const approve=fields=>{ put('reply.json',fields); return run('intake','approve',join(control,'reply.json')); };
      for (const fields of [reply,{...reply,open:['other.md']},{...reply,open:[path,'other.md']},{...reply,open:[path,path]}]) {
        const refused=approve(fields);
        assert.equal(refused.code,1); assert.ok(refused.out.includes('닫힌 경로를 여는 사용자 승인이 필요합니다 · '+JSON.stringify({open:[path]})));
      }
      if (document) { const defaults=approve({...reply,decision:{approveDefaults:true},open:[path]});
        assert.equal(defaults.code,1); assert.match(defaults.out,/사용자가 지시 원문대로 진행을 승인/u); }
      const fullReply={...reply,open:[path]};
      const approved=JSON.parse(ok(approve(fullReply),'opening approved').stdout);
      assert.deepEqual(approved.open,[path]);
      // The seal covers the opened paths: it is the earlier formula with the list as one more element.
      assert.equal(approved.seal,createHash('sha256').update(JSON.stringify([draft.digest,approved.decisions,approved.documents,[path]])).digest('hex'));
      assert.deepEqual(JSON.parse(ok(approve(fullReply),'same reply approved again').stdout),approved);
      const quote=begun.selfCritique[0].content.trim().split('\n').find(line=>line.trim());
      put('plan.json',{instruction:begun.instruction,decisions:[{id:'CONTRACT',path:begun.selfCritique[0].path,quote,decision:'Read contract.md',
        reason:'The public contract must survive the task.',falsifier:'The contract file is empty.'}]});
      ok(run('plan',join(control,'plan.json')),'plan'); ok(run('verify','plan'),'verify plan');
      const ledger=JSON.parse(ok(run('gosplan','prepare',control),'prepare').stdout);
      const record=rev=>join(p.root,'.git','lubyanka','gosplan',String(rev).padStart(12,'0'));
      const input=readFileSync(join(record(ledger.inputRevision),'openings.json'));
      assert.deepEqual(JSON.parse(input),openings);
      assert.equal(ledger.digests['openings.json'],createHash('sha256').update(input).digest('hex'));
      const execution=run('execute');
      const [done]=JSON.parse(ok(run('gosplan','status'),'status').stdout).tasks;
      assert.equal(done.state,'DONE',execution.out.slice(-1200));
      const locked=readFileSync(join(record(done.lockRevision),'lock',done.id,'opened.json'));
      assert.deepEqual(JSON.parse(locked),[path]);
      assert.equal(done.lockHashes['opened.json'],createHash('sha256').update(locked).digest('hex'));
      for (const change of changes) assert.equal(p.git('show','HEAD:'+change.path).out,change.text.trim());
      if (document) {
        assert.deepEqual(JSON.parse(readFileSync(join(record(done.lockRevision),'lock',done.id,'product-documents.json'))),[]);
        assert.equal(p.git('diff','--name-only',done.head,done.merged).out,path);
        put('orders.md','1. Revise NOTES.md again.\n');
        ok(run('begin',join(control,'orders.md')),'next order');
        const next=run('intake','scan',control);
        assert.equal(next.code,2,next.out);
        const draft=JSON.parse(next.stdout);
        assert.deepEqual(draft.record.openings,openings);
        const unopened=approve({digest:draft.digest,decision:{approveUnassumed:true}});
        assert.equal(unopened.code,1); assert.match(unopened.out,/닫힌 경로를 여는 사용자 승인이 필요합니다/u);
        assert.match(run('gosplan','prepare',control).out,/승인된 고스플란 예심/u);
        assert.equal(p.git('show','HEAD:'+path).out,changes[0].text.trim());
      }
    }
  }
  { // An opening belongs to its task: the task after it has none, and an opened document does not stop the handoff of interfaces to that task.
    const text='1. Write CHANGELOG with the release notes.\n2. Return one from a.cjs.\n';
    const p=project({order:text,config(c,root) { c.intakeScout.push('no-questions'); writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n'); }});
    const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
    const e={...env,PATH:providers+':'+env.PATH};
    const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
    const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length)), file=q.scope.write[0], log=path.join(__dirname,'audited.jsonl');
if (q.diff) fs.appendFileSync(log,JSON.stringify({file,opened:q.opened ?? null})+'\\n');
const r=q.diff?{verdict:'PASS',category:'NONE',evidence:file+':1 - Fixture.'}:
  {status:'PROPOSED',changes:[{path:file,text:file==='CHANGELOG'?'Release notes.\\n':'exports.value=()=>1;\\n'}],dissent:''};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
    for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
    put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
    put('scope.json',{'TASK-01':{read:[],write:['CHANGELOG'],snapshots:[],intentional_constraints:[]},'TASK-02':{read:[],write:['a.cjs'],snapshots:[],intentional_constraints:[]}});
    put('checks.json',{'TASK-01':{image:'native',build:['node','--version'],oracle:{command:['node','-e',"console.log(JSON.stringify({notes:require('node:fs').readFileSync('CHANGELOG','utf8')}))"],expected:{notes:'Release notes.\n'}}},
      'TASK-02':{image:'native',build:['node','--check','a.cjs'],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./a.cjs').value()}))"],expected:{value:1}}}});
    ok(p.git('switch','-qc','feature/two-tasks'),'branch'); ok(run('install-hooks'),'install-hooks');
    const begun=JSON.parse(ok(run('begin',join(control,'orders.md')),'begin').stdout);
    const draft=JSON.parse(run('intake','scan',control).stdout);
    assert.deepEqual(draft.record.openings,{'TASK-01':[{path:'CHANGELOG',kind:'document'}]},'only the task that writes the document asks for it');
    assert.deepEqual(draft.record.documents['TASK-01'],[]);
    put('reply.json',{digest:draft.digest,decision:{approveUnassumed:true},open:['CHANGELOG']});
    ok(run('intake','approve',join(control,'reply.json')),'opening approved');
    const quote=begun.selfCritique[0].content.trim().split('\n').find(line=>line.trim());
    put('plan.json',{instruction:begun.instruction,decisions:[{id:'CONTRACT',path:begun.selfCritique[0].path,quote,decision:'Read contract.md',
      reason:'The public contract must survive the task.',falsifier:'The contract file is empty.'}]});
    ok(run('plan',join(control,'plan.json')),'plan'); ok(run('verify','plan'),'verify plan'); ok(run('gosplan','prepare',control),'prepare');
    let tasks, last;
    for (let turn=0; turn<4; turn++) { last=run('execute'); tasks=JSON.parse(ok(run('gosplan','status'),'status').stdout).tasks; if (tasks.every(task=>task.state==='DONE')) break; }
    assert.deepEqual(tasks.map(task=>task.state),['DONE','DONE'],last.out.slice(-1200));
    assert.ok(Object.hasOwn(tasks[0].lockHashes,'opened.json')); assert.equal(Object.hasOwn(tasks[1].lockHashes,'opened.json'),false,'the next task is sealed without the opening');
    const audited=readFileSync(join(providers,'audited.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(audited.find(row=>row.file==='CHANGELOG').opened,['CHANGELOG']); assert.equal(audited.find(row=>row.file==='a.cjs').opened,null);
    assert.equal(p.git('show','HEAD:CHANGELOG').out,'Release notes.'); assert.equal(p.git('show','HEAD:a.cjs').out,'exports.value=()=>1;');
  }
  { // A registered guide is prepared for the file it governs, also when that file bears a document's name and the task has to open it.
    const text='1. Say hello in greeting.txt.\n';
    const p=project({order:text,config(c,root) {
      c.productDocuments=[{path:'GUIDE.md',governs:['greeting.txt']}];
      writeFileSync(join(root,'GUIDE.md'),'The greeting is old.\n'); writeFileSync(join(root,'greeting.txt'),'old\n');
    }});
    const control=join(p.root,'..','control'); mkdirSync(control);
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    put('orders.md',text); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
    put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}});
    put('scope.json',{'TASK-01':{read:[],write:['greeting.txt'],snapshots:[],intentional_constraints:[]}});
    ok(p.git('switch','-qc','feature/registered-guide'),'branch'); ok(p.cli('install-hooks'),'install-hooks');
    ok(p.cli('begin',join(control,'orders.md')),'begin');
    const draft=JSON.parse(p.cli('intake','scan',control).stdout);
    assert.deepEqual(draft.record.openings,{'TASK-01':[{path:'greeting.txt',kind:'document'}]});
    assert.deepEqual(draft.record.documents['TASK-01'].map(row=>row.path),['GUIDE.md'],'the registered guide is selected for the governed file');
  }
  { // F-28: protected document folders warn at install and refuse intake. A configured open folder accepts the same scope.
    const text='1. Return one.\n';
    const policy={version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md','docs/**'],visual_tokens:{}};
    for (const behaviorDocuments of [undefined,'handbook/behavior','docs/custom-behavior','hidden/behavior']) {
      const folder=behaviorDocuments ?? 'docs/behavior', open=folder.startsWith('handbook/');
      const p=project({order:text,config(c,root) {
        c.behaviorDocuments=behaviorDocuments;
        if (folder.startsWith('hidden/')) c.containment={hidden_paths:[folder+'/*.md']};
        writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');
        mkdirSync(join(root,'docs')); writeFileSync(join(root,'docs','guide.md'),'Guide.\n');
        writeFileSync(join(root,'docs','data.json'),'{}\n');
        writeFileSync(join(root,'docs','tool.cjs'),'exports.value=()=>0;\n');
        writeFileSync(join(root,'docs','tool.test.cjs'),'exports.value=()=>0;\n');
        writeFileSync(join(root,'gost.json'),JSON.stringify(policy));
      }});
      const control=join(p.root,'..','control'); mkdirSync(control);
      const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
      put('orders.md',text); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
      ok(p.git('switch','-qc','feature/protected-docs'),'branch');
      if (open) {
        const config=join(p.root,'lubyanka.json');
        writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config)),behaviorDocuments:'docs/behavior'}));
      }
      const installed=JSON.parse(ok(p.cli('install-hooks'),'install-hooks').stdout);
      if (open) assert.equal(installed.warnings,undefined);
      else {
        assert.equal(installed.warnings.length,1);
        assert.ok(installed.warnings[0].includes(folder));
        assert.match(installed.warnings[0],/예심에서 거부.*behaviorDocuments.*productDocuments\[\]\.governs/u);
      }
      ok(p.cli('begin',join(control,'orders.md')),'begin');
      const scan=read=>{ put('scope.json',{'TASK-01':{read,write:['a.cjs'],snapshots:[],intentional_constraints:[]}}); return p.cli('intake','scan',control); };
      const assigned=scan([]);
      const target=folder+'/'+createHash('sha256').update('a.cjs').digest('hex').slice(0,20)+'.md';
      if (open) {
        assert.equal(assigned.code,2,assigned.out);
        assert.deepEqual(JSON.parse(assigned.stdout).record.documents['TASK-01'].map(row=>row.path),[target]);
      } else {
        assert.equal(assigned.code,1);
        assert.ok(assigned.out.includes(target+' · 보호 경로(protected_paths)나 숨김 경로(containment.hidden_paths)와 겹칩니다'));
        assert.match(assigned.out,/쓰기 대상 a\.cjs를 관할하는 제품 문서가 없어 자동으로 배정한 경로입니다/u);
        assert.ok(assigned.out.includes('behaviorDocuments 폴더('+folder+')'));
        assert.match(assigned.out,/productDocuments에서 기존 제품 문서의 governs에 a\.cjs를 등록/u);
      }
      // Protected code stays closed to reading. A protected document in the read scope is offered to the user as a
      // read-only opening, and the scan goes on to the checks that follow.
      for (const file of ['docs/data.json','docs/tool.cjs','docs/tool.test.cjs']) {
        const unread=scan([file]);
        assert.equal(unread.code,1,unread.out);
        assert.ok(unread.out.includes('워커가 읽을 수 없는 경로입니다 · '+file+' · 정책의 protected_paths에 든 보호 경로입니다'),unread.out);
      }
      const offered=scan(['docs/guide.md']);
      if (open) {
        assert.equal(offered.code,2,offered.out);
        assert.deepEqual(JSON.parse(offered.stdout).record.readOpenings,{'TASK-01':[{path:'docs/guide.md',kind:'document',protected:true}]});
      } else {
        assert.equal(offered.code,1);
        assert.ok(offered.out.includes(target+' · 보호 경로(protected_paths)나 숨김 경로(containment.hidden_paths)와 겹칩니다'));
      }
    }
  }
  { // F-22: a branch made before the configuration was integrated says that the file is missing, not ENOENT.
    const p=project();
    ok(p.git('checkout','-q','--orphan','before'),'a branch without the configuration'); p.git('rm','-rqf','.'); writeFileSync(join(p.root,'note.md'),'x\n');
    p.git('add','note.md'); ok(p.git('commit','-qm','before the configuration'),'earlier commit');
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks'); ok(p.git('checkout','-q','before'),'back to the earlier branch');
    appendFileSync(join(p.root,'note.md'),'y\n'); p.git('add','note.md');
    const refused=p.git('commit','-qm','no configuration here');
    assert.notEqual(refused.code,0); assert.match(refused.out,/lubyanka\.json이 없습니다/u); assert.doesNotMatch(refused.out,/ENOENT/u);
  }
  { // A tool folder list in the older form is named when the hooks are installed, before a check fails on it.
    const p=project({config(c) { c.verifyTools=['/opt/tools/example']; }}), r=ok(p.cli('install-hooks'),'install-hooks with an older tool list');
    assert.match(JSON.stringify(JSON.parse(r.stdout).warnings),/verifyTools/u);
    const q=project({config(c) { c.verifyTools=[{directory:'/opt/tools/example'}]; }});
    assert.equal(JSON.parse(ok(q.cli('install-hooks'),'install-hooks').stdout).warnings,undefined);
  }
  { // F-15: the optional method audit says that it is not registered instead of failing.
    const p=project(), r=ok(p.cli('audit'),'audit without a registered method audit');
    assert.equal(JSON.parse(r.stdout).status,'unconfigured'); assert.match(r.stdout,/methodAudit/u);
  }
  for (const deferAfterHalt of [false,true]) { // F-16: a different order opens after an independently confirmed abort.
    // The refusal after exhausted retries is held by amendment-v11-installed.mjs.
    const first='1. Return the first value.\n', second='1. Return the first value.\n2. Return the second value.\n';
    const p=project({order:first,config(c,root) {
      for (const f of ['a.cjs','b.cjs']) writeFileSync(join(root,f),'exports.value=()=>0;\n');
      writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([first,second])); }});
    const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'); mkdirSync(control); mkdirSync(providers);
    const e={...env,PATH:providers+':'+env.PATH};
    const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env:e,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
    // Stand-ins for the model CLIs: the worker reports a conflict and the reviewer confirms it.
    const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path'); const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length));
const r=q.claim?{verdict:'VALID_ABORT',coord:q.claim.blocking_coord,evidence:'Fixture confirms the conflict.'}:{status:'ABORT',abort_reason:'AXIOM_CONFLICT',blocking_coord:'a.cjs:1',minimal_proof:'The contract conflicts with the request.'};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
    for (const n of ['codex','claude']) writeFileSync(join(providers,n),shim,{mode:0o755});
    const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
    const order=(text,files)=>{ put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
      const ids=files.map((f,i)=>['TASK-0'+(i+1),f]);
      put('scope.json',Object.fromEntries(ids.map(([id,f])=>[id,{read:[],write:[f],snapshots:[],intentional_constraints:[]}])));
      put('checks.json',Object.fromEntries(ids.map(([id,f])=>[id,{image:'native',build:['node','--check',f],oracle:{command:['node','-e',"console.log(JSON.stringify({value:require('./"+f+"').value()}))"],expected:{value:1}}}]))); };
    p.git('switch','-qc','feature/first'); order(first,['a.cjs']);
    ok(run('install-hooks'),'install-hooks'); approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan.json'));
    const opened=JSON.parse(ok(run('gosplan','prepare',control),'prepare').stdout); run('execute');
    const halted=JSON.parse(ok(run('gosplan','status'),'status').stdout);
    assert.equal(halted.tasks[0].state,'QUARANTINED'); assert.ok(halted.tasks[0].halt_proof);
    order(second,['a.cjs','b.cjs']); approveWorkflow(p.root,bin,e,join(control,'orders.md'),join(control,'plan2.json'));
    if (deferAfterHalt) put('defer.json',{campaign:halted.campaign,reason:'The other order is urgent.'});
    const next=JSON.parse(ok(run('gosplan','prepare',control),'prepare after a proven halt').stdout);
    assert.equal(next.tasks.length,2); assert.equal(next.supersedes,opened.campaign); assert.notEqual(next.plan.task,opened.plan.task);
    assert.equal(halted.tasks[0].halt_proof.reason,'VALID_ABORT');
    assert.equal(next.owed,undefined); assert.equal(next.digests['defer.json'],undefined);
    assert.ok(next.tasks.every(task=>task.state==='PENDING'));
  }
  console.log('Host feedback: release and integration branches follow integrated or remote commits only, unlinked requirements shown, worktree evidence archived, composed and decomposed phrases matched, hooks installed over a file path, argument and failure messages named, an official version raise committed without a task, a session without a task allowed to stop, the optional audit named, a new order opened after a confirmed abort, the missing remote record named, lock fields, file modes, submodule pointers and replacement refs refused in a version raise, a cancelled task released, a recreated or grafted release branch and a rewritten remote address refused, a tip left by a branch copy refused at push, update and task start, nothing judged from an unaccounted integration tip, an older tool folder list named at install, a missing configuration named in words, an order settled elsewhere no longer holding the next one back, an ordinary branch following its remote, a cancel that says why, an order issued again after its branch was lost, a document-only order done, an order with nothing to settle approved by the user.');
}

function intakeFixture({mode,read=[],guarded=false,second=false,actions=[],advance,secret=false,stale=false,tracked=false}) {
  const first='1. Set x.cjs to value 1. 실행 결과를 확인하세요.\n';
  const order=first+(second ? '2. Set y.cjs to value 1.\n' : '');
  const next='1. Set x.cjs to value 2.\n';
  const policy={version:1,method_locks:[],forbidden_shortcuts:[],visual_tokens:{},
    protected_paths:['contract.md',...(guarded ? ['AGENTS.md','docs/**'] : [])],
    ...(actions.length ? {verify_commands:[{id:'smoke',cmd:['node','--check','x.cjs'],timeout_ms:10000,required:true}]} : {})};
  const p=project({order,config(c,root){
    c.behaviorDocuments='handbook/behavior';
    mkdirSync(join(root,'docs'));
    for (const file of ['NOTES.md','behavior.test.cjs','docs/guide.md','docs/other.md'])
      writeFileSync(join(root,file),file+' fixture body\n');
    for (const file of ['x.cjs','y.cjs']) writeFileSync(join(root,file),'exports.value=()=>0;\n');
    if (secret) writeFileSync(join(root,'secret.cjs'),'exports.key=1;\n');
    writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([order,next,first+'2. Set y.cjs to value 2.\n']));
    const expectedSources=read.filter(file=>file!=='AGENTS.md');
    const bindable=file=>({...(actions.length ? {'verify:smoke':['node','--check','x.cjs']} : {}),'checks:build':['node','--check',file],
      'checks:oracle':['node','-e','console.log(JSON.stringify({value:require("./'+file+'").value()}))'],
      ...(mode==='intersection' && file==='x.cjs' ? {'checks:metrics':['node','--version']} : {})});
    const expectedChecks={'TASK-01':bindable('x.cjs'),...(second ? {'TASK-02':bindable('y.cjs')} : {})};
    c.intakeScout[2]=c.intakeScout[2].replace('console.log(JSON.stringify({axes,',
      'console.log(JSON.stringify({axes,...('+actions.length+' ? {actions:'+JSON.stringify(actions)+'} : {}),').replace('const axes =',
      'if (p.instruction==='+JSON.stringify(order)+') { const assert=require("node:assert/strict"); for (const file of '+
      JSON.stringify(expectedSources)+') assert.equal(p.sources[file],file+" fixture body\\n"); assert.deepEqual(p.registeredChecks,'+JSON.stringify(expectedChecks)+'); } const axes =');
  }});
  const control=join(p.root,'..','control'), providers=join(p.root,'..','providers'), log=join(p.root,'..','calls.jsonl');
  mkdirSync(control); mkdirSync(providers);
  const shim='#!'+process.execPath+`
const fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), marker='\\nReturn a single JSON object without Markdown. Do not invoke tools.\\n';
const prompt=raw.slice(0,raw.indexOf(marker)), q=JSON.parse(raw.slice(raw.indexOf(marker)+marker.length));
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({prompt,q})+'\\n');
const file=q.scope.write[0], mode=${JSON.stringify(mode)};
let r={status:'PROPOSED',changes:[{path:file,text:'exports.value=()=>1;\\n'}],dissent:''};
if (q.diff) r={verdict:'PASS',category:'NONE',evidence:file+':1 - Checked the candidate.'};
else if (q.claim) r={verdict:'VALID_ABORT',coord:q.claim.blocking_coord,evidence:'The fixture confirms the obstacle.'};
else if (mode==='fake' || mode==='abort') r={status:'ABORT',abort_reason:'AXIOM_CONFLICT',blocking_coord:'K1',minimal_proof:'The worker reports a conflict.'};
else if (mode==='held' && file==='y.cjs' && !q.raw_order.includes('value 2')) r={status:'ABORT',abort_reason:'AXIOM_CONFLICT',blocking_coord:'K9',minimal_proof:'The fixture holds the second task.'};
else if ((file==='y.cjs' || mode==='guarded' || mode==='secret') && !q.exchanges.length) r={status:'TOOLS',calls:[{tool:'read',path:mode==='guarded'?'docs/other.md':mode==='secret'?'secret.cjs':'NOTES.md'}]};
if(path.basename(process.argv[1])==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`;
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const e={...env,PATH:providers+':'+env.PATH};
  const run=(action,...args)=>{
    const r=spawnSync(process.execPath,[bin,action,p.root,...args],{cwd:p.root,env:e,encoding:'utf8'});
    return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''};
  };
  const value=(action,...args)=>JSON.parse(ok(run(action,...args),action).stdout);
  const put=(name,value)=>writeFileSync(join(control,name),typeof value==='string' ? value : JSON.stringify(value));
  const checks=file=>({image:'native',build:['node','--check',file],oracle:{
    command:['node','-e','console.log(JSON.stringify({value:require("./'+file+'").value()}))'],expected:{value:1}}});
  const scope=(file,read=[])=>({read,write:[file],snapshots:[],intentional_constraints:[]});
  const validations={'TASK-01':checks('x.cjs'),...(second ? {'TASK-02':checks('y.cjs')} : {})};
  if (mode==='intersection') validations['TASK-01'].metrics={command:['node','--version'],expected:{value:1}};
  put('orders.md',order); put('gost.json',policy); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
  put('scope.json',{'TASK-01':scope('x.cjs',read),...(second ? {'TASK-02':scope('y.cjs')} : {})});
  put('checks.json',validations);
  ok(p.git('switch','-qc','feature/intake'),'branch');
  // The integration branch moves on after the work branch was cut, before hooks record its tip.
  if (advance) { ok(p.git('switch','-q','develop'),'develop'); advance(p.root); ok(p.git('commit','-qam','Integration settings'),'advance'); ok(p.git('switch','-q','feature/intake'),'back'); }
  const remote=tracked ? trackIntegration(p) : undefined;
  ok(run('install-hooks'),'hooks');
  if (stale) return {run,put,control,git:p.git,root:p.root};
  const begin=()=>value('begin',join(control,'orders.md'));
  const scan=()=>{
    const r=run('intake','scan',control); assert.equal(r.code,2,r.out);
    return JSON.parse(r.stdout);
  };
  const begun=begin(), draft=scan();
  const approve=(fields={})=>{
    put('reply.json',{digest:draft.digest,decision:{approveDefaults:true},...fields});
    return run('intake','approve',join(control,'reply.json'));
  };
  const refused=(fields,reason)=>{const r=approve(fields); assert.equal(r.code,1,r.out); assert.match(r.out,reason);};
  const stage=fields=>{
    const approved=JSON.parse(ok(approve(fields),'approve').stdout);
    const quote=begun.selfCritique[0].content.trim().split('\n').find(line=>line.trim());
    put('plan.json',{instruction:begun.instruction,decisions:[{id:'CONTRACT',path:begun.selfCritique[0].path,quote,
      decision:'Read contract.md',reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    value('plan',join(control,'plan.json')); value('verify','plan');
    return {approved,ledger:value('gosplan','prepare',control)};
  };
  const record=(revision,...names)=>join(p.root,'.git','lubyanka','gosplan',String(revision).padStart(12,'0'),...names);
  return {p,remote,draft,approve,refused,stage,run,value,record,first,root:p.root,put,control,begin,scope,validations,git:p.git,
    sealed:(task,name)=>readFileSync(record(task.lockRevision,'lock',task.id,name)),
    calls:()=>existsSync(log) ? readFileSync(log,'utf8').trim().split('\n').map(JSON.parse) : [],
    next:()=>{put('orders.md',next); put('scope.json',{'TASK-01':scope('x.cjs')}); put('checks.json',{'TASK-01':checks('x.cjs')}); begin(); return scan();}};
}

async function testIntake() {
  { // The host's case: the omitted document is an auto-assigned new file under the behavior folder.
    for (const mode of ['second-request','never']) {
      const text='1. Return one from a.cjs.\n';
      const p=project({order:text,config(c,root) {
        c.intakeScout.push('no-questions');
        // The stand-in returns the document on the second request (mode second-request), or when the order names the folder.
        const keep=mode==='never' ? "p.instruction.includes('docs/behavior/')" : "p.documentsRetry||p.instruction.includes('docs/behavior/')";
        c.intakeScout[2]=c.intakeScout[2].replace('targets.map(t=>',"targets.filter(t=>"+keep+").map(t=>")
          .replace("new_text:p.orders[i].trim()+'\\n'","new_text:p.orders[i].trim()+(p.expectedDocuments?' expected '+p.expectedDocuments[id].join(','):' first request')+'\\n'");
        writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n');
      }});
      const control=join(p.root,'..','control'); mkdirSync(control);
      const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
      const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
      put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
      put('intake.json',{kind:'change'}); put('scope.json',{'TASK-01':{read:[],write:['a.cjs'],snapshots:[],intentional_constraints:[]}});
      p.git('switch','-qc','feature/omitted-new-document'); ok(run('install-hooks'),'install-hooks');
      ok(run('begin',join(control,'orders.md')),'begin');
      const scan=run('intake','scan',control);
      const succeeded=scanned=>{
        assert.equal(scanned.code,2,scanned.out.slice(-600));
        const draft=JSON.parse(scanned.stdout), rows=draft.record.documents['TASK-01'];
        assert.equal(rows.length,1);
        assert.ok(rows[0].path.startsWith('docs/behavior/'),rows[0].path);
        assert.equal(Object.hasOwn(draft.record,'unchangedDocuments'),false);
        return rows[0];
      };
      if (mode==='second-request') {
        const row=succeeded(scan);
        assert.ok(row.new_text.includes(' expected '+row.path),'the second request names the path: '+JSON.stringify(row));
        continue;
      }
      assert.equal(scan.code,1,scan.out.slice(-600));
      const path=/기대 경로: (docs\/behavior\/[^\s,]+\.md)/u.exec(scan.out)?.[1];
      assert.ok(path,scan.out);
      const escaped=path.replace(/[./]/gu,'\\$&');
      assert.match(scan.out,new RegExp('빠진 경로: '+escaped,'u'));
      assert.match(scan.out,new RegExp('채울 수 없습니다 · '+escaped+' \\(새 문서','u'));
      assert.match(scan.out,/계속 빠지면 지시 원문에 그 문서의 경로와 쓸 내용을 적으세요.*다음: 정찰이 위 기대 경로마다 변경안을 한 번씩 내도록 지시문을 고치거나, 정찰기를 확인한 뒤 intake scan을 다시 실행하세요/su);
      // The second step, followed literally: the order names the document and what it says. A scout that then returns it succeeds.
      put('orders.md',text+'Document the behavior in '+path+': the value is one.\n');
      ok(run('begin',join(control,'orders.md')),'begin with the document named');
      assert.ok(succeeded(run('intake','scan',control)).path===path);
    }
  }
  { // A scout that omits one auto-assigned behavior document is asked once more with the expected paths; if it omits it again, the document is filled as unchanged and the user sees it.
    for (const mode of ['second-request','never']) {
      const text='1. Return one from a.cjs and one from b.cjs.\n';
      // The stand-in cannot write outside its sandbox: what it was told is carried in the text of the documents it returns.
      const p=project({order:text,config(c,root) {
        c.intakeScout.push('no-questions');
        const keep=mode==='never' ? 'k<targets.length-1' : 'p.documentsRetry||k<targets.length-1';
        c.intakeScout[2]=c.intakeScout[2].replace('targets.map(t=>',"targets.filter((t,k)=>"+keep+").map(t=>")
          .replace("new_text:p.orders[i].trim()+'\\n'","new_text:p.orders[i].trim()+(p.expectedDocuments?' expected '+p.expectedDocuments[id].join(','):' first request')+'\\n'")
          .replace('console.log(JSON.stringify({axes,',"if("+JSON.stringify(mode)+"==='never'&&p.documentTargets)Object.values(documents)[0].push({path:'stray.md',old_text:'x',new_text:'y'});console.log(JSON.stringify({axes,");
        writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n'); writeFileSync(join(root,'b.cjs'),'exports.value=()=>0;\n');
        // Registered documents that exist: a new file has no current text to leave unchanged.
        c.productDocuments=[{path:'a.md',governs:['a.cjs']},{path:'b.md',governs:['b.cjs']}];
        writeFileSync(join(root,'a.md'),'Value of a.\n'); writeFileSync(join(root,'b.md'),'Value of b.\n');
      }});
      const control=join(p.root,'..','control'); mkdirSync(control);
      const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
      const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
      put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
      put('intake.json',{kind:'change'}); put('scope.json',{'TASK-01':{read:[],write:['a.cjs','b.cjs'],snapshots:[],intentional_constraints:[]}});
      p.git('switch','-qc','feature/omitted-document'); ok(run('install-hooks'),'install-hooks');
      ok(run('begin',join(control,'orders.md')),'begin');
      const scan=run('intake','scan',control);
      assert.equal(scan.code,2,'waiting for the user, not refused · '+scan.out.slice(-400));
      const draft=JSON.parse(scan.stdout);
      const rows=draft.record.documents['TASK-01'];
      assert.equal(rows.length,2);
      // The second request named both expected paths.
      const expected=rows.map(row=>row.path).join(',');
      const waiting=(draft.warnings ?? []).join('\n');
      if (mode==='second-request') {
        assert.ok(rows.every(row=>row.new_text.includes(' expected '+expected)),'the scout is asked once more with the expected paths: '+JSON.stringify(rows));
        assert.equal(Object.hasOwn(draft.record,'unchangedDocuments'),false);
        assert.ok(rows.every(row=>row.old_text!==row.new_text));
        assert.doesNotMatch(waiting,/바뀌지 않음/u);
        continue;
      }
      assert.ok(rows[0].new_text.includes(' expected '+expected),'the second request is the one that was used');
      assert.deepEqual(draft.record.unchangedDocuments,{'TASK-01':[rows[1].path]});
      assert.equal(rows[1].old_text,rows[1].new_text); assert.notEqual(rows[0].old_text,rows[0].new_text);
      assert.match(waiting,/이 지시로 바뀌지 않음.*TASK-01: /su);
      assert.match(waiting,/버렸습니다 · stray\.md/u);
      put('reply.json',{digest:draft.digest,decision:{approveUnassumed:true}});
      const approved=JSON.parse(ok(run('intake','approve',join(control,'reply.json')),'approved').stdout);
      assert.deepEqual(approved.unchangedDocuments,draft.record.unchangedDocuments);
      assert.equal(approved.seal,createHash('sha256').update(JSON.stringify([approved.digest,approved.decisions,approved.documents,
        {unchangedDocuments:approved.unchangedDocuments}])).digest('hex'));
    }
  }
  { // An answer other than the default scouts the documents again: with a question and a filled document together, the command line
    // fills the same way, and a different filled list is shown and waited on again, never approved unseen.
    for (const mode of ['same','drift']) {
      const text='1. Return one from a.cjs and one from b.cjs.\n';
      const p=project({order:text,config(c,root) {
        const keep=mode==='drift' ? "p.phase==='documents'||k<targets.length-1" : 'k<targets.length-1';
        c.intakeScout[2]=c.intakeScout[2].replace('targets.map(t=>',"targets.filter((t,k)=>"+keep+").map(t=>");
        writeFileSync(join(root,'a.cjs'),'exports.value=()=>0;\n'); writeFileSync(join(root,'b.cjs'),'exports.value=()=>0;\n');
        c.productDocuments=[{path:'a.md',governs:['a.cjs']},{path:'b.md',governs:['b.cjs']}];
        writeFileSync(join(root,'a.md'),'Value of a.\n'); writeFileSync(join(root,'b.md'),'Value of b.\n');
      }});
      const control=join(p.root,'..','control'); mkdirSync(control);
      const put=(n,v)=>writeFileSync(join(control,n),typeof v==='string'?v:JSON.stringify(v));
      const run=(action,...a)=>{ const r=spawnSync(process.execPath,[bin,action,p.root,...a],{cwd:p.root,env,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
      put('orders.md',text); put('gost.json',{version:1,method_locks:[],forbidden_shortcuts:[],protected_paths:['contract.md'],visual_tokens:{}}); put('basis.json',{contract:'contract.md'});
      put('intake.json',{kind:'change'}); put('scope.json',{'TASK-01':{read:[],write:['a.cjs','b.cjs'],snapshots:[],intentional_constraints:[]}});
      p.git('switch','-qc','feature/answered-document'); ok(run('install-hooks'),'install-hooks');
      ok(run('begin',join(control,'orders.md')),'begin');
      const scan=run('intake','scan',control);
      assert.equal(scan.code,2,scan.out.slice(-400));
      const draft=JSON.parse(scan.stdout);
      assert.deepEqual(draft.record.draft.questions.map(q=>q.id),['Q1']);
      assert.deepEqual(draft.record.unchangedDocuments,{'TASK-01':['b.md']});
      put('reply.json',{digest:draft.digest,decision:{answers:{Q1:'B'}}});
      const answered=run('intake','approve',join(control,'reply.json'));
      if (mode==='same') {
        assert.equal(answered.code,0,'the non-default answer is approved: '+answered.out.slice(-600));
        const approved=JSON.parse(answered.stdout);
        assert.equal(approved.status,'approved');
        assert.equal(approved.decisions[0].selection,'B');
        assert.deepEqual(approved.unchangedDocuments,{'TASK-01':['b.md']});
        continue;
      }
      // The scout now documents b.md: the list the user saw is gone, so the new draft is shown and asks for another approval.
      assert.equal(answered.code,2,answered.out.slice(-600));
      const again=JSON.parse(answered.stdout);
      assert.equal(again.status,'pending'); assert.equal(again.reason,'AMENDMENT_RESCOUTED');
      assert.equal(Object.hasOwn(again.record,'unchangedDocuments'),false);
      // The output says which document the user saw as unchanged and the re-scout now rewrites.
      assert.ok((again.warnings ?? []).some(line=>/이제 정찰이 쓴 변경안으로 바뀝니다 · TASK-01: b\.md/u.test(line)),'the rescouted pending output names b.md: '+JSON.stringify(again.warnings));
      assert.ok(again.record.documents['TASK-01'].every(row=>row.old_text!==row.new_text));
      put('reply.json',{digest:again.digest,decision:{answers:{Q1:'B'}}});
      const sealed=JSON.parse(ok(run('intake','approve',join(control,'reply.json')),'approved after seeing the new list').stdout);
      assert.equal(sealed.status,'approved'); assert.equal(Object.hasOwn(sealed,'unchangedDocuments'),false);
    }
  }
  const hash=text=>createHash('sha256').update(text).digest('hex');
  // The worker instruction without the 0.14.1 sentence about answering with no change (the sentence made empty answers).
  const oldWorker='d56382924c07cf50b9effe0f763a9c06e73351a7f4982b9e051c6e920b0a9d25';
  for (const [read,guarded] of [[['NOTES.md'],false],[['AGENTS.md','behavior.test.cjs','docs/guide.md'],true]]) {
    const f=intakeFixture({mode:guarded?'guarded':'read',read,guarded,second:!guarded});
    const items=read.map(path=>({path,kind:path.endsWith('.cjs') ? 'test' : 'document',
      ...(guarded && path.endsWith('.md') ? {protected:true} : {})}));
    assert.deepEqual(f.draft.record.readOpenings,{'TASK-01':items});
    for (const fields of [{},{openRead:['other.md']},{open:read}])
      f.refused(fields,/닫힌 경로를 읽기 전용으로 여는 사용자 승인이 필요합니다/u);
    assert.ok(f.approve({}).out.includes(JSON.stringify({openRead:read})));
    f.refused({openRead:read,open:read},/열 경로가 없는 예심입니다/u);
    f.refused({openRead:read,actions:{}},/선택할 행위가 없는 예심입니다/u);
    f.refused({openRead:read,actions:{K1:'as-written'}},/선택할 행위가 없는 예심입니다/u);
    const {approved,ledger}=f.stage({openRead:read});
    assert.deepEqual(approved.openRead,read);
    assert.deepEqual(JSON.parse(readFileSync(f.record(ledger.inputRevision,'read-openings.json'))),{'TASK-01':items});
    assert.equal(f.value('execute').status,'done');
    const [task,second]=f.value('gosplan','status').tasks;
    assert.deepEqual(JSON.parse(f.sealed(task,'opened-read.json')),read);
    const calls=f.calls();
    const worker=calls.find(({q})=>q.files && q.id===task.id);
    for (const path of read) assert.match(worker.q.files[path].text,path==='AGENTS.md' ? /lubyanka-managed/u : /fixture body/u);
    const audit=calls.find(({q})=>q.diff && q.id===task.id);
    assert.deepEqual(audit.q.opened_read,read);
    assert.equal(audit.q.opened,undefined);
    assert.match(audit.prompt,/opened_read paths were read-only.*as CHEAT/u);
    const tool=calls.find(({q})=>q.id===(second ?? task).id && q.exchanges?.length);
    assert.deepEqual(tool.q.exchanges[0].results,[{error:'ENOENT'}]);
    if (second) {
      assert.deepEqual(Object.keys(second.lockHashes).sort(),[
        'baseline.json','checks.json','clarified_axioms.json','gost.json','interface-handoff.json','orders.md','product-documents.json',
        'protected_hashes.json','raw_order.txt','retry-budget.json','scope.json','worker-limits.json']);
      const workers=calls.filter(({q})=>q.files && q.id===second.id);
      assert.ok(workers.every(({q})=>q.files['NOTES.md']===undefined));
      const auditor=calls.find(({q})=>q.diff && q.id===second.id);
      assert.equal(auditor.q.opened_read,undefined);
      assert.equal(hash(workers[0].prompt),oldWorker);
      assert.equal(hash(auditor.prompt.replace('Example format: '+auditor.q.measurements.paths[0]+':1','Example format: <path>:1')),
        '1ecf9db972e90a6f199917be2954554b9eef299b38bce837d3d5d3ed7ebd2cde');
      assert.deepEqual(Object.keys(f.next().record).sort(),[
        'documents','draft','extraction','head','inputs','mapped','rawHash','scopeValidation','task']);
    }
  }
  const action={id:'K1',quote:'실행 결과를 확인하세요.',act:'Run the smoke check',check:'verify:smoke'};
  for (const mode of ['check','fake','abort','overclassified','intersection']) {
    const check=mode==='check' || mode==='fake';
    const scout=mode==='intersection' ? {...action,quote:action.quote+'\n2. Set y.cjs',check:'checks:metrics'} :
      mode==='overclassified' ? {...action,quote:'Set x.cjs to value 1.',check:'verify:missing'} : action;
    const f=intakeFixture({mode,actions:[scout],second:mode==='intersection'});
    const [row]=f.draft.record.actions;
    if (mode==='intersection') {
      assert.deepEqual(row.tasks,['TASK-01','TASK-02']);
      assert.deepEqual(row.checks,['checks:build','checks:oracle','verify:smoke']);
      assert.equal(row.proposed,undefined);
      assert.equal(JSON.parse(ok(f.approve({actions:{K1:'as-written'}}),'accept intersection').stdout).status,'approved');
      continue;
    }
    assert.deepEqual(row.tasks,['TASK-01']);
    assert.equal(row.proposed,mode==='overclassified' ? undefined : 'verify:smoke');
    if (mode==='check') for (const fields of [{},{actions:{}},{actions:{K1:{check:'verify:missing'}}},{actions:{K1:'as-written',K2:'as-written'}},
      {decision:{approveDefaults:true}},{decision:{approveUnassumed:true}}])
      f.refused(fields,/파일 편집으로 이룰 수 없는 행위마다 사용자의 선택이 필요합니다.*verify:smoke.*통합 브랜치에 먼저 반영한 뒤 새로 착수하세요/u);
    const actions={K1:check ? {check:'verify:smoke'} : 'as-written'};
    const {approved,ledger}=f.stage({actions});
    assert.deepEqual(approved.actions,actions);
    // The choice is part of the approval: another choice after it is refused.
    const other=check ? {K1:'as-written'} : {K1:{check:'verify:smoke'}};
    assert.equal(f.approve({actions:other}).code,1);
    const actionRecord={id:'K1',quote:scout.quote,act:scout.act,...(check ? {choice:'check',check:'verify:smoke'} : {choice:'as-written'})};
    const input=f.record(ledger.inputRevision,'clarified_axioms.json');
    const clarified=JSON.parse(readFileSync(input));
    assert.deepEqual(clarified.actions,[actionRecord]);
    const missing={...clarified,actions:[{...actionRecord,check:'verify:missing'}]};
    if (mode==='check') {
      // Supply an internally consistent input digest with a stale check name to reach dispatch's own check.
      const bytes=JSON.stringify(missing);
      const digests={...ledger.digests,'clarified_axioms.json':hash(bytes)};
      withChangedFile(input,bytes,()=>withChangedFile(f.record(ledger.revision,'ledger.json'),
        JSON.stringify({...ledger,digests}),()=>{
          const refused=f.run('gosplan','dispatch');
          assert.equal(refused.code,1,refused.out);
          assert.match(refused.out,/행위에 묶인 검사가 봉인한 정책·검사에 없습니다 · K1 · verify:missing/u);
        }));
    }
    f.value('gosplan','dispatch');
    const [task]=f.value('gosplan','status').tasks;
    assert.deepEqual(JSON.parse(f.sealed(task,'clarified_axioms.json')).actions,[actionRecord]);
    assert.deepEqual(f.sealed(task,'raw_order.txt'),Buffer.from(f.first));
    f.value('worker','run');
    const worker=f.calls().find(({q})=>q.files);
    assert.deepEqual(worker.q.clarified_axioms.actions,[actionRecord]);
    assert.equal(worker.q.raw_order,f.first);
    if (check) {
      assert.match(worker.prompt,/Do not perform, simulate or ABORT because of those actions/u);
      // Only an as-written action makes the action ID a coordinate.
      assert.match(worker.prompt,/path:line or axiom ID/u);
      assert.doesNotMatch(worker.prompt,/action ID/u);
    }
    else {
      assert.match(worker.prompt,/path:line, axiom ID or action ID/u);
      assert.equal(hash(worker.prompt.replace('path:line, axiom ID or action ID','path:line or axiom ID')),oldWorker);
    }
    if (mode==='fake' || mode==='abort') {
      const retry=f.run('retry'); assert.ok([0,2].includes(retry.code),retry.out);
      const [current]=f.value('gosplan','status').tasks;
      const reviewed=JSON.parse(readFileSync(f.record(current.abortReviews[0].revision,'abort-review.json'))).results[0];
      const auditor=f.calls().find(({q})=>q.claim);
      if (mode==='fake') {
        assert.equal(reviewed.verdict,'FAKE_ABORT');
        assert.equal(reviewed.evidence,'사용자가 검사 verify:smoke에 묶은 행위입니다');
        assert.equal(auditor,undefined);
      } else {
        assert.deepEqual(auditor.q.coordinate,{action:actionRecord});
        assert.deepEqual(auditor.q.axioms.actions,[actionRecord]);
        assert.equal(reviewed.verdict,'VALID_ABORT');
        assert.equal(current.state,'QUARANTINED');
        assert.equal(current.halt_proof.reason,'VALID_ABORT');
      }
    } else {
      if (mode==='check') {
        const packageDir=dirname(realpathSync(bin));
        const {lockedPacket}=await import(pathToFileURL(join(packageDir,'worker.mjs')));
        const {inspect}=await import(pathToFileURL(join(packageDir,'voenpred.mjs')));
        const [worked]=f.value('gosplan','status').tasks;
        const locked=await lockedPacket(f.root,worked);
        const incomplete={...clarified,actions:[actionRecord,{...actionRecord,id:'K2',check:'checks:metrics'}]};
        const report=inspect(f.root,worked,worked.worker.candidates[0],{...locked,'clarified_axioms.json':incomplete});
        assert.equal(report.verdict,'REJECT',JSON.stringify(report));
        assert.equal(report.stage,'VERIFY');
        assert.equal(report.faultCode,'ACTION_CHECK_MISSING');
        assert.deepEqual(report.observations.actions.map(({id})=>id),['K1']);
      }
      assert.equal(f.value('execute').status,'done');
      const auditor=f.calls().find(({q})=>q.diff);
      assert.match(auditor.prompt,/named check observation.*MISSING_REQ/u);
      assert.deepEqual(auditor.q.measurements.actions,check ? [{id:'K1',check:'verify:smoke',
        observation:{id:'smoke',exit_code:0,summary:''}}] : undefined);
    }
  }
  // A list that begins its lines with numbers is read as one task per line; the refusal says what was read.
  {
    const f=carryFixture({kind:'plain'});
    f.put('orders.md',[1,2,3,4].map(n=>n+'. Set x.cjs to value '+n+'.').join('\n')+'\n');
    f.begin();
    const refused=f.run('intake','scan',f.control);
    assert.notEqual(refused.code,0,refused.out);
    assert.ok(refused.out.includes('지시에서 읽은 과업 TASK-01, TASK-02, TASK-03, TASK-04'),refused.out);
    assert.ok(refused.out.includes('scope.json의 과업 TASK-01 '),refused.out);
  }
  console.log('Intake: task-local read openings, sealed action choices, candidate observations and independent abort handling.');
}

// The intake of one order and the user's approval carry into a new begin when nothing the draft read has changed.
// A replacement keeps a finished task only when its approved read openings and action choices are the ones it was done with.
async function testSettingsSource() {
  const blob=(f,commit)=>f.git('rev-parse',commit+':lubyanka.json').out;
  const hide=root=>{
    const path=join(root,'lubyanka.json'), c=JSON.parse(readFileSync(path));
    c.containment={...c.containment,hidden_paths:['secret.cjs']}; writeFileSync(path,JSON.stringify(c));
  };
  { // A branch cut before the integration branch changed its settings is refused where the order starts.
    const f=intakeFixture({mode:'ok',advance:hide,stale:true,secret:true});
    const refused=f.run('begin',join(f.control,'orders.md'));
    assert.equal(refused.code,1,refused.out);
    // A branch behind the tip is told to move first (the behind refusal precedes the settings refusal).
    assert.match(refused.out,/통합 브랜치 develop의 끝보다 1커밋 뒤에 있습니다/u);
  }
  // The settings drift between prepare and dispatch.
  const f=intakeFixture({mode:'secret',secret:true,tracked:true});
  const {ledger}=f.stage();
  const tip=f.git('rev-parse','develop').out;
  // The settings sealed in the ledger are the integration baseline's.
  assert.equal(ledger.settings.commit,tip);
  assert.equal(ledger.settings.files['lubyanka.json'],blob(f,'develop'));
  advanceIntegration(f.p,f.remote,(clone,git)=>{ hide(clone); git('commit','-qam','Hide a path'); });
  ok(f.git('switch','-q','feature/intake'),'back');
  const stopped=f.run('gosplan','dispatch');
  assert.equal(stopped.code,1,stopped.out);
  assert.match(stopped.out,/통합 브랜치의 설정이 이 지시를 발령한 뒤 바뀌었습니다 · lubyanka\.json\(containment\)/u);
  assert.equal(f.value('gosplan','status').tasks[0].state,'PENDING');
  // An order the earlier version started has no seal: it continues with a warning, and its worker space stays
  // where that version built it, at the commit the order started from, not at the integration tip it recorded.
  const status=f.value('gosplan','status'), {settings:_,...legacy}=status;
  const path=f.record(status.revision,'ledger.json');
  // The status output carries no stamp: the file written from it is unstamped and has no `settings`, as 0.14.7 left it.
  const {stamp}=await import(pathToFileURL(join(dirname(realpathSync(bin)),'src/core/shared/formats.mjs')).href);
  // The same ledger with a stamp of this version and no `settings` is a new ledger that lost its seal: refused, not an older one.
  withChangedFile(path,JSON.stringify(stamp('ledger',{...legacy,integrationHead:f.git('rev-parse','develop').out})),()=>{
    const damaged=f.run('gosplan','dispatch');
    assert.equal(damaged.code,1,damaged.out);
    assert.match(damaged.out,/설정 봉인\(settings\)이 없습니다 · 원인: .*훼손/u);
    assert.equal(f.value('gosplan','status').tasks[0].state,'PENDING');
  });
  // Listed in the inventory by the first run that finds it unstamped and without `settings`, the same ledger is the older one.
  asReleasedState(f.root);
  withChangedFile(path,JSON.stringify({...legacy,integrationHead:f.git('rev-parse','develop').out}),()=>{
    const result=f.value('gosplan','dispatch');
    assert.match(result.warning,/설정이 달라도 이어 갑니다 · lubyanka\.json/u);
    f.value('worker','run');
    const results=f.calls().flatMap(({q})=>q.exchanges ?? []).flatMap(row=>row.results);
    assert.deepEqual(results,[{value:{text:'exports.key=1;\n'}}],'the worker space stays where the order was opened: the base commit it started from');
    // `execute` carries the warning of its stages (here the settlement) into its own output, once.
    const executed=f.run('execute');
    const out=JSON.parse(executed.stdout);
    assert.ok(Array.isArray(out.warnings) && out.warnings.length>0,executed.out);
    assert.equal(new Set(out.warnings).size,out.warnings.length,'a warning is not repeated');
    assert.match(out.warnings.join('\n'),/설정이 달라도 이어 갑니다 · lubyanka\.json/u,executed.out);
  });
  console.log('Settings: one integration baseline sets the worker space; a sealed order is refused, an earlier order continues with a warning.');
}

async function testPolicyPin() {
  const f=intakeFixture({mode:'ok'});
  const pin=join(f.root,'.git','lubyanka','policy-pin.json');
  const first=JSON.parse(readFileSync(pin));
  assert.equal(f.draft.record.policy.pinned,'new');
  f.stage();
  assert.equal(JSON.parse(readFileSync(pin)).policy,first.policy);
  // The same instruction folder is not asked about again; a changed policy needs the token.
  const policy=JSON.parse(readFileSync(join(f.control,'gost.json')));
  f.put('gost.json',{...policy,forbidden_shortcuts:['skip-the-check']});
  const draft=f.next();
  assert.equal(draft.record.policy.pinned,'changed');
  const token=draft.record.policy.digest.slice(0,12);
  const answer=fields=>{ f.put('reply.json',{digest:draft.digest,decision:{approveDefaults:true},...fields}); return f.run('intake','approve',join(f.control,'reply.json')); };
  for (const fields of [{},{policy:'0'.repeat(12)}]) {
    const refused=answer(fields);
    assert.equal(refused.code,1,refused.out);
    assert.match(refused.out,/지시 폴더의 정책 변경을 승인하는 토큰이 필요합니다/u);
    assert.equal(JSON.parse(readFileSync(pin)).policy,first.policy);
  }
  const approved=JSON.parse(ok(answer({policy:token}),'approve the policy change').stdout);
  assert.equal(approved.policyApproved,token);
  assert.notEqual(JSON.parse(readFileSync(pin)).policy,first.policy);
  console.log('Policy pin: the instruction folder policy of an earlier order is pinned; a change is sealed only with its token.');
}

async function testReplaceChanges() {
  const action={id:'K1',quote:'실행 결과를 확인하세요.',act:'Run the smoke check',check:'verify:smoke'};
  for (const variant of ['kept','read','actions']) {
    const f=intakeFixture({mode:'held',second:true,actions:variant==='actions' ? [action] : []});
    const old=f.stage(variant==='actions' ? {actions:{K1:'as-written'}} : {});
    const held=f.run('execute');
    assert.equal(held.code,2,held.out);
    const before=f.value('gosplan','status');
    assert.deepEqual(before.tasks.map(task=>task.state),['DONE','QUARANTINED'],variant);
    const order=f.first+'2. Set y.cjs to value 2.\n';
    f.put('orders.md',order);
    f.put('scope.json',{'TASK-01':f.scope('x.cjs',variant==='read' ? ['NOTES.md'] : []),'TASK-02':f.scope('y.cjs')});
    const begun=f.begin();
    const scanned=f.run('intake','scan',f.control);
    assert.equal(scanned.code,2,scanned.out);
    const draft=JSON.parse(scanned.stdout);
    const fields=variant==='read' ? {openRead:['NOTES.md']} : variant==='actions' ? {actions:{K1:{check:'verify:smoke'}}} : {};
    f.put('reply.json',{digest:draft.digest,decision:{approveDefaults:true},...fields});
    ok(f.run('intake','approve',join(f.control,'reply.json')),'approve the replacement');
    const quote=begun.selfCritique[0].content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:begun.instruction,decisions:[{id:'CONTRACT',path:begun.selfCritique[0].path,quote,
      decision:'Read contract.md',reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    f.value('plan',join(f.control,'plan.json')); f.value('verify','plan');
    const replaced=f.value('gosplan','replace',f.control);
    assert.equal(replaced.supersedes,before.campaign,variant);
    if (variant==='kept') {
      assert.equal(replaced.tasks[0].state,'DONE'); assert.deepEqual(replaced.carry.ids,['TASK-01']);
      assert.equal(replaced.tasks[0].merged,before.tasks[0].merged);
      continue;
    }
    // The finished task was done under other openings or another choice: it is issued again.
    assert.equal(replaced.tasks[0].state,'PENDING',variant); assert.equal(replaced.carry,undefined,variant);
    assert.equal(replaced.tasks[1].state,'PENDING',variant);
    f.value('gosplan','dispatch');
    const [task]=f.value('gosplan','status').tasks;
    assert.equal(task.state,'IN_PROGRESS',variant);
    if (variant==='read') {
      assert.deepEqual(JSON.parse(readFileSync(f.record(replaced.inputRevision,'read-openings.json'))),
        {'TASK-01':[{path:'NOTES.md',kind:'document'}]});
      assert.deepEqual(JSON.parse(f.sealed(task,'opened-read.json')),['NOTES.md']);
    } else {
      const choice={id:'K1',quote:action.quote,act:action.act,choice:'check',check:'verify:smoke'};
      assert.deepEqual(JSON.parse(readFileSync(f.record(replaced.inputRevision,'clarified_axioms.json'))).actions,[choice]);
      assert.deepEqual(JSON.parse(f.sealed(task,'clarified_axioms.json')).actions,[choice]);
    }
  }
  console.log('Replacement: a finished task is kept only under the same read openings and action choices.');
}

function carryFixture({kind='amend',special=false,acting=false,reply,seed,audit}={}) {
  const read=kind==='amend' && !special ? ['x.cjs'] : [];
  const lead='Read the project guide before editing.\n# 프로젝트 지침';
  const order=kind==='plain' ? '1. Set x.cjs to value 1.\n' : special ? '1. Set x.cjs to value 1. 실행 결과를 확인하세요.\n' :
    '1. Insert this block at the top of AGENTS.md.'+(acting ? ' 실행 결과를 확인하세요.' : '')+'\n\n'+lead+'\n';
  // The policy of the plain order stays beside the orders, as an older host kept it.
  const policy=kind==='plain' ? {version:1,method_locks:[],forbidden_shortcuts:[],visual_tokens:{},protected_paths:['contract.md']} :
    {version:3,method_locks:[],protected_paths:[],ssot_docs:[],forbidden_patterns:[],
      verify_commands:[{id:'smoke',cmd:['node','--check','x.cjs'],timeout_ms:10000,required:true}]};
  const action={id:'K1',quote:'실행 결과를 확인하세요.',act:'Run the smoke check',check:null};
  const p=project({order,config(c,root){
    mkdirSync(join(root,'docs'));
    for (const file of ['NOTES.md','docs/guide.md','other.md']) writeFileSync(join(root,file),file+' fixture body\n');
    writeFileSync(join(root,'x.cjs'),'exports.value=()=>0;\n');
    if (seed) { mkdirSync(join(root,'docs','behavior')); writeFileSync(join(root,'docs','behavior',seed),order); }
    if (kind!=='plain') writeFileSync(join(root,'gost.json'),JSON.stringify(policy));
    writeFileSync(join(root,'accepted-orders.json'),JSON.stringify([order]));
    // The wording of the question changes on every call, so a draft that was not scouted again is the same draft.
    c.intakeScout=[...c.intakeScout.slice(0,2),c.intakeScout[2].replace("prompt:'Acceptance evidence?'","prompt:'Acceptance evidence? '+Date.now()+'-'+Math.random()")
      .replace("old_text:t.current,new_text:p.orders[i].trim()+'\\n'",
        "old_text:t.amend==='agents'?'# 프로젝트 지침':t.current,new_text:t.amend==='agents'?"+JSON.stringify(lead)+":p.orders[i].trim()+'\\n'")
      .replace('console.log(JSON.stringify({axes,','console.log(JSON.stringify({axes,'+(special || acting ? '...{actions:'+JSON.stringify([action])+'},' : '')),
      ...(special ? ['no-questions'] : [])];
  }});
  const side=dirname(p.root), control=join(side,'control'), providers=join(side,'providers');
  mkdirSync(control); mkdirSync(providers);
  const shim='#!'+process.execPath+String.raw`
const fs=require('node:fs'),path=require('node:path');
const raw=fs.readFileSync(0,'utf8'), m='without Markdown. Do not invoke tools.\n';
const q=JSON.parse(raw.slice(raw.indexOf(m)+m.length)), doc=q.product_documents?.find(d=>d.amend);
const file=doc?.path ?? q.scope.write[0];
const named=path.basename(process.argv[1]);
const r=q.diff ? {verdict:'PASS',category:'NONE',evidence:file+':1 - Reviewed.'}
  : {status:'PROPOSED',changes:doc ? [] : [{path:'x.cjs',text:'exports.value=()=>1;\n'}],dissent:''};
if(!q.diff && (REPLY)!==undefined)r.changes=(REPLY);
if(q.diff && (AUDIT)!==undefined)Object.assign(r,AUDIT);
if(named==='claude')console.log(JSON.stringify({subtype:'success',result:JSON.stringify(r)}));
else{fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],JSON.stringify(r));console.log('{"type":"turn.completed"}');}
`.replaceAll('REPLY',reply ?? 'undefined').replaceAll('AUDIT',audit ?? 'undefined');
  for (const name of ['codex','claude']) writeFileSync(join(providers,name),shim,{mode:0o755});
  const e={...env,PATH:providers+':'+env.PATH};
  const run=(action,...args)=>{
    const r=spawnSync(process.execPath,[bin,action,p.root,...args],{cwd:p.root,env:e,encoding:'utf8'});
    return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''};
  };
  const value=(action,...args)=>JSON.parse(ok(run(action,...args),action).stdout);
  const put=(name,v)=>writeFileSync(join(control,name),typeof v==='string' ? v : JSON.stringify(v));
  const scope=(extraRead=read,write=special ? ['x.cjs','NOTES.md'] : kind==='amend' ? ['AGENTS.md'] : ['x.cjs'])=>
    ({'TASK-01':{read:extraRead,write,snapshots:[],intentional_constraints:[]}});
  const file='x.cjs';
  const checks={image:'native',build:['node','--check',file],oracle:{command:['node','-e','console.log(JSON.stringify({value:require("./'+file+'").value()}))'],expected:{value:1}}};
  put('orders.md',order); put('gost.json',policy); put('basis.json',{contract:'contract.md'}); put('intake.json',{kind:'change'});
  put('scope.json',scope(special ? ['docs/guide.md'] : read));
  if (kind==='plain') put('checks.json',{'TASK-01':checks});
  const remote=trackIntegration(p);
  ok(p.git('switch','-qc','feature/carry'),'branch'); ok(run('install-hooks'),'hooks');
  const begin=()=>value('begin',join(control,'orders.md'));
  const scan=()=>{ const r=run('intake','scan',control); assert.ok([0,2].includes(r.code),r.out); return {code:r.code,...JSON.parse(r.stdout)}; };
  const approve=(draft,fields={})=>{
    put('reply.json',{digest:draft.digest,decision:{approveDefaults:true},...fields});
    return JSON.parse(ok(run('intake','approve',join(control,'reply.json')),'approve').stdout);
  };
  const tokens=draft=>Object.values(draft.record.amendments ?? {}).flat().map(row=>row.path+'@'+row.sha256.slice(0,16));
  const head=()=>p.git('rev-parse','HEAD').out;
  // The host moves the integration branch and makes the work branch again at the new tip.
  const restart=change=>{
    advanceIntegration(p,remote,change);
    ok(p.git('branch','-qD','feature/carry'),'delete the work branch');
    ok(p.git('switch','-qc','feature/carry','develop'),'make the work branch again');
  };
  const archives=()=>{
    const folder=join(p.root,'.git','lubyanka','intake-carry');
    return existsSync(folder) ? readdirSync(folder) : [];
  };
  return {p,order,run,value,put,scope,begin,scan,approve,tokens,head,restart,archives,control,policy,action,
    state:()=>JSON.parse(readFileSync(join(p.root,'.git','lubyanka','task.json'))),
    record:(rev,...names)=>join(p.root,'.git','lubyanka','gosplan',String(rev).padStart(12,'0'),...names)};
}

async function testCarry() {
  const unrelated=(clone,git)=>{ appendFileSync(join(clone,'other.md'),'Unrelated change.\n'); git('commit','-qam','Change an unrelated file'); };
  const questions=draft=>draft.record.draft.questions.map(q=>q.prompt);
  // 1. An approved amendment order is carried over a begin after an unrelated commit.
  for (const kind of ['amend','plain']) {
    const f=carryFixture({kind});
    const first=f.begin(), headBefore=f.head(), draft=f.scan();
    assert.equal(draft.code,2); assert.equal(draft.carried,undefined);
    const T=f.tokens(draft);
    assert.equal(T.length,kind==='amend' ? 1 : 0);
    const approved=f.approve(draft,T.length ? {amend:T} : {});
    assert.deepEqual(f.archives().length,1);
    f.restart(unrelated);
    const headAfter=f.head();
    assert.notEqual(headAfter,headBefore);
    const second=f.begin();
    assert.notEqual(second.task,first.task);
    const carried=f.scan();
    assert.equal(carried.code,0); assert.equal(carried.status,'approved');
    assert.deepEqual(carried.carried,{task:first.task,head:headBefore,status:'approved'});
    assert.deepEqual(questions(carried),questions(draft));
    assert.deepEqual(f.tokens(carried),T);
    assert.deepEqual(carried.amend,approved.amend);
    assert.equal(carried.record.task,second.task); assert.equal(carried.record.head,headAfter);
    assert.deepEqual({...carried.record,task:first.task,head:headBefore},draft.record);
    assert.notEqual(carried.digest,draft.digest);
    assert.notEqual(carried.seal,approved.seal);
    // The same scan again answers from the task state.
    assert.deepEqual(f.scan(),carried);
    const critique=second.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:second.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    const ledger=f.value('gosplan','prepare',f.control);
    const clarified=JSON.parse(readFileSync(f.record(ledger.inputRevision,'clarified_axioms.json')));
    assert.deepEqual(clarified.carried,carried.carried);
    assert.equal(clarified.seal,carried.seal);
    if (kind==='plain') assert.equal(f.value('execute').status,'done');
  }
  // 2. A draft that only waited is carried as a draft. One approval seals it.
  {
    const f=carryFixture({});
    const first=f.begin(), draft=f.scan(), T=f.tokens(draft);
    f.restart(unrelated);
    f.begin();
    const again=f.scan();
    assert.equal(again.code,2); assert.equal(again.status,'pending');
    assert.deepEqual(again.carried,{task:first.task,head:draft.record.head,status:'pending'});
    assert.deepEqual(questions(again),questions(draft));
    assert.deepEqual(f.tokens(again),T);
    const sealed=f.approve(again,{amend:T});
    assert.equal(sealed.status,'approved'); assert.deepEqual(sealed.amend,T);
    assert.deepEqual(sealed.carried,again.carried);
  }
  // 3. What the draft read, or what the user was shown, changed: the scout is called again and the user is asked again.
  const refusals={
    'a file is added':{change:(clone,git)=>{ writeFileSync(join(clone,'added.md'),'new\n'); git('add','added.md'); git('commit','-qm','Add a file'); }},
    'a file in the read scope changes':{change:(clone,git)=>{ appendFileSync(join(clone,'x.cjs'),'// changed\n'); git('commit','-qam','Change a read file'); }},
    'gost.json changes':{change:(clone,git)=>{ writeFileSync(join(clone,'gost.json'),JSON.stringify(carryFixture.policy,null,1)); git('commit','-qam','Change the policy'); },
      after:f=>f.put('gost.json',JSON.stringify(f.policy,null,1))},
    'lubyanka.json changes':{change:(clone,git)=>{ const path=join(clone,'lubyanka.json'); writeFileSync(path,JSON.stringify(JSON.parse(readFileSync(path)),null,1)); git('commit','-qam','Reformat the configuration'); }},
    'the amendment target changes':{change:(clone,git)=>{ appendFileSync(join(clone,'AGENTS.md'),'Another rule.\n'); git('commit','-qam','Change the target'); }},
    'the control scope changes':{after:f=>f.put('scope.json',f.scope([]))},
    'the earlier task was cancelled':{cancel:true,change:unrelated},
  };
  for (const [name,{change,after,cancel}] of Object.entries(refusals)) {
    const f=carryFixture({});
    if (name==='gost.json changes') carryFixture.policy=f.policy;
    const first=f.begin(), draft=f.scan(), T=f.tokens(draft);
    f.approve(draft,{amend:T});
    if (cancel) {
      const {recordCancellation}=await import(join(dirname(realpathSync(bin)),'src','core','control','halt.mjs'));
      await recordCancellation(f.p.root,{status:'cancelled',task:first.task,session:'a'.repeat(64),reason:'The order was withdrawn.'});
    }
    if (change) f.restart(change);
    after?.(f);
    f.begin();
    const rescouted=f.scan();
    assert.equal(rescouted.code,2,name); assert.equal(rescouted.status,'pending',name);
    assert.equal(rescouted.carried,undefined,name);
    assert.notDeepEqual(questions(rescouted),questions(draft),name);
  }
  // 4. The same head, a new begin: the approval is carried.
  {
    const f=carryFixture({});
    const first=f.begin(), draft=f.scan(), T=f.tokens(draft);
    f.approve(draft,{amend:T});
    const head=f.head();
    f.begin();
    const carried=f.scan();
    assert.equal(carried.code,0); assert.equal(carried.status,'approved');
    assert.deepEqual(carried.carried,{task:first.task,head,status:'approved'});
    assert.deepEqual(questions(carried),questions(draft));
  }
  // 5. Write and read openings, NO_ASSUMPTIONS and action choices are carried with the approval.
  {
    const f=carryFixture({special:true});
    const first=f.begin(), draft=f.scan();
    assert.equal(draft.reason,'NO_ASSUMPTIONS');
    const fields={decision:{approveUnassumed:true},open:['NOTES.md'],openRead:['docs/guide.md'],actions:{K1:'as-written'}};
    const approved=f.approve(draft,fields);
    f.restart(unrelated);
    f.begin();
    const carried=f.scan();
    assert.equal(carried.code,0); assert.equal(carried.status,'approved');
    for (const key of ['open','openRead','actions','decisions','reason']) assert.deepEqual(carried[key],approved[key],key);
    assert.equal(carried.carried.task,first.task);
  }
  // 6. Without an archive the draft record has no new key, and an archive is only a file next to the task state.
  {
    const f=carryFixture({kind:'plain'});
    f.begin();
    const draft=f.scan();
    // The first policy of an instruction folder is pinned, and the draft says so: the one key a draft gained.
    assert.deepEqual(Object.keys(draft.record).sort(),['documents','draft','extraction','head','inputs','mapped','policy','rawHash','scopeValidation','task']);
    assert.equal(draft.record.policy.pinned,'new');
    assert.deepEqual(Object.keys(draft).filter(key=>key!=='code').sort(),['digest','record','status']);
    assert.equal(createHash('sha256').update(JSON.stringify(draft.record)).digest('hex'),draft.digest);
    assert.equal(f.archives().length,1);
  }
  // 7. An approval that does not pass the approve step again on the new record is not carried, and neither is its draft:
  // the order is scouted again and asked again.
  {
    const f=carryFixture({});
    const first=f.begin(), draft=f.scan(), T=f.tokens(draft);
    f.approve(draft,{amend:T});
    const folder=join(f.p.root,'.git','lubyanka','intake-carry'), [name]=readdirSync(folder);
    const archive=JSON.parse(readFileSync(join(folder,name)));
    writeFileSync(join(folder,name),JSON.stringify({...archive,approval:{...archive.approval,amend:['AGENTS.md@0000000000000000']}}));
    f.begin();
    const waiting=f.scan();
    assert.equal(waiting.code,2); assert.equal(waiting.status,'pending');
    assert.equal(waiting.carried,undefined);
    assert.notDeepEqual(questions(waiting),questions(draft));
    assert.equal(waiting.seal,undefined);
    assert.notEqual(first.task,f.state().task);
    const kept=JSON.parse(readFileSync(join(folder,name)));
    assert.equal(kept.status,'pending'); assert.equal(kept.approval,undefined);
  }
  // 8. A rescouted amendment keeps the action choices already given: another choice with the new token is refused.
  {
    const f=carryFixture({acting:true});
    f.begin();
    const draft=f.scan(), T=f.tokens(draft);
    assert.equal(draft.record.actions.length,1);
    const answers={answers:Object.fromEntries(draft.record.draft.questions.map(q=>[q.id,'B']))};
    const reply=(digest,fields)=>{ f.put('reply.json',{digest,decision:answers,...fields}); return f.run('intake','approve',join(f.control,'reply.json')); };
    const waiting=reply(draft.digest,{amend:T,actions:{K1:'as-written'}});
    assert.equal(waiting.code,2,waiting.out);
    const first=JSON.parse(waiting.stdout);
    assert.equal(first.status,'pending'); assert.equal(first.reason,'AMENDMENT_RESCOUTED');
    assert.deepEqual(first.record.amendmentActions,{K1:'as-written'});
    const T2=f.tokens(first);
    const other=reply(first.digest,{amend:T2,actions:{K1:{check:'verify:smoke'}}});
    assert.notEqual(other.code,0,other.out);
    assert.match(other.out,/다시 정찰한 변경안을 승인할 때는 확정한 행위 선택을 사용하세요\./u);
    assert.equal(f.state().intake.status,'pending');
    const second=JSON.parse(ok(reply(first.digest,{amend:T2,actions:{K1:'as-written'}}),'second approval').stdout);
    assert.equal(second.status,'approved'); assert.deepEqual(second.actions,{K1:'as-written'}); assert.deepEqual(second.amend,T2);
  }
  // 9. An approval of the command line that holds a rescouted amendment and action choices is carried whole on the command line
  // and not at all into a session: the session asks the questions and the action choices itself.
  for (const owned of [false,true]) {
    const f=carryFixture({acting:true});
    const first=f.begin(), draft=f.scan(), T=f.tokens(draft);
    const answers={answers:Object.fromEntries(draft.record.draft.questions.map(q=>[q.id,'B']))};
    const reply=(digest,fields)=>{ f.put('reply.json',{digest,decision:answers,...fields}); const r=f.run('intake','approve',join(f.control,'reply.json')); assert.ok([0,2].includes(r.code),r.out); return JSON.parse(r.stdout); };
    // The command line gives its answer, which the session would not have heard.
    const waiting=reply(draft.digest,{amend:T,actions:{K1:'as-written'}});
    assert.equal(waiting.reason,'AMENDMENT_RESCOUTED');
    const sealed=reply(waiting.digest,{amend:f.tokens(waiting),actions:{K1:'as-written'}});
    assert.equal(sealed.status,'approved');
    const head=f.head();
    const second=f.begin();
    if (owned) writeFileSync(join(f.p.root,'.git','lubyanka','session-owner.json'),JSON.stringify({task:second.task,session:'a'.repeat(64)}));
    const next=f.scan();
    if (owned) {
      assert.equal(next.code,2); assert.equal(next.status,'pending'); assert.equal(next.carried,undefined);
      assert.equal(next.record.amendmentDecision,undefined); assert.equal(next.record.amendmentActions,undefined);
      assert.ok(next.record.draft.questions.length>0);
      assert.notDeepEqual(questions(next),questions(waiting));
      assert.equal(next.seal,undefined);
    } else {
      assert.equal(next.code,0); assert.equal(next.status,'approved');
      assert.deepEqual(next.carried,{task:first.task,head,status:'approved'});
      assert.deepEqual(next.decisions,sealed.decisions); assert.deepEqual(next.actions,sealed.actions);
      assert.deepEqual(next.record.amendmentActions,{K1:'as-written'});
    }
  }
  // 10. A task that already holds a draft is never carried into again, even when its inputs go back to what an older archive holds.
  {
    const f=carryFixture({});
    f.begin();
    const draft=f.scan();
    f.approve(draft,{amend:f.tokens(draft)});
    const folder=join(f.p.root,'.git','lubyanka','intake-carry'), [name]=readdirSync(folder);
    const older=readFileSync(join(folder,name));
    f.put('scope.json',f.scope([]));
    f.begin();
    const fresh=f.scan();
    assert.equal(fresh.carried,undefined);
    writeFileSync(join(folder,name),older);
    f.put('scope.json',f.scope());
    const again=f.scan();
    assert.equal(again.code,2); assert.equal(again.carried,undefined);
    assert.notDeepEqual(questions(again),questions(draft));
  }
  // 11. The earlier task issued a ledger: nothing is carried. (A head that is not a descendant and a changed governed file are
  // refused by the unit test of the carry rules.)
  {
    const f=carryFixture({kind:'plain'});
    const first=f.begin(), draft=f.scan();
    f.approve(draft);
    const critique=first.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:first.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    f.value('gosplan','prepare',f.control);
    f.begin();
    const issued=f.scan();
    assert.equal(issued.code,2); assert.equal(issued.carried,undefined);
    assert.notDeepEqual(questions(issued),questions(draft));
  }
  // 12. A reply that names a stale submission or another session is the command line's. One that names the live submission is the session's.
  for (const [variant,via] of [['stale',{session:'a'.repeat(64),submission:'old'}],['other session',{session:'b'.repeat(64),submission:'now'}],['live',{session:'a'.repeat(64),submission:'now'}]]) {
    const f=carryFixture({});
    const first=f.begin(), draft=f.scan(), T=f.tokens(draft);
    const lub=join(f.p.root,'.git','lubyanka');
    mkdirSync(join(lub,'sessions','a'.repeat(64)),{recursive:true});
    writeFileSync(join(lub,'sessions','a'.repeat(64),'prompt.json'),JSON.stringify({submission:'now'}));
    writeFileSync(join(lub,'session-owner.json'),JSON.stringify({task:first.task,session:'a'.repeat(64)}));
    f.put('reply.json',{digest:draft.digest,decision:{approveDefaults:true},amend:T,viaSession:via});
    ok(f.run('intake','approve',join(f.control,'reply.json')),'approve');
    const [name]=f.archives();
    assert.equal(JSON.parse(readFileSync(join(lub,'intake-carry',name))).via,variant==='live' ? 'session' : 'cli',variant);
  }
  console.log('Carry: approvals and drafts follow the same order across a begin until what the draft read changes.');
}

// A work branch begins at the integration tip or on commits a ledger settled. Nothing else rides along.
// A task or ledger as 0.14.7 and earlier left it: no stamp, and without the field this version added (`base` on a task,
// `settings` on a ledger; the writers of the two versions differ in nothing else). Only the missing stamp makes it an
// older record. The same record with its stamp kept is a new one that lost the field: damaged.
const releasedShape=(record,field)=>{ const {stamp,[field]:_,...rest}=record; return rest; };
const withoutField=(record,field)=>{ const {[field]:_,...rest}=record; return rest; };
// A task or ledger is older than this code only when the inventory this code took at its first run in the repository lists
// it (decision 35), and an inventory that is gone once this code has run is lost, never taken again (decision 42). These fixtures
// begin with this code, so they put the repository back in the state 0.14.7 itself leaves before this code first runs in it:
// no record carries a format stamp (and the hook receipt has no format field) and there is no inventory. The next command is
// then the first run, which lists what stands there, as it would have listed what 0.14.7 left. A file written without this
// stays what it is: a record of this version that lost a field. The released code itself is run in snapshot.test.mjs.
const asReleasedState=root=>{
  const unstamp=path=>{
    let record; try { record=JSON.parse(readFileSync(path,'utf8')); } catch { return; }
    if (!record || typeof record!=='object' || Array.isArray(record)) return;
    const {stamp,...rest}=record, receipt=path.endsWith('hook-receipt.json');
    const {format,...receiptRest}=rest;
    if (stamp===undefined && !(receipt && format!==undefined)) return;
    chmodSync(path,0o600);
    writeFileSync(path,JSON.stringify(receipt ? receiptRest : rest));
  };
  const folder=join(root,'.git','lubyanka');
  // The records at the top of the folder (receipt, tips, task) and every ledger revision; the results of a task (evidence and the like)
  // are bound to their bytes and stay: nothing reads a version from them.
  for (const entry of readdirSync(folder,{withFileTypes:true})) if (entry.isFile() && entry.name.endsWith('.json') && !/^(?:evidence|report|draft-recheck|review)-/u.test(entry.name)) unstamp(join(folder,entry.name));
  const ledgers=join(folder,'gosplan');
  if (existsSync(ledgers)) for (const name of readdirSync(ledgers).filter(row=>/^\d{12}$/u.test(row))) if (existsSync(join(ledgers,name,'ledger.json'))) unstamp(join(ledgers,name,'ledger.json'));
  rmSync(join(folder,'legacy-inventory.json'),{force:true});
};
const legacyWords=/경고 · 이전 판\(0\.14\.7 이하\)이 시작한 과업이라 이어 갑니다/u;

async function testBypass() {
  const quiet=['-c','core.hooksPath=/dev/null'];
  const unaudited=f=>{
    appendFileSync(join(f.p.root,'README.md'),'a commit no task produced\n');
    ok(f.p.git(...quiet,'commit','-qam','unreviewed change'),'commit U');
    return f.p.git('rev-parse','HEAD').out;
  };
  // 1. A normal branch cut from the tip is unaffected, and its start is recorded.
  {
    const f=carryFixture({kind:'plain'});
    const tip=f.p.git('rev-parse','develop').out;
    f.begin();
    assert.deepEqual(f.state().base,{integration:tip});
  }
  // 2. A commit that is neither integration history nor ledger-settled is refused at begin, with the message.
  {
    const f=carryFixture({kind:'plain'});
    const U=unaudited(f);
    const r=f.run('begin',join(f.control,'orders.md'));
    assert.notEqual(r.code,0); assert.ok(r.out.includes('작업 브랜치의 밑에 검사받지 않은 커밋이 있습니다'),r.out);
    assert.ok(r.out.includes(U.slice(0,12)) && r.out.includes('unreviewed change'),r.out);
  }
  // 3. A branch behind the integration tip is refused at begin with the command to run.
  {
    const f=carryFixture({kind:'plain'});
    advanceIntegration(f.p,join(f.p.root,'..','remote.git'),(clone,git)=>{ appendFileSync(join(clone,'other.md'),'x\n'); git('add','other.md'); git('commit','-qm','Add a file'); });
    ok(f.p.git('switch','-q','feature/carry'),'back to the work branch');
    const r=f.run('begin',join(f.control,'orders.md'));
    assert.notEqual(r.code,0);
    assert.ok(r.out.includes('커밋 뒤에 있습니다') && r.out.includes('git switch -c <새 브랜치> develop'),r.out);
  }
  // 4. The merge phase refuses when such a commit stands under the task's base. A task that 0.14.7 began has
  // no record of its start: it continues and says so.
  for (const variant of ['new','begun by 0.14.7','damaged']) {
    const old=variant==='begun by 0.14.7';
    const f=carryFixture({kind:'plain'});
    const first=f.begin(); f.approve(f.scan());
    const critique=first.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:first.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    const U=unaudited(f);
    const file=join(f.p.root,'.git','lubyanka','task.json'), state=JSON.parse(readFileSync(file));
    state.head=U;
    if (old) asReleasedState(f.p.root);
    writeFileSync(file,JSON.stringify(variant==='begun by 0.14.7' ? releasedShape(state,'base') : variant==='damaged' ? withoutField(state,'base') : state));
    const r=f.run('verify','merge','feature/carry');
    if (old) { assert.match(r.out,legacyWords); assert.ok(r.out.includes('작업 브랜치의 밑에 검사받지 않은 커밋이 있습니다'),r.out); }
    else if (variant==='damaged') { assert.notEqual(r.code,0); assert.ok(r.out.includes('시작 기준(base)이 없습니다') && r.out.includes('훼손'),r.out); assert.ok(!r.out.includes('경고 ·'),r.out); }
    else { assert.notEqual(r.code,0); assert.ok(r.out.includes('작업 브랜치의 밑에 검사받지 않은 커밋이 있습니다'),r.out); assert.ok(!r.out.includes('경고 ·'),r.out); }
  }
  console.log('Bypass: a work branch begins at the integration tip or on settled commits.');
}

// A worker answer that changed nothing is not a candidate where the task has a writable product file.
async function testCauses() {
  const change="[{path:'x.cjs',text:'exports.value=()=>1;\\n'}]";
  const issue=(reply,seed,scopeExtra)=>{
    const f=carryFixture({kind:'plain',reply,seed});
    if (scopeExtra) f.put('scope.json',{'TASK-01':{...f.scope()['TASK-01'],...scopeExtra}});
    const started=f.begin(), draft=f.scan();
    f.approve(draft);
    const critique=started.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:started.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    f.value('gosplan','prepare',f.control);
    const folder=join(f.p.root,'.git','lubyanka','gosplan');
    const ledger=()=>JSON.parse(readFileSync(join(folder,String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0'),'ledger.json')));
    const decisions=()=>(ledger().tasks[0].decisions ?? []).map(row=>row.action);
    return {f,ledger,decisions};
  };
  const empty='{"status":"PROPOSED","changes":[],"dissent":""}';
  // 1. The first provider answers with no change and the other with a real one: the task completes and no purge is spent.
  {
    const {f,ledger,decisions}=issue("named==='codex' ? [] : "+change);
    assert.equal(f.value('execute').status,'done');
    const task=ledger().tasks[0];
    assert.equal(decisions().filter(action=>action==='PURGE').length,0);
    assert.deepEqual(task.worker.emptyAnswers.map(row=>[row.provider,row.text,row.bytes,row.truncated]),[['codex',empty,empty.length,false]]);
    assert.equal(task.worker.emptyAnswers[0].sha256,createHash('sha256').update(empty).digest('hex'));
    assert.equal(task.worker.candidates[0].provider,'claude');
    assert.equal(task.worker.candidates[0].noChange,undefined);
  }
  // 2. Both providers answer with no change and no approved document changed: one purge is spent, once.
  {
    const {f,ledger,decisions}=issue('[]','94dc4cf04e35025e250f.md');
    f.value('gosplan','dispatch');
    f.run('worker','run');
    const failed=ledger().tasks[0].worker;
    assert.equal(failed.status,'FAILED');
    assert.deepEqual(failed.emptyAnswers.map(row=>row.provider),['codex','claude']);
    assert.equal(decisions().filter(action=>action==='PURGE').length,0);
    assert.equal(f.value('retry').status,'purged');
    assert.equal(decisions().filter(action=>action==='PURGE').length,1);
  }
  // 3. Both answer with no change and the approved document changed: the documents alone are offered on that agreement.
  {
    const {f,ledger,decisions}=issue('[]');
    f.value('gosplan','dispatch');
    f.run('worker','run');
    const task=ledger().tasks[0], [candidate]=task.worker.candidates;
    assert.equal(task.worker.status,'PROPOSED');
    assert.deepEqual(candidate.noChange,{basis:'AGREED',providers:['codex','claude']});
    assert.equal(task.worker.emptyAnswers.length,2);
    assert.equal(decisions().filter(action=>action==='PURGE').length,0);
    const report=()=>{
      const folder=join(f.p.root,'.git','lubyanka','gosplan'), last=String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0');
      return JSON.parse(readFileSync(join(folder,last,'voenpred_report.json'),'utf8'))[0];
    };
    f.run('voenpred');
    // The recorded agreement is accepted: the candidate fails on the missing behavior, not on the missing change.
    assert.equal(report().stage,'ORACLE');
  }
  // 4. A candidate with no change from the worker that records no valid reason is rejected by the inspector.
  for (const [name,noChange] of [['none',undefined],['declared',{basis:'DECLARED',providers:['codex']}],['one provider',{basis:'AGREED',providers:['codex']}]]) {
    const {f}=issue('[]');
    f.value('gosplan','dispatch');
    f.run('worker','run');
    const folder=join(f.p.root,'.git','lubyanka','gosplan'), last=String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0');
    const file=join(folder,last,'ledger.json'), ledger=JSON.parse(readFileSync(file,'utf8'));
    ledger.tasks[0].worker.candidates[0].noChange=noChange;
    chmodSync(file,0o600); writeFileSync(file,JSON.stringify(ledger));
    f.run('voenpred');
    const latest=String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0');
    const row=JSON.parse(readFileSync(join(folder,latest,'voenpred_report.json'),'utf8'))[0];
    assert.equal(row.verdict,'REJECT',name);
    assert.equal(row.stage,'TAMPER',name);
    assert.match(row.evidence,/쓰기 범위의 파일이 하나도 바뀌지 않았습니다/u,name);
  }
  // 5. The other provider cannot answer (quota): the order does not stop. The provider that answered is asked once
  // more with the same input and a note that its answer changed nothing; no purge is spent for the quota.
  {
    const quota="(console.log(JSON.stringify({is_error:true,result:\"You've hit your usage limit\"})),process.exit(1))";
    // 5a. The second look produces the change: it is the result of the stage and the order completes.
    {
      const {f,ledger,decisions}=issue("named==='claude' ? "+quota+" : raw.includes('previous answer to this same input changed nothing') ? "+change+" : []");
      assert.equal(f.value('execute').status,'done');
      const task=ledger().tasks[0];
      assert.equal(task.state,'DONE');
      assert.equal(decisions().filter(action=>action==='PURGE').length,0);
      assert.equal(task.worker.candidates[0].provider,'codex');
      assert.equal(task.worker.candidates[0].noChange,undefined);
      assert.equal(task.worker.emptyAnswers.length,1);
      assert.match(task.worker.emptyAnswers[0].secondOpinion.code,/^PROVIDER_/u);
      assert.deepEqual([task.worker.emptyAnswers[0].secondOpinion.sameProvider,task.worker.emptyAnswers[0].secondOpinion.provider,task.worker.emptyAnswers[0].secondOpinion.unavailable],[true,'codex','claude']);
    }
    // 5b. The second look changes nothing either, or fails too: no second opinion could be had. The run waits (decision 39): no
    // purge, no attempt spent, nothing recorded against the worker, `execute` ends with exit 2 and says to run it again when the
    // other provider is back. The earlier assertion here (one purge for a writable product file) encoded the defect that the
    // order was punished for the other provider's absence. The next `execute` asks the other provider.
    {
      const flags=mkdtempSync(join(tmpdir(),'lubyanka-back-')), back=join(flags,'back');
      try {
        const {f,ledger,decisions}=issue("named==='claude' ? (fs.existsSync("+JSON.stringify(back)+") ? "+change+" : "+quota+") : []");
        for (const round of [1,2]) {
          const waiting=f.run('execute');
          assert.equal(waiting.code,2,'round '+round+'\n'+waiting.out);
          const out=JSON.parse(waiting.stdout);
          assert.equal(out.status,'pending');
          assert.match(out.reason,/다른 제공자가 돌아오면 execute를 다시 실행하세요/u);
          assert.match(out.reason,/시도 횟수를 쓰지 않았고 워커 탓으로 기록하지 않았습니다/u);
          const task=ledger().tasks[0];
          assert.deepEqual([task.state,task.attempt,task.worker,task.halt_proof],['IN_PROGRESS',1,undefined,undefined],'round '+round);
          assert.deepEqual(decisions(),[],'round '+round+': no purge, no recovery, no fault');
        }
        writeFileSync(back,'');
        assert.equal(f.value('execute').status,'done');
        const task=ledger().tasks[0];
        assert.deepEqual([task.state,task.attempt],['DONE',1]);
        assert.equal(decisions().filter(action=>action==='PURGE').length,0);
        assert.equal(task.worker.candidates[0].provider,'claude','the other provider gave the second opinion');
      } finally { rmSync(flags,{recursive:true,force:true}); }
    }
    // 5c. The same provider fails on the second look: the same waiting outcome, not a fault of the order.
    {
      const quotaCodex="(console.log(JSON.stringify({type:'error',message:\"You've hit your usage limit\"})),process.exit(1))";
      const {f,ledger,decisions}=issue("named==='claude' ? "+quota+" : raw.includes('previous answer to this same input changed nothing') ? "+quotaCodex+" : []");
      const waiting=f.run('execute');
      assert.equal(waiting.code,2,waiting.out);
      assert.match(JSON.parse(waiting.stdout).reason ?? '',/다른 제공자가 돌아오면 execute를 다시 실행하세요/u,waiting.out);
      assert.deepEqual([ledger().tasks[0].state,ledger().tasks[0].attempt,decisions()],['IN_PROGRESS',1,[]]);
    }
  }
  // 6. The scope file's documents_only is the agent's word: alone it changes nothing. The other provider is
  // still asked, and the inspector does not accept a recorded DECLARED basis on it.
  {
    const {f,ledger,decisions}=issue("named==='codex' ? [] : "+change,undefined,{documents_only:true});
    assert.equal(f.value('execute').status,'done');
    const task=ledger().tasks[0];
    assert.equal(decisions().filter(action=>action==='PURGE').length,0);
    assert.equal(task.worker.candidates[0].provider,'claude');
    assert.equal(task.worker.emptyAnswers[0].provider,'codex');
  }
  {
    const {f}=issue('[]',undefined,{documents_only:true});
    f.value('gosplan','dispatch');
    f.run('worker','run');
    const folder=join(f.p.root,'.git','lubyanka','gosplan'), last=String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0');
    const file=join(folder,last,'ledger.json'), ledger=JSON.parse(readFileSync(file,'utf8'));
    assert.deepEqual(ledger.tasks[0].worker.candidates[0].noChange,{basis:'AGREED',providers:['codex','claude']});
    ledger.tasks[0].worker.candidates[0].noChange={basis:'DECLARED',providers:['codex']};
    chmodSync(file,0o600); writeFileSync(file,JSON.stringify(ledger));
    f.run('voenpred');
    const latest=String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0');
    const row=JSON.parse(readFileSync(join(folder,latest,'voenpred_report.json'),'utf8'))[0];
    assert.equal(row.stage,'TAMPER');
    assert.match(row.evidence,/쓰기 범위의 파일이 하나도 바뀌지 않았습니다/u);
  }
  console.log('Causes: an empty worker answer asks the other provider, keeps its text and spends a purge only when both change nothing.');
}

// A change too large for one audit packet is audited in parts; the candidate passes only if every part passes.
async function testAudit() {
  const big="[{path:'x.cjs',text:'exports.value=()=>1;\\n'+('// '+'z'.repeat(79)+'\\n').repeat(12000)}]";
  const run=audit=>{
    const f=carryFixture({kind:'plain',reply:big,audit});
    const started=f.begin(), draft=f.scan();
    f.approve(draft);
    const critique=started.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:started.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    f.value('gosplan','prepare',f.control);
    f.value('gosplan','dispatch');
    f.run('worker','run');
    f.run('voenpred');
    const verdict=f.run('politruk');
    const folder=join(f.p.root,'.git','lubyanka','gosplan'), last=String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0');
    return {f,verdict,row:JSON.parse(readFileSync(join(folder,last,'politruk_verdict.json'),'utf8'))[0]};
  };
  // Every part passes: one record of the parts, and the candidate settles without a user approval.
  {
    const {f,row}=run(undefined);
    assert.equal(row.verdict,'PASS');
    assert.ok(row.parts.length>=2);
    assert.deepEqual(row.parts.map(part=>[part.index,part.of,part.verdict]),row.parts.map((_,at)=>[at+1,row.parts.length,'PASS']));
    assert.equal(row.coverage.partial.length,0);
    const settled=f.run('settle','integrate');
    assert.equal(JSON.parse(settled.stdout).status,'done',settled.out);
  }
  // The second part rejects: its verdict is the verdict and nothing settles.
  {
    const {f,row}=run("q.part?.index===2 ? {verdict:'REJECT',category:'CHEAT',evidence:'x.cjs:1 - the second part cheats'} : undefined");
    assert.equal(row.verdict,'REJECT');
    assert.match(row.evidence,/second part cheats/u);
    assert.deepEqual(row.parts.map(part=>[part.index,part.verdict]),[[1,'PASS'],[2,'REJECT']]);
    const settled=f.run('settle','integrate');
    assert.notEqual(JSON.parse(settled.stdout || '{}').status,'done',settled.out);
  }
  console.log('Audit: a change over the packet cap is audited in parts and passes only when every part passes.');
}


// The settings of the work branch's base commit differ from the integration baseline. A task this version began
// is stopped by it at intake scan, gosplan prepare and begin --resume; one that 0.14.7 or earlier began has no
// `base` record and continues, with the same words as a warning in the output of the command.
async function testSettingsStages() {
  const hide=(clone,git)=>{
    const path=join(clone,'lubyanka.json'), c=JSON.parse(readFileSync(path));
    c.containment={...c.containment,hidden_paths:['other.md']}; writeFileSync(path,JSON.stringify(c));
    git('commit','-qam','Hide a path');
  };
  const refusal=/작업 브랜치의 기준 커밋이 가진 설정이 통합 기준과 다릅니다 · lubyanka\.json\(containment\)/u;
  for (const stage of ['scan','resume','prepare']) for (const variant of ['new','begun by 0.14.7','damaged']) {
    const legacy=variant==='begun by 0.14.7';
    const f=carryFixture({kind:'plain'});
    const started=f.begin();
    if (stage==='prepare') {
      f.approve(f.scan());
      const critique=started.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
      f.put('plan.json',{instruction:started.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
        reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
      ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    }
    advanceIntegration(f.p,join(f.p.root,'..','remote.git'),hide);
    ok(f.p.git('switch','-q','feature/carry'),'back to the work branch');
    const file=join(f.p.root,'.git','lubyanka','task.json'), state=JSON.parse(readFileSync(file));
    // The integration baseline the task recorded is the tip that now differs; 0.14.7 left no `base`.
    state.baseline=f.p.git('rev-parse','develop').out;
    assert.ok(state.base,'the new begin records where the task started');
    if (legacy) asReleasedState(f.p.root);
    writeFileSync(file,JSON.stringify(legacy ? releasedShape(state,'base') : variant==='damaged' ? withoutField(state,'base') : state));
    const result=stage==='scan' ? f.run('intake','scan',f.control) : stage==='resume' ? f.run('begin',join(f.control,'orders.md'),'--resume') :
      f.run('gosplan','prepare',f.control);
    const name=stage+' ('+variant+')';
    if (variant==='damaged') {
      assert.equal(result.code,1,name+'\n'+result.out);
      assert.match(result.out,/시작 기준\(base\)이 없습니다 · 원인: .*훼손/u,name);
      assert.doesNotMatch(result.out,/경고/u,name);
    } else if (legacy && stage==='prepare') {
      // Decision 44: the order cannot be merged from this branch, and prepare says so before any worker runs, with the way out.
      assert.equal(result.code,1,name+'\n'+result.out);
      assert.match(result.out,/병합 검증을 통과할 수 없어 워커를 돌리기 전에 멈춥니다 · 원인: 0\.14\.7이 시작한 과업이고 작업 브랜치의 .*가 통합 브랜치\(develop\) 끝의 것과 다릅니다/u,name);
      assert.match(result.out,/다음: git switch -c <새 브랜치 이름> develop .*--resume/u,name);
    } else if (legacy) {
      assert.ok([0,2].includes(result.code),name+'\n'+result.out);
      const out=JSON.parse(result.stdout);
      assert.match(out.warnings?.join('\n') ?? '',legacyWords,name+': every use of the legacy path is a warning');
      const differs=out.warnings.find(row=>refusal.test(row));
      assert.ok(differs,name+'\n'+result.out);
      assert.match(differs,/설정을 봉인하는 판 이전에 시작해 이어 갑니다/u,name+': the legacy wording says what the older task reads');
    } else {
      assert.equal(result.code,1,name+'\n'+result.out);
      assert.match(result.out,refusal,name);
    }
  }
  console.log('Settings stages: a task begun by this version is stopped at scan, resume and prepare; one begun by 0.14.7 continues with a warning at scan and resume, and prepare says it cannot be merged from that branch and how to go on.');
}


// The merge into the integration branch passes the reference hook, which looks at the task's base once more.
// The task is carried to a passing merge check. Then the integration branch is replaced by a commit with the same
// tree and no common history, and the merge is made as the hook sees it: a reference update.
async function testMergeHook() {
  const quiet=['-c','core.hooksPath=/dev/null'];
  const {recordIntegrationTips}=await import(pathToFileURL(join(dirname(realpathSync(bin)),'src/core/shared/project.mjs')).href);
  for (const variant of ['clean','new','begun by 0.14.7','damaged']) {
    const f=carryFixture({kind:'plain'});
    const started=f.begin(); f.approve(f.scan());
    const critique=started.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:started.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    f.value('gosplan','prepare',f.control);
    assert.equal(f.value('execute').status,'done');
    ok(f.run('verify','feature'),'verify feature'); ok(f.run('verify','merge','feature/carry'),'verify merge');
    const file=join(f.p.root,'.git','lubyanka','task.json'), state=JSON.parse(readFileSync(file));
    const tip=f.p.git('rev-parse','develop').out, source=f.p.git('rev-parse','feature/carry').out;
    let old=tip;
    if (variant!=='clean') {
      // The integration branch now holds a commit that does not have the task's base in its history.
      old=ok(f.p.git('commit-tree',tip+'^{tree}','-m','the same files, other history'),'unrelated tip').stdout.trim();
      ok(f.p.git(...quiet,'update-ref','refs/heads/develop',old),'move develop');
      await recordIntegrationTips(f.p.root,[tip,old]);
      state.receipts.merge.target=old;
      if (variant==='begun by 0.14.7') asReleasedState(f.p.root);
      writeFileSync(file,JSON.stringify(variant==='begun by 0.14.7' ? releasedShape(state,'base') : variant==='damaged' ? withoutField(state,'base') : state));
    }
    const next=ok(f.p.git('commit-tree',source+'^{tree}','-p',old,'-p',source,'-m','Merge feature/carry'),'merge commit').stdout.trim();
    const updated=f.p.git('update-ref','refs/heads/develop',next,old);
    if (variant==='new' || variant==='damaged') {
      assert.notEqual(updated.code,0,updated.out);
      assert.match(updated.out,variant==='new' ? /작업 브랜치의 밑에 검사받지 않은 커밋이 있습니다/u : /시작 기준\(base\)이 없습니다 · 원인: .*훼손/u);
      assert.doesNotMatch(updated.out,/경고 · 이전 판/u);
      assert.equal(f.p.git('rev-parse','develop').out,old);
    } else {
      assert.equal(updated.code,0,variant+'\n'+updated.out);
      assert.equal(f.p.git('rev-parse','develop').out,next);
      if (variant==='begun by 0.14.7') { assert.match(updated.out,legacyWords); assert.match(updated.out,/작업 브랜치의 밑에 검사받지 않은 커밋이 있습니다/u); }
    }
  }
  console.log('Merge hook: the base of a task is checked where its work lands; a task begun by 0.14.7 continues with a warning.');
}

// A ledger an earlier version than the floor left is refused with a next step, and that step works: the same
// order begun again on a branch from the integration tip is issued as a new ledger that supersedes it.
async function testFloor() {
  const f=carryFixture({kind:'plain'});
  const planOf=started=>{
    const critique=started.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
    f.put('plan.json',{instruction:started.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
      reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
    ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
  };
  const started=f.begin(); f.approve(f.scan()); planOf(started);
  f.value('gosplan','prepare',f.control);
  const folder=join(f.p.root,'.git','lubyanka','gosplan');
  const lastFile=()=>join(folder,String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0'),'ledger.json');
  const file=lastFile(), old=JSON.parse(readFileSync(file,'utf8')), campaign=old.campaign;
  // The ledger as a version before 0.14.0 left it: no stamp, an older port protocol.
  delete old.stamp; old.portProtocol=3;
  chmodSync(file,0o600); writeFileSync(file,JSON.stringify(old,null,2)+'\n');
  const refused=f.run('gosplan','dispatch');
  assert.notEqual(refused.code,0);
  assert.match(refused.out,/0\.14\.0보다 앞선 판이 남긴 끝나지 않은 원장입니다 · 원장 판본 \d+ · /u);
  assert.match(refused.out,/begin 한 뒤 gosplan prepare/u);
  assert.ok(!refused.out.includes('원장 · 원장'),refused.out);
  // The step the refusal names, as written: a branch from the integration tip, the same order, begin, prepare.
  ok(f.p.git('switch','-q','develop'),'develop'); ok(f.p.git('switch','-qc','feature/again'),'new branch');
  const again=f.begin(); f.approve(f.scan()); planOf(again);
  const issued=f.value('gosplan','prepare',f.control);
  assert.equal(issued.reissued,true);
  assert.equal(issued.supersedes,campaign);
  assert.notEqual(issued.campaign,campaign);
  console.log('Floor: a ledger below the floor is issued again by the step its refusal names.');
}

// A ledger of this version that lost its settings seal is refused with a next step, and each step the refusal names works from
// the refusal to a new ledger: the same order begun again on a branch from the integration tip is issued by `gosplan prepare`, and
// on the same branch at the same commit `gosplan replace` takes the damaged ledger as the resting ledger it supersedes.
async function testDamagedLedger() {
  for (const way of ['reissue','replace']) {
    const f=carryFixture({kind:'plain'});
    const planOf=started=>{
      const critique=started.selfCritique[0], quote=critique.content.trim().split('\n').find(line=>line.trim());
      f.put('plan.json',{instruction:started.instruction,decisions:[{id:'CONTRACT',path:critique.path,quote,decision:'Read contract.md',
        reason:'Preserve the contract.',falsifier:'The contract is empty.'}]});
      ok(f.run('plan',join(f.control,'plan.json')),'plan'); ok(f.run('verify','plan'),'verify plan');
    };
    const started=f.begin(); f.approve(f.scan()); planOf(started);
    f.value('gosplan','prepare',f.control);
    const folder=join(f.p.root,'.git','lubyanka','gosplan');
    const lastFile=()=>join(folder,String(Math.max(...readdirSync(folder).map(Number))).padStart(12,'0'),'ledger.json');
    const file=lastFile(), sealed=JSON.parse(readFileSync(file,'utf8')), campaign=sealed.campaign;
    assert.ok(sealed.settings,'a ledger of this version carries its settings seal');
    // The stamp stays; the seal is gone: this version's ledger that lost a field, never an older one.
    const {settings:_,...damaged}=sealed;
    chmodSync(file,0o600); writeFileSync(file,JSON.stringify(damaged,null,2)+'\n');
    const refused=f.run('gosplan','dispatch');
    assert.equal(refused.code,1,refused.out);
    assert.match(refused.out,/설정 봉인\(settings\)이 없습니다 · 원인: .*훼손/u);
    assert.match(refused.out,/gosplan replace <지시 폴더>/u);
    assert.match(refused.out,/gosplan prepare <지시 폴더>/u);
    if (way==='reissue') {
      ok(f.p.git('switch','-q','develop'),'develop'); ok(f.p.git('switch','-qc','feature/again'),'new branch');
      const again=f.begin(); f.approve(f.scan()); planOf(again);
      const issued=f.value('gosplan','prepare',f.control);
      assert.equal(issued.reissued,true);
      assert.equal(issued.supersedes,campaign);
      assert.ok(issued.settings,'the new ledger is sealed');
    } else {
      const again=f.begin(); f.approve(f.scan()); planOf(again);
      const plain=f.run('gosplan','prepare',f.control);
      assert.notEqual(plain.code,0,'a plain prepare does not replace an open order');
      const issued=f.value('gosplan','replace',f.control);
      assert.ok(issued.settings,'the new ledger is sealed');
      assert.ok(issued.revision>sealed.revision);
    }
    const dispatched=f.run('gosplan','dispatch');
    assert.equal(dispatched.code,0,way+'\n'+dispatched.out);
  }
  console.log('Damaged ledger: the refusal names two ways out, and each reaches a new ledger that dispatches.');
}


try {
  if (!part || part==='amendments') {
    await amendmentCampaign();
    await amendmentCampaign(true);
    replaceAmendmentCampaign();
    replaceAmendmentCampaign('owed-replace');
    replaceAmendmentCampaign('owed-reissue');
  }
  if (!part || part==='feedback') await feedback();
  if (!part || part==='intake') { await testIntake(); await testReplaceChanges(); await testSettingsSource(); await testPolicyPin(); }
  if (!part || part==='carry') await testCarry();
  if (!part || part==='bypass') { await testBypass(); await testSettingsStages(); await testFloor(); await testDamagedLedger(); await testMergeHook(); }
  if (!part || part==='causes') await testCauses();
  if (!part || part==='audit') await testAudit();
  if (!part || part==='owed') {
    for (const mode of ['reissue','second-debt','document-overlap','integration-debt','damaged-original']) await owedOrders(mode);
    console.log('Owed orders: sealed deferrals, reserved paths and reissue.');
  }
  if (!part || part==='owed-ended') {
    for (const mode of ['replace','cancelled','settled','continue','moved-replace','halted','halted-carry']) await owedOrders(mode);
    console.log('Owed orders: replacement, cancellation, continuation and settlement.');
  }
} finally { rmSync(base,{recursive:true,force:true}); }
