import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, realpathSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const scoutCommand = ['node','-e',`
const p = JSON.parse(require('node:fs').readFileSync(0));
const axes = {boundary:[],compatibility:[],ownership:[],method:[],acceptance:[]};
const ask = process.argv[1] !== 'no-questions';
if (ask) axes.acceptance.push({id:'CONTRACT',quote:p.instruction,uncertainty:'Which independent observation counts?',question:'Q1'});
const documents=Object.fromEntries(Object.entries(p.documentTargets ?? {}).map(([id,targets],i)=>[id,targets.map(t=>({path:t.path,old_text:t.current,new_text:p.orders[i].trim()+'\\n'}))]));
console.log(JSON.stringify({axes,...(p.documentTargets?{documents}:{}),questions:ask?[{id:'Q1',prompt:'Acceptance evidence?',A:'Use the pinned host measurement',B:'Request a new specification'}]:[]}));
`];

export function approveIntakeFixture(root, bin, env, control, open) {
  const result=spawnSync(process.execPath,[bin,'intake',root,'scan',control],{env,encoding:'utf8'});
  if (result.status===0) {
    // The same order begun again with nothing read by the draft changed: the earlier approval is carried over.
    const carried=JSON.parse(result.stdout);
    assert.ok(carried.status==='approved' && carried.carried?.status==='approved',result.stderr + result.stdout);
    return carried;
  }
  assert.equal(result.status,2,result.stderr + result.stdout);
  const draft=JSON.parse(result.stdout);
  const path=join(control,'intake-reply.json');
  const decision = open ? {answers:{Q1:'A'}} : {approveDefaults:true};
  // An instruction folder whose policy differs from the pinned one is approved with its token.
  const policy=draft.record?.policy?.pinned==='changed' ? draft.record.policy.digest.slice(0,12) : undefined;
  writeFileSync(path,JSON.stringify({digest:draft.digest,decision,open,policy}));
  const receipt=JSON.parse(execFileSync(process.execPath,[bin,'intake',root,'approve',path],{env,encoding:'utf8'}));
  assert.equal(receipt.status,'approved');
  return receipt;
}

// The caller commits these independent expectations before installing hooks.
export function configureWorkflow(root, bin, env, image, branch, instructions) {
  const write = (name, value) => writeFileSync(join(root,name), JSON.stringify(value));
  execFileSync(process.execPath,[bin,'adopt',root],{env});
  const config = JSON.parse(readFileSync(join(root,'lubyanka.json')));
  const command = ['node','workflow-check.cjs'];
  const checks = Object.fromEntries(['plan','feature','merge'].map(phase=>[phase,[[...command,'measure']]]));
  Object.assign(config,{integrationBranch:branch,image,analysisAdapter:'javascript',intakeScout:scoutCommand,reviewPlan:[...command,'plan'],reportReview:[...command,'report'],
    checks,checkSources:['workflow-check.cjs','accepted-orders.json']});
  write('lubyanka.json',config);
  write('accepted-orders.json',instructions);
  write('lubyanka-oracle.json',{schemaVersion:1,requirements:[{requirementId:'CONTRACT',source:'Fixture contract',phases:['plan','feature','merge'],
    scope:'Repository contract file',inputs:'contract.md',expectedOrRule:'Contract is present',comparator:'invariant',
    requiredEvidence:['Tracked contract bytes'],unresolved:[],reportCases:{contract:['source']}}]});
  writeFileSync(join(root,'LUBYANKA-CONTRACT.md'),'Use contract.md and the orders registered for this fixture.\n');
  writeFileSync(join(root,'workflow-check.cjs'),`const fs = require('node:fs');
const inputs = require('./accepted-orders.json');
const evidence = fs.readFileSync('contract.md','utf8');
switch (process.argv[2]) {
  case 'plan': {
    const plan = JSON.parse(process.env.LUBYANKA_PLAN_JSON);
    const accepted = inputs.includes(plan.instruction) && plan.decisions.some(d => d.id === 'CONTRACT' && d.decision === 'Read contract.md');
    console.log(JSON.stringify({accepted,reasons:['Pinned order and contract file'],coverage:accepted?[{quote:plan.instruction,ids:['CONTRACT']}]:[]}));
    break;
  }
  case 'measure': console.log(JSON.stringify({CONTRACT:evidence.trim().length > 0})); break;
  case 'report': {
    const data = JSON.parse(fs.readFileSync(0,'utf8'));
    console.log(JSON.stringify(data.claims.map(c=>({id:c.id,case:c.case,
      accepted:c.statement === 'Contract file is present' && c.evidence.some(e=>e.path === 'contract.md' && e.kind === 'source'),
      reason:'Checked the contract attachment'}))));
    break;
  }
}`);
}

export function approveWorkflow(root,bin,env,orders,planFile,open) {
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,[bin,args[0],root,...args.slice(1)],{env,encoding:'utf8'}));
  const begin = cli('begin',orders);
  let approval;
  if (existsSync(join(dirname(realpathSync(bin)),'intake.mjs'))) approval=approveIntakeFixture(root,bin,env,dirname(orders),open);
  const quote = begin.selfCritique[0].content.trim().split('\n').find(line=>line.trim());
  const decisions = [{id:'CONTRACT',path:begin.selfCritique[0].path,quote,decision:'Read contract.md',
    reason:'The public contract must survive the task.',falsifier:'The contract file is empty.'}];
  writeFileSync(planFile,JSON.stringify({instruction:begin.instruction,decisions}));
  cli('plan',planFile);
  assert.equal(cli('verify','plan').status,'pass');
  // approvalCarried is true when intake scan returned an earlier approval instead of asking again.
  return Object.defineProperty(begin,'approvalCarried',{value:approval?.carried?.status==='approved',enumerable:false});
}
