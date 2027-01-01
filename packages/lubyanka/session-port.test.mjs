import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkDecision, checkEvent, decision, declaredAdapters, deny, hold, legacyAdapter, lower, pass } from './src/core/session/port.mjs';

// The conformance of every session adapter: each folder under adapters/ that declares a session is run over
// the samples in its fixtures folder. A new product is covered by adding its folder, with no change here.
const here = dirname(fileURLToPath(import.meta.url));
const adapters = declaredAdapters(here);

test('every declared adapter names its folder, takes the port version and ships fixtures', () => {
  assert.deepEqual(adapters.map(({ id }) => id), ['antigravity', 'claude', 'codex']);
  for (const { id, dir, declaration } of adapters) {
    assert.equal(declaration.sessionPort, 1, id);
    assert.equal(typeof declaration.events, 'object', id);
    assert.ok(readdirSync(join(dir, 'fixtures')).some(name => name.endsWith('.json')), id);
  }
  assert.equal(legacyAdapter(here).id, 'codex');
});

for (const adapter of adapters) {
  const dir = join(adapter.dir, 'fixtures');
  const mod = await import(pathToFileURL(adapter.entry));
  for (const name of readdirSync(dir).filter(file => file.endsWith('.json')).sort()) {
    const fixture = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    test(adapter.id + ' · ' + name + ' maps to the port event and back', () => {
      if (fixture.refused) {
        assert.throws(() => mod.toEvent(fixture.raw, fixture.registration), error => error.message === fixture.refused);
        return;
      }
      const event = mod.toEvent(fixture.raw, fixture.registration);
      assert.deepEqual(event, fixture.event);
      assert.doesNotThrow(() => checkEvent(event));
      for (const { decision: partial, output } of fixture.outputs) {
        const full = decision(partial.verdict, 'T', partial);
        assert.deepEqual(mod.fromDecision(checkDecision(full), fixture.raw), output, JSON.stringify(partial));
      }
    });
  }
  test(adapter.id + ' · an event without a session id, or of a kind it does not take, is refused', () => {
    const raw = JSON.parse(readFileSync(join(dir, 'stop.json'), 'utf8')).raw;
    const { session_id: _a, conversationId: _b, ...anonymous } = raw;
    assert.throws(() => mod.toEvent(anonymous), /세션 식별자가 없습니다/u);
    const nameKey = 'hookEventName' in raw ? 'hookEventName' : 'hook_event_name';
    assert.throws(() => mod.toEvent({ ...raw, [nameKey]: 'NoSuchEvent' }), /지원하지 않는 세션 이벤트입니다/u);
  });
}

test('the port refuses an event or a decision whose shape is wrong, naming the field', () => {
  const good = JSON.parse(readFileSync(join(here, 'adapters/codex/fixtures/stop.json'), 'utf8')).event;
  assert.equal(checkEvent(good), good);
  for (const [change, field] of [[{ port: 2 }, 'port'], [{ kind: 'nope' }, 'kind'], [{ product: '' }, 'product'],
    [{ session: { id: 'x' } }, 'session.id'], [{ cwd: '' }, 'cwd'], [{ roots: 'a' }, 'roots'], [{ profile: 'other' }, 'profile'],
    [{ kind: 'tool-before', tool: { class: 'weird' } }, 'tool.class']])
    assert.throws(() => checkEvent({ ...good, ...change }), error => error.message.startsWith('세션 사건 형식 오류 · ' + field + ' · 다음: '), field);
  assert.throws(() => checkEvent(null), /세션 사건 형식 오류/u);
  assert.throws(() => checkDecision({ port: 1, verdict: 'maybe' }), /decision/u);
  assert.throws(() => checkDecision(deny('T-3', '')), /decision\.reason/u);
  assert.throws(() => checkDecision(hold('', 'S-1')), /decision\.reason/u);
  assert.equal(checkDecision(pass('T-1')).verdict, 'pass');
});

test('a question to the user becomes a refusal where the product cannot show a prompt, and nothing else changes', () => {
  const ask = { port: 1, verdict: 'ask-user', rule: 'T-6', reason: 'run the check?', context: null, notice: null };
  const lowered = lower(ask, { askUser: { modes: [] } }, { mode: { permission: 'default' } });
  assert.equal(lowered.verdict, 'deny');
  assert.match(lowered.reason, /^run the check\? 사용자가 이 세션에 직접 지시하면/u);
  assert.equal(lower(ask, { askUser: { modes: ['default'] } }, { mode: { permission: 'default' } }), ask);
  const other = pass('T-1');
  assert.equal(lower(other, { askUser: { modes: [] } }, {}), other);
});
