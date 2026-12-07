import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReviews } from './politruk.mjs';
import { antiPrior } from './fallback.mjs';
import { assign, comesBack, refusalCause, Unavailable, unavailable, waitedWords } from './src/core/shared/provider.mjs';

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
    assert.deepEqual(figures,{provider:'claude',input_tokens:11,output_tokens:3,cached_input_tokens:5,cost_usd:0.01});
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
