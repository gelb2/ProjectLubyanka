import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeGuardMiddleware, createMiddlewarePipeline, middlewareHooks, runMiddleware } from './src/core/session/middleware.mjs';
import { isRefusal } from './src/core/shared/refusal.mjs';
import * as claude from './adapters/claude/session.mjs';
import * as antigravity from './adapters/antigravity/session.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const layer = (name, log, { async = false } = {}) => {
  const wait = async ? tick : () => undefined;
  return {
    name,
    beforeCall: async (ctx) => { await wait(); log.push('before:' + name); },
    wrapTool: async (ctx, next) => { log.push('enter:' + name); const out = await next(); log.push('leave:' + name); return out; },
    afterTurn: async (ctx, result) => { await wait(); log.push('after:' + name); },
    onStop: async (ctx, outcome) => { log.push('stop:' + name + ':' + outcome.status); },
  };
};

test('the hooks are frozen and a pipeline refuses a bad layer at creation', () => {
  assert.deepEqual([...middlewareHooks], ['beforeCall', 'wrapTool', 'afterTurn', 'onStop']);
  assert.ok(Object.isFrozen(middlewareHooks));
  for (const bad of [null, 'x', [], { beforeCall: 1 }, { nope() {} }, { name: '' }, { name: 3 }]) {
    assert.throws(() => createMiddlewarePipeline([bad]), (error) => isRefusal(error) && error.refusalCode === 'SESSION-MIDDLEWARE-SHAPE' && error.kind === 'INPUT');
  }
  assert.throws(() => createMiddlewarePipeline('no'), (error) => error.refusalCode === 'SESSION-MIDDLEWARE-SHAPE');
  assert.ok(Object.isFrozen(createMiddlewarePipeline().layers));
  return assert.rejects(runMiddleware({ layers: [] }, {}, () => 1), (error) => error.refusalCode === 'SESSION-MIDDLEWARE-SHAPE');
});

test('an empty pipeline runs execute and returns its result', async () => {
  assert.equal(await runMiddleware(createMiddlewarePipeline(), { a: 1 }, (ctx) => ctx.a + 1), 2);
  assert.equal(await runMiddleware(createMiddlewarePipeline()), undefined);
});

test('beforeCall runs in order, wrapTool nests first-outermost and afterTurn and onStop run innermost-out', async () => {
  const log = [];
  const result = await runMiddleware(createMiddlewarePipeline([layer('a', log), layer('b', log, { async: true }), layer('c', log)]), {}, () => { log.push('execute'); return 'done'; });
  assert.equal(result, 'done');
  assert.deepEqual(log, ['before:a', 'before:b', 'before:c', 'enter:a', 'enter:b', 'enter:c', 'execute', 'leave:c', 'leave:b', 'leave:a',
    'after:c', 'after:b', 'after:a', 'stop:c:completed', 'stop:b:completed', 'stop:a:completed']);
});

test('wrapTool can change the result and afterTurn can replace it; sync and async layers mix', async () => {
  const pipeline = createMiddlewarePipeline([
    { wrapTool: (ctx, next) => next().then((value) => value + 1) },
    { wrapTool: async (ctx, next) => (await next()) * 2 },
    { afterTurn: (ctx, result) => result + 100 },
    { afterTurn: (ctx, result) => { assert.equal(result, 7); } },
  ]);
  // the last layer observes first (7 = 3 * 2 + 1), returns nothing; the third then annotates: 107
  assert.equal(await runMiddleware(pipeline, {}, () => 3), 107);
});

for (const verdict of ['deny', 'hold', 'ask-user']) {
  test(`a ${verdict} from beforeCall short-circuits execute and wrapTool and onStop still runs`, async () => {
    const log = [];
    const blocked = { verdict, reason: 'no' };
    const pipeline = createMiddlewarePipeline([layer('a', log), { name: 'gate', beforeCall: () => blocked }, layer('c', log)]);
    const result = await runMiddleware(pipeline, {}, () => { log.push('execute'); });
    assert.equal(result, blocked);
    assert.deepEqual(log, ['before:a', 'stop:c:blocked', 'stop:a:blocked']);
  });
}

test('a pass verdict does not stop the call and an unknown verdict is refused', async () => {
  assert.equal(await runMiddleware(createMiddlewarePipeline([{ beforeCall: () => ({ verdict: 'pass' }) }]), {}, () => 'ok'), 'ok');
  await assert.rejects(runMiddleware(createMiddlewarePipeline([{ beforeCall: () => ({ verdict: 'maybe' }) }]), {}, () => 'ok'), (error) => error.refusalCode === 'SESSION-MIDDLEWARE-SHAPE');
});

test('an error in execute, wrapTool or beforeCall propagates, skips afterTurn and still runs onStop', async () => {
  for (const where of ['execute', 'wrapTool', 'beforeCall']) {
    const log = [];
    const boom = new Error('boom ' + where);
    const bad = { beforeCall: () => { if (where === 'beforeCall') throw boom; }, wrapTool: async (ctx, next) => { if (where === 'wrapTool') throw boom; return next(); } };
    const pipeline = createMiddlewarePipeline([layer('a', log), bad]);
    await assert.rejects(runMiddleware(pipeline, {}, () => { if (where === 'execute') throw boom; }), (error) => error === boom && error.cleanupError === undefined);
    assert.ok(!log.includes('after:a'), where);
    assert.ok(log.includes('stop:a:failed'), where);
  }
});

test('an onStop failure keeps the primary error and is attached as cleanupError; without one it is thrown', async () => {
  const primary = new Error('primary'), cleanup = new Error('cleanup');
  const log = [];
  const pipeline = createMiddlewarePipeline([{ onStop: () => log.push('outer') }, { onStop: () => { throw cleanup; } }, { onStop: () => { throw new Error('second'); } }]);
  await assert.rejects(runMiddleware(pipeline, {}, () => { throw primary; }), (error) => error === primary && error.cleanupError?.message === 'second');
  assert.deepEqual(log, ['outer']);
  await assert.rejects(runMiddleware(createMiddlewarePipeline([{ onStop: () => { throw cleanup; } }]), {}, () => 1), (error) => error === cleanup);
  await assert.rejects(runMiddleware(createMiddlewarePipeline([{ onStop: () => { throw cleanup; } }]), {}, () => { throw 'plain'; }), (error) => error === 'plain');
});

test('onStop receives the result on completion', async () => {
  let seen;
  await runMiddleware(createMiddlewarePipeline([{ onStop: (ctx, outcome) => { seen = outcome; } }]), {}, () => 'r');
  assert.deepEqual(seen, { status: 'completed', result: 'r' });
});

test('the guard middleware adapts decide(event) onto the pipeline', async () => {
  const calls = [];
  const verdicts = { 'tool-before': { verdict: 'deny', reason: 'no' }, instruction: { verdict: 'pass' }, stop: { verdict: 'hold', reason: 'wait' }, 'tool-after': { verdict: 'deny', reason: 'late' } };
  const pipeline = createMiddlewarePipeline([composeGuardMiddleware(async (event) => { calls.push(event.kind); return verdicts[event.kind]; })]);
  const ran = [];
  assert.equal((await runMiddleware(pipeline, { event: { kind: 'tool-before' } }, () => ran.push(1))).verdict, 'deny');
  assert.equal(await runMiddleware(pipeline, { kind: 'instruction' }, () => 'went'), 'went');
  assert.equal((await runMiddleware(pipeline, { event: { kind: 'stop' } }, () => ran.push(2))).verdict, 'hold');
  assert.equal((await runMiddleware(pipeline, { event: { kind: 'tool-after' } }, () => 'result')).reason, 'late');
  assert.deepEqual(ran, []);
  assert.deepEqual(calls, ['tool-before', 'instruction', 'stop', 'tool-after']);
  assert.throws(() => composeGuardMiddleware(null), (error) => error.refusalCode === 'SESSION-MIDDLEWARE-SHAPE');
});

const sandbox = async (run) => {
  const dir = await mkdtemp(join(tmpdir(), 'middleware-'));
  try { return await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

test('claude install merges into existing settings and .mcp.json idempotently', () => sandbox(async (dir) => {
  await mkdir(join(dir, '.claude'));
  const mine = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }] }, permissions: { allow: ['Read'] } };
  await writeFile(join(dir, '.claude/settings.local.json'), JSON.stringify(mine));
  await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  const first = await claude.install({ roots: [dir], workspace: dir });
  assert.equal(first.product, 'claude');
  const settings = await readJson(join(dir, '.claude/settings.local.json'));
  assert.deepEqual(settings.permissions, mine.permissions);
  assert.equal(settings.hooks.PreToolUse.length, 2);
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'echo mine');
  assert.equal(settings.hooks.PreToolUse[1].matcher, '*');
  assert.equal(settings.hooks.UserPromptSubmit.length, 1);
  assert.equal(settings.hooks.Stop.length, 1);
  const servers = (await readJson(join(dir, '.mcp.json'))).mcpServers;
  assert.deepEqual(Object.keys(servers).sort(), ['lubyanka', 'other']);
  const before = [await readFile(join(dir, '.claude/settings.local.json'), 'utf8'), await readFile(join(dir, '.mcp.json'), 'utf8')];
  const again = await claude.install({ roots: [dir], workspace: dir, receipt: { generated: first.generated } });
  assert.deepEqual([await readFile(join(dir, '.claude/settings.local.json'), 'utf8'), await readFile(join(dir, '.mcp.json'), 'utf8')], before);
  assert.deepEqual(again.files.map((file) => file.sha256), first.files.map((file) => file.sha256));
  await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { lubyanka: { command: 'other' } } }));
  await assert.rejects(claude.install({ roots: [dir], workspace: dir }), (error) => isRefusal(error) && error.refusalCode === 'SESSION-INSTALL-CONFLICT');
}));

test('claude install refuses the user-global configuration folder', () => sandbox(async (dir) => {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(dir, '.claude');
  try { await assert.rejects(claude.install({ roots: [dir], workspace: dir }), (error) => error.refusalCode === 'SESSION-INSTALL-GLOBAL'); }
  finally { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; }
}));

test('antigravity install merges under the lubyanka key idempotently', () => sandbox(async (dir) => {
  await mkdir(join(dir, '.agents'));
  const mine = { other: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };
  await writeFile(join(dir, '.agents/hooks.json'), JSON.stringify(mine));
  const first = await antigravity.install({ roots: [dir], workspace: dir });
  assert.equal(first.product, 'antigravity');
  const body = await readJson(join(dir, '.agents/hooks.json'));
  assert.deepEqual(body.other, mine.other);
  assert.deepEqual(Object.keys(body.lubyanka), ['PreInvocation', 'PreToolUse', 'Stop']);
  assert.equal(body.lubyanka.PreToolUse[0].matcher, '*');
  const before = await readFile(join(dir, '.agents/hooks.json'), 'utf8');
  await antigravity.install({ roots: [dir], workspace: dir, receipt: { generated: first.generated } });
  assert.equal(await readFile(join(dir, '.agents/hooks.json'), 'utf8'), before);
}));

test('claude install honors allowWorkflow and refuses conflicting deny rules', () => sandbox(async (dir) => {
  await mkdir(join(dir, '.claude'));
  await writeFile(join(dir, '.claude/settings.local.json'), JSON.stringify({ permissions: { allow: ['Read'] } }));
  await claude.install({ roots: [dir], workspace: dir, allowWorkflow: false });
  assert.deepEqual((await readJson(join(dir, '.claude/settings.local.json'))).permissions.allow, ['Read']);
  await claude.install({ roots: [dir], workspace: dir, allowWorkflow: true });
  await claude.install({ roots: [dir], workspace: dir, allowWorkflow: true });
  assert.deepEqual((await readJson(join(dir, '.claude/settings.local.json'))).permissions.allow, ['Read', 'mcp__lubyanka__workflow']);
  await writeFile(join(dir, '.claude/settings.local.json'), JSON.stringify({ permissions: { deny: ['mcp__lubyanka__workflow'] } }));
  await assert.rejects(claude.install({ roots: [dir], workspace: dir, allowWorkflow: true }), (error) => isRefusal(error) && error.refusalCode === 'SESSION-INSTALL-CONFLICT');
}));

test('antigravity toEvent preserves run_command Cwd and treats PreInvocation conservatively as notice', () => {
  const base = { conversationId: 'conv-1', invocationId: 'inv-1', cwd: '/other/root', hookEventName: 'PreToolUse' };
  const abs = antigravity.toEvent({ ...base, toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'git push', Cwd: '/work/protected' } } }, { root: '/work/protected', workspace: '/work/protected' });
  assert.equal(abs.cwd, '/work/protected');
  assert.equal(abs.tool.shell.cwd, '/work/protected');
  const rel = antigravity.toEvent({ ...base, cwd: '/work/protected', toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'rm a', Cwd: 'sub' } } });
  assert.equal(rel.cwd, '/work/protected/sub');
  assert.equal(rel.tool.shell.cwd, '/work/protected/sub');
  for (const badCwd of [123, '   ', 'a\0b']) {
    assert.throws(() => antigravity.toEvent({ ...base, toolCall: { id: 't3', name: 'run_command', args: { CommandLine: 'ls', Cwd: badCwd } } }), (error) => isRefusal(error) && error.refusalCode === 'SESSION-TOOL-CWD');
  }
  const inst = antigravity.toEvent({ conversationId: 'conv-1', cwd: '/work/protected', hookEventName: 'PreInvocation', lastUserInput: 'approve' });
  assert.equal(inst.instruction.origin, 'notice');
  assert.equal(inst.instruction.evidence.basis, 'invocation-event');
  const sub = antigravity.toEvent({ conversationId: 'conv-2', parentConversationId: 'conv-1', cwd: '/work/protected', hookEventName: 'PreInvocation', lastUserInput: 'brief' });
  assert.equal(sub.session.agent.id, 'conv-1');
  assert.equal(sub.instruction.origin, 'notice');
  assert.equal(sub.instruction.evidence.basis, 'agent-event');
});

test('antigravity install refuses allowWorkflow and the user-global folders', () => sandbox(async (dir) => {
  await assert.rejects(antigravity.install({ roots: [dir], workspace: dir, allowWorkflow: true }), (error) => isRefusal(error) && error.refusalCode === 'SESSION-INSTALL-WORKFLOW');
  const saved = process.env.HOME;
  process.env.HOME = dir;
  try { await assert.rejects(antigravity.install({ roots: [dir], workspace: dir }), (error) => error.refusalCode === 'SESSION-INSTALL-GLOBAL'); }
  finally { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved; }
}));
