import assert from 'node:assert/strict';
import test from 'node:test';
import { contentKind, lineChanges, nonTextAt } from './src/core/shared/tree-delta.mjs';
import { environment, gitMode, subcommandOf } from './src/core/shared/git.mjs';

// Tests that need no Git process. Those that build a repository live in snapshot.test.mjs.
const bytes = text => Buffer.from(text);

test('이진 판정은 NUL 바이트와 UTF-8이 아닌 바이트의 첫 위치를 댄다', () => {
  assert.equal(nonTextAt(bytes('ok\n한글\n')), null);
  assert.deepEqual(nonTextAt(bytes('ok\0\n')), { kind: 'NUL 바이트', offset: 2 });
  assert.deepEqual(nonTextAt(Buffer.from([0x6f, 0xff, 0x0a])), { kind: 'UTF-8이 아닌 바이트', offset: 1 });
  assert.equal(contentKind(bytes('a\n')), 'text');
  assert.equal(contentKind(bytes('a\0')), 'binary');
});

test('줄 변경은 더한 줄과 뺀 줄을 줄 번호와 함께 돌려준다', () => {
  const same = lineChanges(bytes('a\nb\n'), bytes('a\nb\n'));
  assert.deepEqual([same.runs, same.removed], [[], []]);
  const added = lineChanges(bytes('ok\nkeep\n'), bytes('ok\nkeep\nx\ny\n'));
  assert.deepEqual(added.runs, [{ line: 3, lines: ['x', 'y'] }]);
  assert.equal(added.finalNewline, true);
  const changed = lineChanges(bytes('a\nb\nc\n'), bytes('a\nB\nc'));
  assert.deepEqual(changed.runs, [{ line: 2, lines: ['B'] }]);
  assert.deepEqual(changed.removed[0], { line: 2, lines: ['b'] });
  assert.equal(changed.finalNewline, false);
  const fresh = lineChanges(null, bytes('n\n'));
  assert.deepEqual(fresh.runs, [{ line: 1, lines: ['n'] }]);
});

test('Git 하위 명령은 앞선 옵션을 건너뛰고 읽으며 환경이 정해진 것만 실행한다', () => {
  assert.equal(subcommandOf(['-C', '/x', '-c', 'a=b', 'rev-parse', 'HEAD']), 'rev-parse');
  assert.throws(() => subcommandOf(['-C', '/x']), /하위 명령이 없습니다/u);
  assert.equal(gitMode('cat-file'), 'sealed');
  assert.equal(gitMode('worktree'), 'user');
  assert.throws(() => gitMode('gc'), /하위 명령의 실행 환경이 정해지지 않았습니다 · gc/u);
});

test('봉인된 Git 환경은 이름이 GIT_로 시작하는 환경 변수를 물려받지 않는다', () => {
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = '/nonexistent';
  try {
    const sealed = environment('sealed');
    assert.notEqual(sealed.GIT_DIR, '/nonexistent');
    assert.equal(sealed.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(sealed.GIT_PAGER, 'cat');
  } finally { saved === undefined ? delete process.env.GIT_DIR : process.env.GIT_DIR = saved; }
});
