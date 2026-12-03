// Inject Git storage faults only for this temporary repository and its private lease.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';

const {controlLease}=await import(join(dirname(realpathSync(process.argv[2])),'src/core/control/halt.mjs'));
const temp=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-lease-trial-')));
const root=join(temp,'repo'),bin=join(temp,'bin');
const git=execFileSync('which',['git'],{encoding:'utf8'}).trim();
try {
  mkdirSync(root);mkdirSync(bin);
  execFileSync(git,['init','-q',root]);
  process.env.TEST_GIT=git;
  process.env.TEST_FLAG=join(temp,'injected');
  writeFileSync(join(bin,'git'),`#!/bin/sh
if [ "$1" = update-ref ] && [ "$2" = -d ]; then
  case "$TEST_RELEASE" in
    once) if [ ! -f "$TEST_FLAG" ]; then touch "$TEST_FLAG"; exit 1; fi ;;
    always) exit 1 ;;
    replaced) "$TEST_GIT" update-ref "$3" "$TEST_OTHER" "$4" || exit 1; exit 1 ;;
  esac
fi
exec "$TEST_GIT" "$@"
`,{mode:0o700});
  process.env.PATH=bin+':'+process.env.PATH;
  const owner=()=>execFileSync(git,['for-each-ref','--format=%(objectname)','refs/lubyanka/leases/'],{cwd:root,encoding:'utf8'}).trim();
  let count=0;
  const run=()=>controlLease(root,'sample',()=>{count++;});
  process.env.TEST_RELEASE='once';
  await run();assert.equal(owner(),'');assert.equal(count,1);
  process.env.TEST_RELEASE='always';
  await assert.rejects(run,/예약 해제 실패/u);
  assert.ok(owner());assert.equal(count,2);
  delete process.env.TEST_RELEASE;
  await run();assert.equal(owner(),'');assert.equal(count,3);
  process.env.TEST_OTHER=execFileSync(git,['hash-object','-w','--stdin'],{cwd:root,input:JSON.stringify({pid:process.pid,nonce:'replacement'}),encoding:'utf8'}).trim();
  process.env.TEST_RELEASE='replaced';
  await run();assert.equal(owner(),process.env.TEST_OTHER);assert.equal(count,4);
  console.log('Lease release: transient fault retried, failed release reclaimed, replacement owner preserved; action once per acquisition.');
} finally {rmSync(temp,{recursive:true,force:true});}
