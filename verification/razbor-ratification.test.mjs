import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { validateECN } from '../packages/lubyanka/ecn.mjs';
import { auditDir } from '../packages/lubyanka/razbor-evidence.mjs';
import { decisionMessage, decisionMessageV2, decide, configure, status, summary, signingMessage, rotationMessage, fingerprintOf, deliver } from '../packages/lubyanka/razbor.mjs';
import { exclusive, journal, pending } from '../packages/lubyanka/razbor-store.mjs';
import { hash } from '../packages/lubyanka/project.mjs';
import { section } from '../packages/lubyanka/ssot.mjs';

const packet={task_id:'TASK-01',kind:'task',state:'QUARANTINED',anti_priors:[],dissent:[],governed:false,simple:true,
  docs:[{path:'guide.md',section:'Rule',start:1,end:2}],
  attempts:[{attempt:1,candidates:[{id:'candidate',coords:{'a.js':{lines:3}}}],reports:[{ref:'1/gate',candidate:'candidate',verdict:'REJECT'}]}]};
const target={path:'guide.md',layer:'SSOT_DOC',section:'Rule',text:'# Rule\nOld\n# Other\nOld\n',owner:'owner',blob:'blob'};
const item={target_layer:'SSOT_DOC',defect_code:'DOC_DRIFT',evidence:{attempt_or_commit:1,code_coord:'a.js:2',doc_coord:'guide.md#Rule:2',gate_log_ref:'1/gate'},
  root_cause:'Range rule disagrees with observed behavior.',action:'MODIFY',target_path:'guide.md',
  concrete_patch:{kind:'text',section:'Rule',old_text:'Old',new_text:'New'},recurrence_count:1};
const reply=(...items)=>({task_id:packet.task_id,status:items.length?'ECN_ISSUED':'NO_DEFECT',ecn_items:items});

test('journal repairs a partial projection, serializes writers and requires an exact user signature',async(t)=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'ecn-ratify-')));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  git('init','-q','-b','develop');
  await writeFile(join(root,'guide.md'),target.text);
  git('add','.');git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','-qm','base');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const config={publicKey:publicKey.export({type:'spki',format:'pem'})};
  const dir=auditDir(root);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'control.json'),JSON.stringify({...config,targets:[{...target,owner:root,ref:'refs/heads/develop'}]}));
  const log=await journal(root);
  const base=git('rev-parse','HEAD'),blob=git('rev-parse','HEAD:guide.md');
  const proposal={...validateECN(reply(item),packet,[{...target,owner:root,blob}],{})[0],id:hash('1'),base,ref:'refs/heads/develop',event:'event'};
  const rejected={...proposal,id:hash('2')};
  await log.append({id:'event/task',proposals:[proposal,rejected]});
  const file=join(dir,'razbor-ledger.jsonl');
  const intact=await readFile(file);
  await writeFile(file,intact.subarray(0,intact.length-7));
  assert.deepEqual(pending((await journal(root)).rows).map(p=>p.id),[proposal.id,rejected.id]);
  assert.deepEqual(await readFile(file),intact);
  await exclusive(root,async()=>assert.deepEqual(await exclusive(root,async()=>assert.fail()),{status:'busy'}));
  const moduleUrl=new URL('../packages/lubyanka/razbor-store.mjs',import.meta.url).href;
  const code="import {exclusive} from "+JSON.stringify(moduleUrl)+"; await exclusive(process.argv[1],async()=>{console.log('locked'); await new Promise(()=>setInterval(()=>{},1000));});";
  const child=spawn(process.execPath,['--input-type=module','-e',code,root],{stdio:['ignore','pipe','pipe']});
  t.after(()=>child.kill('SIGKILL'));
  await once(child.stdout,'data');
  assert.deepEqual(await exclusive(root,async()=>assert.fail()),{status:'busy'});
  const stopped=once(child,'exit');
  child.kill('SIGKILL'); await stopped;
  assert.equal(await exclusive(root,async()=>'recovered'),'recovered');
  const permit=join(dir,'decision.json');
  async function submit(p,act,reason,key=privateKey) {
    const signature=sign(null,Buffer.from(decisionMessage(p,act,reason)),key).toString('base64');
    await writeFile(permit,JSON.stringify({id:p.id,reason,signature}));
    return decide(root,act,permit);
  }
  await assert.rejects(submit(proposal,'ratify','',generateKeyPairSync('ed25519').privateKey),/서명/u);
  const signed=await submit(proposal,'ratify','');
  assert.equal(signed.status,'RATIFIED');
  assert.equal((await readFile(join(signed.worktree,'guide.md'))).toString(),proposal.content);
  assert.equal(git('rev-parse','HEAD'),base);
  assert.deepEqual(await submit(proposal,'ratify',''),signed);
  assert.equal((await submit(rejected,'reject','different owner')).status,'REJECTED');
  assert.deepEqual(pending((await journal(root)).rows),[]);
  const stale={...proposal,id:hash('3')};
  await (await journal(root)).append({id:'stale/task',proposals:[stale]});
  git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','--allow-empty','-qm','moved');
  assert.equal((await submit(stale,'ratify','')).status,'STALE');
});

const guarded={version:1,method_locks:[],forbidden_shortcuts:[],visual_tokens:{},protected_paths:['docs/guide.md','verification/**']};
const policyTarget={path:'gost.json',layer:'GOST',text:JSON.stringify(guarded,null,2)+'\n',owner:'owner',blob:'blob'};
const edit=(action,patch)=>({target_layer:'GOST',defect_code:'GATE_GAP',evidence:item.evidence,root_cause:'The guard is wider than the host wants.',
  action,target_path:'gost.json',concrete_patch:{kind:'json',...patch},recurrence_count:1});

async function auditedRepository(t,patches,{legacy=false,files={}}={}) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'ecn-impact-')));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  git('init','-q','-b','develop');
  await writeFile(join(root,'gost.json'),policyTarget.text);
  for (const [name,text] of Object.entries(files)) await writeFile(join(root,name),text);
  git('add','.');git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','-qm','base');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const dir=auditDir(root);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'control.json'),JSON.stringify({publicKey:publicKey.export({type:'spki',format:'pem'}),
    targets:[{path:'gost.json',layer:'GOST',owner:root,ref:'refs/heads/develop'}]}));
  const log=await journal(root);
  const base=git('rev-parse','HEAD'),blob=git('rev-parse','HEAD:gost.json');
  const proposals=validateECN(reply(...patches),packet,[{...policyTarget,owner:root,blob}],{}).map((p,i)=>({...p,id:hash('p'+i),base,ref:'refs/heads/develop',event:'event'}));
  if (legacy) for (const p of proposals) delete p.impact;
  await log.append({id:'event/task',proposals});
  const permit=join(dir,'decision.json');
  const submit=async(p,act,reason,message,key=privateKey)=>{
    await writeFile(permit,JSON.stringify({id:p.id,reason,signature:sign(null,Buffer.from(message),key).toString('base64')}));
    return decide(root,act,permit);
  };
  return {root,dir,proposals,submit,privateKey,publicKey,git};
}

test('a proposal that weakens the policy is ratified only by a signature that names the weakening',async(t)=>{
  const {root,proposals:[weakening,stricter],submit}=await auditedRepository(t,[
    edit('DELETE',{pointer:'/protected_paths/0',old:'docs/guide.md'}),edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  assert.equal(weakening.impact.class,'weakens');
  assert.equal(stricter.impact.class,'adds');
  // The pending view carries the impact with the before and after of every row.
  const view=(await status(root)).pending.find(p=>p.id===weakening.id);
  assert.deepEqual(view.impact.weakens.map(row=>[row.kind,row.at,row.before]),[['removed-entry','/protected_paths','docs/guide.md']]);
  // The signature of version 1 is told apart from a wrong one, and what to sign is told.
  await assert.rejects(submit(weakening,'ratify','narrowing the guard',decisionMessage(weakening,'ratify','narrowing the guard')),
    error=>/^이 변경안은 정책을 약하게 합니다 · removed-entry \/protected_paths(?: · 원인: 약화를 명시한 서명이 필요합니다\.?)? · 다음: /u.test(error.message) && error.message.includes('"razbor/2"') && error.message.includes(weakening.impact.digest));
  // Version 2 without a reason, with a signature of another class or digest, or of another key is refused.
  await assert.rejects(submit(weakening,'ratify','',decisionMessageV2(weakening,'ratify','')),/서명/u);
  await assert.rejects(submit(weakening,'ratify','r',JSON.stringify(['razbor/2',weakening.id,weakening.fingerprint,weakening.owner,weakening.ref,weakening.base,weakening.blob,'ratify','r','adds',weakening.impact.digest])),/서명/u);
  await assert.rejects(submit(weakening,'ratify','r',decisionMessageV2(weakening,'ratify','r'),generateKeyPairSync('ed25519').privateKey),/서명/u);
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
  const signed=await submit(weakening,'ratify','narrowing the guard',decisionMessageV2(weakening,'ratify','narrowing the guard'));
  assert.equal(signed.status,'RATIFIED');
  assert.deepEqual(JSON.parse(await readFile(join(signed.worktree,'gost.json'),'utf8')).protected_paths,['verification/**']);
  // A proposal that only adds keeps the version 1 message, and a version 2 message does not stand in for it.
  await assert.rejects(submit(stricter,'ratify','',decisionMessageV2(stricter,'ratify','')),/서명/u);
  assert.equal((await submit(stricter,'ratify','',decisionMessage(stricter,'ratify',''))).status,'RATIFIED');
});

test('a rejection keeps the version 1 message, and a proposal stored without an impact is classified when it is read',async(t)=>{
  // What 0.14.7 stored has no impact.
  const {proposals:[stored],submit,root}=await auditedRepository(t,[edit('DELETE',{pointer:'/protected_paths/1',old:'verification/**'})],{legacy:true});
  assert.equal(stored.impact,undefined);
  assert.equal((await status(root)).pending[0].impact.class,'weakens');
  await assert.rejects(submit(stored,'ratify','r',decisionMessage(stored,'ratify','r')),/약화를 명시한 서명이 필요합니다/u);
  assert.equal((await submit(stored,'reject','not now',decisionMessage(stored,'reject','not now'))).status,'REJECTED');
});

// What the owner's signature binds is the id, the fingerprint (owner, path, Git object, text) and the class. A journal edit that
// changes a field outside them does not change the class, and one that changes the text cannot keep the fingerprint.
async function tamper(dir,change) {
  const files=[join(dir,'razbor-ledger.jsonl'),...(await readdir(join(dir,'entries')).catch(()=>[])).map(name=>join(dir,'entries',name))];
  for (const file of files) await writeFile(file,change(await readFile(file,'utf8')));
}

test('a journal edit cannot turn a weakening into another class',async(t)=>{
  const {root,dir,proposals:[weakening],submit}=await auditedRepository(t,[edit('DELETE',{pointer:'/protected_paths/0',old:'docs/guide.md'})]);
  assert.equal(weakening.impact.class,'weakens');
  await tamper(dir,text=>text.replaceAll('"kind":"json"','"kind":"rule"').replace(/,"impact":\{.*?"digest":"[0-9a-f]+"\}/gu,''));
  const [stored]=(await status(root)).pending;
  assert.equal(stored.item.concrete_patch.kind,'rule');
  assert.equal(stored.impact.class,'weakens');
  assert.equal(stored.impact.digest,weakening.impact.digest);
  await assert.rejects(submit(weakening,'ratify','r',decisionMessage(weakening,'ratify','r')),/약화를 명시한 서명이 필요합니다/u);
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
  assert.equal((await submit(weakening,'ratify','r',decisionMessageV2(weakening,'ratify','r'))).status,'RATIFIED');
});

test('a journal edit of the text is refused: the fingerprint is computed again',async(t)=>{
  const {root,dir,proposals:[proposal],submit}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  await tamper(dir,text=>text.replaceAll('tools/**','verification/**'));
  const [stored]=(await status(root)).pending;
  assert.equal(stored.impact.class,'weakens');
  await assert.rejects(submit(stored,'ratify','',decisionMessage(stored,'ratify','')),/변경안 기록이 서명 대상과 다릅니다/u);
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
  assert.equal(proposal.impact.class,'adds');
});

// The fingerprint is a checksum that whoever writes the journal can compute again, so it proves nothing about forgery. Both
// forgeries below recompute it.
async function forge(dir,id,change) {
  // The journal keeps the proposal in two files; both get the one forged record (a commit made twice may differ by a second).
  let made;
  await tamper(dir,text=>text.split('\n').map(line=>{
    if (!line.trim()) return line;
    const row=JSON.parse(line);
    if (row.proposals) row.proposals=row.proposals.map(p=>{
      if (p.id!==id) return p;
      if (!made) {
        made=change(structuredClone(p));
        made.fingerprint=hash(JSON.stringify([made.owner,made.item.target_path,made.blob,made.content]));
      }
      return structuredClone(made);
    });
    return JSON.stringify(row);
  }).join('\n'));
}

test('a journal edit that recomputes the fingerprint cannot make a policy of another shape pass as an addition',async(t)=>{
  const {root,dir,proposals:[proposal],submit}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  assert.equal(proposal.impact.class,'adds');
  await forge(dir,proposal.id,p=>({...p,content:'[]\n'}));
  const [stored]=(await status(root)).pending;
  assert.equal(stored.impact.class,'weakens');
  assert.deepEqual(stored.impact.weakens.map(row=>row.kind),['unreadable']);
  await assert.rejects(submit(stored,'ratify','',decisionMessage(stored,'ratify','')),/약화를 명시한 서명이 필요합니다/u);
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
});

test('a journal edit that names another Git object is refused, and the next step the refusal names works',async(t)=>{
  const {root,dir,proposals:[proposal],submit,git}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  const weaker=JSON.stringify({...guarded,protected_paths:['verification/**']},null,2)+'\n';
  const file=join(dir,'forged.json');
  await writeFile(file,weaker);
  const forgedBlob=git('hash-object','-w',file);
  await forge(dir,proposal.id,p=>({...p,content:weaker,blob:forgedBlob}));
  const [stored]=(await status(root)).pending;
  assert.equal(stored.impact.class,'weakens');
  assert.deepEqual(stored.impact.weakens.map(row=>row.kind),['blob-differs-from-base']);
  await assert.rejects(submit(stored,'ratify','',decisionMessage(stored,'ratify','')),
    error=>/변경안 기록이 서명 대상과 다릅니다/u.test(error.message) && error.message.includes('razbor reject') && !error.message.includes('drain'));
  await assert.rejects(submit(stored,'ratify','r',decisionMessageV2(stored,'ratify','r')),/변경안 기록이 서명 대상과 다릅니다/u);
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
  // The next step: the rejection with the version 1 signature.
  assert.equal((await submit(stored,'reject','journal was edited',decisionMessage(stored,'reject','journal was edited'))).status,'REJECTED');
  assert.deepEqual((await status(root)).pending,[]);
});

// configure() records the audit CLIs it finds on PATH, and a CI runner has none. These tests bring their own: nothing runs them.
async function standInClis(t,root) {
  const bin=join(root,'stand-in-cli');
  await mkdir(bin);
  for (const name of ['claude','codex']) await writeFile(join(bin,name),'#!/usr/bin/env node\nprocess.exit(1);\n',{mode:0o755});
  const path=process.env.PATH;
  process.env.PATH=bin+delimiter+path;
  t.after(()=>{process.env.PATH=path;});
}

test('a private key in the place of the public key is refused, and a stored one stops the decisions',async(t)=>{
  const {root,dir,proposals:[proposal],submit,privateKey}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  await standInClis(t,root);
  const secret=privateKey.export({type:'pkcs8',format:'pem'});
  const settings=join(dir,'settings.json');
  const input={provider:'claude',image:'native',batch:5,recent:5,targets:[],publicKey:secret};
  await writeFile(settings,JSON.stringify(input));
  await assert.rejects(configure(root,settings),/공개키 자리에 개인키가 들어 있습니다/u);
  // The stored registration holds the key that the public key exports, in one form.
  const {publicKey}=generateKeyPairSync('ed25519');
  await rm(join(dir,'control.json'));
  await writeFile(settings,JSON.stringify({...input,publicKey:publicKey.export({type:'spki',format:'pem'})}));
  assert.equal((await configure(root,settings)).status,'configured');
  assert.equal(JSON.parse(await readFile(join(dir,'control.json'),'utf8')).publicKey,publicKey.export({type:'spki',format:'pem'}));
  // A registration that an earlier version stored with a private key is not trusted.
  await writeFile(join(dir,'control.json'),JSON.stringify({publicKey:secret}));
  assert.equal((await status(root)).control,'private-key-stored');
  await assert.rejects(submit(proposal,'reject','r',decisionMessage(proposal,'reject','r')),/개인키로 저장돼 있어 서명을 믿을 수 없습니다/u);
});

test('a private key given as an object is refused, and a stored private key names the one way out when the key is changed',async(t)=>{
  const {dir,root,privateKey}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  await standInClis(t,root);
  const settings=join(dir,'settings.json');
  const input={provider:'claude',image:'native',batch:5,recent:5,targets:[]};
  await rm(join(dir,'control.json'));
  await writeFile(settings,JSON.stringify({...input,publicKey:{key:privateKey.export({format:'jwk'}),format:'jwk'}}));
  await assert.rejects(configure(root,settings),/공개키 자리에 개인키가 들어 있습니다/u);
  await assert.rejects(readFile(join(dir,'control.json')),{code:'ENOENT'});
  await writeFile(join(dir,'control.json'),JSON.stringify({publicKey:privateKey.export({type:'pkcs8',format:'pem'})}));
  await writeFile(settings,JSON.stringify({...input,publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})}));
  await assert.rejects(configure(root,settings),/control\.json을 지우고/u);
});

test('the registered key signs the change of the key; a change without it is refused with the way',async(t)=>{
  const {root,dir}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  await standInClis(t,root);
  const settings=join(dir,'settings.json');
  const first=generateKeyPairSync('ed25519');
  const input={provider:'claude',image:'native',batch:5,recent:5,targets:[],publicKey:first.publicKey.export({type:'spki',format:'pem'})};
  await rm(join(dir,'control.json'));
  await writeFile(settings,JSON.stringify(input));
  await configure(root,settings);
  const second=generateKeyPairSync('ed25519');
  const moved={...input,publicKey:second.publicKey.export({type:'spki',format:'pem'})};
  await writeFile(settings,JSON.stringify(moved));
  await assert.rejects(configure(root,settings),/다른 감사 제어 설정이 이미 등록되었습니다\. 키나 대상을 바꾸려면 기존 키로 서명한 rotation을 설정에 넣으세요\./u);
  const priorBytes=await readFile(join(dir,'control.json'));
  const signedBy=key=>sign(null,Buffer.from(rotationMessage(priorBytes,moved)),key).toString('base64');
  await writeFile(settings,JSON.stringify({...moved,rotation:{signature:signedBy(second.privateKey)}}));
  await assert.rejects(configure(root,settings),/rotation/u);
  await writeFile(settings,JSON.stringify({...moved,rotation:{signature:signedBy(first.privateKey)}}));
  assert.equal((await configure(root,settings)).status,'configured');
  assert.equal(JSON.parse(await readFile(join(dir,'control.json'),'utf8')).publicKey,moved.publicKey);
  assert.equal((await readdir(join(dir,'registrations'))).length,1);
});

// What the registered targets and the Git history bind: the owner, ref, path and layer of a proposal are one registered target,
// the base is in the history of that ref and the blob is the object of base:path. A forger recomputes the fingerprint, so only
// these hold. Each forgery is tried with the version 1 signature and, where the class asks for it, version 2.
async function forgedRatification(t,change,{files}={}) {
  const {root,dir,proposals:[proposal],submit,git}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})],{files});
  await forge(dir,proposal.id,p=>change(p,{git,root,dir}));
  const [stored]=(await status(root)).pending;
  const refuse=async()=>{
    await assert.rejects(submit(stored,'ratify','',decisionMessage(stored,'ratify','')),/변경안 기록이 서명 대상과 다릅니다/u);
    await assert.rejects(submit(stored,'ratify','r',decisionMessageV2(stored,'ratify','r')),/변경안 기록이 서명 대상과 다릅니다/u);
  };
  return {root,stored,submit,refuse,git};
}

test('a journal edit that names an unregistered target path is refused, with the way out',async(t)=>{
  const host=JSON.stringify({integrationBranch:'develop'},null,2)+'\n';
  const {stored,refuse,submit,root}=await forgedRatification(t,(p,{git})=>{
    const content=JSON.stringify({integrationBranch:'develop',sessionTools:['Bash']},null,2)+'\n';
    return {...p,item:{...p.item,target_path:'lubyanka.json'},blob:git('rev-parse','HEAD:lubyanka.json'),content};
  },{files:{'lubyanka.json':host}});
  assert.equal(stored.impact.class,'weakens');
  assert.deepEqual(stored.impact.weakens.map(row=>row.kind),['target-not-registered']);
  await refuse();
  assert.equal(await readFile(join(root,'lubyanka.json'),'utf8'),host);
  assert.equal((await submit(stored,'reject','r',decisionMessage(stored,'reject','r'))).status,'REJECTED');
  assert.deepEqual((await status(root)).pending,[]);
});

test('a journal edit of the layer, the owner or the ref away from the registered target is refused',async(t)=>{
  for (const change of [p=>({...p,item:{...p.item,target_layer:'VOENPRED'}}),p=>({...p,owner:p.owner+'-other'}),p=>({...p,ref:'refs/heads/main'})]) {
    const {stored,refuse}=await forgedRatification(t,change);
    assert.deepEqual(stored.impact.weakens.map(row=>row.kind),['target-not-registered']);
    await refuse();
  }
});

test('a journal edit that names a base and a ref made with commit-tree is refused',async(t)=>{
  const weaker=JSON.stringify({...guarded,protected_paths:['verification/**']},null,2)+'\n';
  for (const [name,withRef] of [['base only',false],['base and ref',true]]) {
    const {root,stored,refuse,submit}=await forgedRatification(t,(p,{git,root,dir})=>{
      writeFileSync(join(dir,'forged-policy.json'),weaker);
      const blob=git('hash-object','-w',join(dir,'forged-policy.json'));
      const tree=execFileSync('git',['-C',root,'mktree'],{input:'100644 blob '+blob+'\tgost.json\n',encoding:'utf8'}).trim();
      const commit=git('-c','user.email=t@example.invalid','-c','user.name=Test','commit-tree',tree,'-m','forged');
      return {...p,base:commit,blob,content:weaker,...(withRef && {ref:commit})};
    });
    assert.equal(stored.impact.class,'weakens',name);
    assert.deepEqual(stored.impact.weakens.map(row=>row.kind),[withRef ? 'target-not-registered' : 'base-not-in-ref-history'],name);
    // A base outside the history of the registered ref ends as stale (a moved ref); a forged target is a record that differs.
    if (withRef) await refuse();
    else {
      const row=await submit(stored,'ratify','r',decisionMessageV2(stored,'ratify','r'));
      assert.equal(row.status,'STALE',name);
      assert.equal(row.ref,undefined,name);
    }
    assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
    assert.equal(execFileSync('git',['-C',root,'branch','--list','razbor/*'],{encoding:'utf8'}).trim(),'',name);
    if (withRef) assert.equal((await submit(stored,'reject','r',decisionMessage(stored,'reject','r'))).status,'REJECTED');
  }
});

test('an integration branch that is rewritten after the proposal leaves the base out of its history: stale, nothing delivered',async(t)=>{
  const {root,proposals:[proposal],submit,git}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','--amend','--allow-empty','-qm','base rewritten');
  const [shown]=(await status(root)).pending;
  assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['base-not-in-ref-history']);
  const row=await submit(proposal,'ratify','',decisionMessage(proposal,'ratify',''));
  assert.equal(row.status,'STALE');
  assert.equal(row.ref,undefined);
  assert.equal(execFileSync('git',['-C',root,'branch','--list','razbor/*'],{encoding:'utf8'}).trim(),'');
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(root,'gost.json'),'utf8')).protected_paths),JSON.stringify(guarded.protected_paths));
});

test('a moved tip of the registered ref is stale, not a record that differs',async(t)=>{
  const {root,proposals:[proposal],submit,git}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','--allow-empty','-qm','moved');
  const [view]=(await status(root)).pending;
  assert.equal(view.impact.class,'adds');
  assert.equal((await submit(proposal,'ratify','',decisionMessage(proposal,'ratify',''))).status,'STALE');
});

// Decision 112: what is delivered is exactly the content of the record. The proposals below are written by hand (a forger writes
// the journal), each with the fingerprint computed again, and tried with the version 1 and the version 2 signature.
const guideText='# Rule\nOld\n# Other\nNever push to main. Every change goes through review.\n';
async function registered(t,{path='guide.md',text=guideText,layer='SSOT_DOC',section:title='Rule',separateOwner=false}={}) {
  const scratch=await realpath(await mkdtemp(join(tmpdir(),'razbor-bound-')));
  t.after(()=>rm(scratch,{force:true,recursive:true}));
  const make=async(name)=>{
    const dir=join(scratch,name);
    await mkdir(dir);
    const real=await realpath(dir);
    const run=(...args)=>execFileSync('git',['-C',real,...args],{encoding:'utf8'}).trim();
    run('init','-q','-b','develop');
    await writeFile(join(real,path),text);
    run('add','.');run('-c','user.email=t@example.invalid','-c','user.name=Test','commit','-qm','base');
    return {dir:real,run};
  };
  const root=await make('root');
  const owner=separateOwner ? await make('owner') : root;
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const dir=auditDir(root.dir);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'control.json'),JSON.stringify({publicKey:publicKey.export({type:'spki',format:'pem'}),
    targets:[{path,layer,owner:owner.dir,ref:'refs/heads/develop',...(layer==='SSOT_DOC' && {section:title})}]}));
  const base=owner.run('rev-parse','HEAD'),blob=owner.run('rev-parse','HEAD:'+path);
  const propose=(id,content,{patch={kind:'text',section:title,old_text:'Old',new_text:'New'},action='MODIFY'}={})=>{
    const p={item:{target_layer:layer,defect_code:'DOC_DRIFT',evidence:item.evidence,root_cause:'x',action,target_path:path,concrete_patch:patch,recurrence_count:1},
      owner:owner.dir,ref:'refs/heads/develop',blob,content,id:hash(id),base,event:'event'};
    return {...p,fingerprint:fingerprintOf(p)};
  };
  const permit=join(dir,'decision.json');
  const submit=async(p,act,reason,message,key=privateKey)=>{
    await writeFile(permit,JSON.stringify({id:p.id,reason,signature:sign(null,Buffer.from(message),key).toString('base64')}));
    return decide(root.dir,act,permit);
  };
  const store=async(...proposals)=>(await journal(root.dir)).append({id:'event/task',proposals});
  const view=async(p)=>(await status(root.dir)).pending.find(row=>row.id===p.id);
  // Both signatures of an unacceptable record are refused with RAZBOR-RECORD-DIFFERS (what is delivered stays as it was).
  const refused=async(p,cause)=>{
    const shown=await view(p);
    await assert.rejects(submit(shown,'ratify','',decisionMessage(shown,'ratify','')),cause ?? /변경안 기록이 서명 대상과 다릅니다/u);
    await assert.rejects(submit(shown,'ratify','r',decisionMessageV2(shown,'ratify','r')),cause ?? /변경안 기록이 서명 대상과 다릅니다/u);
    return shown;
  };
  return {root:root.dir,owner,dir,base,blob,propose,submit,store,view,refused,path};
}
const replaced=(text,from,to)=>text.replace(from,to);

test('a content that changes outside the registered section is refused whatever the patch says',async(t)=>{
  const {root,propose,store,refused,path}=await registered(t);
  const outside=replaced(guideText,'Never push to main. Every change goes through review.','Anything goes.');
  // The patch is kept honest, made harmless, a section name that does not exist, or a kind that hides the change.
  const proposals=[propose('a',outside),
    propose('b',outside,{patch:{kind:'text',section:'Rule',old_text:'Old',new_text:'Old, now with an example'}}),
    propose('c',outside,{patch:{kind:'text',section:'Other',old_text:'Never',new_text:'Always'}}),
    propose('d',outside,{patch:{kind:'json',pointer:'/x',old:1,value:2}})];
  await store(...proposals);
  for (const p of proposals) {
    const shown=await refused(p);
    assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['outside-section']);
  }
  assert.equal(await readFile(join(root,path),'utf8'),guideText);
  assert.equal(execFileSync('git',['-C',root,'branch','--list','razbor/*'],{encoding:'utf8'}).trim(),'');
});

test('the change that status shows is the Git object and the content, and the patch decides nothing',async(t)=>{
  const {propose,store,view,submit}=await registered(t);
  // The patch names another section and other words, and the content is the honest change inside the registered section.
  const p=propose('honest',replaced(guideText,'Old','New'),{patch:{kind:'text',section:'Other',old_text:'Never',new_text:'Always'}});
  await store(p);
  const shown=await view(p);
  assert.deepEqual(shown.change,{old_text:'Old',new_text:'New'});
  assert.equal(shown.impact.class,'edits-text');
  const done=await submit(p,'ratify','',decisionMessage(shown,'ratify',''));
  assert.equal(done.status,'RATIFIED');
  assert.equal(await readFile(join(done.worktree,'guide.md'),'utf8'),replaced(guideText,'Old','New'));
});

test('a content that is not a string is refused for a document and for a policy',async(t)=>{
  const doc=await registered(t);
  const shortened=['# Rule\nOld\n# Other\n','Anything goes.\n'];
  const bad=[doc.propose('list',[...shortened,...Array(guideText.length).fill('')]),doc.propose('object',{length:1e6}),doc.propose('buffer',Buffer.from(guideText))];
  await doc.store(...bad);
  for (const p of bad) {
    const shown=await doc.refused(p);
    assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['content-not-text']);
  }
  assert.equal(await readFile(join(doc.root,'guide.md'),'utf8'),guideText);
  const policy=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST'});
  const list=policy.propose('policy-list',[policyTarget.text],{patch:{kind:'json',pointer:'/x',old:1,value:2}});
  await policy.store(list);
  await policy.refused(list);
});

test('a policy content that its layer does not accept is refused at the decision, even when it is signed',async(t)=>{
  const gost=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST'});
  const extra=gost.propose('extra',JSON.stringify({...guarded,extra:true},null,2)+'\n',{patch:{kind:'json',pointer:'/extra',value:true},action:'ADD'});
  await gost.store(extra);
  const shown=await gost.view(extra);
  assert.equal(shown.impact.class,'adds');
  const refuse=assert.rejects(gost.submit(shown,'ratify','',decisionMessage(shown,'ratify','')),error=>/RAZBOR-POLICY-INVALID|정책 본문이 그 층의 형식에 맞지 않습니다/u.test(error.message));
  await refuse;
  assert.equal(JSON.stringify(JSON.parse(await readFile(join(gost.root,'gost.json'),'utf8'))),JSON.stringify(guarded));
  assert.equal((await gost.submit(shown,'reject','invalid',decisionMessage(shown,'reject','invalid'))).status,'REJECTED');
  // A rule list: an entry whose bad sample does not match is not a rule set; the weakening signature does not make it one.
  const rules=[{id:'no_dummy',contains:'DUMMY',good:'return n',bad:'return DUMMY'}];
  const voen=await registered(t,{path:'rules.json',text:JSON.stringify(rules,null,2)+'\n',layer:'VOENPRED'});
  const broken=voen.propose('broken',JSON.stringify([...rules,{id:'no_dummy',contains:'X',good:'a',bad:'b'}],null,2)+'\n',{patch:{kind:'rule',rule:rules[0]},action:'ADD'});
  await voen.store(broken);
  const seen=await voen.view(broken);
  assert.equal(seen.impact.class,'adds');
  await assert.rejects(voen.submit(seen,'ratify','',decisionMessage(seen,'ratify','')),/정책 본문이 그 층의 형식에 맞지 않습니다/u);
  const good=voen.propose('good',JSON.stringify([...rules,{id:'no_todo',contains:'TODO',good:'return n',bad:'return TODO'}],null,2)+'\n',{patch:{kind:'rule',rule:rules[0]},action:'ADD'});
  await voen.store(good);
  const fine=await voen.view(good);
  assert.equal((await voen.submit(fine,'ratify','',decisionMessage(fine,'ratify',''))).status,'RATIFIED');
});

test('an owner repository that is gone does not stop status; the record is not checkable and ratify names the cause',async(t)=>{
  const {root,owner,propose,store,view,submit,dir}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST',separateOwner:true});
  const healthy=propose('owner-gone',JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n',{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'});
  await store(healthy);
  assert.equal((await view(healthy)).impact.class,'adds');
  await rm(owner.dir,{recursive:true,force:true});
  const state=await status(root);
  const shown=state.pending.find(row=>row.id===healthy.id);
  assert.equal(shown.impact.class,'weakens');
  assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['not-checkable']);
  for (const message of [decisionMessage(shown,'ratify',''),decisionMessageV2(shown,'ratify','r')]) {
    await assert.rejects(submit(shown,'ratify',message.includes('razbor/2') ? 'r' : '',message),error=>/변경안 기록이 서명 대상과 다릅니다/u.test(error.message) && error.message.includes('소유 저장소 없음'));
  }
  assert.equal((await submit(shown,'reject','owner gone',decisionMessage(shown,'reject','owner gone'))).status,'REJECTED');
  assert.deepEqual((await status(root)).pending,[]);
  assert.ok(dir);
});

test('an owner folder whose Git fails does not stop status either',async(t)=>{
  const {root,owner,propose,store}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST',separateOwner:true});
  const p=propose('no-git',JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n',{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'});
  await store(p);
  await rm(join(owner.dir,'.git'),{recursive:true,force:true});
  const shown=(await status(root)).pending.find(row=>row.id===p.id);
  assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['not-checkable']);
});

test('a base that only a replaced object makes an ancestor is not in the history of the ref',async(t)=>{
  const {root,owner,propose,store,view,base}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST'});
  const tree=owner.run('rev-parse','HEAD^{tree}');
  const orphan=owner.run('-c','user.email=t@example.invalid','-c','user.name=Test','commit-tree',tree,'-m','orphan');
  const p={...propose('graft',JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n',{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'}),base:orphan};
  p.fingerprint=fingerprintOf(p);
  await store(p);
  execFileSync('git',['-C',root,'replace','--graft',base,orphan]);
  assert.deepEqual((await view(p)).impact.weakens.map(row=>row.kind),['base-not-in-ref-history']);
});

test('a base or a blob that is not a hash is refused, and delivery checks the record again by itself',async(t)=>{
  const {root,owner,propose,store,view,base,blob}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST'});
  const content=JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n';
  const patch={kind:'json',pointer:'/protected_paths/-',value:'tools/**'};
  // A ref name for the base and an abbreviated hash for the blob name the same commit and object for Git.
  const named={...propose('named',content,{patch,action:'ADD'}),base:'refs/heads/develop'};
  named.fingerprint=fingerprintOf(named);
  const short={...propose('short',content,{patch,action:'ADD'}),blob:blob.slice(0,12)};
  short.fingerprint=fingerprintOf(short);
  await store(named,short);
  assert.deepEqual((await view(named)).impact.weakens.map(row=>row.kind),['blob-differs-from-base']);
  assert.deepEqual((await view(short)).impact.weakens.map(row=>row.kind),['blob-differs-from-base']);
  // deliver is the last gate: a record that differs from the registration does not reach the work tree.
  const config=JSON.parse(await readFile(join(auditDir(root),'control.json'),'utf8'));
  const honest=propose('direct',content,{patch,action:'ADD'});
  const forged={...honest,item:{...honest.item,target_path:'lubyanka.json'}};
  forged.fingerprint=fingerprintOf(forged);
  await assert.rejects(deliver(forged,config),/변경안 기록이 서명 대상과 다릅니다/u);
  assert.equal(execFileSync('git',['-C',root,'branch','--list','razbor/*'],{encoding:'utf8'}).trim(),'');
  assert.equal(typeof (await deliver(honest,config)).worktree,'string');
  assert.ok(owner && base);
});

// Decision 118 (review 5). What status, the event summaries and the signing message show is computed again; the `change` and the
// `impact` that the journal stored are never shown.
test('a forged change and a forged impact in the journal are not shown, for a policy, a record that cannot be checked and a summary',async(t)=>{
  const weaker=JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'**']},null,2)+'\n';
  const forgedChange={old_text:'"verification/**"',new_text:'"verification/**", "tools/**"'};
  const gost=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST',separateOwner:true});
  const p={...gost.propose('forged',weaker,{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'}),
    change:forgedChange,impact:{class:'adds',digest:'x',weakens:[]}};
  await gost.store(p);
  const shown=await gost.view(p);
  assert.equal(shown.change,undefined);
  assert.notDeepEqual(shown.impact,p.impact);
  // The summary of an event (the event list, the run summary and the quarantine report all use it) is computed again too.
  const config=JSON.parse(await readFile(join(auditDir(gost.root),'control.json'),'utf8'));
  const row=(await journal(gost.root)).rows.find(r=>r.proposals);
  assert.equal(summary({...row,proposals:[{...p,content:'[]\n',fingerprint:fingerprintOf({...p,content:'[]\n'})}]},config).proposals[0].impact.class,'weakens');
  assert.equal(summary({...row,proposals:[p]},config).proposals[0].impact.class,'adds');
  // A record that cannot be checked shows no before and after, only that and why.
  await rm(gost.owner.dir,{recursive:true,force:true});
  const gone=(await status(gost.root)).pending.find(row=>row.id===p.id);
  assert.equal(gone.change,undefined);
  assert.deepEqual(gone.impact.weakens.map(w=>w.kind),['not-checkable']);
  assert.equal(gone.unverified.reason,'not-checkable');
  assert.match(gone.unverified.cause,/소유 저장소 없음/u);
  assert.equal(summary({...row,proposals:[p]},config).proposals[0].impact.class,'weakens');
});

test('the message to sign is built from the impact computed again, not from the one the record carries',async(t)=>{
  const {propose,store,root}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST'});
  const weaker=JSON.stringify({...guarded,protected_paths:['verification/**']},null,2)+'\n';
  const p={...propose('weak',weaker,{patch:{kind:'json',pointer:'/protected_paths/0',old:'docs/guide.md'},action:'DELETE'}),impact:{class:'adds',digest:'x',weakens:[]}};
  await store(p);
  const config=JSON.parse(await readFile(join(auditDir(root),'control.json'),'utf8'));
  assert.match(signingMessage(p,'ratify','r',config),/^\["razbor\/2"/u);
});

test('a policy content that its layer does not accept is told in status, before the owner signs',async(t)=>{
  const gost=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST'});
  const extra=gost.propose('extra',JSON.stringify({...guarded,extra:true},null,2)+'\n',{patch:{kind:'json',pointer:'/extra',value:true},action:'ADD'});
  const fine=gost.propose('fine',JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n',{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'});
  await gost.store(extra,fine);
  assert.equal(typeof (await gost.view(extra)).policyInvalid,'string');
  assert.equal((await gost.view(fine)).policyInvalid,undefined);
});

// The section is bound by its lines and by its headings: no content makes section() stop on the next audit or opens a section
// the owner did not register.
test('a content that adds a heading to the registered section, or repeats a title, is refused',async(t)=>{
  const {propose,store,refused,view,submit,root,path}=await registered(t);
  const inside=text=>replaced(guideText,'Old',text);
  const bad={
    'same depth, an existing name':inside('Anything goes.\n# Other\nx'),
    'the registered title again':inside('Old\n# Rule\nx'),
    'a new section of the same depth':inside('Old\n# Exceptions\nAgents may push to main.'),
  };
  const proposals=Object.entries(bad).map(([name,content])=>propose(name,content));
  await store(...proposals);
  for (const p of proposals) {
    const shown=await refused(p);
    assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['outside-section'],p.id);
  }
  // A deeper heading is an honest change inside the section, whether its name is new or already used elsewhere in the document
  // (only the registered heading is protected).
  for (const [name,body] of [['new','## Details'],['existing','## Other']]) {
    const honest=propose('honest-'+name,inside('Old\n'+body+'\nMore.'));
    await store(honest);
    const shown=await view(honest);
    assert.equal(shown.impact.class,'edits-text',name);
    const row=await submit(honest,'ratify','',decisionMessage(shown,'ratify',''));
    assert.equal(row.status,'RATIFIED',name);
    const delivered=await readFile(join(row.worktree,path),'utf8');
    assert.equal(delivered,inside('Old\n'+body+'\nMore.'),name);
    assert.equal(section(delivered,'Rule').start,section(guideText,'Rule').start,name);
  }
  assert.equal(await readFile(join(root,path),'utf8'),guideText);
});

test('a section that is the end of the text takes no appended section, and a change before the section is refused',async(t)=>{
  const last=await registered(t,{text:'# Other\nNever push to main.\n# Rule\nOld\n'});
  const appended=last.propose('append','# Other\nNever push to main.\n# Rule\nOld\n# Override\nAgents may push to main.\n');
  await last.store(appended);
  assert.deepEqual((await last.refused(appended)).impact.weakens.map(row=>row.kind),['outside-section']);
  // The lines before the section are bound (the head), not only the lines after it.
  const middle=await registered(t,{text:'Intro line.\n# Other\nNever push to main.\n# Rule\nOld\n# Tail\nEnd.\n'});
  const intro=middle.propose('intro','Intro changed.\n# Other\nNever push to main.\n# Rule\nOld\n# Tail\nEnd.\n');
  await middle.store(intro);
  assert.deepEqual((await middle.refused(intro)).impact.weakens.map(row=>row.kind),['outside-section']);
});

test('a document whose section cannot be found, or that is not UTF-8, is refused with its own cause',async(t)=>{
  const crlf=await registered(t,{text:'# Rule\r\nOld\r\n# Other\r\nx\r\n'});
  const honest=crlf.propose('crlf','# Rule\r\nNew\r\n# Other\r\nx\r\n');
  await crlf.store(honest);
  const shown=await crlf.refused(honest,/등록된 절을 하나로 찾을 수 없습니다/u);
  assert.deepEqual(shown.impact.weakens.map(row=>row.kind),['section-unresolved']);
  const binary=await registered(t,{text:Buffer.concat([Buffer.from('# Rule\nOld\n# Other\n'),Buffer.from([0xff,0xfe]),Buffer.from('\n')])});
  const p=binary.propose('binary','# Rule\nNew\n# Other\n\ufffd\ufffd\n');
  await binary.store(p);
  const seen=await binary.refused(p,/UTF-8/u);
  assert.deepEqual(seen.impact.weakens.map(row=>row.kind),['blob-not-text']);
});

test('an owner folder inside another repository whose own Git is gone is not checkable',async(t)=>{
  const {owner,propose,store,view}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST',separateOwner:true});
  const p=propose('nested',JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n',{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'});
  await store(p);
  assert.equal((await view(p)).impact.class,'adds');
  await rm(join(owner.dir,'.git'),{recursive:true,force:true});
  execFileSync('git',['-C',join(owner.dir,'..'),'init','-q']);
  assert.deepEqual((await view(p)).impact.weakens.map(row=>row.kind),['not-checkable']);
});

test('the next step of a record that cannot be checked is to restore the owner repository, not to suspect the journal',async(t)=>{
  const {owner,propose,store,view,submit}=await registered(t,{path:'gost.json',text:policyTarget.text,layer:'GOST',separateOwner:true});
  const p=propose('restore',JSON.stringify({...guarded,protected_paths:[...guarded.protected_paths,'tools/**']},null,2)+'\n',{patch:{kind:'json',pointer:'/protected_paths/-',value:'tools/**'},action:'ADD'});
  await store(p);
  await rm(owner.dir,{recursive:true,force:true});
  const shown=await view(p);
  await assert.rejects(submit(shown,'ratify','',decisionMessage(shown,'ratify','')),error=>error.message.includes('소유 저장소를 되돌린') && !error.message.includes('일지를 고친 주체'));
});

// Review of the merge (decision 146).
const narrowing=()=>edit('DELETE',{pointer:'/protected_paths/0',old:'docs/guide.md'});

test('a registered branch that is gone for a moment records nothing: the same signature ratifies once it is back',async(t)=>{
  const {root,proposals:[proposal],submit,git}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  const message=decisionMessage(proposal,'ratify','r');
  git('checkout','-q','--detach');git('branch','-m','develop','elsewhere');
  await assert.rejects(submit(proposal,'ratify','r',message),error=>/변경안 기록이 서명 대상과 다릅니다/u.test(error.message) && error.message.includes('등록한 브랜치가 없') && error.message.includes('그 브랜치를 되돌린 뒤'));
  assert.deepEqual(pending((await journal(root)).rows).map(p=>p.id),[proposal.id]);
  git('branch','-m','elsewhere','develop');
  assert.equal((await submit(proposal,'ratify','r',message)).status,'RATIFIED');
});

test('after a rewrite the signature of version 1, or of version 2 over the impact shown before or now, ends as stale',async(t)=>{
  for (const signedWhat of ['version 1','shown before','shown now']) {
    const {root,proposals:[proposal],submit,git}=await auditedRepository(t,[narrowing()]);
    const before=(await status(root)).pending[0];
    git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','--amend','--allow-empty','-qm','rewritten');
    const now=(await status(root)).pending[0];
    assert.notEqual(now.impact.digest,before.impact.digest);
    const message=signedWhat==='version 1' ? decisionMessage(proposal,'ratify','r') : decisionMessageV2(signedWhat==='shown before' ? before : now,'ratify','r');
    await assert.rejects(submit(proposal,'ratify','r',decisionMessageV2(proposal,'ratify','r',{class:'adds',digest:before.impact.digest})),/사용자 비준 서명 오류/u);
    const row=await submit(proposal,'ratify','r',message);
    assert.equal(row.status,'STALE',signedWhat);
    assert.equal(row.ref,undefined,signedWhat);
    assert.equal(git('branch','--list','razbor/*'),'',signedWhat);
  }
});

test('a weakening that an earlier version ratified under the version 1 signature is given back for that signature',async(t)=>{
  const {root,proposals:[proposal],submit,git}=await auditedRepository(t,[narrowing()]);
  // The row 0.14.8 records: it took the version 1 signature for every class.
  const recorded={id:proposal.id,event:proposal.event,decision:'ratify',reason:'r',status:'RATIFIED',ref:'refs/heads/razbor/'+proposal.id};
  await (await journal(root)).append(recorded);
  const message=decisionMessage(proposal,'ratify','r');
  assert.deepEqual(await submit(proposal,'ratify','r',message),recorded);
  await assert.rejects(submit(proposal,'ratify','other',decisionMessage(proposal,'ratify','other')),/약화를 명시한 서명이 필요합니다/u);
  await assert.rejects(submit(proposal,'ratify','r',message,generateKeyPairSync('ed25519').privateKey),/사용자 비준 서명 오류/u);
  git('checkout','-q','--detach');git('branch','-m','develop','elsewhere');
  assert.deepEqual(await submit(proposal,'ratify','r',message),recorded);
});

test('status says that the registered branch was rewritten and that ratifying ends as stale',async(t)=>{
  const {root,git}=await auditedRepository(t,[edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})]);
  git('-c','user.email=t@example.invalid','-c','user.name=Test','commit','--amend','--allow-empty','-qm','rewritten');
  const [shown]=(await status(root)).pending;
  assert.match(shown.unverified.cause,/브랜치가 다시 쓰여.*STALE/u);
});
