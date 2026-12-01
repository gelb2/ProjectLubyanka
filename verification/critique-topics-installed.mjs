// Use only the public CLI of the installed tarball and a new Git host.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {configureWorkflow} from './workflow-project.mjs';

const bin=realpathSync(process.argv[2]), image=process.argv[3];
const space=realpathSync(mkdtempSync(join(tmpdir(),'critique-topics-')));
const root=join(space,'host');
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'};
const primary='LUBYANKA-SELF-CRITIQUE.md', second='lubyanka-critiques/delivery.md';
const firstOrder='Inspect a packaging regression.', secondOrder='Inspect delivery evidence.';
function cli(action,args=[],expected=0) {
  const r=spawnSync(process.execPath,[bin,action,root,...args],{env,encoding:'utf8'});
  assert.equal(r.status,expected,action+' '+r.stderr+' '+r.stdout);
  return expected===0 ? JSON.parse(r.stdout) : r.stderr;
}
try {
  mkdirSync(root);
  const git=(...args)=>execFileSync('git',args,{cwd:root,env});
  git('init','-qb','develop');
  configureWorkflow(root,bin,env,image,'develop',[firstOrder,secondOrder]);
  writeFileSync(join(root,'contract.md'),'Topic routing contract\n');
  const one='# Packaging\nUnique packaging incident.\n';
  const hundred=Array.from({length:100},(_,i)=>i===0?'# Delivery':'Delivery evidence '+i).join('\r\n')+'\r\n';
  writeFileSync(join(root,primary),one);
  const source=join(space,'source.md'), order=join(space,'order.txt');
  writeFileSync(source,hundred+'line 101');
  assert.match(cli('topic-add',['delivery',source],1),/100줄/u);
  assert.deepEqual(cli('topics').topics,[primary]);
  writeFileSync(source,hundred);
  assert.equal(cli('topic-add',['delivery',source]).topic,second);
  assert.deepEqual(readFileSync(join(root,second)),readFileSync(source));
  assert.ok(cli('topic-add',['delivery',source],1));
  assert.deepEqual(cli('topics').topics,[primary,second]);
  git('add','.');git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','host contracts and topics');
  writeFileSync(order,firstOrder);
  assert.match(cli('begin',[order],1),/--topic/u);
  assert.match(cli('begin',[order,'--topic','contract.md'],1),/등록되지/u);
  for (const [instruction,topic,content,other] of [[firstOrder,primary,one,second],[secondOrder,second,hundred,primary]]) {
    writeFileSync(order,instruction);
    const begin=cli('begin',[order,'--kind','answer','--topic',topic]);
    assert.deepEqual(begin.selfCritique.map(x=>x.content),[content]);
    assert.equal(begin.topic,topic);
    assert.match(cli('begin',[order,'--kind','answer','--resume','--topic',other],1),/달라/u);
    const task=cli('begin',[order,'--kind','answer','--resume']);
    assert.equal(task.reviewPath,begin.reviewPath);
    assert.deepEqual(task.selfCritique,begin.selfCritique);
    const plan=join(space,'plan.json');
    const decision={id:'CONTRACT',path:other,quote:content.split(/\r?\n/u)[1],decision:'Read contract.md',reason:'Check the pinned contract',falsifier:'File is empty'};
    writeFileSync(plan,JSON.stringify({instruction,decisions:[decision]}));
    assert.ok(cli('plan',[plan],1));
    decision.path=topic;
    writeFileSync(plan,JSON.stringify({instruction,decisions:[decision]}));
    cli('plan',[plan]);
    const verified=cli('verify',['plan']);
    assert.equal(verified.status,'pass');
    const doc=JSON.parse(readFileSync(task.reviewPath));
    const note={status:'retained',summary:'Read the pinned file',evidence:'contract.md'};
    doc.review={instruction,oracle:note,selfCritique:note,remaining:[],
      codeReview:{result:'not-applicable',argument:'Inspect evidence'},target:{task:task.task,phase:'plan',tree:verified.tree},
      claims:[{id:'CONTRACT',case:'contract',outcome:'verified',target:'plan:'+verified.tree,statement:'Contract file is present',
        evidence:[{kind:'source',path:'contract.md',sha256:createHash('sha256').update(readFileSync(join(root,'contract.md'))).digest('hex')}]}]};
    writeFileSync(task.reviewPath,JSON.stringify(doc));
    assert.equal(cli('finish',['plan']).verification.stage,'plan');
  }
  writeFileSync(join(root,second),hundred+'line 101');
  assert.match(cli('begin',[order,'--topic',second],1),/100줄/u);
  console.log('Installed topic routing: two distinct orders each received one full topic, new registration preserved bytes, 100 lines passed, 101 rejected, resume/plan/verify/finish passed for both.');
} finally { rmSync(space,{recursive:true,force:true}); }
