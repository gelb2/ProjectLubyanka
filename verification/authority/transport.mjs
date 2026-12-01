// The SSH peer lives in a network-disabled container. A single test-only mailbox
// forwards its fixed command to the real controller on the machine running Docker.
import {execFileSync, spawn} from 'node:child_process';
import {readFileSync, writeFileSync, mkdirSync, existsSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function sshExecution({temp,client,cli,env,image,request}) {
  const mailbox=join(temp,'wire'), tools=join(temp,'tools'), identity=join(temp,'identity');
  mkdirSync(mailbox,{mode:0o777}); mkdirSync(tools);
  execFileSync('chmod',['777',mailbox]);
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',identity]);
  const box=execFileSync('docker',['run','-d','--network','none','--mount','type=bind,src='+mailbox+',dst=/wire',image,'sleep','900'],{encoding:'utf8'}).trim();
  try {
    const docker=(...args)=>execFileSync('docker',args);
    docker('cp',identity+'.pub',box+':/etc/ssh/test.pub');
    docker('exec',box,'chown','root:root','/etc/ssh/test.pub');
    docker('exec',box,'chmod','644','/etc/ssh/test.pub');
    docker('exec',box,'ssh-keygen','-A');
    const relay=join(temp,'relay');
    writeFileSync(relay,'#!/bin/sh\nset -eu\ntest "$SSH_ORIGINAL_COMMAND" = run\ntouch /wire/request\nwhile ! test -f /wire/exit; do sleep 0.1; done\ncat /wire/reply\nexit "$(cat /wire/exit)"\n',{mode:0o755});
    docker('cp',relay,box+':/relay');
    const config=join(temp,'sshd.conf');
    writeFileSync(config,'HostKey /etc/ssh/ssh_host_ed25519_key\nAuthorizedKeysFile /etc/ssh/test.pub\nAllowUsers controller\nAuthenticationMethods publickey\nDisableForwarding yes\nPermitTTY no\nPermitUserRC no\nForceCommand /relay\n');
    docker('cp',config,box+':/etc/ssh/test.conf');
    const pub=docker('exec',box,'cat','/etc/ssh/ssh_host_ed25519_key.pub').toString().trim();
    writeFileSync(join(temp,'known_hosts'),'integration-fixture '+pub+'\n');
    const clientConfig=join(temp,'client.conf');
    writeFileSync(clientConfig,'Host integration-fixture\n User controller\n IdentitiesOnly yes\n IdentityFile "'+identity+'"\n UserKnownHostsFile "'+join(temp,'known_hosts')+'"\n StrictHostKeyChecking yes\n ProxyCommand docker exec -i '+box+' /usr/sbin/sshd -i -f /etc/ssh/test.conf\n');
    writeFileSync(join(tools,'ssh'),'#!/bin/sh\nexec /usr/bin/ssh -F "$TEST_SSH_CONFIG" "$@"\n',{mode:0o755});
    const child=spawn(process.execPath,[cli,'execute',client],{env:{...env,TEST_SSH_CONFIG:clientConfig,PATH:tools+':'+env.PATH}});
    let stdout='',stderr='',finished=false;
    child.stdout.on('data',s=>{stdout+=s}); child.stderr.on('data',s=>{stderr+=s});
    const result=new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',status=>{finished=true;resolve({status,stdout,stderr})});
    });
    try {
      const deadline=Date.now()+30000;
      while (!existsSync(join(mailbox,'request')) && !finished && Date.now()<deadline) await delay(50);
      if (!existsSync(join(mailbox,'request'))) throw Error('SSH 요청이 제어 계층에 도달하지 않았습니다. '+stderr);
      const reply=request('run');
      writeFileSync(join(mailbox,'reply'),reply.stdout);
      writeFileSync(join(mailbox,'code'),String(reply.status ?? 1));
      renameSync(join(mailbox,'code'),join(mailbox,'exit'));
      const response=await result;
      if (response.status!==0) throw Error(reply.stderr+response.stderr);
      return JSON.parse(response.stdout);
    } finally { if (!finished) child.kill(); }
  } finally { execFileSync('docker',['rm','-f',box],{stdio:'ignore'}); }
}
