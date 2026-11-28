import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('진행·중단·완료 통지의 재수신과 재개 시 빠진 기록을 구분한다', t => {
  const directory = mkdtempSync(join(tmpdir(), 'vasari-events-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, 'handoff.md');
  const destination = join(directory, 'reviews.md');
  const header = '## 독립 점검용 작업 상태 전환\n\n| 업무·이벤트 | 상태 |\n| --- | --- |\n';
  const row = (id, state) => '| 오늘 · `' + id + '` | ' + state + ' |\n';
  const receipt = id => '## ' + id + ' · 시각 · 확인\n\n원본을 대조했다.\n';
  const first = row('gallery/01', '진행');
  const middle = row('gallery/02', '대기');
  const last = row('gallery/03', '완료');
  const cli = fileURLToPath(new URL('./vasari-events.mjs', import.meta.url));
  function check(handoff, reviews, expectedCode) {
    writeFileSync(source, handoff);
    writeFileSync(destination, reviews);
    const result = spawnSync(process.execPath, [cli, source, destination], { encoding: 'utf8' });
    assert.equal(result.status, expectedCode, result.stderr);
    return result.stdout ? JSON.parse(result.stdout) : null;
  }
  const all = header + first + middle + last;
  assert.deepEqual(check(all, receipt('gallery/01'), 2).pending, ['gallery/02', 'gallery/03']);
  const done = receipt('gallery/03') + receipt('gallery/01') + receipt('gallery/02');
  const settled = { pending: [], missingFromHandoff: [], gaps: [] };
  for (let replay = 0; replay < 2; replay++) assert.deepEqual(check(all, done, 0), settled);
  assert.deepEqual(check(header + first + last, done, 2), {
    pending: [], missingFromHandoff: ['gallery/02'], gaps: [{ task: 'gallery', from: 2, to: 2 }],
  });
  check(all + first, done, 1);
  check(header + '| ID 누락 | 진행 |\n', '', 1);
  check('원본 누락', '', 1);
  rmSync(source);
  assert.equal(spawnSync(process.execPath, [cli, source, destination]).status, 1);
});
