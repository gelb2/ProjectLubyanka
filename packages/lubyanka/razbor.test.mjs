import assert from 'node:assert/strict';
import test from 'node:test';
import { dryPatch, validateECN, ruleSet, matchesRule, impactOf, explicitClasses } from './ecn.mjs';
import { trigger } from './src/core/razbor/razbor-evidence.mjs';
import { unavailableAudits } from './src/core/razbor/razbor.mjs';
import { readFileSync } from 'node:fs';
import { validateGost } from './pipeline-contract.mjs';
import { governs, section } from './ssot.mjs';

const gost={version:1,method_locks:[],forbidden_shortcuts:[],visual_tokens:{},protected_paths:[]};
const packet={task_id:'TASK-01',kind:'task',state:'QUARANTINED',anti_priors:[],dissent:[],governed:false,simple:true,
  docs:[{path:'guide.md',section:'Rule',start:1,end:2}],
  attempts:[{attempt:1,candidates:[{id:'candidate',diff:'@@ -0,0 +1 @@\n+return DUMMY;\n',coords:{'a.js':{lines:3}}}],reports:[{ref:'1/gate',candidate:'candidate',verdict:'REJECT'}]}]};
const target={path:'guide.md',layer:'SSOT_DOC',section:'Rule',text:'# Rule\nOld\n# Other\nOld\n',owner:'owner',blob:'blob'};
const item={target_layer:'SSOT_DOC',defect_code:'DOC_DRIFT',evidence:{attempt_or_commit:1,code_coord:'a.js:2',doc_coord:'guide.md#Rule:2',gate_log_ref:'1/gate'},
  root_cause:'Range rule disagrees with observed behavior.',action:'MODIFY',target_path:'guide.md',
  concrete_patch:{kind:'text',section:'Rule',old_text:'Old',new_text:'New'},recurrence_count:1};
const reply=(...items)=>({task_id:packet.task_id,status:items.length?'ECN_ISSUED':'NO_DEFECT',ecn_items:items});

test('bound documents use registry, paths, sections and v1/v2 contracts',()=>{
  assert.equal(validateGost(gost),gost);
  assert.throws(()=>validateGost({...gost,ssot_docs:[]}));
  const v2={...gost,version:2,ssot_docs:[{doc_id:'range',path:'guide.md'}]};
  assert.equal(validateGost(v2),v2);
  assert.throws(()=>validateGost({...v2,ssot_docs:[...v2.ssot_docs,...v2.ssot_docs]}));
  assert.deepEqual(section(target.text,'Rule'),{start:1,end:2,text:'# Rule\nOld'});
  assert.throws(()=>section(target.text+'# Rule\n','Rule'));
  assert.ok(governs({governs:['src/**/*.js']},'src/f.js'));
  assert.ok(governs({governs:[{path:'src/value.js',symbol:'Value'}]},'src/value.js'));
  assert.equal(governs({governs:['src/*.js']},'src/other/a.js'),false);
});

test('each forced trigger independently enables the audit, including on legacy hosts',()=>{
  const simple={...packet,state:'DONE'};
  assert.equal(trigger(simple),'SKIPPED');
  assert.equal(trigger({...simple,simple:false}),'UNCLASSIFIED');
  for (const delta of [{state:'QUARANTINED'},{anti_priors:[{}]},{dissent:['mismatch']},{governed:true}])
    assert.equal(trigger({...simple,...delta}),'AUDIT');
});

test('the entire ECN is rejected if a coordinate, target, action, old text or status is false',()=>{
  assert.equal(validateECN(reply(item),packet,[target],{})[0].content,'# Rule\nNew\n# Other\nOld\n');
  assert.deepEqual(validateECN(reply(),packet,[target],{}),[]);
  for (const change of [{target_path:'other'},{target_layer:'WORKER'},{action:'ADD'},{concrete_patch:'Be more careful.'},
    {concrete_patch:{...item.concrete_patch,new_text:'Old'}},{evidence:{...item.evidence,code_coord:'a.js:4'}},
    {evidence:{...item.evidence,gate_log_ref:'another/gate'}},{evidence:{...item.evidence,doc_coord:'guide.md#Other:2'}}])
    assert.throws(()=>validateECN(reply(item,{...item,...change}),packet,[target],{}));
  assert.throws(()=>validateECN({...reply(),status:'ECN_ISSUED'},packet,[target],{}));
  assert.throws(()=>dryPatch({...target,text:'# Rule\nOld Old\n'},item));
});

test('three distinct incidents require an executable gate and opposing samples',()=>{
  const gate={...target,path:'gates.json',text:'[]',layer:'VOENPRED'};
  const promotion={...item,defect_code:'GATE_GAP',target_layer:gate.layer,target_path:gate.path,
    action:'PROMOTE_TO_VOENPRED',recurrence_count:3,concrete_patch:{kind:'rule',rule:{id:'stubs',contains:'DUMMY',good:'return value',bad:'DUMMY'}}};
  assert.throws(()=>validateECN(reply(),packet,[gate],{GATE_GAP:2},['GATE_GAP']));
  const irrelevant={...promotion,concrete_patch:{kind:'rule',rule:{id:'unused',contains:'OTHER',good:'ok',bad:'OTHER'}}};
  assert.throws(()=>validateECN(reply(irrelevant),packet,[gate],{GATE_GAP:2}),/실제 추가/u);
  assert.equal(JSON.parse(validateECN(reply(promotion),packet,[gate],{GATE_GAP:2})[0].content)[0].id,'stubs');
  assert.throws(()=>dryPatch(gate,{...promotion,concrete_patch:{kind:'rule',rule:{...promotion.concrete_patch.rule,good:'DUMMY'}}}));
  const [regexRule]=ruleSet([{id:'skip',pattern:'test[.]skip\\s*[(]',good:'test(ok)',bad:'test.skip (x)'}]);
  assert.ok(matchesRule(regexRule,'test.skip(x)'));
  assert.throws(()=>ruleSet([{...regexRule,pattern:'('}]));
  const policy={...target,text:JSON.stringify(gost),layer:'GOST'};
  const rule={action:'ADD',concrete_patch:{kind:'json',pointer:'/method_locks/-',value:'Preserve units'}};
  assert.ok(validateGost(JSON.parse(dryPatch(policy,rule))));
  assert.throws(()=>dryPatch(policy,{...rule,concrete_patch:{...rule.concrete_patch,pointer:'/__proto__/x'}}));
});

test('a post-run audit no provider could make is told in the output of the command, with its cause',()=>{
  const reason='사후 감사를 마칠 수 없습니다 · 원인: claude 로그인이 풀렸습니다. 다음: claude에 다시 로그인한 뒤 같은 명령을 다시 실행하세요.';
  const audit={configured:true,events:[{id:'e1',audits:[{id:'e1/task',status:'UNAVAILABLE',reason},{id:'e1/batch',status:'AUDIT'}]},{id:'e2',audits:[]}],pending:[]};
  assert.deepEqual(unavailableAudits(audit),[{event:'e1',audit:'e1/task',reason}]);
  assert.deepEqual(unavailableAudits({events:[{id:'e',audits:[{id:'e/task',status:'SKIPPED'}]}]}),[]);
  assert.deepEqual(unavailableAudits(undefined),[]);
  // A failure that a later audit of the same id made good is not told again; one that came after the success, and the
  // failure of another id, still are (decision 63).
  const later={configured:true,events:[{id:'e1',audits:[{id:'e1/task',status:'UNAVAILABLE',reason},{id:'e1/task',status:'AUDIT'},
    {id:'e1/batch',status:'UNAVAILABLE',reason},{id:'e1/batch',status:'INPUT_ERROR'}]},
    {id:'e2',audits:[{id:'e2/task',status:'AUDIT'},{id:'e2/task',status:'UNAVAILABLE',reason}]}],pending:[]};
  assert.deepEqual(unavailableAudits(later),[{event:'e1',audit:'e1/batch',reason},{event:'e2',audit:'e2/task',reason}]);
  // The end of a run puts them in its output.
  assert.match(readFileSync(new URL('./src/core/control/execute.mjs',import.meta.url),'utf8'),/post_audit_unavailable:unavailable/u);
});

test('a proposal records how it changes what the checks guard, and a weakening is marked',()=>{
  const guarded={...gost,protected_paths:['docs/guide.md','verification/**']};
  const policy={...target,text:JSON.stringify(guarded,null,2),layer:'GOST',path:'gost.json'};
  const edit=(action,patch)=>({...item,target_layer:'GOST',target_path:'gost.json',action,concrete_patch:{kind:'json',...patch}});
  const [weakened]=validateECN(reply(edit('DELETE',{pointer:'/protected_paths/0',old:'docs/guide.md'})),packet,[policy],{});
  assert.equal(weakened.impact.class,'weakens');
  assert.deepEqual(weakened.impact.weakens.map(row=>[row.kind,row.at,row.before]),[['removed-entry','/protected_paths','docs/guide.md']]);
  assert.match(weakened.impact.digest,/^[0-9a-f]{64}$/u);
  assert.ok(explicitClasses.includes(weakened.impact.class));
  // The same proposal under a stricter edit is not a weakening.
  const [added]=validateECN(reply(edit('ADD',{pointer:'/protected_paths/-',value:'tools/**'})),packet,[policy],{});
  assert.equal(added.impact.class,'adds');
  assert.deepEqual(added.impact.weakens,[]);
  assert.notEqual(added.impact.digest,weakened.impact.digest);
  // Text: deleting or shortening removes text; a same-length edit does not. A rule file only adds.
  assert.equal(validateECN(reply(item),packet,[target],{})[0].impact.class,'edits-text');
  const shorter={...item,concrete_patch:{...item.concrete_patch,old_text:'Old',new_text:'O'}};
  assert.equal(validateECN(reply(shorter),packet,[target],{})[0].impact.class,'removes-text');
  const gone={...item,action:'DELETE',concrete_patch:{...item.concrete_patch,new_text:''}};
  assert.equal(validateECN(reply(gone),packet,[target],{})[0].impact.class,'removes-text');
  assert.equal(impactOf({concrete_patch:{kind:'source',symbol:'f',old_text:'a',new_text:'b'}},'a','b').class,'source');
  // A policy that cannot be read is explicit too, not silent.
  assert.equal(impactOf({concrete_patch:{kind:'json'}},undefined,'{}').class,'weakens');
});
