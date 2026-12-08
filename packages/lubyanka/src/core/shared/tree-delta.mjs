import { createHash } from 'node:crypto';
import { runGit } from './git.mjs';
import { refusal } from './refusal.mjs';
const reportDefect = '패키지 결함입니다. 이 문구와 실행한 명령을 함께 보고하세요.';

// Inspection and audit judge what a candidate changed from the tree entries and the stored bytes of the
// two trees. A diff that Git renders depends on configuration, attributes, drivers and the environment,
// so nothing here reads one.

const EDIT_LIMIT = 2000;
const FILE_LINE_LIMIT = 4000;
const DIFF_CHAR_LIMIT = 800_000;
const PARTIAL_LINES = 400;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const loose = new TextDecoder('utf-8', { ignoreBOM: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function sealed(root, args) {
  const run = runGit(root, args);
  if (run.status !== 0) throw refusal('TREE-DELTA-GIT', 'ENVIRONMENT', `${run.stderr.toString().trim() || `Git 실행 실패 · ${args[0]}`}`, { cause: `git ${args[0]}가 종료 코드 ${run.status}로 끝났습니다.`, next: '위 Git 출력의 원인을 해결한 뒤 같은 명령을 다시 실행하세요.' });
  return run.stdout;
}

export function treeEntries(root, tree) {
  const entries = new Map();
  for (const item of sealed(root, ['ls-tree', '-r', '-z', '--full-tree', tree]).toString('latin1').split('\0')) {
    if (!item) continue;
    const tab = item.indexOf('\t');
    const match = /^(\d{6}) (blob|commit|tree) ([0-9a-f]{40}|[0-9a-f]{64})$/u.exec(tab < 0 ? '' : item.slice(0, tab));
    const path = Buffer.from(item.slice(tab + 1), 'latin1').toString('utf8');
    if (!match) throw refusal('TREE-DELTA-ENTRY', 'INTERNAL', `후보 트리 항목을 읽을 수 없습니다 · ${path}`, { cause: 'git ls-tree의 출력 형식이 기대와 다릅니다.', next: reportDefect });
    entries.set(path, { mode: match[1], type: match[2], oid: match[3] });
  }
  return entries;
}

export function changedEntries(root, base, tree) {
  const before = treeEntries(root, base), after = treeEntries(root, tree);
  const changed = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(path) ?? null, b = after.get(path) ?? null;
    if (!a || !b || a.mode !== b.mode || a.type !== b.type || a.oid !== b.oid) changed.push({ path, before: a, after: b });
  }
  return changed;
}

export function blobBytes(root, oid) {
  return sealed(root, ['cat-file', 'blob', oid]);
}

export function contentKind(bytes) {
  return nonTextAt(bytes) === null ? 'text' : 'binary';
}

// Where a file stops being text: the offset of the first NUL byte, or of the first byte UTF-8 cannot read.
export function nonTextAt(bytes) {
  const nul = bytes.indexOf(0);
  try { utf8.decode(bytes); } catch {
    let at = 0;
    while (at < bytes.length) {
      const end = Math.min(bytes.length, at + 4);
      let ok = false;
      for (let n = 1; n <= end - at; n++) {
        try { utf8.decode(bytes.subarray(at, at + n)); at += n; ok = true; break; } catch { /* longer */ }
      }
      if (!ok) return nul >= 0 && nul < at ? { kind: 'NUL 바이트', offset: nul } : { kind: 'UTF-8이 아닌 바이트', offset: at };
    }
  }
  return nul >= 0 ? { kind: 'NUL 바이트', offset: nul } : null;
}

function splitLines(bytes, decoder) {
  const text = decoder.decode(bytes);
  const lines = text.split('\n');
  const finalNewline = lines.length > 0 && lines.at(-1) === '';
  if (finalNewline) lines.pop();
  return { lines, finalNewline };
}

// Shortest edit script over two line lists (Myers). On a tie the deletion goes first. Past the edit
// limit the whole middle of the later side counts as added.
function lineOps(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const middle = [];
  let capped = false;
  const n = endA - start, m = endB - start;
  const A = a.slice(start, endA), B = b.slice(start, endB);
  if (n === 0 || m === 0) {
    for (const line of A) middle.push(['-', line]);
    for (const line of B) middle.push(['+', line]);
  } else {
    const max = n + m, offset = max + 1;
    let v = new Int32Array(2 * max + 3);
    const trace = [];
    let found = -1;
    for (let d = 0; d <= Math.min(max, EDIT_LIMIT) && found < 0; d++) {
      trace.push(v.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && A[x] === B[y]) { x++; y++; }
        v[offset + k] = x;
        if (x >= n && y >= m) { found = d; break; }
      }
    }
    if (found < 0) {
      capped = true;
      for (const line of A) middle.push(['-', line]);
      for (const line of B) middle.push(['+', line]);
    } else {
      // Walk back through the saved rows. trace[d] holds v as it stood before round d, indices -d-1..d+1.
      const at = (d, k) => trace[d][k + d + 1];
      let x = n, y = m;
      const reversed = [];
      for (let d = found; d >= 0; d--) {
        const k = x - y;
        const down = k === -d || (k !== d && at(d, k - 1) < at(d, k + 1));
        const previous = down ? k + 1 : k - 1;
        const px = at(d, previous), py = px - previous;
        while (x > px && y > py) { reversed.push([' ', A[x - 1]]); x--; y--; }
        if (d > 0) {
          if (down) { reversed.push(['+', B[y - 1]]); y--; } else { reversed.push(['-', A[x - 1]]); x--; }
        }
      }
      middle.push(...reversed.reverse());
    }
  }
  const ops = [];
  for (let i = 0; i < start; i++) ops.push([' ', a[i]]);
  ops.push(...middle);
  for (let i = endA; i < a.length; i++) ops.push([' ', a[i]]);
  return { ops, capped };
}

// Added and removed lines of one file, computed from the two byte strings. Both must read as text.
export function lineChanges(before, after) {
  const a = before ? splitLines(before, loose) : { lines: [], finalNewline: true };
  const b = splitLines(after, loose);
  const { ops, capped } = lineOps(a.lines, b.lines);
  const runs = [], removed = [];
  let line = 0, oldLine = 0;
  const put = (list, at, text) => {
    const last = list.at(-1);
    if (last && last.line + last.lines.length === at) last.lines.push(text);
    else list.push({ line: at, lines: [text] });
  };
  for (const [kind, text] of ops) {
    if (kind !== '-') line++;
    if (kind !== '+') oldLine++;
    if (kind === '+') put(runs, line, text);
    if (kind === '-') put(removed, oldLine, text);
  }
  return { runs, removed, capped, ops, finalNewline: b.finalNewline, beforeFinalNewline: a.finalNewline };
}

function chunks(lines, first) {
  const out = [];
  let from = 0;
  while (from < lines.length) {
    let to = from, size = 0;
    while (to < lines.length && (size + lines[to].length + 1 <= 65536 || to === from)) size += lines[to++].length + 1;
    out.push({ line: first + to - 1, text: lines.slice(from, to).join('\n') + '\n' });
    if (to >= lines.length) break;
    // The next piece starts at the line holding the last 4,096 characters of this one.
    let back = to, tail = 0;
    while (back > from + 1 && tail < 4096) tail += lines[--back].length + 1;
    from = Math.max(back, from + 1);
  }
  return out;
}

// What the forbidden-pattern check reads for one changed entry: one string per added run, with the
// number of its last line. A file that is binary is read whole, byte for byte as latin1.
export function additions(root, entry) {
  if (!entry.after || entry.after.type !== 'blob') return [];
  const after = blobBytes(root, entry.after.oid);
  if (nonTextAt(after)) return chunks(after.toString('latin1').replace(/\n$/u, '').split('\n'), 1).map(c => ({ path: entry.path, ...c, binary: true }));
  let before = null;
  if (entry.before?.type === 'blob') {
    before = blobBytes(root, entry.before.oid);
    if (nonTextAt(before)) before = null;
  }
  const result = lineChanges(before, after);
  return result.runs.flatMap(run => chunks(run.lines, run.line).map(c => ({ path: entry.path, ...c })));
}

function stringsOf(bytes) {
  const found = [];
  for (const match of bytes.toString('latin1').matchAll(/[\x20-\x7e]{6,}/gu)) {
    found.push(match[0].slice(0, 120));
    if (found.length === 40) break;
  }
  return found;
}

const hunkHeader = (oldStart, oldCount, newStart, newCount) =>
  '@@ -' + (oldCount ? oldStart : oldStart - 1) + ',' + oldCount + ' +' + (newCount ? newStart : newStart - 1) + ',' + newCount + ' @@';

function hunks(ops) {
  const marks = [];
  let a = 1, b = 1;
  ops.forEach(([kind], i) => { marks.push({ kind, a, b, i }); if (kind !== '+') a++; if (kind !== '-') b++; });
  const spans = [];
  for (const mark of marks) {
    if (mark.kind === ' ') continue;
    const from = Math.max(0, mark.i - 3), to = Math.min(ops.length, mark.i + 4);
    if (spans.length && from <= spans.at(-1)[1]) spans.at(-1)[1] = Math.max(spans.at(-1)[1], to);
    else spans.push([from, to]);
  }
  return spans.map(([from, to]) => {
    const rows = ops.slice(from, to);
    const oldCount = rows.filter(r => r[0] !== '+').length, newCount = rows.filter(r => r[0] !== '-').length;
    const oldStart = marks[from].a, newStart = marks[from].b;
    return { header: hunkHeader(oldStart, oldCount, newStart, newCount), rows, oldStart, newStart };
  });
}

function head(entry) {
  const { path, before, after } = entry;
  const rows = ['diff --git a/' + path + ' b/' + path];
  if (before && after && before.mode !== after.mode) rows.push('old mode ' + before.mode, 'new mode ' + after.mode);
  if (!before) rows.push('new file mode ' + after.mode);
  if (!after) rows.push('deleted file mode ' + before.mode);
  return rows;
}

// What is known of each changed entry before it is rendered: its head rows and, for text, its line changes.
function prepared(root, entries) {
  const parts = [], binary = [];
  const shown = entries.map(entry => {
    const { path, before, after } = entry;
    const item = { entry, head: head(entry) };
    const kinds = { before: before?.type === 'blob', after: after?.type === 'blob' };
    if ((before && !kinds.before) || (after && !kinds.after)) {
      item.rows = [...item.head, 'Submodule ' + path + ' ' + (before?.oid.slice(0, 12) ?? '(none)') + '..' + (after?.oid.slice(0, 12) ?? '(none)')];
      return item;
    }
    const old = before ? blobBytes(root, before.oid) : null, next = after ? blobBytes(root, after.oid) : null;
    if ((old && nonTextAt(old)) || (next && nonTextAt(next))) {
      const side = bytes => bytes ? { bytes: bytes.length, sha256: sha(bytes) } : null;
      binary.push(path);
      parts.push({ path, before: side(old), after: side(next), strings: next ? stringsOf(next) : [] });
      const text = side => side ? side.bytes + ' bytes sha256:' + side.sha256.slice(0, 12) : 'none';
      item.rows = [...item.head, 'Binary content · ' + path + ' · before ' + text(side(old)) + ' · after ' + text(side(next))];
      return item;
    }
    if (!old && !next) { item.rows = item.head; return item; }
    if (!next) {
      const lines = splitLines(old, loose).lines;
      item.rows = [...item.head, '--- a/' + path, '+++ /dev/null', '@@ -' + (lines.length ? 1 : 0) + ',' + lines.length + ' +0,0 @@', ...lines.map(l => '-' + l)];
      item.changed = lines.length; item.deletedLines = lines;
      return item;
    }
    const result = lineChanges(old, next);
    item.result = result; item.next = next;
    item.added = result.runs.reduce((s, r) => s + r.lines.length, 0);
    item.removedCount = result.removed.reduce((s, r) => s + r.lines.length, 0);
    item.changed = item.added + item.removedCount;
    return item;
  });
  return { shown, parts, binary };
}

function coverageOf(root, base, tree, entries, partial, binary) {
  return {
    base: sealed(root, ['rev-parse', '--verify', base + '^{tree}']).toString().trim(), tree, entries: entries.length,
    digest: sha(JSON.stringify(entries.map(e => [e.path, e.before?.mode ?? null, e.before?.oid ?? null, e.after?.mode ?? null, e.after?.oid ?? null]))),
    partial: partial.sort(), binary: [...binary]
  };
}

// The diff the razbor reads is made here, from the stored contents. A file too large to show whole is
// shown in part and named in coverage.partial; nothing is cut without saying so.
export function renderChanges(root, base, tree, entries = changedEntries(root, base, tree)) {
  const { shown, parts, binary } = prepared(root, entries);
  const partial = [];
  const render = item => {
    if (item.rows) return item.rows;
    const { path, before } = item.entry;
    const rows = [...item.head];
    if (item.result.ops.every(op => op[0] === ' ')) return rows;
    rows.push(before ? '--- a/' + path : '--- /dev/null', '+++ b/' + path);
    if (item.partial) {
      rows.push('Partial · added ' + item.added + ' lines · removed ' + item.removedCount + ' lines · after sha256:' + sha(item.next).slice(0, 12));
      let left = PARTIAL_LINES;
      for (const run of item.result.runs) {
        if (left <= 0) break;
        const lines = run.lines.slice(0, left);
        left -= lines.length;
        rows.push('@@ +' + run.line + ',' + lines.length + ' @@', ...lines.map(l => '+' + l));
      }
      return rows;
    }
    for (const hunk of hunks(item.result.ops)) {
      rows.push(hunk.header);
      hunk.rows.forEach(([kind, text], i) => {
        rows.push(kind + text);
        if (i === hunk.rows.length - 1 && kind !== '-' && !item.result.finalNewline && kind === '+') rows.push('\\ No newline at end of file');
      });
    }
    return rows;
  };
  for (const item of shown) if (item.result && item.changed > FILE_LINE_LIMIT) item.partial = true;
  let text = () => shown.map(item => render(item).join('\n')).join('\n');
  const sizes = () => shown.reduce((s, item) => s + render(item).join('\n').length + 1, 0);
  if (sizes() > DIFF_CHAR_LIMIT) {
    for (const item of [...shown].filter(i => i.result).sort((x, y) => y.changed - x.changed)) {
      if (sizes() <= DIFF_CHAR_LIMIT) break;
      item.partial = true;
    }
  }
  for (const item of shown) if (item.partial) partial.push(item.entry.path);
  const diff = text();
  const coverage = coverageOf(root, base, tree, entries, partial, binary);
  return { diff: diff ? diff + '\n' : '', coverage, binary: parts };
}

// Slices of one hunk, each at most `budget` characters with its own header, so that the file's lines reach
// the auditor whole and in order however long the hunk is. A row longer than the budget is cut into pieces.
function hunkSlices(hunk, budget, noNewline) {
  const slices = [];
  let rows = [], size = 0, a = hunk.oldStart, b = hunk.newStart, startA = a, startB = b, oldCount = 0, newCount = 0;
  const close = () => {
    if (!rows.length) return;
    const lines = [hunkHeader(startA, oldCount, startB, newCount), ...rows];
    slices.push(lines);
    rows = []; size = 0; oldCount = 0; newCount = 0; startA = a; startB = b;
  };
  const limit = Math.max(budget - 200, 1000);
  const push = (kind, text) => {
    for (let at = 0; at < Math.max(text.length, 1); at += limit) {
      const piece = text.slice(at, at + limit), more = at + limit < text.length;
      if (size + piece.length + 2 > limit && rows.length) close();
      rows.push(kind + piece); size += piece.length + 2;
      if (more) { rows.push('\\ line continues in the next row'); size += 40; }
    }
  };
  hunk.rows.forEach(([kind, text], i) => {
    push(kind, text);
    if (kind !== '+') { a++; oldCount++; }
    if (kind !== '-') { b++; newCount++; }
    if (i === hunk.rows.length - 1 && noNewline && kind === '+') { rows.push('\\ No newline at end of file'); size += 30; }
  });
  close();
  return slices;
}

// The change a candidate makes, in parts that each fit `limit` characters. Nothing is left out: every row of
// every file is in some part, in order, and a part that starts inside a file repeats that file's head. The
// coverage describes the whole change and is the same for every part.
export function renderParts(root, base, tree, entries = changedEntries(root, base, tree), { limit = DIFF_CHAR_LIMIT } = {}) {
  const { shown, parts: binary, binary: names } = prepared(root, entries);
  const out = [];
  let rows = [], size = 0, files = new Set();
  const weigh = lines => lines.reduce((sum, line) => sum + line.length + 1, 0);
  const flush = () => {
    if (!rows.length) return;
    out.push({ diff: rows.join('\n') + '\n', paths: [...files] });
    rows = []; size = 0; files = new Set();
  };
  const add = (lines, path) => { rows.push(...lines); size += weigh(lines); files.add(path); };
  for (const item of shown) {
    const path = item.entry.path;
    let head, hunk, noNewline = false;
    if (item.deletedLines) {
      head = [...item.head, '--- a/' + path, '+++ /dev/null'];
      hunk = { rows: item.deletedLines.map(line => ['-', line]), oldStart: 1, newStart: 1 };
    } else if (item.result && !item.result.ops.every(op => op[0] === ' ')) {
      head = [...item.head, item.entry.before ? '--- a/' + path : '--- /dev/null', '+++ b/' + path];
      noNewline = !item.result.finalNewline;
    } else {
      // Binary, submodule and mode-only entries are short rows.
      const lines = (item.rows ?? item.head).map(row => row.slice(0, limit - 2));
      if (size + weigh(lines) > limit) flush();
      add(lines, path);
      continue;
    }
    const budget = limit - weigh(head) - 1;
    let open = false;
    const slices = hunk ? hunkSlices(hunk, budget, false) : hunks(item.result.ops).flatMap(each => hunkSlices(each, budget, noNewline));
    for (const slice of slices) {
      if (size + weigh(slice) + (open ? 0 : weigh(head)) > limit) { flush(); open = false; }
      if (!open) { add(head, path); open = true; }
      add(slice, path);
    }
  }
  flush();
  const coverage = coverageOf(root, base, tree, entries, [], names);
  const total = out.length;
  return { parts: out.map((part, index) => ({ ...part, index: index + 1, total })), coverage, binary };
}
