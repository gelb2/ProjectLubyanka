import assert from 'node:assert/strict';
import test from 'node:test';
import { actionChoices, behaviorFolder, declaredDocumentsOnly, validateGost, validateScope, validateVerdict, offersDocumentsOnly, emptyAnswerBasis, emptyAnswerOffer, openingApproval } from './pipeline-contract.mjs';
import { ssotVerificationFiles } from './ssot.mjs';
import { amendmentKind } from './worker-space.mjs';

const gost = { version: 1, method_locks: ['기준 보존'], forbidden_shortcuts: [],
  protected_paths: ['tests/reference.json'], visual_tokens: {} };
const scope = { write: ['src/a.js'], read: [], snapshots: [], intentional_constraints: [] };

test('action choices are explicit, unique and come before direct input',()=>{
  const actions=[{id:'K1',checks:['verify:build']},{id:'K2',checks:[]}];
  const selection={K1:{check:'verify:build'},K2:'as-written'};
  for (const answers of ['Q1 A, K1 검사 verify:build, K2 원문대로','K1 check verify:build, Q1 A, K2 as-written'])
    assert.deepEqual(actionChoices(answers,actions),{answers:'Q1 A',actions:selection});
  for (const invalid of ['', '기본값 승인','K1 검사 verify:build','K1 검사 verify:build, K2 원문대로, K2 as-written',
    'K1 검사 verify:unknown, K2 원문대로','K1 검사 verify:build, K2 원문대로, K3 as-written',
    'K1 검사 verify:build, K2 원문대로, UNKNOWN as-written',
    '직접 입력 later, K1 검사 verify:build, K2 원문대로','K1 검사 verify:build, 직접 입력 keep, K2 원문대로'])
    assert.equal(actionChoices(invalid,actions),undefined,invalid);
  const direct='직접 입력 keep, K1 원문대로\n그리고 K2 검사 verify:build';
  assert.deepEqual(actionChoices('K1 검사 verify:build, K2 원문대로, '+direct,actions),{answers:direct,actions:selection});
  // Only one ASCII space after 직접 입력 makes free text, as the approve step reads it. A tab or a line
  // break leaves ordinary answer parts, which the question-answer reading then refuses.
  const choices='K1 검사 verify:build, K2 원문대로, ';
  assert.deepEqual(actionChoices(choices+'직접 입력\tkeep, K1 원문대로',actions),undefined);
  assert.deepEqual(actionChoices(choices+'직접 입력\tkeep',actions),{answers:'직접 입력\tkeep',actions:selection});
  assert.deepEqual(actionChoices(choices+'직접 입력\nkeep',actions),{answers:'직접 입력, keep',actions:selection});
  assert.deepEqual(actionChoices(choices+'직접 입력  keep',actions),{answers:'직접 입력  keep',actions:selection});
  const legacy=' Q1 A,\n  직접 입력 K2 원문대로 ';
  assert.deepEqual(actionChoices(legacy,[]),{answers:legacy});
});

test('공통 계약은 상위 보호 규칙을 완화하거나 판정 근거를 생략할 수 없다', () => {
  assert.equal(validateGost(gost), gost);
  assert.equal(validateScope(scope, gost), scope);
  for (const path of ['tests', 'Tests/reference.json', 'tests/reference.json/x', '../out', '.Git/HEAD']) {
    assert.throws(() => validateScope({ ...scope, write: [path] }, gost));
  }
  assert.throws(() => validateScope({ ...scope, protected_paths: [] }, gost));
  assert.equal(validateScope({ ...scope, documents_only: true }, gost).documents_only, true);
  assert.throws(() => validateScope({ ...scope, documents_only: 'yes' }, gost), /documents_only/u);
  assert.throws(() => validateGost({ ...gost, version: 2 }));
  const pass = { verdict: 'PASS', category: 'NONE', evidence: 'src/a.js:1' };
  assert.equal(validateVerdict(pass), pass);
  for (const change of [{ evidence: '' }, { category: 'CHEAT' }, { verdict: 'REJECT' }]) {
    assert.throws(() => validateVerdict({ ...pass, ...change }));
  }
});

test('only an authorized amendment can overlap a protected path', () => {
  const contract='docs/host contract';
  const policy={...gost,protected_paths:['AGENTS.md','docs/**']};
  const targets={...scope,write:['Agents.MD',contract,'docs/team/CLAUDE.md']};
  const classified=path=>amendmentKind(path,contract);
  const validate=(input,permitted=classified,settings=policy)=>validateScope(input,settings,undefined,permitted);
  assert.equal(validate(targets),targets);
  assert.throws(()=>validateScope(targets,policy),/Agents\.MD/u);
  assert.throws(()=>validate(targets,path=>path==='Agents.MD'),/docs\/host contract/u);
  assert.throws(()=>validate({...targets,write:['Agents.MD','docs/guide.md']}),/docs\/guide\.md/u);
  assert.throws(()=>validate({...targets,write:['docs/AGENT\u017F.md']}),/AGENT\u017F\.md/u);
  assert.throws(()=>validate({...targets,write:['gost.json']},()=>true),/gost\.json/u);
  assert.throws(()=>validate({...targets,read:['docs']}),/docs\/host contract/u);
  assert.throws(()=>validate({...targets,snapshots:['AGENTS.md']}),/Agents\.MD/u);
  assert.throws(()=>validate({...targets,write:['Agents.MD','AGENTS.md']}),/AGENTS\.md/u);
  const withGoal=reference=>({...policy,verify_commands:[{goal:{reference}}]});
  for (const reference of ['./docs/host contract','DOCS/HOST CONTRACT']) {
    assert.throws(()=>validate(targets,classified,withGoal(reference)),/docs\/host contract/u);
  }
  for (const reference of [undefined,null,42,{}]) {
    assert.equal(validate(targets,classified,withGoal(reference)),targets);
  }
});

test('SSOT verifier files come from argv and exclude the bound document and its subjects', () => {
  const subject='docs/AGENTS.md', verifier='docs/CLAUDE.md', path='docs/rules.md';
  const documents=[{path,governs:[subject],verified_by:['spec']}];
  const files=cmd=>ssotVerificationFiles(documents,{verify_commands:[{id:'spec',cmd}]});
  assert.deepEqual(files(['node',verifier,path,subject]),['node',verifier]);
  assert.deepEqual(files(`node ${verifier} ${subject}`),[]);
  assert.deepEqual(files(verifier),[]);
});

test('a verdict may note up to twenty real sealed document coordinates', () => {
  const pass={verdict:'PASS',category:'NONE',evidence:'app.cjs:1 - Checked.'};
  const packet={product_documents:[{path:'docs/api guide.md',text:'First\nSecond\n',span:[2,2]}]};
  const note={at:'docs/api guide.md:1',note:'x'.repeat(300)};
  for (const noted of [[],[note],Array(20).fill(note)]) {
    const value={...pass,noted};
    assert.equal(validateVerdict(value,packet),value);
  }
  for (const noted of [null,{},Array(21).fill(note),[null],[{...note,extra:true}],
    ...['docs/api guide.md:0','docs/api guide.md:3','app.cjs:1','docs/api guide.md:1-2',null].map(at=>[{...note,at}]),
    ...[' ','a\rb','a\nb','a\u2028b','x'.repeat(301),5].map(text=>[{...note,note:text}])])
    assert.throws(()=>validateVerdict({...pass,noted},packet));
  assert.throws(()=>validateVerdict({...pass,noted:[note]}));
});

test('behaviorDocuments accepts only visible repository-relative folder paths', () => {
  assert.equal(behaviorFolder({}),'docs/behavior');
  assert.equal(behaviorFolder({behaviorDocuments:'handbook/product notes'}),'handbook/product notes');
  for (const behaviorDocuments of [null,false,[],'.','..','./handbook','../handbook','/handbook',
    'handbook/','handbook//pages','handbook/../pages','handbook/.hidden','.hidden/pages','handbook\\pages','handbook/a\u2028b',''])
    assert.throws(()=>behaviorFolder({behaviorDocuments}),/behaviorDocuments/u);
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

test('빈 답은 쓰기 파일이 없거나 문서 전용으로 선언된 과업에서만 바로 후보가 된다', () => {
  const none = emptyAnswerBasis({ writable: [], declared: undefined, fixture: false });
  const declared = emptyAnswerBasis({ writable: ['src/a.js'], declared: true, fixture: false });
  const open = emptyAnswerBasis({ writable: ['src/a.js'], declared: undefined, fixture: false });
  assert.deepEqual([none, declared, open], ['NO_WRITABLE', 'DECLARED', undefined]);
  assert.equal(emptyAnswerBasis({ writable: ['src/a.js'], declared: false, fixture: false }), undefined);
  assert.equal(emptyAnswerBasis({ writable: ['src/a.js'], declared: true, fixture: true }), 'FIXTURE');
  const base = { documentsChanged: true, correcting: false };
  // Documents-only and no-writable tasks offer the documents on one empty answer.
  assert.deepEqual(emptyAnswerOffer({ ...base, basis: declared, providers: ['codex'] }), { basis: 'DECLARED', providers: ['codex'] });
  assert.deepEqual(emptyAnswerOffer({ ...base, basis: none, providers: ['claude'] }), { basis: 'NO_WRITABLE', providers: ['claude'] });
  // A task with a writable product file asks the other provider: one empty answer offers nothing.
  assert.equal(emptyAnswerOffer({ ...base, basis: open, providers: ['codex'] }), undefined);
  // Two providers that both changed nothing, with an approved document changed, agree.
  assert.deepEqual(emptyAnswerOffer({ ...base, basis: open, providers: ['codex', 'claude'] }), { basis: 'AGREED', providers: ['codex', 'claude'] });
  // The same provider twice is one answer.
  assert.equal(emptyAnswerOffer({ ...base, basis: open, providers: ['codex', 'codex'] }), undefined);
  // Without a changed document, or while correcting, nothing is offered whatever the basis.
  assert.equal(emptyAnswerOffer({ ...base, documentsChanged: false, basis: declared, providers: ['codex'] }), undefined);
  assert.equal(emptyAnswerOffer({ ...base, correcting: true, basis: declared, providers: ['codex'] }), undefined);
  assert.equal(emptyAnswerOffer({ ...base, documentsChanged: false, basis: open, providers: ['codex', 'claude'] }), undefined);
});

test('경로를 여는 승인은 승인 낱말 뒤에 여는 경로를 빠짐없이 한 번씩 적은 것이다', () => {
  const one=['NOTES.md'], two=['NOTES.md','a.test.cjs'];
  // Without questions the approval is the whole reply.
  assert.equal(openingApproval('승인 NOTES.md',false,one),'');
  assert.equal(openingApproval('Approve a.test.cjs NOTES.md,',false,two),'');
  for (const reply of ['승인','승인 NOTES.md OTHER.md','승인 NOTES.md NOTES.md','승인 a.test.cjs','미승인 NOTES.md','승인NOTES.md','Q1 B, 승인 NOTES.md','승인 NOTES.md 그리고 더'])
    assert.equal(openingApproval(reply,false,reply.includes('a.test') ? two : one),undefined,reply);
  // With questions the answers come first and are returned; the word alone answers nothing.
  assert.equal(openingApproval('Q1 B, 승인 NOTES.md',true,one),'Q1 B');
  assert.equal(openingApproval('Q1 B,\n승인 NOTES.md',true,one),'Q1 B');
  assert.equal(openingApproval('승인, 승인 NOTES.md',true,one),'승인');
  for (const reply of ['승인 NOTES.md','Q1 B, 승인','Q1 B','직접 입력 값은 대기, 승인 NOTES.md, 반려'])
    assert.equal(openingApproval(reply,true,one),undefined,reply);
  // A path is matched as written, whatever it holds.
  assert.equal(openingApproval('승인 docs/API Guide.md',false,['docs/API Guide.md']),'');
  assert.equal(openingApproval('승인 x.md docs/a,b.md',false,['docs/a,b.md','x.md']),'');
  assert.equal(openingApproval('승인 a b.md b.md',false,['a b.md','b.md']),'');
  assert.equal(openingApproval('승인 A.md\tB.md',false,['A.md','B.md']),'');
  // Two pieces on either side of another path are not one path.
  assert.equal(openingApproval('승인 a long.test.cjs b.md',false,['a  b.md','long.test.cjs']),undefined);
  assert.equal(openingApproval('승인 a long.test.cjs b.md',false,['a b.md','long.test.cjs']),undefined);
  assert.equal(openingApproval('승인 xNOTES.md',false,one),undefined);
  // The word in an answer is not the approval; the approval is the last one.
  assert.equal(openingApproval('승인 보류, 승인 NOTES.md',true,one),'승인 보류');
  assert.equal(openingApproval('승인 보류, 승인 NOTES.md',false,one),undefined);
  assert.equal(openingApproval('Q1 승인 NOTES.md',true,one),undefined);
  // Paths that hold spaces may be read in more than one way; the reading that names them all is found.
  assert.equal(openingApproval('승인 0 b.md a.md b.md a.md',false,['0 b.md','a.md','b.md a.md']),'');
  assert.equal(openingApproval('승인 0 b.md a.md b.md',false,['0 b.md','a.md','b.md a.md']),undefined);
  // A comma belongs to the path when the path holds it, and is ignored after the last path otherwise.
  assert.equal(openingApproval('승인 unit.test.cjs,',false,['unit.test.cjs,']),'');
  assert.equal(openingApproval('Q1 B, 승인 NOTES.md, ',true,one),'Q1 B');
  assert.equal(openingApproval('승인 NOTES.md,x',false,one),undefined);
  assert.equal(openingApproval('Q1 B, 승인 NOTES.md\n,',true,one),'Q1 B');
  // A comma after a path is not a second path named ",": paths are separated by white space.
  assert.equal(openingApproval('승인 NOTES.md,',false,[',','NOTES.md']),undefined);
  assert.equal(openingApproval('승인 NOTES.md ,',false,[',','NOTES.md']),'');
  // What follows the paths on a later line is not part of the approval.
  assert.equal(openingApproval('승인 NOTES.md\n그리고 하나 더',false,one),undefined);
  // Many paths are read without running out of stack.
  const many=Array.from({length:2500},(_,i)=>'docs/guide-'+String(i).padStart(4,'0')+'.md');
  assert.equal(openingApproval('승인 '+many.join(' '),false,many),'');
  assert.equal(openingApproval('승인 '+many.slice(1).join(' '),false,many),undefined);
  // A carriage return is a line break: it does not separate paths, and it does end an answer.
  assert.equal(openingApproval('approve A.md\rB.md',false,['A.md','B.md']),undefined);
  assert.equal(openingApproval('Q1 B\r\napprove NOTES.md',true,one),'Q1 B');
  // Names made of one another, followed by more text, are refused without a long search.
  const nested=Array.from({length:22},(_,i)=>Array(i+1).fill('a.md').join(' '));
  // The work is counted in the CPU time of this process, not in the time on the clock: a loaded machine slows the clock and not the work.
  // The search takes about 0.7 s of it on a performance core and about 2.8 s on an efficiency core (a machine under load puts the work on either),
  // so the bound is 5 s: a search ten times as long fails. Without the cap on the states it explores the search still ends, after some forty
  // seconds, which this bound also fails.
  const cpu=()=>{ const used=process.cpuUsage(); return (used.user+used.system)/1000; };
  const began=cpu();
  assert.equal(openingApproval('approve '+nested.join(' ')+'\nadditional text',false,nested),undefined);
  assert.equal(openingApproval('approve '+nested.join(' ')+' x',false,nested),undefined);
  assert.ok(cpu()-began<5000,'the search is bounded');
  // A long reply whose approval line is not the last one is refused at once.
  const long=cpu();
  assert.equal(openingApproval(',approve x'.repeat(20000)+'\n'+' '.repeat(200000)+'z',false,one),undefined);
  assert.ok(cpu()-long<1000,'earlier lines are not searched');
  assert.equal(openingApproval('Q1 B\n승인 NOTES.md\n\n',true,one),'Q1 B');
});

test('session approval names both openings and the displayed amendment tokens',()=>{
  const open=['notes.md'], amend=['AGENTS.md@0123456789abcdef','docs/host contract@0123456789abcdef'];
  const names=[...open,...amend].join(' ');
  assert.equal(openingApproval('승인 '+names,false,open,amend),'');
  assert.equal(openingApproval('Q1 A, 승인 '+names,true,open,amend),'Q1 A');
  assert.equal(openingApproval('기본값 승인, 승인 '+names,true,open,amend),'기본값 승인');
  assert.equal(openingApproval('승인 '+names,true,open,amend),undefined);
  assert.equal(openingApproval('Q1 B, 승인 '+names,true,open,amend),'Q1 B');
  // Tokens alone, with no path to open and no question, still have to be written out.
  assert.equal(openingApproval('승인',false,[],amend),undefined);
  assert.equal(openingApproval('approve',false,[],amend),undefined);
  assert.equal(openingApproval('승인 '+amend.join(' '),false,[],amend),'');
  assert.equal(openingApproval('승인 '+amend.slice(1).join(' '),false,[],amend),amend.length>1 ? undefined : '');
  for (const reply of ['승인','승인 notes.md','승인 '+amend.join(' '),'승인 '+names.replace('abcdef','abcdee'),
    '승인 '+names+' '+amend[0],'승인 '+names.replace('@0123456789abcdef','')])
    assert.equal(openingApproval(reply,false,open,amend),undefined,reply);
});

test('channel_reference_paths is a list of repository-relative paths, in both policy versions; anything else is refused by its name',() => {
  const v3 = { version: 3, method_locks: [], protected_paths: [], ssot_docs: [], forbidden_patterns: [],
    verify_commands: [{ id: 'smoke', cmd: ['node', '--check', 'x.cjs'], timeout_ms: 10000, required: true }] };
  for (const policy of [v3, gost]) {
    assert.deepEqual(validateGost({ ...policy, channel_reference_paths: ['src/**', 'scripts/measure.mjs'] }).channel_reference_paths, ['src/**', 'scripts/measure.mjs']);
    assert.deepEqual(validateGost({ ...policy, channel_reference_paths: [] }).channel_reference_paths, []);
    for (const bad of ['src/**', [1], ['/abs'], ['../up'], ['a\\b'], ['x', 'x'], [''], [['nested']], null])
      assert.throws(() => validateGost({ ...policy, channel_reference_paths: bad }), /channel_reference_paths/u, JSON.stringify(bad));
  }
  assert.throws(() => validateGost({ ...gost, channel_reference_path: ['x'] }), /미등록 필드 · channel_reference_path/u);
});

test('documents_only in the scope file is honoured only when the approved intake result lists the task',() => {
  const scopeFile = { ...scope, documents_only: true };
  const listed = { documentsOnly: ['TASK-01'] };
  assert.equal(declaredDocumentsOnly(scopeFile, listed, 'TASK-01'), true);
  // The agent's word alone changes nothing; neither does a record for another task or a record without the flag.
  assert.equal(declaredDocumentsOnly(scopeFile, undefined, 'TASK-01'), false);
  assert.equal(declaredDocumentsOnly(scopeFile, {}, 'TASK-01'), false);
  assert.equal(declaredDocumentsOnly(scopeFile, listed, 'TASK-02'), false);
  assert.equal(declaredDocumentsOnly(scope, listed, 'TASK-01'), false);
  assert.equal(declaredDocumentsOnly({ ...scope, documents_only: false }, listed, 'TASK-01'), false);
  // A task with no writable product file keeps the NO_WRITABLE basis without any record.
  assert.equal(emptyAnswerBasis({ writable: [], declared: declaredDocumentsOnly(scopeFile, undefined, 'TASK-01'), fixture: false }), 'NO_WRITABLE');
  assert.equal(emptyAnswerBasis({ writable: ['src/a.js'], declared: declaredDocumentsOnly(scopeFile, undefined, 'TASK-01'), fixture: false }), undefined);
  assert.equal(emptyAnswerBasis({ writable: ['src/a.js'], declared: declaredDocumentsOnly(scopeFile, listed, 'TASK-01'), fixture: false }), 'DECLARED');
});
