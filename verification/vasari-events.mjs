// Read-only reconciliation of the consumer's event table and the maintainer's review receipts.
import { readFileSync } from 'node:fs';

function eventIds(handoff) {
  const lines = handoff.split(/\r?\n/);
  const start = lines.indexOf('## 독립 점검용 작업 상태 전환');
  if (start < 0) throw new Error('바사리 인계에서 작업 전환 항목을 찾을 수 없습니다.');
  const table = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2} /.test(line)) break;
    if (line.trimStart().startsWith('|')) table.push(line.trim());
  }
  if (!/^\|\s*업무·이벤트\s*\|/.test(table[0]) || !/^\|\s*:?-{3,}/.test(table[1])) {
    throw new Error('작업 전환 표의 머리글을 확인하세요.');
  }
  return table.slice(2).map(row => {
    const cell = row.split('|')[1];
    const matches = [...cell.matchAll(/`([^\s`]+)`/g)];
    if (matches.length !== 1) throw new Error('전환 행 첫 칸에 이벤트 ID 한 개가 필요합니다.');
    return matches[0][1];
  });
}

function unique(ids, source) {
  if (new Set(ids).size !== ids.length) throw new Error(source + '의 동일 ID가 두 행에 있습니다.');
  return new Set(ids);
}

function reconcile(handoff, reviews) {
  const events = unique(eventIds(handoff), '바사리 인계');
  const receipts = unique([...reviews.matchAll(/^## (\S+) · /gm)].map(m => m[1]), '루비얀카 점검부');
  const sequences = new Map();
  for (const id of events) {
    const match = /^(.+)\/(\d+)$/.exec(id);
    if (!match) continue;
    const n = Number(match[2]);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('잘못된 전환 순번 · ' + id);
    if (!sequences.has(match[1])) sequences.set(match[1], []);
    sequences.get(match[1]).push(n);
  }
  const gaps = [];
  for (const [task, numbers] of sequences) {
    let expected = 1;
    for (const n of numbers.sort((a, b) => a - b)) {
      if (n < expected) throw new Error('같은 업무에 중복 순번이 있습니다 · ' + task);
      if (n > expected) gaps.push({ task, from: expected, to: n - 1 });
      expected = n + 1;
    }
  }
  return { pending: [...events].filter(id => !receipts.has(id)), missingFromHandoff: [...receipts].filter(id => !events.has(id)), gaps };
}

try {
  const [handoff, reviews] = process.argv.slice(2);
  if (process.argv.length !== 4) throw new Error('사용법: node verification/vasari-events.mjs <바사리 인계.md> <루비얀카 점검부.md>');
  const result = reconcile(readFileSync(handoff, 'utf8'), readFileSync(reviews, 'utf8'));
  console.log(JSON.stringify(result));
  if (Object.values(result).some(items => items.length > 0)) process.exitCode = 2;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
