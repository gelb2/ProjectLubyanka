// Exercise the installed receiving hook with an independent test issuer and real pushes.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtempSync, writeFileSync, chmodSync, rmSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

const temp=mkdtempSync(join(tmpdir(),'integration-receive-'));
const entry=join(dirname(realpathSync(process.argv[2])),'integration.mjs');
const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
const git=(root,...args)=>execFileSync('git',args,{env,cwd:root,encoding:'utf8'}).trim();
const issuer=generateKeyPairSync('ed25519'), stranger=generateKeyPairSync('ed25519');
try {
  const copy=join(temp,'client'), bare=join(temp,'receiver.git');
  git(temp,'init','--template=','-qb','develop',copy);
  git(copy,'commit','--allow-empty','-qm','baseline');
  const base=git(copy,'rev-parse','HEAD'), ref='refs/heads/develop';
  git(temp,'clone','-q','--no-local','--bare',copy,bare);
  const policy={algorithm:'lubyanka-integration-v1',ref,baseline:base,project:'test-host',publicKey:issuer.publicKey.export({type:'spki',format:'pem'})};
  const file=join(temp,'public.json');
  writeFileSync(file,JSON.stringify(policy));
  execFileSync(process.execPath,[entry,'protect',bare,file],{env});
  const transport=join(temp,'git-transport');
  writeFileSync(transport,'#!/bin/sh\nfor arg do SSH_ORIGINAL_COMMAND=$arg; done\nexport SSH_ORIGINAL_COMMAND\nexec "$TEST_NODE" "$TEST_ENTRY" serve "$TEST_RECEIVER"\n',{mode:0o755});
  Object.assign(env,{GIT_SSH_COMMAND:transport,GIT_SSH_VARIANT:'ssh',TEST_NODE:process.execPath,TEST_ENTRY:entry,TEST_RECEIVER:bare});
  const remote='fixture:integration';
  writeFileSync(join(copy,'product'),'candidate\n');
  git(copy,'add','product');git(copy,'commit','-qm','candidate');
  const head=git(copy,'rev-parse','HEAD'), tree=git(copy,'rev-parse','HEAD^{tree}');
  const receipt={algorithm:policy.algorithm,project:policy.project,ref,base,head,tree,intake:'sealed',campaign:'audited'};
  function token(overrides={},key=issuer.privateKey) {
    const bytes=Buffer.from(JSON.stringify({...receipt,...overrides}));
    return '--push-option=lubyanka='+bytes.toString('base64url')+'.'+sign(null,bytes,key).toString('base64url');
  }
  function reject(options,refs=['HEAD:'+ref]) {
    const push=spawnSync('git',['push',...options,remote,...refs],{env,cwd:copy,encoding:'utf8'});
    assert.notEqual(push.status,0);
    assert.match(push.stderr,/pre-receive hook declined/);
    assert.equal(git(bare,'rev-parse',ref),base);
  }
  reject([]);reject([token({},stranger.privateKey)]);
  for (const wrong of [{project:'other'},{ref:'refs/heads/other'},{base:head},{head:base},{tree:head}]) reject([token(wrong)]);
  reject([token()],['HEAD:'+ref,'HEAD:refs/heads/extra']);
  git(copy,'push',token(),remote,'HEAD:'+ref);
  assert.equal(git(bare,'rev-parse',ref),head);
  chmodSync(join(bare,'hooks','pre-receive'),0o600);
  const disabled=spawnSync(process.execPath,[entry,'serve',bare],{env:{...env,SSH_ORIGINAL_COMMAND:"git-receive-pack 'integration'"},encoding:'utf8'});
  assert.equal(disabled.status,1); assert.match(disabled.stderr,/수신 검증기/);
  console.log('Receiver: unsigned, wrong signer/project/ref/base/head/tree and multi-ref pushes refused; approved commit accepted.');
} finally {rmSync(temp,{recursive:true,force:true});}
