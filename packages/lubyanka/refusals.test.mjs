import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from './vendor/acorn/acorn.mjs';
import { SAME, isRefusal, kinds, refusal, relayed, unclassified } from './src/core/shared/refusal.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const codePattern = /^[A-Z][A-Z0-9]*(-[A-Z0-9]+)+$/u;
// Codes older than the pattern. Callers compare some of them; do not add to this list.
const fixedCodes = ['UNCLASSIFIED', 'CANCELLED', 'REVIEW_CONFLICT', 'RUNTIME_CHANGED', 'INVALID_CLAIM', 'CAPTURE_EVIDENCE'];
const bareErrors = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'EvalError', 'ReferenceError', 'URIError', 'AggregateError']);
const globals = new Set(['globalThis', 'global', 'window', 'self']);
const refusalHome = 'src/core/shared/refusal.mjs';
// The files that held a bare Error( in 0.14.7. refusals.pending.json may only name files from this set,
// so adding a file to the pending list means editing this test too.
const pendingCeiling = new Set([
  'adapters/followup-0.8.0.mjs', 'adapters/javascript/analysis.mjs', 'adapters/macos/razbor.mjs',
  'adapters/macos/verify.mjs', 'adapters/native/harness.mjs', 'adapters/native/verify.mjs',
  'engine.mjs', 'gate.mjs', 'hooks.mjs',
  'managed.mjs', 'method-audit.mjs', 'native-runtime.mjs',
  'oracle.mjs', 'plan-authority.mjs', 'report.mjs',
  'session-install.mjs', 'session-run.mjs', 'session.mjs',
  // Moved out of session.mjs by the session core split (B9): the counts moved with the code.
  'adapters/codex/session.mjs', 'adapters/session-kit.mjs', 'src/core/session/device.mjs', 'src/core/session/mcp.mjs',
  'src/core/session/records.mjs', 'src/core/session/workflow.mjs',
  'source-analysis.mjs', 'src/core/control/execute.mjs', 'src/core/control/fallback.mjs',
  'src/core/control/halt.mjs', 'src/core/gosplan/dispatch.mjs', 'src/core/gosplan/gosplan.mjs',
  'src/core/gosplan/intake.mjs', 'src/core/gosplan/interface-handoff.mjs', 'src/core/gosplan/owed.mjs',
  'src/core/gosplan/product-documents.mjs', 'src/core/politruk/politruk.mjs', 'src/core/politruk/visual-evidence.mjs',
  'src/core/razbor/ecn.mjs', 'src/core/razbor/razbor-evidence.mjs', 'src/core/razbor/razbor-store.mjs',
  'src/core/razbor/razbor.mjs', 'src/core/sharashka/abort-review.mjs', 'src/core/sharashka/leash.mjs',
  'src/core/sharashka/sharashka.mjs', 'src/core/sharashka/worker-processes.mjs', 'src/core/sharashka/worker-space.mjs',
  'src/core/sharashka/worker.mjs', 'src/core/shared/formats.mjs', 'src/core/shared/git.mjs',
  'src/core/shared/lab.mjs', 'src/core/shared/ledger-paths.mjs', 'src/core/shared/lifecycle.mjs',
  'src/core/shared/pipeline-contract.mjs', 'src/core/shared/ports.mjs', 'src/core/shared/project.mjs',
  'src/core/shared/provider.mjs', 'src/core/shared/snapshot.mjs', 'src/core/shared/ssot.mjs',
  'src/core/shared/tree-delta.mjs', 'src/core/voenpred/voenpred.mjs', 'verify-adapter.mjs',
]);

function shippedFiles() {
  const names = readdirSync(root, { recursive: true }).map(name => name.split('\\').join('/'));
  return names.filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs')
    && !name.startsWith('vendor/') && !name.includes('node_modules/')).sort();
}
function sourcesOnDisk() {
  return Object.fromEntries(shippedFiles().map(name => [name, readFileSync(join(root, name), 'utf8')]));
}

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || typeof value !== 'object' || value === null) continue;
    for (const child of Array.isArray(value) ? value : [value]) walk(child, visit);
  }
}
const literalText = (node, source) => node?.type === 'Literal' && typeof node.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' ? node.quasis.map(part => part.value.cooked).join('<…>') : undefined;
const property = (object, name) => object?.type === 'ObjectExpression'
  ? object.properties.find(entry => entry.type === 'Property' && (entry.key.name ?? entry.key.value) === name) : undefined;

// The two error subclasses that 0.14.7 already had (their instances are not counted: the list was made without them and may not grow;
// the oracle names them as an unresolved form). A subclass declared under any other name is an error class here.
const oldSubclasses = new Set(['FormatError', 'Unavailable']);

// Reads {file: source} and returns the bare Error sites, the refusal() calls and the rule violations.
export function scan(sources) {
  const bare = {};
  const calls = [];
  const problems = [];
  for (const [file, source] of Object.entries(sources)) {
    const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true, allowHashBang: true });
    // A name bound to an error class (const E = Error) is counted where it is called, as the class itself.
    const aliases = new Set();
    const memberName = member => member.computed ? (member.property.type === 'Literal' ? member.property.value : undefined) : member.property.name;
    const isErrorClass = node => node?.type === 'Identifier' ? bareErrors.has(node.name) || aliases.has(node.name)
      : node?.type === 'ClassExpression' ? isErrorClass(node.superClass)
      : node?.type === 'MemberExpression' && globals.has(node.object.name) && bareErrors.has(memberName(node));
    walk(tree, node => {
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && isErrorClass(node.init)) aliases.add(node.id.name);
      // class X extends Error {}  (the name is an error class from here on)
      if (node.type === 'ClassDeclaration' && node.id && isErrorClass(node.superClass) && !oldSubclasses.has(node.id.name)) aliases.add(node.id.name);
      if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier' && isErrorClass(node.right)) aliases.add(node.left.name);
      // const { Error: E } = globalThis
      if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern' && globals.has(node.init?.name))
        for (const entry of node.id.properties) if (entry.type === 'Property' && bareErrors.has(entry.key.name ?? entry.key.value) && entry.value.type === 'Identifier') aliases.add(entry.value.name);
    });
    const bareName = callee => isErrorClass(callee) || callee.type === 'ClassExpression' && isErrorClass(callee.superClass);
    const count = () => { if (file !== refusalHome) bare[file] = (bare[file] ?? 0) + 1; };
    // No text of the package, a next step above all, points at a command that does not exist yet (decision 115 (4)): `lubyanka status`
    // and `lubyanka preflight` come with C2 and C17; until then the text says to run the same command again.
    walk(tree, node => {
      const written = node.type === 'Literal' && typeof node.value === 'string' ? node.value : node.type === 'TemplateLiteral' ? node.quasis.map(part => part.value.cooked).join('<…>') : undefined;
      if (written !== undefined && /lubyanka (?:status|preflight)(?![\w-])/u.test(written)) problems.push(`${file}:${source.slice(0, node.start).split('\n').length} 아직 없는 명령(lubyanka status·preflight)을 가리킵니다`);
    });
    walk(tree, node => {
      if (node.type === 'ThrowStatement' && ['Literal', 'TemplateLiteral', 'ObjectExpression', 'ArrayExpression', 'BinaryExpression'].includes(node.argument.type)) count();
      // Error.call(...), Error.apply(...), Object.create(Error.prototype), assert.fail(...)
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed) {
        const { object, property: member } = node.callee;
        if (isErrorClass(object) && ['call', 'apply'].includes(member.name)) count();
        if (object.name === 'Object' && member.name === 'create' && node.arguments[0]?.type === 'MemberExpression' && isErrorClass(node.arguments[0].object) && node.arguments[0].property.name === 'prototype') count();
        if (object.name === 'assert' && member.name === 'fail') count();
      }
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.object.name === 'Reflect' && node.callee.property.name === 'construct' &&
        node.arguments[0] && bareName(node.arguments[0])) count();
      if ((node.type === 'CallExpression' || node.type === 'NewExpression') && bareName(node.callee)) count();
      if ((node.type === 'CallExpression' || node.type === 'NewExpression') && node.callee.type === 'Identifier') {
        const name = node.callee.name;
        const line = source.slice(0, node.start).split('\n').length;
        if (name !== 'refusal' || node.type !== 'CallExpression') return;
        const [code, kind, head, options] = node.arguments;
        const where = `${file}:${line}`;
        const codeText = literalText(code);
        if (codeText === undefined || !(codePattern.test(codeText) || fixedCodes.includes(codeText))) problems.push(`${where} refusal의 code가 규칙에 맞는 문자열 리터럴이 아닙니다`);
        const kindText = literalText(kind);
        if (!kinds.includes(kindText)) problems.push(`${where} refusal의 kind가 일곱 가운데 하나의 리터럴이 아닙니다`);
        let headText = literalText(head);
        if (headText === undefined && codeText === 'UNCLASSIFIED') headText = '<원래 오류 문구>';
        if (headText === undefined || headText.trim() === '') problems.push(`${where} refusal의 머리말이 문자열 리터럴이 아닙니다`);
        const next = property(options, 'next');
        if (kindText === 'STATE' && !next) problems.push(`${where} STATE 거부에 next가 없습니다`);
        const cause = property(options, 'cause');
        if (!cause) problems.push(`${where} refusal에 cause가 없습니다(머리말이 곧 원인이면 SAME)`);
        for (const [key, entry] of [['next', next], ['cause', cause]]) {
          if (entry?.value.type === 'Literal' && String(entry.value.value).trim() === '') problems.push(`${where} ${key}가 빈 문자열입니다`);
        }
        if (cause && !(cause.value.type === 'Identifier' && cause.value.name === 'SAME') && literalText(cause.value) === undefined
          && cause.value.type !== 'Identifier' && cause.value.type !== 'MemberExpression' && cause.value.type !== 'CallExpression') {
          problems.push(`${where} cause가 문자열·템플릿·SAME이 아닙니다`);
        }
        calls.push({ code: codeText, kind: kindText, head: headText, cause: cause ? (cause.value.name === 'SAME' ? 'SAME' : 'text') : undefined, next: next ? 'given' : 'default', where });
      }
    });
  }
  const heads = new Map();
  for (const call of calls) {
    if (heads.has(call.code) && heads.get(call.code) !== call.head) problems.push(`${call.where} 같은 code ${call.code}에 다른 머리말이 있습니다`);
    heads.set(call.code, call.head);
  }
  const list = [...new Map(calls.map(({ code, kind, head }) => [`${code}\u0000${head}`, { code, kind, head }])).values()]
    .sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  return { bare, calls, problems, list };
}

const pendingPath = join(root, 'refusals.pending.json');
const snapshotPath = join(root, 'refusals.snapshot.json');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const pendingFiles = () => readJson(pendingPath).files;
// The files whose count on a new list would be above the count on the list now.
const grownCounts = (files, pending) => Object.entries(files).filter(([file, count]) => count > (pending[file] ?? 0));
// The most bare Error( sites the pending list may name in all: the count it had when this ceiling was set. A list that is
// raised by hand fails here; lowering it as sites move to refusal() is always allowed.
const pendingTotalCeiling = 746;
function bareProblems(bare, pending) {
  const out = [];
  const total = Object.values(pending).reduce((sum, count) => sum + count, 0);
  if (total > pendingTotalCeiling) out.push(`대기 목록의 합 ${total}이 상한 ${pendingTotalCeiling}을 넘습니다. 새 거부는 refusal()로 만드세요`);
  for (const [file, count] of Object.entries(pending)) {
    if (!pendingCeiling.has(file)) out.push(`${file}: 대기 목록에 더할 수 없는 파일입니다`);
    if ((bare[file] ?? 0) !== count) out.push(`${file}: Error( ${bare[file] ?? 0}곳, 목록 ${count}곳 — 새 거부는 refusal()로 만들고, 옮긴 만큼 refusals.pending.json을 줄이세요`);
  }
  for (const [file, count] of Object.entries(bare)) if (!(file in pending)) out.push(`${file}: 목록에 없는 파일에 Error( ${count}곳이 있습니다. refusal()을 쓰세요`);
  return out;
}

test('no source file outside refusal.mjs holds a bare Error( beyond the pending list', () => {
  const { bare } = scan(sourcesOnDisk());
  if (process.env.LUBYANKA_REFUSALS_UPDATE === '1') {
    const files = Object.fromEntries(Object.entries(bare).filter(([file]) => pendingCeiling.has(file)));
    // The update only writes files of the 0.14.7 set (the ceiling above) and never a count above the one on the list:
    // it lowers the list as sites move to refusal(), it cannot take a new bare Error in.
    assert.deepEqual(grownCounts(files, pendingFiles()), [], '대기 목록의 수를 늘릴 수 없습니다. 새 거부는 refusal()로 만드세요');
    writeFileSync(pendingPath, JSON.stringify({ v: 1, files }, null, 2) + '\n');
  }
  assert.deepEqual(bareProblems(bare, pendingFiles()), []);
});

test('the lint catches a scratch copy with a new bare Error( and a pending list that grows', () => {
  const sources = sourcesOnDisk();
  const base = scan(sources);
  assert.deepEqual(bareProblems(base.bare, pendingFiles()), []);
  const target = 'src/core/shared/version.mjs';
  assert.ok(!(target in pendingFiles()));
  const added = scan({ ...sources, [target]: sources[target] + "\nexport function broken() { throw Error('x'); }\n" });
  assert.equal(bareProblems(added.bare, pendingFiles()).length, 1);
  const grown = scan({ ...sources, 'managed.mjs': sources['managed.mjs'] + "\nexport const more = () => new Error('x');\n" });
  assert.equal(bareProblems(grown.bare, pendingFiles()).length, 1);
  assert.equal(bareProblems(base.bare, { ...pendingFiles(), 'scratch.mjs': 1 }).length, 2);
  // Raising the list by hand to cover a new Error( is refused by the ceiling beside the count check.
  // The list is far below the ceiling now, so the ceiling is exercised with a list that sits on it and is raised by one.
  const onCeiling = { 'managed.mjs': pendingTotalCeiling };
  assert.deepEqual(bareProblems({ 'managed.mjs': pendingTotalCeiling }, onCeiling).filter(problem => problem.includes('상한')), []);
  const raised = { 'managed.mjs': pendingTotalCeiling + 1 };
  assert.equal(bareProblems({ 'managed.mjs': pendingTotalCeiling + 1 }, raised).filter(problem => problem.includes('상한')).length, 1);
  assert.equal(grownCounts({ 'engine.mjs': 14 }, { 'engine.mjs': 13 }).length, 1);
  assert.equal(grownCounts({ 'new.mjs': 1 }, {}).length, 1);
  assert.equal(grownCounts({ 'engine.mjs': 12 }, { 'engine.mjs': 13 }).length, 0);
  // The forms that a plain Error( lint does not see are counted too.
  for (const form of ["throw new globalThis.Error('x')", "const E = Error; throw new E('x')", "throw 'x'", "throw { message: 'x' }",
    "throw Reflect.construct(Error, ['x'])", "throw new SyntaxError('x')", "throw global.TypeError('x')",
    "throw new (class extends Error {})('x')", "let E; E = Error; throw new E('x')", "const { Error: E } = globalThis; throw new E('x')",
    "throw new globalThis['Error']('x')", "throw ['x']", "throw 'a' + 'b'", "throw Error.call(null, 'x')", "assert.fail('x')",
    "throw Object.create(Error.prototype)", "class E2 extends Error {} throw new E2('x')", "const E3 = class extends Error {}; throw new E3('x')",
    "class E4 extends globalThis.Error {} throw E4('x')", "const E5 = class extends TypeError {}; class E6 extends E5 {} throw new E6('x')"]) {
    const scratch = scan({ ...sources, [target]: sources[target] + '\nexport function broken() { ' + form + '; }\n' });
    assert.equal(bareProblems(scratch.bare, pendingFiles()).length, 1, form);
  }
  assert.equal(Object.keys(pendingFiles()).filter(file => !pendingCeiling.has(file)).length, 0);
});

test('refusal() calls follow the rules and match the checked-in snapshot', () => {
  const { problems, list } = scan(sourcesOnDisk());
  assert.deepEqual(problems, []);
  assert.ok(list.some(entry => entry.code === 'UNCLASSIFIED'));
  if (process.env.LUBYANKA_REFUSALS_UPDATE === '1') writeFileSync(snapshotPath, JSON.stringify({ v: 1, refusals: list }, null, 2) + '\n');
  assert.deepEqual(readJson(snapshotPath).refusals, list, '거부를 더하거나 바꿨으면 LUBYANKA_REFUSALS_UPDATE=1 node --test refusals.test.mjs로 refusals.snapshot.json을 다시 만드세요');
});

test('the lint rejects a STATE refusal without next, a bad code and an unregistered refusal', () => {
  const sources = sourcesOnDisk();
  const withCall = call => scan({ ...sources, 'scratch.mjs': `import { refusal, SAME } from './src/core/shared/refusal.mjs';\nexport const e = () => ${call};\n` });
  assert.deepEqual(withCall("refusal('SCRATCH-ONE', 'STATE', '머리말', { cause: SAME, next: '같은 명령을 다시 실행하세요.' })").problems, []);
  // A next step (a literal, a template or a constant it is built from) that names a command that does not exist is a problem.
  for (const text of ["next: 'lubyanka status로 확인하세요.'", "next: `lubyanka preflight ${root}로 확인하세요.`", "next: nope", "next: 'a ' + 'lubyanka preflight <루트>'"]) {
    const source = text === 'next: nope' ? "(() => { const nope = 'x lubyanka status y'; return refusal('SCRATCH-ONE', 'STATE', '머리말', { cause: SAME, next: nope }); })()" : `refusal('SCRATCH-ONE', 'STATE', '머리말', { cause: SAME, ${text} })`;
    assert.equal(withCall(source).problems.length, 1, text);
  }
  assert.equal(withCall("refusal('SCRATCH-ONE', 'STATE', '머리말', { cause: SAME })").problems.length, 1);
  assert.equal(withCall("refusal('SCRATCH-ONE', 'INPUT', '머리말', { cause: '' , next: 'x' })").problems.length, 1);
  assert.equal(withCall("refusal('scratch', 'INPUT', '머리말', { cause: SAME, next: 'x' })").problems.length, 1);
  assert.equal(withCall("refusal('SCRATCH-ONE', 'NOPE', '머리말', { cause: SAME, next: 'x' })").problems.length, 1);
  // A new refusal is not in the snapshot until the snapshot is regenerated.
  const added = withCall("refusal('SCRATCH-ONE', 'INPUT', '머리말', { cause: SAME, next: 'x' })");
  assert.notDeepEqual(readJson(snapshotPath).refusals, added.list);
  // The same code with another head is rejected.
  const twin = scan({ ...sources, 'a.mjs': "refusal('SCRATCH-TWO','INPUT','가',{cause:SAME,next:'x'});", 'b.mjs': "refusal('SCRATCH-TWO','INPUT','나',{cause:SAME,next:'x'});" });
  assert.equal(twin.problems.length, 1);
});

test('refusal() builds "머리말 · 원인 · 다음" and refuses a STATE refusal without next', () => {
  const error = refusal('TEST-CASE', 'INPUT', '머리말', { cause: '이유', next: '고치세요.', data: { n: 1 } });
  assert.equal(error.message, '머리말 · 원인: 이유 · 다음: 고치세요.');
  // A cause that ends a sentence does not put its full stop in front of the separator; the head keeps its own text as 0.14.7 wrote it.
  const stopped = refusal('TEST-CASE', 'INPUT', '머리말.', { cause: '이유입니다.', next: '고치세요.' });
  assert.equal(stopped.message, '머리말. · 원인: 이유입니다 · 다음: 고치세요.');
  assert.equal(stopped.causeText, '이유입니다.');
  assert.deepEqual([error.refusalCode, error.kind, error.head, error.causeText, error.next, error.data], ['TEST-CASE', 'INPUT', '머리말', '이유', '고치세요.', { n: 1 }]);
  assert.ok(isRefusal(error) && error instanceof Error);
  assert.equal(refusal('TEST-CASE', 'ENVIRONMENT', '머리말', { cause: SAME }).message.startsWith('머리말 · 다음: 원인을 해결한 뒤'), true);
  assert.equal(refusal('TEST-CASE', 'INPUT', '머리말', { cause: SAME, name: 'orders.md' }).next, 'orders.md을 고친 뒤 같은 명령을 다시 실행하세요.');
  assert.throws(() => refusal('TEST-CASE', 'STATE', '머리말', { cause: SAME }), /next가 필요/u);
  assert.throws(() => refusal('TEST-CASE', 'STATE', '머리말', { cause: SAME, next: '  ' }), /next가 필요/u);
  assert.throws(() => refusal('TEST-CASE', 'INPUT', '머리말', { next: 'x' }), /cause/u);
  // A head or a cause built from outside text that comes out empty does not turn the refusal into another error.
  const blank = refusal('TEST-CASE', 'ENVIRONMENT', ' \n', { cause: '', next: 'x', code: 'TIMEOUT' });
  assert.deepEqual([blank.head, blank.causeText, blank.code, blank.refusalCode, isRefusal(blank)], ['TEST-CASE', 'TEST-CASE', 'TIMEOUT', 'TEST-CASE', true]);
  assert.equal(blank.message, 'TEST-CASE · 다음: x');
  assert.throws(() => refusal('TEST-CASE', 'INPUT', '머리말', { cause: SAME }), /next가 필요/u);
  assert.throws(() => refusal('TEST-CASE', 'WRONG', '머리말', { cause: SAME, next: 'x' }), /인자/u);
  assert.equal(isRefusal(new Error('x')), false);
});

test('refusal() sets .refusalCode and leaves .code unset unless the caller passes the code an older caller compares', () => {
  const plain = refusal('TEST-CASE', 'INPUT', '머리말', { cause: SAME, next: 'x' });
  assert.equal(plain.refusalCode, 'TEST-CASE');
  assert.equal('code' in plain, false, 'a fault classifier that reads error.code sees no code');
  const carried = refusal('TEST-CASE', 'INPUT', '머리말', { cause: SAME, next: 'x', code: 'CANCELLED' });
  assert.equal(carried.code, 'CANCELLED');
  assert.equal(carried.refusalCode, 'TEST-CASE');
});

test('unclassified() keeps the original message and adds a next step', () => {
  const original = Object.assign(new Error('boom\nsecond line'), { code: 'ENOENT', warnings: ['경고 하나'] });
  const wrapped = unclassified(original);
  assert.ok(wrapped.message.startsWith('boom\nsecond line · 다음: 원인을 고친 뒤 같은 명령을 다시 실행하세요.'));
  assert.equal(wrapped.message.includes('분류하지 못한'), false);
  assert.equal(wrapped.message.includes('바뀌지 않았습니다'), false);
  assert.deepEqual([wrapped.refusalCode, wrapped.kind, wrapped.cause, wrapped.data.originalCode, wrapped.warnings], ['UNCLASSIFIED', 'ENVIRONMENT', original, 'ENOENT', ['경고 하나']]);
  assert.equal(unclassified(wrapped), wrapped);
  const planned = refusal('TEST-CASE', 'INPUT', '머리말', { cause: SAME, next: 'x' });
  assert.equal(unclassified(planned), planned);
  assert.match(unclassified('plain string').message, /^plain string · 다음: /u);
  // A message that already says what to do next keeps it as the only one, and is not called unclassified.
  for (const said of ['머리말 · 원인: 이유 · 다음: 고치세요.', '머리말\n다음: 고치세요.', '머리말입니다. 다음: 고치세요.']) {
    const kept = unclassified(new Error(said));
    assert.equal(kept.message, said);
    assert.equal(isRefusal(kept), true);
    // Wrapping a message that already says its next step must not give a classifier a code the original error did not carry.
    assert.equal(kept.refusalCode, 'UNCLASSIFIED');
    assert.equal('code' in kept, false);
  }
  assert.equal(unclassified(Object.assign(new Error('이유 · 다음: 고치세요.'), { code: 'ENOENT' })).code, 'ENOENT');
  {
  }
  // What a child process refused is passed on as it said it.
  assert.equal(relayed('프로젝트의 기존 실행 권한 설정과 충돌합니다.', 'X-Y').message, '프로젝트의 기존 실행 권한 설정과 충돌합니다.');
  assert.equal(relayed('머리말 · 다음: 고치세요.', 'X-Y').message, '머리말 · 다음: 고치세요.');
  // The child's next step in the form "…. 다음: " counts as one: what it said is a refusal and gets no second one.
  const child = relayed('머리말입니다. 다음: 고치세요.', 'X-Y');
  assert.equal(isRefusal(child), true);
  assert.equal(unclassified(child).message, '머리말입니다. 다음: 고치세요.');
});

test('no default next step names a command that does not exist', () => {
  const data = { name: '이름', file: 'a.json', key: 'k', commit: 'abcdef012', path: 'p' };
  const texts = kinds.filter(kind => kind !== 'STATE').map(kind => refusal('TEST-CASE', kind, '머리말', { cause: SAME, data }).next);
  texts.push(unclassified(new Error('boom')).next);
  assert.equal(texts.length, kinds.length);
  for (const text of texts) assert.doesNotMatch(text, /lubyanka status|preflight/u, text);
});

test('the top-level catch of managed.mjs and oracle.mjs wraps unclassified errors', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = (file, args) => spawnSync(process.execPath, [join(root, file), ...args], { encoding: 'utf8' });
  for (const [file, args] of [['managed.mjs', ['status', join(root, 'no-such-root-for-refusals-test')]], ['oracle.mjs', ['check', join(root, 'no-such-root-for-refusals-test')]]]) {
    const result = run(file, args);
    assert.equal(result.status, 1, `${file}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, / · 다음: /u, `${file}: ${result.stderr}`);
  }
  const fromManaged = run('managed.mjs', ['status', join(root, 'no-such-root-for-refusals-test')]).stderr;
  assert.match(fromManaged, /원인을 고친 뒤 같은 명령을 다시 실행하세요/u);
  assert.equal(fromManaged.includes('분류하지 못한'), false);
  assert.equal((fromManaged.match(/ · 다음: /gu) ?? []).length, 1);
});

test('refusals.snapshot.json names only registered kinds', () => {
  for (const entry of readJson(snapshotPath).refusals) assert.ok(kinds.includes(entry.kind) && (codePattern.test(entry.code) || fixedCodes.includes(entry.code)));
  assert.equal(relative(root, join(root, refusalHome)), refusalHome);
});

test('messageParts splits a message written as "머리말 · 원인 · 다음" and keeps the head and the text of each part', async () => {
  const { messageParts } = await import('./hooks.mjs');
  assert.deepEqual(messageParts('머리말 · 원인: 이유 · 다음: 할 일'), { head: '머리말', cause: '이유', next: '할 일' });
  assert.deepEqual(messageParts('머리말 · 이어지는 말. 다음: 할 일'), { head: '머리말 · 이어지는 말', cause: SAME, next: '할 일' });
  const bare = messageParts('다음 문구가 없는 머리말');
  assert.deepEqual([bare.head, bare.cause], ['다음 문구가 없는 머리말', SAME]);
  assert.ok(bare.next.length > 0);
});

test('converted verification errors keep their head, ruleId, runtimeCode and delta, and carry no .code', async () => {
  const { verifyCommands } = await import('./src/core/shared/ports.mjs');
  const row = { id: 'R-1', cmd: ['true'], required: true };
  const run = result => { try { verifyCommands([row], () => result, []); } catch (error) { return error; } };
  const failed = run({ exitCode: 1, stdout: '', stderr: 'boom' });
  assert.match(failed.message, /^R-1 · exit 1 · boom · 원인: .* · 다음: /u);
  assert.deepEqual([failed.ruleId, failed.code, failed.localBuild, isRefusal(failed)], ['R-1', undefined, false, true]);
  const measuring = { ...row, measurement: { metric: 'm', expected: 1 } };
  try { verifyCommands([measuring], () => ({ exitCode: 0, stdout: '2', stderr: '' }), []); assert.fail('no delta'); } catch (error) {
    assert.match(error.message, /^R-1 · m 실측 2 · 원인: /u);
    assert.deepEqual([error.ruleId, error.code, error.delta.observed], ['R-1', undefined, 2]);
  }
  try { verifyCommands([{ ...measuring, measurement: { metric: 'm', expected: 1 } }], () => ({ exitCode: 0, stdout: 'x', stderr: '' }), []); assert.fail('no invalid'); } catch (error) {
    assert.match(error.message, /^유한한 수치 관측 파일이 필요합니다\. · 원인: /u);
    assert.deepEqual([error.ruleId, error.runtimeCode, error.code], ['R-1', 'INVALID_MEASUREMENT', undefined]);
  }
});

test('converted errors that callers read by code keep that code and their receipt', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { checkCancellation } = await import('./src/core/shared/lab.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'refusals-cancel-'));
  const marker = join(dir, 'cancel.json');
  writeFileSync(marker, JSON.stringify({ status: 'cancelled', task: 't' }));
  const before = process.env.LUBYANKA_ACTIVE_CANCEL_FILE;
  process.env.LUBYANKA_ACTIVE_CANCEL_FILE = marker;
  try {
    assert.throws(() => checkCancellation(), error => error.code === 'CANCELLED' && error.receipt.task === 't' && isRefusal(error)
      && error.message.startsWith('사용자가 취소한 과업입니다. · 다음: ') && error.refusalCode === 'LAB-CANCELLED');
  } finally {
    if (before === undefined) delete process.env.LUBYANKA_ACTIVE_CANCEL_FILE; else process.env.LUBYANKA_ACTIVE_CANCEL_FILE = before;
    rmSync(dir, { recursive: true, force: true });
  }
  const provider = await import('./src/core/shared/provider.mjs');
  const refused = provider.providerRefusal('claude', Object.assign(new Error('x'), { code: 'ENOENT' }));
  assert.deepEqual([refused.code, isRefusal(refused)], [provider.refusedByProvider, true]);
  assert.match(refused.message, /^모델 호출을 마칠 수 없습니다 · 원인: .* · 다음: .*execute를 다시 실행하세요\.$/u);
  const waiting = provider.providerWaiting(undefined, [['claude', Object.assign(new Error('late'), { code: 'ETIMEDOUT' })]]);
  assert.deepEqual([waiting.code, isRefusal(waiting)], [provider.waitingForProvider, true]);
  assert.match(waiting.message, /^모델 호출을 마칠 수 없습니다 · 원인: 응답하지 않았습니다 · claude\(late\) .* · 다음: 제공자가 돌아오면 execute를 다시 실행하세요\.$/u);
  const { invalidReview } = await import('./src/core/shared/lifecycle.mjs');
  const claim = invalidReview('review에 적용한 사용자 지시와 남은 항목 배열을 기록해야 합니다.');
  assert.deepEqual([claim.code, claim.message.startsWith('review에 적용한 사용자 지시와 남은 항목 배열을 기록해야 합니다. · 다음: ')], ['INVALID_CLAIM', true]);
});

test('no default next text points at a command that does not exist: neither `lubyanka status` nor `preflight`', () => {
  const data = { name: '입력', file: 'lubyanka.json', key: 'k', commit: 'abcdef012345', path: 'p' };
  const texts = kinds.filter(kind => kind !== 'STATE').map(kind => refusal('TEST-DEFAULT', kind, '머리말', { cause: SAME, data }).next);
  assert.equal(texts.length, kinds.length - 1);
  texts.push(unclassified(new Error('x')).next);
  for (const text of texts) {
    assert.ok(text.length > 0);
    assert.doesNotMatch(text, /lubyanka status|preflight/u);
  }
});
