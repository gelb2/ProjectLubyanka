import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateGost, validateScope, validateVerdict, offersDocumentsOnly } from './pipeline-contract.mjs';
import { askedOpenings, workerSpace } from './src/core/sharashka/worker-space.mjs';

const gost = { version: 1, method_locks: ['기준 보존'], forbidden_shortcuts: [],
  protected_paths: ['tests/reference.json'], visual_tokens: {} };
const scope = { write: ['src/a.js'], read: [], snapshots: [], intentional_constraints: [] };

test('공통 계약은 상위 보호 규칙을 완화하거나 판정 근거를 생략할 수 없다', () => {
  assert.equal(validateGost(gost), gost);
  assert.equal(validateScope(scope, gost), scope);
  for (const path of ['tests', 'Tests/reference.json', 'tests/reference.json/x', '../out', '.Git/HEAD']) {
    assert.throws(() => validateScope({ ...scope, write: [path] }, gost));
  }
  assert.throws(() => validateScope({ ...scope, protected_paths: [] }, gost));
  assert.throws(() => validateGost({ ...gost, version: 2 }));
  const pass = { verdict: 'PASS', category: 'NONE', evidence: 'src/a.js:1' };
  assert.equal(validateVerdict(pass), pass);
  for (const change of [{ evidence: '' }, { category: 'CHEAT' }, { verdict: 'REJECT' }]) {
    assert.throws(() => validateVerdict({ ...pass, ...change }));
  }
});

test('빈 변경은 승인 문서가 바뀐 초회 후보에서만 후보가 된다', () => {
  const changed = [{ path: 'docs/a.md', changed: true }], same = [{ path: 'docs/a.md', changed: false }];
  assert.equal(offersDocumentsOnly([], changed, false), true);
  assert.equal(offersDocumentsOnly([], [...same, ...changed], false), true);
  // No approved document changed: there is nothing to offer.
  assert.equal(offersDocumentsOnly([], same, false), false);
  assert.equal(offersDocumentsOnly([], [], false), false);
  assert.equal(offersDocumentsOnly([], undefined, false), false);
  // A correction round that corrects nothing offers nothing.
  assert.equal(offersDocumentsOnly([], changed, true), false);
  // An answer with changes goes through the candidate builder, and a malformed one is not an empty answer.
  assert.equal(offersDocumentsOnly([{ path: 'src/a.js', text: 'x' }], changed, false), false);
  assert.equal(offersDocumentsOnly(undefined, changed, false), false);
  assert.equal(offersDocumentsOnly({}, changed, false), false);
});

test('워커는 이름으로 닫힌 현재 과업의 쓰기 경로만 연다', t=>{
  const root=mkdtempSync(join(tmpdir(),'lubyanka-openings-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe',encoding:'utf8'}).trim();
  git('init','-q');
  writeFileSync(join(root,'lubyanka.json'),JSON.stringify({contract:'HOST.md',checkSources:['./CHECK.md','FUTURE-CHECK.md'],
    containment:{source_paths:['a.cjs'],hidden_paths:['HIDDEN.md']}}));
  for (const path of ['CHECK.md','check.test.cjs','a.cjs','a.test.cjs']) writeFileSync(join(root,path),path+'\n');
  git('add','.'); git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','Fixture');
  const head=git('rev-parse','HEAD'), host={origin:head};
  const locked={'gost.json':{...gost,protected_paths:['PROTECTED.md']},'ssot.json':[{path:'BOUND.md',text:'Bound.'}],
    'checks.json':{oracle:{command:['node','./CHECK.TEST.CJS']}}};
  const inputs={...scope,write:['a.test.cjs','NOTES.md','a.cjs']};
  assert.deepEqual(askedOpenings(root,head,inputs,locked,host),[{path:'NOTES.md',kind:'document'},{path:'a.test.cjs',kind:'test'}]);
  assert.throws(()=>workerSpace(root,head,inputs,locked,host),/a\.test\.cjs · 문서·시험 경로는 예심에서 사용자가 여는/u);
  const opened={...locked,'opened.json':['NOTES.md','a.test.cjs']};
  const space=workerSpace(root,head,inputs,opened,host);
  assert.equal(space.read('NOTES.md'),null);
  assert.deepEqual(space.read('a.test.cjs'),{text:'a.test.cjs\n'});
  space.write({path:'NOTES.md',text:'Notes.'});
  assert.deepEqual(space.changes(),[{path:'NOTES.md',text:'Notes.'}]);
  const next={...scope,write:['a.cjs']};
  assert.throws(()=>workerSpace(root,head,next,opened,host),{message:'열 수 없는 경로입니다 · NOTES.md'});
  assert.throws(()=>workerSpace(root,head,next,locked,host).write({path:'NOTES.md',text:'Other notes.'}),{code:'EACCES'});
  const portable={...locked,'gost.json':{...locked['gost.json'],version:3,verify_commands:[]}};
  for (const path of ['a.cjs','outside.cjs','lubyanka.json','.env.md','CHECK.md','check.test.cjs','FUTURE-CHECK.md','HIDDEN.md','PROTECTED.md','bound.md','AGENTS.md','HOST.md']) {
    const target={...scope,write:[path]};
    assert.throws(()=>workerSpace(root,head,target,{...portable,'opened.json':[path]},host),{message:'열 수 없는 경로입니다 · '+path});
  }
});
