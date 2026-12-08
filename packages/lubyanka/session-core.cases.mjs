import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { decide } from './src/core/session/device.mjs';
import { sessionDir, ticket } from './src/core/session/records.mjs';

// The core's decisions on port events. No product is involved: the events are the port's own shape.
const sha = text => createHash('sha256').update(text).digest('hex');
function repository(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-session-core-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: root, env, encoding: 'utf8' }).status, 0, args.join(' '));
  git('init', '-q');
  writeFileSync(join(root, 'README.md'), 'x\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base');
  return root;
}
const session = sha('native-session-1');
const event = (root, kind, fields = {}) => ({
  port: 1, product: 'sample', kind, session: { id: session, native: 'native-session-1', agent: null }, turn: { native: null },
  cwd: root, workspace: root, roots: [root], profile: 'managed', mode: { permission: null }, ...fields,
});
const instruction = (root, text) => event(root, 'instruction', { instruction: { text, origin: 'human', evidence: { basis: 'test' } } });
const tool = (root, fields) => event(root, 'tool-before', { tool: fields });

test('an instruction is taken as the order of the turn and the context carries the package workflow and the session', async t => {
  const root = repository(t);
  const result = await decide(instruction(root, 'Set greeting.txt to hello.'));
  assert.equal(result.verdict, 'pass');
  assert.match(result.context, /^For development call workflow begin first\./u);
  assert.ok(result.context.endsWith(' Session: ' + session));
  const saved = JSON.parse(readFileSync(join(sessionDir(root, session), 'prompt.json'), 'utf8'));
  assert.equal(saved.prompt, 'Set greeting.txt to hello.');
  await assert.rejects(decide(instruction(root, '  ')), /사용자 원문이 없습니다/u);
});

test('the continuation the device asked for is not taken as a new order', async t => {
  const root = repository(t);
  await decide(instruction(root, 'First order.'));
  const dir = sessionDir(root, session);
  writeFileSync(join(dir, 'illegal-halt.json'), JSON.stringify({ reason: 'ILLEGAL_HALT x · continue' }));
  const result = await decide(instruction(root, 'ILLEGAL_HALT x · continue'));
  assert.equal(result.verdict, 'pass');
  assert.equal(result.context, null);
  assert.equal(JSON.parse(readFileSync(join(dir, 'prompt.json'), 'utf8')).prompt, 'First order.');
});

test('a statement that sets out to cancel is answered with the form it must take, not stored as an order', async t => {
  const root = repository(t);
  const result = await decide(instruction(root, '취소'));
  assert.equal(result.verdict, 'deny');
  assert.match(result.reason, /취소 <과업 UUID> <이유>/u);
  assert.equal(existsSync(join(sessionDir(root, session), 'prompt.json')), false);
});

test('a managed session may call the package workflow once its own call is ticketed, and the ticket is the hook\'s receipt', async t => {
  const root = repository(t);
  await decide(instruction(root, 'Order.'));
  const args = { session, action: 'status' };
  const result = await decide(tool(root, { class: 'package', name: 'x', package: { tool: 'workflow', args } }));
  assert.equal(result.verdict, 'pass');
  assert.ok(existsSync(ticket(root, args)));
  assert.ok(existsSync(join(sessionDir(root, session), 'activity.json')));
  // Another session's workflow call is not ticketed: it is refused like any other tool.
  const foreign = await decide(tool(root, { class: 'package', name: 'x', package: { tool: 'workflow', args: { session: sha('other'), action: 'status' } } }));
  assert.equal(foreign.verdict, 'deny');
});

test('the package read tool and a tool that touches no work tree pass; any other tool is refused with its name and the way to open it', async t => {
  const root = repository(t);
  await decide(instruction(root, 'Order.'));
  assert.equal((await decide(tool(root, { class: 'package', name: 'p', package: { tool: 'inspect', args: {} } }))).verdict, 'pass');
  assert.equal((await decide(tool(root, { class: 'ask-user', name: 'q', open: true }))).verdict, 'pass');
  const refused = await decide(tool(root, { class: 'shell', name: 'Shell', shell: { command: 'ls', background: false } }));
  assert.equal(refused.verdict, 'deny');
  assert.match(refused.reason, /^이 세션은 루비얀카의 workflow와 inspect 도구로만 일합니다 · Shell · /u);
  assert.match(refused.reason, /sessionTools/u);
  // A class that is not open is not opened by its class alone.
  assert.equal((await decide(tool(root, { class: 'ask-user', name: 'q' }))).verdict, 'deny');
  assert.equal((await decide(tool(root, { class: 'package', name: 'p', package: { tool: 'device', args: {} } }))).verdict, 'deny');
});

test('a tool the host registered in sessionTools on the integration branch passes, and the package\'s own tool names never do', async t => {
  const root = repository(t);
  writeFileSync(join(root, 'lubyanka.json'), JSON.stringify({ integrationBranch: 'main', sessionTools: ['host_tool'] }));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: root, env, encoding: 'utf8' }).status, 0, args.join(' '));
  git('checkout', '-q', '-B', 'main');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'tools');
  await decide(instruction(root, 'Order.'));
  assert.equal((await decide(tool(root, { class: 'other', name: 'host_tool' }))).verdict, 'pass');
  assert.equal((await decide(tool(root, { class: 'other', name: 'unlisted_tool' }))).verdict, 'deny');
  assert.equal((await decide(tool(root, { class: 'package', name: 'host_tool', package: { tool: 'device', args: {} } }))).verdict, 'deny');
});

test('a turn that ends with no open task is not held, and a turn with nothing recorded is not either', async t => {
  const root = repository(t);
  assert.deepEqual(await decide(event(root, 'stop', { stop: { continued: false, lastMessage: null, pending: { background: 0, scheduled: 0 } } })),
    { port: 1, verdict: 'pass', rule: 'M-3', reason: null, context: null, notice: null });
  await decide(instruction(root, 'Just a question.'));
  const result = await decide(event(root, 'stop', { stop: { continued: false, lastMessage: 'Answer.', pending: { background: 0, scheduled: 0 } } }));
  assert.equal(result.verdict, 'pass');
  assert.equal(existsSync(join(sessionDir(root, session), 'stop.json')), true, 'the end of the turn is recorded');
});

test('the core refuses what it does not decide: a malformed event, a kind it has no rule for, a folder outside the registration', async t => {
  const root = repository(t);
  await assert.rejects(decide({ ...instruction(root, 'x'), port: 9 }), /세션 사건 형식 오류 · port/u);
  await assert.rejects(decide(event(root, 'tool-after', { tool: { class: 'shell', name: 'x' } })), /지원하지 않는 세션 이벤트입니다/u);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-session-outside-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const elsewhere = join(root, 'sub');
  mkdirSync(elsewhere);
  await assert.rejects(decide({ ...instruction(root, 'x'), cwd: outside, roots: [root], workspace: elsewhere }), /등록한 세션 폴더와 작업 저장소를 확인하세요/u);
});
