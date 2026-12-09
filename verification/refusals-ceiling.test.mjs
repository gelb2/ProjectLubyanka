import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ceilingProblems } from './refusals-ceiling.mjs';

const list=files=>({v:1,files});

test('a list within develop in every file and in total passes',()=>{
  assert.deepEqual(ceilingProblems(list({'a.mjs':2,'b.mjs':3}),list({'a.mjs':2,'b.mjs':5})),[]);
  assert.deepEqual(ceilingProblems(list({'a.mjs':1}),list({'a.mjs':1,'gone.mjs':4})),[]);
});

test('a file that grows fails even when the total shrinks (a swap between files)',()=>{
  const problems=ceilingProblems(list({'a.mjs':1,'b.mjs':5}),list({'a.mjs':2,'b.mjs':4}));
  assert.equal(problems.length,1);
  assert.match(problems[0],/b\.mjs: 5 > 4/u);
});

test('a new file with entries and a grown total fail',()=>{
  const problems=ceilingProblems(list({'a.mjs':2,'new.mjs':1}),list({'a.mjs':2}));
  assert.equal(problems.length,2);
  assert.ok(problems.some(p=>p.startsWith('new.mjs: 1 > 0')));
  assert.ok(problems.some(p=>p.startsWith('total: 3 > 2')));
});

test('a develop without the list sets no ceiling',()=>{
  assert.deepEqual(ceilingProblems(list({'a.mjs':9}),undefined),[]);
});

test('the script runs the check when it is called through a link',async()=>{
  const { mkdtempSync, symlinkSync, rmSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, dirname } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir=mkdtempSync(join(tmpdir(),'ceiling-link-'));
  try {
    const link=join(dir,'link.mjs');
    symlinkSync(fileURLToPath(new URL('./refusals-ceiling.mjs',import.meta.url)),link);
    // A folder that is not a repository: a script that runs reports it that it cannot read origin/develop (exit 2); one that does not run exits 0.
    const run=spawnSync(process.execPath,[link,dir],{encoding:'utf8'});
    assert.equal(run.status,2,run.stderr);
    assert.match(run.stderr,/origin\/develop/u);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
