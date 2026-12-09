import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amendmentTokens, approveAmendments, approvedIntake, auditAssumptions, deriveOrders, decide, openingPaths, sealFor, recordActions, taskAxioms } from './intake.mjs';
import { awaited, selectedApproval } from './session.mjs';
import { contractPendingMarker, hash, managedAgentLines, managedMarker } from './src/core/shared/project.mjs';
import { documentEdits, validateAmendment } from './src/core/gosplan/product-documents.mjs';
import { orderPaths, validateDefer } from './src/core/gosplan/owed.mjs';
import { approvalOf, archiveFor, basisOf, carriedRecord, carryVersion, eligible, noticeFor, replyFor, treeRows } from './src/core/gosplan/carry.mjs';
import { abortInstruction } from './src/core/sharashka/abort-review.mjs';
import { agentInstruction, amendmentKind, instructionAlias, readOpeningKind } from './worker-space.mjs';

const axes = () => Object.fromEntries(['boundary','compatibility','ownership','method','acceptance'].map(key=>[key,[]]));

test('a read opening only lifts the name or protected-document closure',()=>{
  const protectedReason='정책의 protected_paths에 든 보호 경로입니다';
  const independent='독립 검사에 쓰는 자료입니다';
  const cases=[
    ['NOTES.md','문서 경로이고 제품 소스로 열려 있지 않습니다',{kind:'document'}],
    ['spec/widget.test.js','시험 경로이고 제품 소스로 열려 있지 않습니다',{kind:'test'}],
    ['spec/widget.test.js',undefined,{reason:'이미 읽을 수 있는 경로입니다'}],
    ['AGENTS.md',protectedReason,{kind:'document',protected:true}],
    ['spec/widget.test.js',protectedReason,{reason:protectedReason}],
    ['docs/code.cjs',protectedReason,{reason:protectedReason}],
    ['docs/reference.md',protectedReason,{reason:independent},true],
    ['NOTES.md','문서 경로이고 제품 소스로 열려 있지 않습니다',{reason:independent},true],
    ['spec/widget.test.js','시험 경로이고 제품 소스로 열려 있지 않습니다',{reason:independent},true],
    ['tests/golden.txt',protectedReason,{reason:protectedReason}],
    ['tests/README.md',protectedReason,{reason:protectedReason}],
    ['docs/hidden.md','lubyanka.json의 containment.hidden_paths에 든 경로입니다'],
    ['.env.md','자격 증명이나 내부 기록 경로입니다'],
    ['lubyanka.json','설정·정책 파일입니다'],
    ['docs/measurement.md',independent],
    ['x.cjs','과업 범위와 containment.readable_paths에 없는 경로입니다'],
    ['x.cjs','제품 소스로 열려 있지 않은 경로입니다'],
  ];
  for (const [path,reason,result,reference] of cases)
    assert.deepEqual(readOpeningKind(path,reason,()=>reference),result ?? {reason},path);
});

test('scout actions have unique coordinates and cite one intact original substring',()=>{
  const raw='Build the tool.\nPublish the result.';
  const base={axes:axes(),questions:[]};
  const row={id:'K1',quote:'Build the tool.',act:'Run the build',check:null};
  const audit=actions=>auditAssumptions({...base,actions},false,raw);
  assert.deepEqual(audit([row]).actions,[row]);
  assert.deepEqual(audit([]),auditAssumptions(base,false,raw));
  for (const bad of [[{...row,quote:'Build a tool.'}],[{...row,quote:''}],[row,row],[{...row,id:'K01'}],
    [{...row,id:'Q1'}],[{...row,act:'Run\nBuild'}],[{...row,act:'x'.repeat(301)}],[{...row,check:42}],
    Array.from({length:6},(_,index)=>({...row,id:'K'+(index+1)}))])
    assert.throws(()=>audit(bad),/예심 행위/u);
  for (const [assumption,question] of [['K1','Q1'],['A1','K1']]) {
    const axis={...axes(),acceptance:[{id:assumption,quote:row.quote,uncertainty:'Which?',question}]};
    assert.throws(()=>auditAssumptions({axes:axis,questions:[{id:question,prompt:'Which?',A:'Build',B:'Publish'}],
      actions:[row]},false,raw),/예심 행위/u);
  }
});

test('an action spanning two orders retains its quote and only checks shared by both tasks',()=>{
  const parts=['첫 과업. Build.\n','Publish. 둘째.', '끝.'];
  const raw=parts.join(''), quote='Build.\nPublish.';
  const keys=['TASK-01','TASK-02','TASK-03'];
  const [action]=recordActions([{id:'K1',quote,act:'Build and publish',check:'checks:build'}],raw,keys,parts,
    {'TASK-01':{'checks:build':['one'],'verify:shared':['shared']},'TASK-02':{'verify:shared':['shared'],'checks:oracle':['two']},'TASK-03':{}});
  assert.deepEqual(action,{id:'K1',quote,act:'Build and publish',tasks:keys.slice(0,2),checks:['verify:shared']});
  const sealed={id:'K1',quote,act:action.act,choice:'as-written'};
  let end=0;
  for (const [index,part] of parts.entries()) {
    const rawStart=end, rawEnd=end+=Buffer.byteLength(part);
    const packet=taskAxioms({seal:'seal',axes:axes(),decisions:[],actions:[sealed]},{rawStart,rawEnd},Buffer.from(raw));
    assert.deepEqual(packet.actions,index<2 ? [sealed] : undefined);
  }
});

test('an action whose quote touches no task names the action',()=>{
  assert.throws(()=>recordActions([{id:'K1',quote:'absent',act:'Build',check:null}],'Order.',['TASK-01'],['Order.'],{'TASK-01':{}}),/K1.*인용/u);
});

test('no read openings or action choices preserve the 0.14.6 seal',()=>{
  const plain={digest:'draft',decisions:[],documents:{'TASK-01':[]}};
  const previous='265b88814b971b2210d3f984022a0360f6edee25d03bae4dacab20018cb498e4';
  assert.equal(sealFor(plain),previous);
  assert.equal(sealFor({...plain,openRead:[],actions:[]}),previous);
  assert.equal(sealFor({...plain,actions:{}}),previous);
  assert.notEqual(sealFor({...plain,openRead:['NOTES.md']}),previous);
  assert.notEqual(sealFor({...plain,actions:{K1:'as-written'}}),previous);
});

test('deferral requires the exact campaign and one reason of at most 500 characters', () => {
  const campaign = 'ab'.repeat(32);
  for (const reason of ['우선 처리', '2', '이유\t기록', '𐐀'.repeat(500)]) {
    assert.equal(validateDefer({campaign,reason}, campaign), reason);
  }
  assert.throws(() => validateDefer({campaign:campaign.slice(0,12),reason:'later'}, campaign), /campaign이/u);
  assert.throws(() => validateDefer({campaign:42,reason:'later'}, campaign), /campaign이 빚진 원장과 다릅니다/u);
  for (const reason of [undefined,'','?!',42,' leading','\tleading','a\0b','a\rb','a\nb','a\n','a\u2028b','a\u2029b','𐐀'.repeat(501)]) {
    assert.throws(() => validateDefer({campaign,reason}, campaign), /reason/u);
  }
  for (const value of [null, [], [{campaign,reason:'later'}], {'campaign,reason':'x'}, {campaign}, {campaign,reason:'later',extra:true}]) {
    assert.throws(() => validateDefer(value, campaign), /campaign과 reason만/u);
  }
});

test('deferral checks writes across tasks, product documents and amendments', () => {
  const scopes = {'TASK-01':{write:['src/a.cjs','src/b.cjs'],read:['read.md']},'TASK-02':{write:['src/c.cjs']}};
  const documents = {'TASK-01':[{path:'docs/behavior.md'}],'TASK-02':[{path:'docs/other.md'}]};
  const amendments = {'TASK-02':[{path:'AGENTS.md'},{path:'contract.md'}]};
  assert.deepEqual(orderPaths(scopes, documents, amendments),
    ['src/a.cjs','src/b.cjs','src/c.cjs','docs/behavior.md','docs/other.md','AGENTS.md','contract.md']);
  assert.deepEqual(orderPaths(scopes, {}), ['src/a.cjs','src/b.cjs','src/c.cjs']);
});

test('the session waiting message identifies a protected amendment',()=>{
  const amendment={path:'AGENTS.md',sha256:hash('Approved guidance.')};
  const record=row=>({amendments:{'TASK-01':[row]}});
  const note='변경 대상에 보호 경로의 문서가 있으며 이 과업의 워커가 승인된 본문을 읽습니다.';
  const protectedMessage=awaited(record({...amendment,protected:true}));
  const unprotectedMessage=awaited(record(amendment));
  assert.ok(protectedMessage.includes(note));
  assert.ok(!unprotectedMessage.includes(note));
  assert.equal(protectedMessage.replace(note+' ',''),unprotectedMessage);
});

test('the combined waiting message keeps the older notices',()=>{
  const amendment={path:'AGENTS.md',sha256:hash('Approved guidance.')};
  const note='변경 대상에 보호 경로의 문서가 있으며 이 과업의 워커가 승인된 본문을 읽습니다.';
  const reads={'TASK-01':[{path:'NOTES.md',kind:'document'}]};
  const base={readOpenings:reads,draft:{questions:[{id:'Q1'}]}};
  assert.ok(awaited({...base,amendments:{'TASK-01':[{...amendment,protected:true}]}}).includes(note));
  assert.ok(!awaited({...base,amendments:{'TASK-01':[amendment]}}).includes(note));
  assert.ok(awaited(base).includes('기본값 승인'));
  const action={id:'K1',quote:'Build.',act:'Run the build',checks:[]};
  const message=awaited({...base,actions:[action]});
  const hint='K1 원문대로, 기본값 승인, 승인 read:NOTES.md';
  assert.ok(message.includes('기본값을 모두 받으려면 '+hint+')'));
  assert.deepEqual(selectedApproval(hint,{...base,actions:[action]},[{id:'Q1'}]),{answers:'기본값 승인',actions:{K1:'as-written'}});
  assert.ok(message.includes('통합 브랜치에 먼저 반영한 뒤 새로 착수하세요'));
  assert.ok(!message.includes('다시 정찰하세요'));
});

test('a message is an approval only when the approve step can use it',()=>{
  const action={id:'K1',quote:'Build.',act:'Run the build',checks:['verify:build']};
  const asked=[{id:'Q1'}];
  const record={actions:[action],draft:{questions:asked}};
  const select=(response,questions,rec=record)=>selectedApproval(response,rec,questions);
  // questions pending
  assert.deepEqual(select('Q1 A, K1 원문대로, 승인',asked),{answers:'Q1 A',actions:{K1:'as-written'}});
  assert.deepEqual(select('K1 원문대로, 직접 입력 keep, 승인',asked),{answers:'직접 입력 keep',actions:{K1:'as-written'}});
  for (const response of ['K1 원문대로, 승인','K1 원문대로, 기본값 승인','Q1 C, K1 원문대로, 승인','Q1 A, 쓰레기, K1 원문대로, 승인','승인'])
    assert.equal(select(response,asked),undefined,response);
  // no questions: leftover text other than the action choices waits
  assert.deepEqual(select('K1 검사 verify:build, 승인',[]),{answers:'',actions:{K1:{check:'verify:build'}}});
  assert.equal(select('아무 말, K1 원문대로, 승인',[]),undefined);
  // read openings with actions
  const reading={...record,readOpenings:{'TASK-01':[{path:'NOTES.md',kind:'document'}]}};
  assert.equal(select('K1 원문대로, 승인 read:NOTES.md',asked,reading),undefined);
  assert.deepEqual(select('Q1 A, K1 원문대로, 승인 read:NOTES.md',asked,reading),{answers:'Q1 A',actions:{K1:'as-written'}});
  // several questions with actions: every question is answered once, or the defaults are taken
  const two=[{id:'Q1'},{id:'Q2'}], pair={actions:[action],draft:{questions:two}};
  assert.deepEqual(select('Q1 A, Q2 B, K1 원문대로, 승인',two,pair),{answers:'Q1 A, Q2 B',actions:{K1:'as-written'}});
  assert.deepEqual(select('K1 원문대로, 기본값 승인, 승인',two,pair),{answers:'기본값 승인',actions:{K1:'as-written'}});
  for (const response of ['Q1 A, K1 원문대로, 승인','Q9 A, K1 원문대로, 승인','Q1 A, Q9 B, K1 원문대로, 승인','Q1 A, Q2 B, Q9 A, K1 원문대로, 승인'])
    assert.equal(select(response,two,pair),undefined,response);
  // no actions: unchanged
  assert.deepEqual(select('Q1 A, 승인',two,{draft:{questions:two}}),undefined);
  assert.deepEqual(select('승인',two,{draft:{questions:two}}),{answers:''});
  assert.deepEqual(select('승인',[],{}),{answers:''});
  assert.equal(select('아무 말',[],{}),undefined);
});

test('classify instruction names and extensionless host contracts',()=>{
  assert.equal(amendmentKind('AGENTS.md','contract'),'agents');
  // Only the root AGENTS.md is the file the package manages.
  assert.equal(amendmentKind('docs/AGENTS.md','contract'),'instruction');
  assert.equal(amendmentKind('agents.md','contract'),'agents');
  assert.equal(amendmentKind('docs/AGENTS.override.md','contract'),'instruction');
  assert.equal(amendmentKind('docs/CLAUDE.md','contract'),'instruction');
  assert.equal(amendmentKind('contract','./contract'),'contract');
  assert.equal(amendmentKind('docs/AGENTS.md','docs/AGENTS.md'),'contract');
  assert.equal(amendmentKind('AGENTS.md','AGENTS.md'),'agents-contract');
  assert.equal(amendmentKind('CONTRIBUTING.md','contract'),undefined);
});

test('only ASCII instruction names qualify for amendments',()=>{
  for (const path of ['AGENT\u017F.md','docs/AGENT\u017F.overrIDE.MD']) {
    assert.equal(agentInstruction(path),false);
    assert.equal(instructionAlias(path),true);
    assert.equal(amendmentKind(path,'contract'),undefined);
    assert.equal(amendmentKind(path,path),undefined);
  }
  assert.equal(amendmentKind('Agents.MD','contract'),'agents');
  assert.equal(amendmentKind('docs/\u212A/AGENTS.md','contract'),'instruction');
  assert.equal(instructionAlias('docs/\u212A.md'),false);
  assert.equal(amendmentKind('docs/\u212A.md','contract'),undefined);
});

test('amendments preserve managed lines and seal the final text with its provenance',()=>{
  const current='First\r\n'+managedAgentLines.join('\r\n')+'\r\n';
  const path='AGENTS.md', new_text='Read the supplied guide.\r\nFirst';
  const targets={'TASK-01':[{path,current,amend:'agents'}]};
  const amendments={};
  assert.deepEqual(documentEdits(targets,{'TASK-01':[{path,old_text:'First',new_text}]},'Insert:\n'+new_text,amendments),
    {'TASK-01':[]});
  const text=current.replace('First',new_text);
  assert.deepEqual(amendments,{'TASK-01':[{path,text,sha256:hash(text),verbatim:true}]});
  for (const bad of [current.replace(managedMarker,''),current+managedMarker,current.replaceAll('\r\n','\n'),
    current.replace(managedAgentLines[3],''),current,current+'\ud800'])
    assert.throws(()=>validateAmendment(path,'agents',current,bad));
  assert.doesNotThrow(()=>validateAmendment(path,'agents',managedMarker,text));
  // An instruction file in another folder is the host's own: it needs neither the marker nor the default block.
  assert.doesNotThrow(()=>validateAmendment('docs/AGENTS.md','instruction','Team notes.\n','Team notes.\nUse the shared cache.\n'));
  assert.throws(()=>validateAmendment('docs/AGENTS.md','instruction','Team notes.\n','Team notes.\n'));
  for (const bad of ['', ' \n', 'Fixed.\n'+contractPendingMarker, 'Same.'])
    assert.throws(()=>validateAmendment('contract','contract','Same.',bad));
  assert.doesNotThrow(()=>validateAmendment('contract','contract',contractPendingMarker,'Fixed.'));
  const drafted={};
  documentEdits({'TASK-01':[{path:'contract',current:'Same.',amend:'contract'}]},
    {'TASK-01':[{path:'contract',old_text:'Same.',new_text:'Fixed.'}]},'Clarify the contract.',drafted);
  assert.equal(drafted['TASK-01'][0].verbatim,false);
});

test('an already applied amendment seals the baseline text and still checks it',()=>{
  const path='AGENTS.md', passage='Use the supplied guide.', current=passage+'\n'+managedMarker+'\n';
  const targets={'TASK-01':[{path,current,amend:'agents',alreadyApplied:true}]};
  const proposal={'TASK-01':[{path,old_text:passage,new_text:passage}]};
  const amendments={};
  documentEdits(targets,proposal,'Keep the guidance.',amendments);
  assert.deepEqual(amendments,{'TASK-01':[{path,text:current,sha256:hash(current),verbatim:false}]});
  assert.throws(()=>validateAmendment(path,'agents',current,passage,passage,true),/파일을 바꾸지 않습니다/u);
  assert.throws(()=>validateAmendment(path,'agents',passage,passage,passage,true),/관리 표시/u);
  assert.throws(()=>validateAmendment('contract','contract','','','',true),/계약 본문/u);
});

test('the intake amendment record marks protected targets without changing their tokens',()=>{
  const path='docs/CLAUDE.md', current='Old instruction.', text='Approved instruction.';
  const proposal={'TASK-01':[{path,old_text:current,new_text:text}]};
  const record=guarded=>{
    const amendments={};
    documentEdits({'TASK-01':[{path,current,amend:'instruction',...guarded}]},proposal,text,amendments);
    return {amendments};
  };
  const open=record({}), protectedRecord=record({protected:true});
  const expected={path,text,sha256:hash(text),verbatim:true};
  assert.deepEqual(open.amendments['TASK-01'],[expected]);
  assert.deepEqual(protectedRecord.amendments['TASK-01'],[{...expected,protected:true}]);
  assert.deepEqual(amendmentTokens(protectedRecord),amendmentTokens(open));
});

test('amendment approval requires the unique sorted tokens and extends only the amended seal',()=>{
  const agent={path:'AGENTS.md',sha256:hash('agent')}, contract={path:'docs/host contract',sha256:hash('contract')};
  const state={task:'task',head:'head',instruction:'원문'};
  const record={task:state.task,head:state.head,rawHash:hash(state.instruction),
    amendments:{'TASK-01':[contract,agent],'TASK-02':[agent]}};
  const amend=[agent,contract].map(row=>row.path+'@'+row.sha256.slice(0,16));
  assert.deepEqual(amendmentTokens(record),amend);
  assert.deepEqual(approveAmendments(record,{amend}),amend);
  for (const list of [undefined,[],amend.slice(1),[...amend].reverse(),[...amend,amend[0]],[amend[0],amend[1]+'0']])
    assert.throws(()=>approveAmendments(record,{amend:list}),/사용자 승인/u);
  assert.throws(()=>approveAmendments({}, {amend:[]}),/변경이 없는/u);
  const digest=hash(JSON.stringify(record)), decisions=[], documents={};
  const parts=[digest,decisions,documents];
  const intake={status:'approved',record,digest,decisions,documents,amend,seal:hash(JSON.stringify([...parts,amend]))};
  assert.equal(approvedIntake({...state,intake}),intake);
  assert.throws(()=>approvedIntake({...state,intake:{...intake,seal:hash(JSON.stringify(parts))}}));
  // An approval that drops the tokens, or names other ones, is not the approval of this record even when it is sealed again.
  const {amend:dropped,...bare}=intake;
  assert.throws(()=>approvedIntake({...state,intake:{...bare,seal:hash(JSON.stringify(parts))}}));
  const other=[amend[0]];
  assert.throws(()=>approvedIntake({...state,intake:{...intake,amend:other,seal:hash(JSON.stringify([...parts,other]))}}));
  // A record that amends nothing is sealed as before, and tokens added to it are refused.
  const plainRecord={task:state.task,head:state.head,rawHash:hash(state.instruction)};
  const plain={status:'approved',record:plainRecord,digest:hash(JSON.stringify(plainRecord)),decisions,documents};
  plain.seal=hash(JSON.stringify([plain.digest,decisions,documents]));
  assert.equal(approvedIntake({...state,intake:plain}),plain);
  assert.throws(()=>approvedIntake({...state,intake:{...plain,amend,seal:hash(JSON.stringify([plain.digest,decisions,documents,amend]))}}));
});
test('다섯 축의 검토와 변경 규모를 각각 판정한다', () => {
  assert.equal(auditAssumptions({axes:axes(),questions:[]},false,'원문').unassumed,false);
  assert.equal(auditAssumptions({axes:axes(),questions:[]},true,'원문').unassumed,true);
  const missing=axes(); delete missing.method;
  assert.throws(()=>auditAssumptions({axes:missing,questions:[]},false,'원문'));
});
test('결정은 원문 구절·가정·질문과 결합되며 선택하지 않은 답은 확정하지 않는다', () => {
  const audit=axes();
  audit.boundary.push({id:'EMPTY',quote:'보관한다',uncertainty:'빈 입력 동작',question:'Q1'});
  const draft=auditAssumptions({axes:audit,questions:[{id:'Q1',prompt:'빈 입력 처리',A:'거부',B:'보관'}]},true,'입력을 보관한다');
  assert.throws(()=>decide(draft,{}));
  assert.equal(decide(draft,{approveDefaults:true})[0].value,'거부');
  assert.equal(decide(draft,{answers:{Q1:'B'}})[0].value,'보관');
  assert.equal(decide(draft,{answers:{Q1:{text:'기록 후 거부'}}})[0].value,'기록 후 거부');
  assert.throws(()=>auditAssumptions({axes:audit,questions:[]},true,'입력을 보관한다'));
});
test('줄글을 승인한 구간으로 복원하고 번호와 UTF-8 원문을 따로 보존한다', () => {
  const parts=['  첫째\r\n\r\n','둘째\n'];
  const raw=parts.join('');
  const mapped=deriveOrders(raw,parts);
  assert.equal(mapped.orders,'1. '+parts[0]+'2. '+parts[1]);
  assert.deepEqual(mapped.parts,parts);
  assert.throws(()=>deriveOrders(raw,['첫째','둘째']));
  assert.equal(deriveOrders('가. 나.',['가. ','나.']).orders,'1. 가. \n2. 나.');
  assert.deepEqual(deriveOrders('1. 첫째\r\n2. 둘째').parts,['1. 첫째\r\n','2. 둘째']);
});

test('번호의 누락·중복·고아 본문·열린 코드 블록을 거부한다', async () => {
  const {splitOrders}=await import('./gosplan.mjs');
  for (const raw of ['1. first\n3. missing','1. again\n1. again','orphan\n1. first','1. ok\n~~~\n2. hidden',Buffer.from([255])]) {
    assert.throws(()=>splitOrders(Buffer.from(raw)));
  }
});

test('seal unique approved passages and preserve surrounding product documentation',async()=>{
  const {documentEdits,applyDocumentEdit}=await import('./src/core/gosplan/product-documents.mjs');
  const current='# Range\n\nThe limit is 10.\n\nUse whole numbers.\n';
  const targets={'TASK-01':[{path:'guide.md',governs:['range'],current}]};
  const edit={path:'guide.md',old_text:'limit is 10',new_text:'limit is 20'};
  const [sealed]=documentEdits(targets,{'TASK-01':[edit]})['TASK-01'];
  assert.equal(applyDocumentEdit(current,sealed),current.replace('10','20'));
  assert.throws(()=>documentEdits(targets,{'TASK-01':[]}),/누락/);
  assert.throws(()=>documentEdits(targets,{'TASK-01':[{...edit,path:'other.md'}]}),/경로/);
  assert.throws(()=>applyDocumentEdit(current+current,sealed),/중복/);
  assert.throws(()=>applyDocumentEdit(current.replace('10','1000').replace('limit is','limit was'),sealed),/사라/);
  assert.equal(applyDocumentEdit(current,{...edit,new_text:edit.old_text}),current);
});

test('bound the approved passage in the sealed text and derive the span of a legacy lock',async()=>{
  const {editedDocument,changedDocumentSpan}=await import('./src/core/gosplan/product-documents.mjs');
  const current='Stale.\nThe limit is 10.\nKept.\n';
  const edit={path:'guide.md',old_text:'limit is 10',new_text:'limit is 20'};
  const single=editedDocument(current,edit);
  assert.deepEqual(single,{text:'Stale.\nThe limit is 20.\nKept.\n',span:[2,2]});
  assert.deepEqual(editedDocument(current,{...edit,old_text:'The limit is 10.\n',new_text:'Limit changed.\nUse whole numbers.\n'}),
    {text:'Stale.\nLimit changed.\nUse whole numbers.\nKept.\n',span:[2,3]});
  for (const old of ['Stale.','Stale.\n']) {
    assert.deepEqual(editedDocument(old,{...edit,old_text:'',new_text:'\n New.\nSecond line. \n'}),
      {text:'Stale.\n\nNew.\nSecond line.\n',span:[2,4]});
  }
  assert.deepEqual(editedDocument('',{...edit,old_text:''}),{text:'limit is 20\n',span:[1,1]});
  assert.deepEqual(editedDocument(current,{...edit,new_text:edit.old_text}),{text:current});
  assert.deepEqual(changedDocumentSpan(current,single.text),[2,2]);
  assert.deepEqual(changedDocumentSpan(current,'Stale.\nNew.\nAlso new.\nKept.\n'),[2,3]);
  assert.deepEqual(changedDocumentSpan('',single.text),[1,3]);
  // A text that differs only in its final newline has no line that differs.
  assert.equal(changedDocumentSpan('Same.','Same.\n'),undefined);
  assert.equal(changedDocumentSpan('heading\r\nbody\r\n','heading\r\nbody'),undefined);
  assert.equal(changedDocumentSpan('','\n'),undefined);
  assert.deepEqual(changedDocumentSpan('a\r\nb\r\nc\r\n','a\r\nB\r\nc\r\n'),[2,2]);
  assert.deepEqual(changedDocumentSpan('a\r\nb\r\n','a\nb\nc\n'),[3,3]);
  assert.deepEqual(editedDocument('a\nb\n',{...edit,old_text:'b\n',new_text:'b'}),{text:'a\nb'});
  assert.deepEqual(editedDocument('old\nkeep\n',{...edit,old_text:'old\nkeep\n',new_text:'new\nkeep'}),{text:'new\nkeep',span:[1,1]});
  assert.equal(changedDocumentSpan(current,current),undefined);
  // A line the edit quoted and left as it was is not part of the approved passage.
  assert.deepEqual(editedDocument('Legacy.\nValue 0.\n',{...edit,old_text:'Legacy.\nValue 0.',new_text:'Legacy.\nValue 1.'}),
    {text:'Legacy.\nValue 1.\n',span:[2,2]});
  // A line break put inside a line makes both resulting lines part of it.
  assert.deepEqual(editedDocument('Value 10 seconds.\n',{...edit,old_text:'10 ',new_text:'20\n'}),
    {text:'Value 20\nseconds.\n',span:[1,2]});
  // An edit that only removes lines is carried by the line that now stands where they were.
  assert.deepEqual(editedDocument(current,{...edit,old_text:'Stale.\nThe limit is 10.\n',new_text:'Stale.\n'}),{text:'Stale.\nKept.\n',span:[2,2]});
  assert.deepEqual(changedDocumentSpan(current,'Stale.\nKept.\n'),[2,2]);
  assert.deepEqual(changedDocumentSpan(current,'Stale.\nThe limit is 10.\n'),[2,2]);
  assert.deepEqual(changedDocumentSpan(current,'The limit is 10.\nKept.\n'),[1,1]);
  assert.equal(changedDocumentSpan(current,''),undefined);
});

test('정할 것이 없는 예심은 사용자 승인으로만 확정한다', () => {
  const unassumed = { ...auditAssumptions({ axes: axes(), questions: [] }, true, '원문') };
  assert.deepEqual(decide(unassumed, { approveUnassumed: true }), []);
  for (const reply of [{ approveDefaults: true }, { answers: {} }, {}, { approveUnassumed: false }, { approveUnassumed: 'true' },
    { approveUnassumed: true, approveDefaults: true }, undefined, null, []])
    assert.throws(() => decide(unassumed, reply), /사용자가 지시 원문대로 진행을 승인/u, JSON.stringify(reply));
  // The approval of an order with nothing to settle does not answer a question, nor approve a small draft.
  const small = auditAssumptions({ axes: axes(), questions: [] }, false, '원문');
  assert.deepEqual(decide(small, { approveDefaults: true }), []);
  assert.throws(() => decide(small, { approveUnassumed: true }), /질문마다 답을 확정/u);
  const asked = { ...axes(), boundary: [{ id: 'A1', quote: '원문', uncertainty: '무엇을', question: 'Q1' }] };
  const draft = auditAssumptions({ axes: asked, questions: [{ id: 'Q1', prompt: '어느 쪽?', A: '가', B: '나' }] }, true, '원문');
  assert.equal(draft.unassumed, false);
  assert.throws(() => decide(draft, { approveUnassumed: true }), /질문마다 답을 확정/u);
  assert.equal(decide(draft, { answers: { Q1: 'B' } })[0].value, '나');
});

test('예심 봉인은 과업별 열린 경로와 사용자가 승인한 정렬 목록을 함께 확인한다', () => {
  const state={task:'task',head:'head',instruction:'원문'};
  const record={task:state.task,head:state.head,rawHash:hash(state.instruction),openings:{
    'TASK-01':[{path:'z.md',kind:'document'}],
    'TASK-02':[{path:'a.test.cjs',kind:'test'},{path:'z.md',kind:'document'}],
  }};
  const open=['a.test.cjs','z.md'];
  assert.deepEqual(openingPaths(record),open);
  const digest=hash(JSON.stringify(record)), decisions=[], documents={};
  const legacy=[digest,decisions,documents];
  state.intake={status:'approved',record,digest,decisions,documents,open,seal:hash(JSON.stringify([...legacy,open]))};
  assert.equal(approvedIntake(state),state.intake);
  const wrong=[...open].reverse();
  for (const [list,parts] of [[open,legacy],[undefined,legacy],[wrong,[...legacy,wrong]]]) {
    const intake={...state.intake,open:list,seal:hash(JSON.stringify(parts))};
    assert.throws(()=>approvedIntake({...state,intake}),/승인된 고스플란 예심/u);
    // The refusal says why and what to do next.
    assert.throws(()=>approvedIntake({...state,intake}),/원인: .*다음: intake scan <지시 폴더>/u);
  }
  const {openings:_,...oldRecord}=record;
  const oldDigest=hash(JSON.stringify(oldRecord));
  const old={status:'approved',record:oldRecord,digest:oldDigest,decisions,seal:hash(JSON.stringify([oldDigest,decisions]))};
  assert.equal(approvedIntake({...state,intake:old}),old);
  // An intake approved by 0.14.1, with its documents and no list, still verifies by the formula it was sealed with.
  const earlier={...old,documents,seal:hash(JSON.stringify([oldDigest,decisions,documents]))};
  assert.equal(approvedIntake({...state,intake:earlier}),earlier);
  assert.deepEqual(openingPaths(oldRecord),[]);
  // A record that opens nothing carries no list, whatever seal comes with it.
  for (const list of [[],['z.md']]) {
    const intake={...earlier,open:list,seal:hash(JSON.stringify([oldDigest,decisions,documents,list]))};
    assert.throws(()=>approvedIntake({...state,intake}),/승인된 고스플란 예심/u);
  }
  // A list that repeats, omits or adds a path is not the approved list, even when the seal covers it.
  for (const list of [['a.test.cjs','z.md','z.md'],['a.test.cjs'],['a.test.cjs','b.md','z.md']]) {
    const intake={...state.intake,open:list,seal:hash(JSON.stringify([...legacy,list]))};
    assert.throws(()=>approvedIntake({...state,intake}),/승인된 고스플란 예심/u);
  }
});

test('a quoted line that starts with a number is told to be fenced, and a fenced one is not read as a task',async()=>{
  const {splitOrders}=await import('./gosplan.mjs');
  const fence='\x60\x60\x60';
  assert.throws(()=>splitOrders(Buffer.from('1. Put this line at the top of x.cjs:\n6. Use the amend route first.\n')),
    /최상위 번호의 누락·중복 또는 빈 지시입니다.*코드 블록으로 감싸세요/u);
  const tasks=splitOrders(Buffer.from('1. Put this line at the top of x.cjs:\n'+fence+'\n6. Use the amend route first.\n'+fence+'\n2. Return one.\n'));
  assert.deepEqual(tasks.map(task=>task.id),['TASK-01','TASK-02']);
});


test('an intake carries over to a new begin only when nothing it read has changed',()=>{
  const rows=[{mode:'100644',type:'blob',oid:'a1',path:'AGENTS.md'},{mode:'100644',type:'blob',oid:'b1',path:'src/x.js'},{mode:'100644',type:'blob',oid:'c1',path:'other.md'}];
  const read=['AGENTS.md','src','gost.json'];
  const basis=basisOf({rows,paths:read,extras:{'baseline:lubyanka.json':'k1'},ledger:{campaign:'c',revision:2}});
  const inputs={'orders.md':'h'};
  const record={task:'t1',head:'h1',rawHash:'r',inputs,scopeValidation:2,draft:{questions:[]},documents:{}};
  const archived=archiveFor({state:{baseline:'b'},record,status:'approved',basis,via:'session',approval:{decisions:[],documents:{}}});
  const now={version:carryVersion,inputs,ancestor:true,basis,cancelled:false};
  assert.equal(eligible(archived,now),true);
  // A file that the draft did not read may change, and so may a file next to the ones it read.
  const edited=rows.map(row=>row.path==='other.md' ? {...row,oid:'c2'} : row);
  assert.equal(eligible(archived,{...now,basis:basisOf({rows:edited,paths:read,extras:{'baseline:lubyanka.json':'k1'},ledger:{campaign:'c',revision:2}})}),true);
  const again=extra=>basisOf({rows:extra.rows ?? rows,paths:extra.paths ?? read,extras:extra.extras ?? {'baseline:lubyanka.json':'k1'},ledger:'ledger' in extra ? extra.ledger : {campaign:'c',revision:2}});
  const refused=[
    {...now,inputs:{'orders.md':'other'}},
    {...now,basis:again({rows:rows.map(row=>row.path==='AGENTS.md' ? {...row,oid:'a2'} : row)})},
    {...now,basis:again({rows:rows.map(row=>row.path==='src/x.js' ? {...row,oid:'b2'} : row)})},
    {...now,basis:again({rows:[...rows,{mode:'100644',type:'blob',oid:'d1',path:'new.md'}]})},
    {...now,basis:again({rows:rows.slice(1)})},
    {...now,basis:again({rows:rows.map(row=>row.path==='other.md' ? {...row,mode:'100755'} : row)})},
    {...now,basis:again({extras:{'baseline:lubyanka.json':'k2'}})},
    {...now,basis:again({ledger:{campaign:'c',revision:3}})},
    {...now,basis:again({ledger:null})},
    {...now,ancestor:false},
    {...now,version:carryVersion+1},
    {...now,cancelled:true},
  ];
  for (const [index,value] of refused.entries()) assert.equal(eligible(archived,value),false,'case '+index);
  assert.equal(eligible({...archived,record:{...record,scopeValidation:1}},now),false);
  assert.equal(eligible(undefined,now),false);
  // The new draft is the old one with the new task and the new head.
  const carried=carriedRecord(archived,{task:'t2',head:'h2'});
  assert.deepEqual({...carried,task:'t1',head:'h1'},record);
  assert.equal(carried.task,'t2');
  assert.equal(carried.head,'h2');
  assert.equal(treeRows(Buffer.from('100644 blob ab\tx y.md\0')).at(0).path,'x y.md');
});

test('the carried approval is the reply that the approve step takes and a notice names what was approved',()=>{
  const record={draft:{questions:[{id:'Q1',prompt:'p',A:'a',B:'b'}]}};
  const decisions=[{id:'Q1',value:'mine',selection:'text'}];
  const approval=approvalOf({decisions,documents:{},open:['N.md'],amend:['AGENTS.md@1'],openRead:['R.md'],actions:{K1:'as-written'},seal:'ignored'});
  assert.deepEqual(approval,{decisions,documents:{},open:['N.md'],amend:['AGENTS.md@1'],openRead:['R.md'],actions:{K1:'as-written'}});
  assert.deepEqual(replyFor(record,'d',approval),{digest:'d',decision:{answers:{Q1:{text:'mine'}}},open:['N.md'],amend:['AGENTS.md@1'],openRead:['R.md'],actions:{K1:'as-written'}});
  assert.deepEqual(replyFor({draft:{unassumed:true}},'d',{decisions:[]}).decision,{approveUnassumed:true});
  assert.equal('decision' in replyFor({draft:{},amendmentDecision:{approveDefaults:true}},'d',{decisions:[]}),false);
  assert.equal(noticeFor({carried:{task:'T0'},...approval}),'이전에 승인한 내용과 같아 승인을 이어받았습니다 · 과업 T0 · N.md, read:R.md, AGENTS.md@1, K1 원문대로');
  assert.equal(noticeFor({carried:{task:'T0'}}),'이전에 승인한 내용과 같아 승인을 이어받았습니다 · 과업 T0');
});

test('the seal does not hold how an intake was carried',()=>{
  const sealed={digest:'d',decisions:[{id:'Q1',value:'a',selection:'A'}],open:['N.md']};
  assert.equal(sealFor({...sealed,carried:{task:'T0',head:'h',status:'approved'}}),sealFor(sealed));
});

test('the abort review instruction adds the bound-check sentence only when an action is bound',()=>{
  const plain=abortInstruction(undefined), bound=abortInstruction([{id:'K1',choice:'check',check:'verify:build'}]);
  assert.equal(abortInstruction([]),plain);
  assert.equal(abortInstruction([{id:'K1',choice:'as-written'}]),plain);
  assert.ok(!plain.includes('bound to a check'));
  assert.ok(plain.endsWith('This does not approve a code candidate.'));
  assert.ok(bound.startsWith(plain) && bound.includes('an action bound to a check cannot be performed is FAKE_ABORT'));
});

test('a documentsOnly record joins the intake seal when there is one: a task state edited after sealing fails the seal check',()=>{
  const state={task:'task',head:'head',instruction:'원문'};
  const record={task:state.task,head:state.head,rawHash:hash(state.instruction)};
  const base={status:'approved',record,digest:hash(JSON.stringify(record)),decisions:[],documents:{}};
  base.seal=sealFor(base);
  // Without the record the seal is the one every earlier approval has.
  assert.equal(sealFor({...base,documentsOnly:[]}),base.seal);
  assert.equal(approvedIntake({...state,intake:base}),base);
  // The record written into the approved row afterwards does not match the seal made without it.
  assert.throws(()=>approvedIntake({...state,intake:{...base,documentsOnly:['TASK-01']}}),/승인된 고스플란 예심/u);
  // Sealed with the record, the row is accepted; changing, adding to or deleting the record breaks the seal.
  const declared={...base,documentsOnly:['TASK-01']};
  declared.seal=sealFor(declared);
  assert.notEqual(declared.seal,base.seal);
  assert.equal(approvedIntake({...state,intake:declared}),declared);
  for (const edited of [{...declared,documentsOnly:['TASK-01','TASK-02']},{...declared,documentsOnly:['TASK-02']},(({documentsOnly,...rest})=>rest)(declared)])
    assert.throws(()=>approvedIntake({...state,intake:edited}),/승인된 고스플란 예심/u);
});

test('a document proposal that does not match names the paths and fills only what can stay unchanged',async()=>{
  const {documentEdits,expectedDocumentsInstruction}=await import('./src/core/gosplan/product-documents.mjs');
  const targets={'TASK-01':[{path:'a.md',governs:['a.cjs'],current:'Alpha.\n'},{path:'b.md',governs:['b.cjs'],current:'Beta.\n'}]};
  const row=(path,text)=>({path,old_text:text,new_text:text+'More.'});
  const both=[row('a.md','Alpha.'),row('b.md','Beta.')];
  // A missing document refuses with the expected, received and missing paths, and says that asking again can help.
  assert.throws(()=>documentEdits(targets,{"TASK-01":[both[0]]}),error=>{
    assert.match(error.message,/TASK-01 · 제품 문서 누락 또는 추가/u);
    assert.match(error.message,/기대 경로: a\.md, b\.md/u); assert.match(error.message,/받은 경로: a\.md/u); assert.match(error.message,/빠진 경로: b\.md/u);
    assert.deepEqual(error.documentMismatch['TASK-01'],{expected:['a.md','b.md'],received:['a.md'],missing:['b.md'],extra:[]});
    assert.equal(error.refillable,true);
    return true;
  });
  // The answer's pass names the way that can make a difference, and not the scan that would hand back the same draft.
  assert.throws(()=>documentEdits(targets,{'TASK-01':[both[0]]},'',{},{after:'기본값(A)으로 승인하세요.'}),error=>{
    assert.match(error.message,/ · 다음: 기본값\(A\)으로 승인하세요\.$/u);
    assert.equal(error.message.includes('intake scan'),false);
    assert.equal(error.refusalCode,'INTAKE-DOCUMENT-MISMATCH');
    return true;
  });
  // An extra path is dropped with a warning, and the rest still stands.
  const warnings=[];
  const dropped=documentEdits(targets,{'TASK-01':[...both,row('stray.md','x')]},'',{},{warnings});
  assert.deepEqual(dropped['TASK-01'].map(r=>r.path),['a.md','b.md']);
  assert.match(warnings.join('\n'),/버렸습니다 · stray\.md/u);
  // A task the scout was not asked about is dropped with a warning too.
  const unknown=[];
  documentEdits(targets,{'TASK-01':both,'TASK-09':[row('a.md','Alpha.')]},'',{},{warnings:unknown});
  assert.match(unknown.join('\n'),/TASK-09 · 기대 목록에 없는 과업/u);
  // An extra path in place of a missing one is a mismatch that names both.
  assert.throws(()=>documentEdits(targets,{'TASK-01':[both[0],row('stray.md','x')]}),/빠진 경로: b\.md.*더해졌거나 겹친 경로: stray\.md/su);
  // A missing task is a mismatch for that task, not a different error.
  assert.throws(()=>documentEdits(targets,{}),error=>Boolean(error.documentMismatch?.['TASK-01']));
  // Filled: the missing document is the current text, listed.
  const unchanged={};
  const filled=documentEdits(targets,{'TASK-01':[both[0]]},'',{},{fill:true,unchanged});
  assert.deepEqual(unchanged,{'TASK-01':['b.md']});
  assert.deepEqual(filled['TASK-01'][1],{path:'b.md',old_text:'Beta.\n',new_text:'Beta.\n',governs:['b.cjs']});
  assert.deepEqual(documentEdits(targets,{'TASK-01':both},'',{},{fill:true,unchanged:{}})['TASK-01'].map(r=>r.path),['a.md','b.md']);
  // A new document or an amendment target is not filled: the refusal keeps its path.
  for (const target of [{path:'new.md',governs:['n.cjs'],current:''},{path:'AGENTS.md',amend:'instruction',current:'Guide.\n'}]) {
    const own={'TASK-01':[targets['TASK-01'][0],target]};
    assert.throws(()=>documentEdits(own,{'TASK-01':[both[0]]},'',{},{fill:true,unchanged:{}}),error=>{
      assert.match(error.message,new RegExp('채울 수 없습니다 · '+target.path.replace('.','\\.'),'u'));
      assert.equal(error.refillable,false);
      return true;
    });
  }
  assert.match(expectedDocumentsInstruction(targets),/TASK-01: a\.md, b\.md/u);
});

test('documents filled as unchanged are shown in the waiting text and join the seal only when present',()=>{
  const plain={digest:'draft',decisions:[],documents:{'TASK-01':[]}};
  const unchangedDocuments={'TASK-01':['b.md']};
  assert.equal(sealFor({...plain,unchangedDocuments:{}}),sealFor(plain));
  assert.notEqual(sealFor({...plain,unchangedDocuments}),sealFor(plain));
  assert.notEqual(sealFor({...plain,unchangedDocuments}),sealFor({...plain,unchangedDocuments:{'TASK-01':['c.md']}}));
  const record={draft:{questions:[]},documents:{'TASK-01':[]}};
  assert.equal(awaited(record),undefined);
  const waiting=awaited({...record,unchangedDocuments});
  assert.match(waiting,/이 지시로 바뀌지 않음.*TASK-01: b\.md/su);
  assert.match(waiting,/승인/u);
});
