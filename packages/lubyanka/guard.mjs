#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { gitText } from './src/core/shared/lab.mjs';
import { onEvent } from './src/core/session-guard/guard.mjs';

// `node guard.mjs hook [<Git 루트>]` reads one Claude Code hook event from standard input and prints the answer.
function run() {
  if (process.argv[2] !== 'hook') { process.stderr.write('사용법: node guard.mjs hook [<Git 루트>]\n'); return {}; }
  const event = JSON.parse(readFileSync(0, 'utf8'));
  const root = process.argv[3] ?? gitText(event.cwd, ['rev-parse', '--show-toplevel']);
  return onEvent(event, root);
}

let answer = {};
try { answer = run(); } catch (error) { process.stderr.write(`세션 감시 오류로 막지 않는다: ${String(error?.message ?? error).split('\n')[0]}\n`); }
console.log(JSON.stringify(answer));
process.exitCode = 0;
