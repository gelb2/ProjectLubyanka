import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateECN } from '../notes-research/oracle-scaffold/ecn.mjs';
import { auditDir } from '../notes-research/oracle-scaffold/razbor-evidence.mjs';
import { decisionMessage, decide } from '../notes-research/oracle-scaffold/razbor.mjs';
import { exclusive, journal, pending } from '../notes-research/oracle-scaffold/razbor-store.mjs';
import { hash } from '../notes-research/oracle-scaffold/project.mjs';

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
  await writeFile(join(dir,'control.json'),JSON.stringify(config));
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
  const moduleUrl=new URL('../notes-research/oracle-scaffold/razbor-store.mjs',import.meta.url).href;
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
