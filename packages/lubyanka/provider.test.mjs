import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReviews } from './politruk.mjs';
import { antiPrior } from './fallback.mjs';
import { assign, Unavailable, unavailable } from './src/core/shared/provider.mjs';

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
  assert.equal(unavailable('The job exceeded its 5-hour timeout'), undefined);
});
