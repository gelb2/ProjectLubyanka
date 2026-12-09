import assert from 'node:assert/strict';
import test from 'node:test';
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
