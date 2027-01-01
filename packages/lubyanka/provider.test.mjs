import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReviews } from './politruk.mjs';
import { antiPrior } from './fallback.mjs';
import { takeCalls } from './src/core/shared/provider.mjs';
import { alternateAfter, assign, bothCommands, currentProviderPool, defaultModels, isSupportedProvider, pickReviewer, providerPoolOf, useProviderPool, otherProvider, comesBack, oneShot, providerModelsOf, refusalCause, refusedByProvider, stopAfter, Unavailable, unavailable, timedOutWords, useProviderModels, waitedWords, waitingForProvider, withModels } from './src/core/shared/provider.mjs';
import { auditCandidate } from './politruk.mjs';
import { performance } from 'node:perf_hooks';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync as readSource } from 'node:fs';

test('역할 배정은 서비스 실행 불가에서만 바뀐다', () => {
  for (const [primary, alternate] of [['codex','claude'],['claude','codex']]) {
    const result = assign(primary, name => {
      if (name === primary) throw new Unavailable('service');
      return { verdict:'REJECT' };
    });
    assert.equal(result.provider, alternate);
    assert.equal(result.fallback, 'service');
    assert.equal(result.response.verdict,'REJECT');
    let calls = 0;
    assert.throws(() => assign(primary, () => { calls++; throw new SyntaxError('bad json'); }), SyntaxError);
    assert.equal(calls, 1);
    assert.equal(assign(primary, () => ({verdict:'REJECT'})).provider, primary);
    assert.throws(() => assign(primary, () => { throw new Unavailable('both'); }), Unavailable);
  }
});

test('후보별 유일한 감찰과 실측별 폴백', () => {
  const pass = {id:'one',verdict:'PASS',category:'NONE',evidence:'app.js:1 - verified'};
  const reject = {id:'two',verdict:'REJECT',category:'MISSING_REQ',evidence:'app.js:2 - output missing'};
  validateReviews([reject,pass]);
  validateReviews([{id:'one',stage:'INVALID_REVIEW',verdict:'REJECT',evidence:'provider failed'}]);
  assert.throws(()=>validateReviews([pass,{...reject,id:pass.id}]),/하나/);
  assert.throws(()=>validateReviews([{...reject,category:'NONE'}]),/판정/);
  const first = antiPrior(1,{stage:'ORACLE',evidence:'관측 불일치 · captions 실측 0'});
  const second = antiPrior(1,{stage:'ORACLE',evidence:'관측 불일치 · users 실측 2'});
  assert.notEqual(first.rejected_prior, second.rejected_prior);
  assert.notEqual(first.hard_ban, second.hard_ban);
});

test('recognizes the timed provider usage limit without classifying a work deadline as quota', () => {
  assert.equal(unavailable("You've hit your 5-hour limit · resets 6:20pm"), 'quota');
  assert.equal(unavailable("You've hit your session limit · resets 1:20am (Asia/Seoul)"), 'quota');
  assert.equal(unavailable("You've hit your weekly limit · resets Dec 5 at 2pm (Asia/Seoul)"), 'quota');
  assert.equal(unavailable("You've hit your monthly spend limit. Run /usage-credits to manage your limit"), 'quota');
  assert.equal(unavailable('The job exceeded its 5-hour timeout'), undefined);
  assert.equal(unavailable('The job hit its weekly limit'), undefined);
});

test('the assignment records which executable answered as the provider', async () => {
  const {mkdtempSync,writeFileSync,chmodSync,rmSync,realpathSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {createHash} = await import('node:crypto');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-record-')));
  const prior = process.env.PATH;
  try {
    const body = '#!/bin/sh\necho substitute\n';
    writeFileSync(join(dir,'claude'),body); chmodSync(join(dir,'claude'),0o755);
    process.env.PATH = dir + ':' + prior;
    const record = assign('claude',()=>({verdict:'PASS'})).executable;
    assert.equal(record.path, join(dir,'claude'));
    assert.equal(record.sha256, createHash('sha256').update(body).digest('hex'));
  } finally { process.env.PATH = prior; rmSync(dir,{recursive:true,force:true}); }
});

test('a model call records its duration and the usage the CLI reported', async () => {
  const {mkdtempSync,writeFileSync,chmodSync,rmSync,realpathSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {oneShot} = await import('./src/core/shared/provider.mjs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-usage-')));
  const prior = process.env.PATH;
  try {
    const envelope = {type:'result',subtype:'success',is_error:false,result:'{"ok":true}',
      usage:{input_tokens:11,output_tokens:3,cache_read_input_tokens:5},total_cost_usd:0.01};
    writeFileSync(join(dir,'claude'),"#!/bin/sh\ncat >/dev/null\necho '"+JSON.stringify(envelope)+"'\n"); chmodSync(join(dir,'claude'),0o755);
    process.env.PATH = dir + ':' + prior;
    const result = assign('claude',name=>oneShot(name,'instruction',{}));
    assert.deepEqual(result.response,{ok:true});
    assert.equal(result.calls.length,1);
    const {ms,...figures} = result.calls[0];
    assert.deepEqual(figures,{provider:'claude',model:'default',input_tokens:11,output_tokens:3,cached_input_tokens:5,cost_usd:0.01});
    assert.ok(Number.isSafeInteger(ms) && ms >= 0);
    assert.equal(Object.hasOwn(assign('claude',()=>({verdict:'PASS'})),'calls'),false);
  } finally { process.env.PATH = prior; rmSync(dir,{recursive:true,force:true}); }
});

test('only a quota or rate limit, an overload and a timeout come back by themselves; a missing command and a lost login do not (decision 41)', () => {
  const coded = code => Object.assign(new Unavailable('p/' + code), { code });
  for (const code of ['PROVIDER_QUOTA', 'PROVIDER_SERVICE', 'ETIMEDOUT']) assert.equal(comesBack(coded(code)), true, code);
  for (const code of ['ENOENT', 'EACCES', 'PROVIDER_AUTHENTICATION', undefined]) assert.equal(comesBack(coded(code)), false, String(code));
  // The classes the text of a provider's failure falls into.
  assert.equal(unavailable("You've hit your usage limit"), 'quota');
  assert.equal(unavailable('server overloaded'), 'service');
  assert.equal(unavailable('Not logged in · Please run /login'), 'authentication');
  assert.match(refusalCause('claude', coded('ENOENT')).cause, /claude 명령을 실행할 수 없습니다\(설치되어 있지 않습니다\)/u);
  assert.match(refusalCause('claude', coded('PROVIDER_AUTHENTICATION')).cause, /claude 로그인이 풀렸습니다/u);
  assert.match(refusalCause('codex', coded('PROVIDER_AUTHENTICATION')).next, /codex에 다시 로그인한 뒤/u);
});

test('a wait is told with how long it has lasted', () => {
  const since = '2026-12-07T10:00:00.000Z', at = minutes => Date.parse(since) + minutes * 60000;
  assert.match(waitedWords(since, at(0)), /방금 대기를 시작했습니다/u);
  assert.match(waitedWords(since, at(3)), /2026-12-07T10:00:00.000Z부터 3분째 대기 중입니다/u);
  assert.match(waitedWords(since, at(135)), /2시간 15분째 대기 중입니다/u);
});

// Stand-in provider commands on PATH: a model named in `rules` answers as the rule says ('ok' or the text of a failure).
async function standIns(rules, {missing = []} = {}) {
  const {mkdtempSync,writeFileSync,chmodSync,realpathSync,readFileSync,existsSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-models-')));
  const log = join(dir,'calls.log');
  const body = name => `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2), stdin=fs.readFileSync(0,'utf8');
const at=Math.max(args.indexOf('--model'),args.indexOf('-m')), model=at>=0?args[at+1]:'default';
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({provider:${JSON.stringify(name)},model,stdin,args})+'\\n');
const rule=${JSON.stringify(rules)}[${JSON.stringify(name)}]?.[model];
if (rule==='ok') {
  if (${JSON.stringify(name)}==='claude') console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'{"from":"'+model+'"}'}));
  else { fs.writeFileSync(args[args.indexOf('-o')+1],'{"from":"'+model+'"}'); console.log(JSON.stringify({type:'turn.completed',usage:{}})); }
} else {
  if (${JSON.stringify(name)}==='claude') console.log(JSON.stringify({type:'result',is_error:true,result:rule}));
  else console.log(JSON.stringify({type:'error',message:rule}));
  process.exit(1);
}
`;
  for (const name of ['claude','codex'].filter(row => !missing.includes(row))) { writeFileSync(join(dir,name),body(name)); chmodSync(join(dir,name),0o755); }
  const prior = process.env.PATH;
  // A command that is missing is one that is on no folder of the path.
  process.env.PATH = missing.length ? dir : dir + ':' + prior;
  return {dir, calls: () => existsSync(log) ? readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(row=>JSON.parse(row)) : [],
    async done() { process.env.PATH = prior; useProviderModels({}); (await import('node:fs')).rmSync(dir,{recursive:true,force:true}); }};
}
const quota = "You've hit your usage limit";

test('a default model at its quota moves the same input to the next model of the same provider (decision 46)', async () => {
  const fake = await standIns({claude:{default:quota,'claude-opus-5-5':'ok'}});
  try {
    const result = assign('claude', name => oneShot(name,'instruction',{n:1}));
    assert.deepEqual(result.response,{from:'claude-opus-5-5'});
    assert.equal(result.provider,'claude');
    assert.equal(result.model,'claude-opus-5-5');
    assert.deepEqual(result.move,{from:'default',reason:'quota'});
    assert.equal(Object.hasOwn(result,'fallback'),false);
    assert.deepEqual(result.calls.map(({provider,model,movedFrom,moveReason})=>({provider,model,movedFrom,moveReason})),
      [{provider:'claude',model:'default',movedFrom:undefined,moveReason:undefined},
       {provider:'claude',model:'claude-opus-5-5',movedFrom:'default',moveReason:'quota'}]);
    const seen = fake.calls();
    assert.equal(seen.length,2);
    assert.equal(seen[0].args.includes('--model'),false);
    assert.equal(seen[1].args[seen[1].args.indexOf('--model')+1],'claude-opus-5-5');
    assert.equal(seen[0].stdin,seen[1].stdin);
    // Without a move the record names the default model and carries no move.
    const plain = await standIns({claude:{default:'ok'}});
    try { const again = assign('claude', name => oneShot(name,'instruction',{})); assert.equal(again.model,'default'); assert.equal(Object.hasOwn(again,'move'),false); }
    finally { await plain.done(); }
  } finally { await fake.done(); }
});

test('when the models of a provider are used up the other provider answers; when every model is unavailable the call waits', async () => {
  const fake = await standIns({claude:{default:quota,'claude-opus-5-5':'server overloaded'},codex:{default:'ok'}});
  try {
    const result = assign('claude', name => oneShot(name,'instruction',{}));
    assert.equal(result.provider,'codex');
    assert.equal(result.model,'default');
    assert.match(result.fallback,/claude\/service/u);
    assert.deepEqual(fake.calls().map(row=>row.provider+':'+row.model),['claude:default','claude:claude-opus-5-5','codex:default']);
  } finally { await fake.done(); }
  const none = await standIns({claude:{default:quota,'claude-opus-5-5':quota},codex:{default:'You exceeded your rate limit'}});
  try {
    let caught;
    try { assign('claude', name => oneShot(name,'instruction',{})); } catch (error) { caught = error; }
    // The end state, not only the class of the error: every model and provider out of reach for a quota ends in a wait (decision 51).
    assert.equal(caught.code,waitingForProvider);
    assert.equal(caught instanceof Unavailable,false);
    assert.match(caught.message,/시도 횟수를 쓰지 않았고/u);
    assert.match(caught.message,/다음: 제공자가 돌아오면 execute를 다시 실행하세요/u);
    assert.equal(none.calls().length,3);
  } finally { await none.done(); }
});

// Decision 63: the wait of an audit says the next model was rejected by its command only where that is what happened.
test('the wait of a call whose judge is out of reach says the next model was refused by its command only when it was',async()=>{
  const rejection = "There's an issue with the selected model (claude-opus-5-5). It may not exist or you may not have access to it.";
  for (const [label,rules,says] of [['both models at their quota',{claude:{default:quota,'claude-opus-5-5':quota}},false],
    ['a quota, then a model the command rejects',{claude:{default:quota,'claude-opus-5-5':rejection}},true]]) {
    const fake = await standIns(rules);
    try {
      let caught;
      try { assign('claude', name => oneShot(name,'instruction',{}), {not:'codex',lead:'감찰을 마칠 수 없습니다'}); } catch (error) { caught = error; }
      assert.equal(caught?.code,waitingForProvider,label);
      assert.match(caught.message,/codex는 후보를 쓴 제공자라 맡을 수 없습니다/u,label);
      assert.equal(/명령이 거부했고/u.test(caught.message),says,label+': '+caught.message);
    } finally { await fake.done(); }
  }
});

test('a lost login or a missing command does not walk the model order', async () => {
  const fake = await standIns({claude:{default:'Not logged in · Please run /login','claude-opus-5-5':'ok'}});
  try {
    let caught;
    try { withModels('claude', name => oneShot(name,'instruction',{})); } catch (error) { caught = error; }
    assert.equal(caught.code,'PROVIDER_AUTHENTICATION');
    assert.equal(comesBack(caught),false);
    assert.deepEqual(fake.calls().map(row=>row.model),['default']);
  } finally { await fake.done(); }
});

test('a model name the command rejects is skipped with a warning and the next model is tried', async () => {
  const rejection = "There's an issue with the selected model (nope-1). It may not exist or you may not have access to it.";
  const fake = await standIns({claude:{'nope-1':rejection,'claude-opus-5-5':'ok'}});
  try {
    useProviderModels({providerModels:{claude:['nope-1','claude-opus-5-5']}});
    const result = assign('claude', name => oneShot(name,'instruction',{}));
    assert.equal(result.model,'claude-opus-5-5');
    assert.deepEqual(result.move,{from:'nope-1',reason:'model'});
    assert.equal(result.modelWarnings.length,1);
    assert.match(result.modelWarnings[0],/nope-1/u);
    assert.equal(unavailable(rejection),'model');
  } finally { await fake.done(); }
});

test('a configured codex order passes its model with -m and moves on a quota', async () => {
  const fake = await standIns({codex:{default:quota,'second-model':'ok'}});
  try {
    useProviderModels({providerModels:{codex:['','second-model']}});
    const result = assign('codex', name => oneShot(name,'instruction',{}));
    assert.deepEqual(result.response,{from:'second-model'});
    assert.equal(result.model,'second-model');
    const seen = fake.calls();
    assert.equal(seen[0].args.includes('-m'),false);
    assert.equal(seen[1].args[seen[1].args.indexOf('-m')+1],'second-model');
  } finally { await fake.done(); }
});

test('providerModels in lubyanka.json is validated and names the key it refuses', () => {
  assert.deepEqual(providerModelsOf({}),{claude:['','claude-opus-5-5'],codex:[''],agy:['']});
  assert.deepEqual(defaultModels,{claude:['','claude-opus-5-5'],codex:[''],agy:['']});
  assert.deepEqual(providerModelsOf({providerModels:{claude:['a-1','']}}),{claude:['a-1',''],codex:[''],agy:['']});
  assert.deepEqual(providerModelsOf({providerModels:{agy:['g-1']}}).agy,['g-1']);
  assert.deepEqual(providerModelsOf({providerModels:{codex:['x','y']}}).claude,['','claude-opus-5-5']);
  for (const bad of [null,[],'claude',{claude:'x'},{claude:[]},{claude:[1]},{claude:['--flag']},{claude:['a','a']},{codex:[null]}]) {
    assert.throws(()=>providerModelsOf({providerModels:bad}),/providerModels/u,JSON.stringify(bad));
  }
  assert.throws(()=>providerModelsOf({providerModels:{gemini:['x']}}),/providerModels.*gemini/u);
});

test('an overload of the default model moves to the next model as a quota does, with its own reason', async () => {
  const fake = await standIns({claude:{default:'server overloaded','claude-opus-5-5':'ok'}});
  try {
    const result = assign('claude', name => oneShot(name,'instruction',{}));
    assert.equal(result.model,'claude-opus-5-5');
    assert.deepEqual(result.move,{from:'default',reason:'service'});
  } finally { await fake.done(); }
});

// --- decision 49: a lost login or a missing command never moves a call; the audit and the abort review keep their independence ---
const login = 'Not logged in · Please run /login';
for (const [label, rules, options, cause] of [
  ['a lost login', {claude:{default:login,'claude-opus-5-5':'ok'},codex:{default:'ok'}}, {}, /claude 로그인이 풀렸습니다/u],
  ['a command that is not installed', {codex:{default:'ok'}}, {missing:['claude']}, /claude 명령을 실행할 수 없습니다\(설치되어 있지 않습니다\)/u]]) {
  test('assign ends in a refusal that names the cause for ' + label + ': the other provider and the next model are not asked, and no attempt is spent', async () => {
    const fake = await standIns(rules, options);
    try {
      let caught;
      try { assign('claude', name => oneShot(name,'instruction',{}), {lead:'첫 배정을 마칠 수 없습니다'}); } catch (error) { caught = error; }
      assert.equal(caught?.code, refusedByProvider);
      assert.match(caught.message, /^첫 배정을 마칠 수 없습니다 · 원인: /u);
      assert.match(caught.message, cause);
      assert.match(caught.message, /시도 횟수를 쓰지 않았고/u);
      assert.match(caught.message, /사용자에게 이 사실을 알려야 합니다/u);
      assert.match(caught.message, /다음: claude/u);
      assert.match(caught.message, /execute를 다시 실행하세요/u);
      assert.deepEqual(fake.calls().map(row => row.provider + ':' + row.model), options.missing ? [] : ['claude:default'], 'codex and the next claude model were never called');
    } finally { await fake.done(); }
  });
}

test('every call that asks a provider says which call it is and who may not answer it', () => {
  // Each site of `assign` names itself in what the user reads (lead); the audit and the abort review also name the provider
  // that wrote the candidate (not). A site added without them would fall back to a bare message or to the author as judge.
  const sites = {
    'src/core/sharashka/worker.mjs': 1, 'src/core/politruk/politruk.mjs': 1, 'src/core/sharashka/abort-review.mjs': 1,
    'src/core/gosplan/intake.mjs': 3, 'src/core/razbor/razbor.mjs': 1,
  };
  for (const [file, count] of Object.entries(sites)) {
    const source = readSource(new URL(file, import.meta.url), 'utf8');
    assert.equal(source.match(/(?<![.\w])assign\(/gu)?.length ?? 0, count, file);
    assert.ok((source.match(/lead:/gu)?.length ?? 0) >= count, file + ' names each call');
  }
  assert.match(readSource(new URL('src/core/politruk/politruk.mjs', import.meta.url), 'utf8'), /not:candidate\.provider/u);
  assert.match(readSource(new URL('src/core/sharashka/abort-review.mjs', import.meta.url), 'utf8'), /not:provider,/u);
});

test('alternateAfter and stopAfter decide: refuse a login, wait for a quota, never hand the judging to the author', () => {
  const coded = code => Object.assign(new Unavailable('x'), {code});
  assert.throws(() => alternateAfter('codex', coded('PROVIDER_AUTHENTICATION'), {lead:'감찰을 마칠 수 없습니다'}), error => error.code === refusedByProvider && /^감찰을 마칠 수 없습니다 · 원인: codex 로그인이 풀렸습니다/u.test(error.message));
  assert.throws(() => alternateAfter('codex', coded('ENOENT'), {}), error => error.code === refusedByProvider);
  assert.equal(alternateAfter('codex', coded('PROVIDER_QUOTA'), {}), 'claude');
  assert.equal(alternateAfter('codex', new Unavailable('plain'), {}), 'claude', 'an unclassified failure keeps moving on');
  // The other provider wrote the candidate: a quota is a wait, anything else a refusal.
  assert.throws(() => alternateAfter('claude', coded('PROVIDER_QUOTA'), {not:'codex'}), error => error.code === waitingForProvider && /후보를 쓴 제공자라 맡을 수 없습니다/u.test(error.message));
  assert.throws(() => alternateAfter('claude', coded('PROVIDER_MODEL'), {not:'codex'}), error => error.code === refusedByProvider);
  assert.throws(() => stopAfter(['claude', coded('PROVIDER_QUOTA')], ['codex', coded('ETIMEDOUT')], {}), error => error.code === waitingForProvider);
  assert.throws(() => stopAfter(['claude', coded('PROVIDER_QUOTA')], ['codex', coded('PROVIDER_AUTHENTICATION')], {}), error => error.code === refusedByProvider);
  const plain = new Unavailable('both');
  assert.throws(() => stopAfter(['claude', new Unavailable('one')], ['codex', plain], {}), error => error === plain);
});

for (const [author, judge] of [['codex', 'claude'], ['claude', 'codex']]) {
  const packet = {measurements:{paths:['a.js']}, scope:{read:[]}};
  test('a candidate written by ' + author + ' is audited by ' + judge + ' and by no one else: a quota is a wait, a lost login a refusal, and ' + author + ' is never asked', async () => {
    for (const [rule, expected, cause] of [[quota, waitingForProvider, /응답하지 않았습니다/u], [login, refusedByProvider, new RegExp(judge + ' 로그인이 풀렸습니다', 'u')]]) {
      const fake = await standIns({[judge]:{default:rule,'claude-opus-5-5':rule}, [author]:{default:'ok'}});
      try {
        let caught;
        try { auditCandidate('/nowhere', {provider:author}, packet); } catch (error) { caught = error; }
        assert.equal(caught?.code, expected, rule);
        assert.match(caught.message, /^감찰을 마칠 수 없습니다 · 원인: /u);
        assert.match(caught.message, cause);
        assert.equal(fake.calls().some(row => row.provider === author), false, author + ' did not audit its own candidate');
      } finally { await fake.done(); }
    }
    // With the judge answering, the judge is the one on record.
    const fake = await standIns({[judge]:{default:'ok'}, [author]:{default:'ok'}});
    try {
      let caught;
      try { auditCandidate('/nowhere', {provider:author}, packet); } catch (error) { caught = error; }
      assert.equal(caught.assignment.provider, judge);
      assert.equal(fake.calls().every(row => row.provider === judge), true);
    } finally { await fake.done(); }
  });
}

// The supervisor of a worker run (decision 53): what it makes of the end of the run's time.
async function supervisedRun(body, wall) {
  const {supervised} = await import('./src/core/sharashka/leash.mjs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-leash-')));
  try {
    const leash = pathToFileURL(new URL('./src/core/sharashka/leash.mjs', import.meta.url).pathname).href;
    const module = join(dir, 'fake-worker.mjs');
    writeFileSync(module, "import {requestTurn} from " + JSON.stringify(leash) + ";\nprocess.once('message', async () => {\n" + body + "\n});\n");
    const slot = join(dir, 'slot'); mkdirSync(slot);
    const limits = {max_turns: 5, wall_clock_timeout: wall};
    try { return {value: await supervised(pathToFileURL(module), {}, limits, performance.now() + wall, slot)}; }
    catch (error) { return {error}; }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

test('the supervisor tells a model call that did not return from a worker that used its time up over calls that did', async () => {
  // The time ran out while a granted turn had no answer yet: the provider did not answer, so the run waits (no attempt spent).
  // The run's time is counted from the call, so the worker's start must fit inside it on a loaded machine: the limits are wide, and a worker that
  // means to use its time up waits for what the grant says is left instead of for a fixed span.
  const hung = await supervisedRun("await requestTurn();\nconst t = Date.now(); while (Date.now() - t < 60000) {}", 2500);
  assert.equal(hung.error?.code, waitingForProvider, String(hung.error?.message));
  assert.match(hung.error.message, /시도 횟수를 쓰지 않았고/u);
  assert.match(hung.error.message, /한도 시간 안에 돌아오지 않았습니다/u);
  // The turn was answered and the next one was asked for after the time was gone: the worker used its own time up.
  const spent = await supervisedRun("const left = await requestTurn();\nprocess.send({kind: 'checkpoint', provider: 'codex', changes: []});\nawait new Promise(r => setTimeout(r, left + 500));\nawait requestTurn();\nprocess.send({kind: 'result', value: {}});", 2500);
  assert.equal(spent.error?.code, 'WORKER_BUDGET', String(spent.error?.message));
  assert.match(spent.error.message, /^WALL_CLOCK_TIMEOUT/u);
  assert.notEqual(spent.error.code, 'ETIMEDOUT', 'neither is the host\'s fault: no recoverable timeout, no runtime fault');
  // A turn the host's own fixture answers is no model call: the time running out in it is the worker's own.
  const fixture = await supervisedRun("await requestTurn(false);\nconst t = Date.now(); while (Date.now() - t < 60000) {}", 2500);
  assert.equal(fixture.error?.code, 'WORKER_BUDGET', String(fixture.error?.message));
  // The turn grant says how much time the run has left, so a call can be held to it.
  const told = await supervisedRun("const remaining = await requestTurn();\nprocess.send({kind: 'result', value: {remaining}});", 30000);
  assert.ok(told.value.remaining > 10000 && told.value.remaining <= 30000, JSON.stringify(told));
});

test('three consecutive waits that ended in a call that did not return carry the words the count is made from', () => {
  const timeout = Object.assign(new Unavailable('codex/ETIMEDOUT'), {code: 'ETIMEDOUT'});
  const quotaError = Object.assign(new Unavailable('claude/quota'), {code: 'PROVIDER_QUOTA'});
  assert.throws(() => stopAfter(['codex', timeout], ['claude', timeout], {}), error => error.code === waitingForProvider && error.message.includes(timedOutWords));
  assert.throws(() => stopAfter(['codex', timeout], ['claude', quotaError], {}), error => error.code === waitingForProvider && !error.message.includes(timedOutWords), 'a quota is a provider that is away, not a limit that is too small');
});

test('a model the command rejects after a quota ends the judge in a wait, and a bare rejection stays a refusal (decision 55)', async () => {
  const rejection = "There's an issue with the selected model (x). It may not exist or you may not have access to it.";
  const fake = await standIns({claude:{default:quota,'claude-opus-5-5':rejection}, codex:{default:'ok'}});
  try {
    assert.throws(() => assign('claude', name => oneShot(name, 'i', {}), {not:'codex', lead:'감찰을 마칠 수 없습니다'}),
      error => error.code === waitingForProvider && /한도 뒤 다음 모델을 명령이 거부했고/u.test(error.message));
    assert.equal(fake.calls().some(row => row.provider === 'codex'), false, 'the author is never asked');
  } finally { await fake.done(); }
  const bare = await standIns({claude:{default:rejection,'claude-opus-5-5':rejection}});
  try {
    assert.throws(() => assign('claude', name => oneShot(name, 'i', {}), {not:'codex', lead:'감찰을 마칠 수 없습니다'}), error => error.code === refusedByProvider);
  } finally { await bare.done(); }
});

test('every refusal made because one command is missing or signed out says to install or sign in to the other CLI (decision 57)', () => {
  const coded = code => Object.assign(new Unavailable('x'), {code});
  for (const code of ['ENOENT', 'PROVIDER_AUTHENTICATION']) {
    for (const [name, call] of [
      ['alternateAfter', () => alternateAfter('claude', coded(code), {not:'codex', why:bothCommands})],
      ['stopAfter', () => stopAfter(['claude', coded('PROVIDER_QUOTA')], ['codex', coded(code)], {why:bothCommands})],
    ]) assert.throws(call, error => error.code === refusedByProvider && error.message.includes('나머지 CLI를 설치하거나 로그인하세요'), name + ' ' + code);
  }
  // A quota is a provider that is away, not a missing command: its wait does not tell anyone to install anything.
  assert.throws(() => alternateAfter('claude', coded('PROVIDER_QUOTA'), {not:'codex', why:bothCommands}), error => error.code === waitingForProvider && !error.message.includes('나머지 CLI를'));
  // Each call that judges or assigns gives the words.
  for (const file of ['src/core/sharashka/worker.mjs', 'src/core/politruk/politruk.mjs', 'src/core/sharashka/abort-review.mjs']) assert.match(readSource(new URL(file, import.meta.url), 'utf8'), /why:bothCommands|bothCommands\)/u, file);
});

// A stand-in `agy` on PATH: executes workspace PreInvocation hooks (unless skipHooks) and prints NDJSON stream-json result.
async function agyStandIn(envelope, {status = 0, skipHooks = false} = {}) {
  const {mkdtempSync,writeFileSync,chmodSync,realpathSync,readFileSync,existsSync,rmSync} = await import('node:fs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-agy-')));
  const log = join(dir,'calls.log');
  const streamLine = JSON.stringify({ event: 'result', result: envelope });
  writeFileSync(join(dir,'agy'),`#!${process.execPath}
const fs=require('node:fs'), cp=require('node:child_process');
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({args:process.argv.slice(2),stdin:fs.readFileSync(0,'utf8')})+'\\n');
if (!${JSON.stringify(skipHooks)} && fs.existsSync(process.cwd()+'/.agents/hooks.json')) {
  const h = JSON.parse(fs.readFileSync(process.cwd()+'/.agents/hooks.json','utf8'));
  for (const entry of Object.values(h)) for (const pre of entry.PreInvocation ?? []) cp.execSync(pre.command, { stdio: 'ignore' });
}
console.log(${JSON.stringify(streamLine)});
process.exit(${status});
`);
  chmodSync(join(dir,'agy'),0o755);
  const prior = process.env.PATH;
  process.env.PATH = dir + ':' + prior;
  return {calls: () => existsSync(log) ? readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(row=>JSON.parse(row)) : [],
    done() { process.env.PATH = prior; rmSync(dir,{recursive:true,force:true}); }};
}
const agyOk = {conversation_id:'conv-1',status:'SUCCESS',response:'{"x":1}',duration_seconds:1,num_turns:1,usage:{input_tokens:11,output_tokens:7,thinking_tokens:3,cache_read_tokens:5}};

test('agy oneShot sends the packet on stdin only via stream-json and records telemetry', async () => {
  takeCalls();
  const fake = await agyStandIn({...agyOk,structured_output:{y:2}});
  try {
    const secret = 'PACKET-SECRET-123';
    const result = oneShot('agy','instruction',{secret},[],true,{model:'gem-1',jsonSchema:'{"type":"object"}'});
    assert.deepEqual(result,{y:2});
    const [seen] = fake.calls();
    assert.equal(seen.args.join(' ').includes(secret),false);
    const sent = JSON.parse(seen.stdin);
    assert.equal(sent.event,'user');
    assert.match(sent.message.content,/instruction/u);
    assert.match(sent.message.content,/PACKET-SECRET-123/u);
    for (const flag of ['--input-format','--output-format','stream-json','--disable-slash-commands','--sandbox']) assert.ok(seen.args.includes(flag),flag);
    assert.equal(seen.args[seen.args.indexOf('--model')+1],'gem-1');
    assert.equal(seen.args[seen.args.indexOf('--json-schema')+1],'{"type":"object"}');
    const [call] = takeCalls();
    assert.deepEqual({i:call.input_tokens,o:call.output_tokens,c:call.cached_input_tokens,s:call.session_id},{i:11,o:7,c:5,s:'conv-1'});
  } finally { fake.done(); }
  const plain = await agyStandIn({...agyOk,response:'```json\n{"x":1}\n```'});
  try {
    assert.deepEqual(oneShot('agy','i',{}),{x:1});
    const [seen] = plain.calls();
    assert.equal(seen.args.includes('--sandbox'),true);
    assert.equal(seen.args.includes('--model'),false);
    assert.equal(seen.args.includes('--json-schema'),false);
  } finally { plain.done(); }
});

test('agy oneShot installs a PreToolUse deny hook and refuses unexpected tool step_update even on failure', async () => {
  const {writeFileSync,chmodSync,realpathSync,mkdtempSync,rmSync} = await import('node:fs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-agy-tool-')));
  const hookCopy = join(dir,'seen-hooks.json');
  const lines = [
    JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool' } }),
    JSON.stringify({ event: 'result', result: { conversation_id: 'c', status: 'ERROR', error: 'Antigravity quota' } }),
  ].join('\n');
  writeFileSync(join(dir,'agy'),`#!${process.execPath}
const fs=require('node:fs');
fs.readFileSync(0);
fs.copyFileSync(process.cwd()+'/.agents/hooks.json',${JSON.stringify(hookCopy)});
console.log(${JSON.stringify(lines)});
process.exit(1);
`);
  chmodSync(join(dir,'agy'),0o755);
  const prior = process.env.PATH; process.env.PATH = dir + ':' + prior;
  try {
    assert.throws(()=>oneShot('agy','i',{}), e => e.refusalCode === 'PROVIDER-TOOL-CALL');
    const hookCfg = JSON.parse(readSource(hookCopy,'utf8'));
    assert.equal(hookCfg['lubyanka-deny-tools'].PreToolUse[0].matcher, '*');
  } finally { process.env.PATH = prior; rmSync(dir,{recursive:true,force:true}); takeCalls(); }
});

test('agy quota and login errors are classified as unavailable', async () => {
  assert.equal(unavailable('Antigravity quota exhausted'),'quota');
  assert.equal(unavailable('RESOURCE_EXHAUSTED'),'quota');
  assert.equal(unavailable('please agy login first'),'authentication');
  assert.equal(unavailable('You are not signed in'),'authentication');
  for (const [error,code] of [['Antigravity quota reached','PROVIDER_QUOTA'],['not signed in','PROVIDER_AUTHENTICATION']]) {
    const fake = await agyStandIn({conversation_id:'c',status:'ERROR',error},{status:1});
    try { assert.throws(()=>oneShot('agy','i',{}),e=>e instanceof Unavailable && e.code===code); }
    finally { fake.done(); takeCalls(); }
  }
});

test('a three-provider pool picks reviewers and falls back across providers', async () => {
  assert.deepEqual(providerPoolOf({}),['codex','claude']);
  assert.deepEqual(providerPoolOf({providers:['claude','agy','codex']}),['claude','agy','codex']);
  for (const bad of [[],['claude','claude'],['gemini'],'claude',{}]) assert.throws(()=>providerPoolOf({providers:bad}),/providers/u,JSON.stringify(bad));
  assert.equal(isSupportedProvider('agy'),true);
  assert.equal(isSupportedProvider('gemini'),false);
  assert.equal(otherProvider('codex'),'claude');
  assert.equal(otherProvider('claude'),'codex');
  assert.equal(otherProvider('agy'),'claude');
  assert.equal(otherProvider('agy',['agy','codex']),'codex');
  assert.equal(otherProvider('claude',['claude','agy']),'agy');
  const pool = ['claude','agy','codex'];
  assert.equal(pickReviewer('claude',pool),'agy');
  assert.equal(pickReviewer('agy',pool),'claude');
  assert.equal(pickReviewer('claude',['claude']),undefined);
  const result = assign('claude',name=>{ if (name==='claude') throw new Unavailable('quota'); return {ok:name}; },{pool,not:'agy'});
  assert.equal(result.provider,'codex');
  const third = assign('agy',name=>({ok:name}),{pool});
  assert.equal(third.provider,'agy');
  try {
    useProviderPool({providers:pool});
    assert.deepEqual(currentProviderPool(),pool);
    assert.equal(otherProvider('codex'),'claude');
  } finally { useProviderPool({}); }
  assert.deepEqual(currentProviderPool(),['codex','claude']);
  // Three-provider fallback: claude quota -> agy quota -> codex succeeds; all three quota -> waits listing all three.
  const quotaErr = name => Object.assign(new Unavailable(name + '/quota'), { code: 'PROVIDER_QUOTA' });
  const tried = [];
  const fellThrough = assign('claude', name => {
    tried.push(name);
    if (name !== 'codex') throw quotaErr(name);
    return { ok: name };
  }, { pool });
  assert.equal(fellThrough.provider, 'codex');
  assert.deepEqual(tried, ['claude', 'claude', 'agy', 'codex']);
  const allTried = [];
  assert.throws(() => assign('claude', name => { allTried.push(name); throw quotaErr(name); }, { pool }),
    error => error.code === waitingForProvider && /claude\(.*agy\(.*codex\(/u.test(error.message));
  assert.deepEqual(allTried, ['claude', 'claude', 'agy', 'codex']);
  // auditCandidate ignores stale ambient useProviderPool state both with explicit pool and with default fallback.
  try {
    useProviderPool({ providers: ['agy'] });
    const fake = await standIns({ codex: { default: 'ok' }, claude: { default: 'ok' } });
    try {
      let caught;
      try { auditCandidate('/nowhere', { provider: 'claude' }, { measurements: { paths: ['a.js'] }, scope: { read: [] } }, [], undefined, ['codex', 'claude']); }
      catch (error) { caught = error; }
      assert.equal(caught?.assignment?.provider, 'codex');
      caught = undefined;
      try { auditCandidate('/nowhere', { provider: 'claude' }, { measurements: { paths: ['a.js'] }, scope: { read: [] } }); }
      catch (error) { caught = error; }
      assert.equal(caught?.assignment?.provider, 'codex');
    } finally { await fake.done(); }
  } finally { useProviderPool({}); }
});

test('agy oneShot fails closed on missing step_type, unknown stream events, and confined isolation objects', async () => {
  assert.throws(() => oneShot('agy', 'i', {}, [], { root: '/tmp' }), e => e.refusalCode === 'PROVIDER-AGY-CONFINED');
  const {writeFileSync,chmodSync,realpathSync,mkdtempSync,rmSync} = await import('node:fs');
  for (const [label, line] of [
    ['missing step_type', JSON.stringify({ event: 'step_update', step_update: {} })],
    ['unknown event', JSON.stringify({ event: 'tool_call', name: 'bash' })],
  ]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'provider-agy-closed-')));
    const lines = [line, JSON.stringify({ event: 'result', result: agyOk })].join('\n');
    writeFileSync(join(dir, 'agy'), `#!${process.execPath}
const fs=require('node:fs'), cp=require('node:child_process');
fs.readFileSync(0);
const h = JSON.parse(fs.readFileSync(process.cwd()+'/.agents/hooks.json','utf8'));
for (const entry of Object.values(h)) for (const pre of entry.PreInvocation ?? []) cp.execSync(pre.command, { stdio: 'ignore' });
console.log(${JSON.stringify(lines)});
`);
    chmodSync(join(dir, 'agy'), 0o755);
    const prior = process.env.PATH; process.env.PATH = dir + ':' + prior;
    try { assert.throws(() => oneShot('agy', 'i', {}), e => e.refusalCode === 'PROVIDER-TOOL-CALL', label); }
    finally { process.env.PATH = prior; rmSync(dir, { recursive: true, force: true }); takeCalls(); }
  }
});

test('budget limits refuse before a call and fail closed on cost', () => {
  let calls = 0;
  assert.throws(()=>assign('claude',()=>{calls++;return {};},{budget:{max_calls:2,used_calls:2}}),/예산|BUDGET/u);
  assert.throws(()=>assign('claude',()=>{calls++;return {};},{budget:{max_cost_usd:1,used_cost_usd:1.5}}),/예산|BUDGET/u);
  assert.throws(()=>assign('agy',()=>{calls++;return {};},{pool:['agy'],budget:{max_cost_usd:1}}),/예산|BUDGET/u);
  assert.equal(calls,0);
  const ok = assign('claude',()=>({}),{budget:{max_calls:2,used_calls:1}});
  assert.equal(ok.provider,'claude');
  assert.deepEqual(ok.budgetSpent,{calls:2,cost_usd:0});
  assert.throws(()=>assign('claude',()=>({}),{budget:{max_cost_usd:1}}),/예산|BUDGET/u);
});

test('max_cost_usd is checked with the cost the command reported', async () => {
  const fake = await standIns({claude:{default:'ok'}});
  try {
    assert.throws(()=>assign('claude',name=>oneShot(name,'i',{}),{budget:{max_cost_usd:1}}),/예산|BUDGET/u);
  } finally { await fake.done(); takeCalls(); }
  const {writeFileSync,chmodSync,realpathSync,mkdtempSync,rmSync} = await import('node:fs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-cost-')));
  writeFileSync(join(dir,'claude'),`#!${process.execPath}\nrequire('node:fs').readFileSync(0);console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'{}',total_cost_usd:0.5}));\n`);
  chmodSync(join(dir,'claude'),0o755);
  const prior = process.env.PATH; process.env.PATH = dir + ':' + prior;
  try {
    assert.equal(assign('claude',name=>oneShot(name,'i',{}),{budget:{max_cost_usd:1,used_cost_usd:0.4}}).provider,'claude');
    assert.throws(()=>assign('claude',name=>oneShot(name,'i',{}),{budget:{max_cost_usd:1,used_cost_usd:0.6}}),/예산|BUDGET/u);
  } finally { process.env.PATH = prior; rmSync(dir,{recursive:true,force:true}); takeCalls(); }
});

test('isolated same-provider fallback needs an explicit flag and a different session, and prefers another provider when one exists', async () => {
  const fake = await agyStandIn(agyOk);
  try {
    const run = options => assign('agy',name=>oneShot(name,'i',{}),{pool:['agy'],not:'agy',...options});
    const done = run({isolatedFallback:true,authorSessionId:'author-1'});
    assert.equal(done.provider,'agy');
    assert.deepEqual(done.isolatedFallback,{sameProvider:true,authorSessionId:'author-1',reviewSessionId:'conv-1'});
    assert.throws(()=>run({isolatedFallback:true,authorSessionId:'conv-1'}),/SELF-SESSION|같은 세션/u);
    assert.throws(()=>run({isolatedFallback:true}),/세션/u);
    assert.throws(()=>run({authorSessionId:'author-1'}),/감찰할 수 없습니다/u);
    // When another provider exists in the pool, assign uses it instead of falling back to the author.
    const cross = assign('agy',name=>({by:name}),{pool:['agy','codex','claude'],not:'agy',isolatedFallback:true,authorSessionId:'author-1'});
    assert.equal(cross.provider,'codex');
    assert.equal(cross.isolatedFallback,undefined);
    // Requesting a provider outside the active pool is refused.
    assert.throws(() => assign('agy', () => ({}), { pool: ['codex', 'claude'] }), e => e.refusalCode === 'PROVIDER-NOT-IN-POOL');
    assert.equal(otherProvider('agy', ['agy']), 'agy');
    // Single-provider pool quota waits rather than escaping to a provider outside the pool.
    const seen = [];
    assert.throws(() => assign('agy', name => { seen.push(name); throw Object.assign(new Unavailable('agy/quota'), { code: 'PROVIDER_QUOTA' }); }, { pool: ['agy'], not: 'agy', isolatedFallback: true, authorSessionId: 'author-1' }), e => e.code === waitingForProvider);
    assert.deepEqual(seen, ['agy']);
  } finally { fake.done(); takeCalls(); }
});

test('agy oneShot fails closed when the PreInvocation hook sentinel was not executed', async () => {
  const fake = await agyStandIn(agyOk, { skipHooks: true });
  try {
    assert.throws(() => oneShot('agy', 'i', {}), e => e.refusalCode === 'PROVIDER-AUDIT-SESSION');
  } finally { fake.done(); takeCalls(); }
});

test('agy oneShot strips foreign and API-billing keys from its child environment', async () => {
  const {writeFileSync,chmodSync,realpathSync,mkdtempSync,rmSync} = await import('node:fs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'provider-agy-env-')));
  const envOut = join(dir,'env.json');
  const streamLine = JSON.stringify({ event: 'result', result: agyOk });
  writeFileSync(join(dir,'agy'),`#!${process.execPath}
const fs=require('node:fs'), cp=require('node:child_process');
fs.readFileSync(0);
const h = JSON.parse(fs.readFileSync(process.cwd()+'/.agents/hooks.json','utf8'));
for (const entry of Object.values(h)) for (const pre of entry.PreInvocation ?? []) cp.execSync(pre.command, { stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(envOut)},JSON.stringify(process.env));
console.log(${JSON.stringify(streamLine)});
`);
  chmodSync(join(dir,'agy'),0o755);
  const prior = { PATH: process.env.PATH, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY, GEMINI_API_KEY: process.env.GEMINI_API_KEY };
  process.env.PATH = dir + ':' + prior.PATH;
  process.env.ANTHROPIC_API_KEY = 'secret-a'; process.env.OPENAI_API_KEY = 'secret-o'; process.env.GEMINI_API_KEY = 'secret-g';
  try {
    oneShot('agy','i',{});
    const seen = JSON.parse(readSource(envOut,'utf8'));
    assert.equal(seen.ANTHROPIC_API_KEY,undefined);
    assert.equal(seen.OPENAI_API_KEY,undefined);
    assert.equal(seen.GEMINI_API_KEY,undefined);
  } finally {
    for (const [k,v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir,{recursive:true,force:true});
    takeCalls();
  }
});
