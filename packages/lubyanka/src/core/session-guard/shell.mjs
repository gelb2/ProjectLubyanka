import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve, sep } from 'node:path';

// Splits a shell command into the pieces that run: words with quotes resolved, and the operator after each piece
// (null for the last one). Comments and here-document bodies are skipped.
export function segments(command) {
  const text = String(command ?? ''), out = [], pending = [];
  let words = [], word = '', has = false, quote = null, raw = '';
  const flush = () => { if (has) words.push(word); word = ''; has = false; };
  const end = op => { flush(); if (words.length) out.push({ words, raw: raw.trim(), op }); words = []; raw = ''; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      raw += ch;
      if (ch === quote) quote = null;
      else if (quote === '"' && ch === '\\' && i + 1 < text.length) { word += text[++i]; raw += text[i]; }
      else word += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) { word += text[++i]; has = true; raw += ch + text[i]; continue; }
    if (ch === "'" || ch === '"') { quote = ch; has = true; raw += ch; continue; }
    if (ch === '#' && !has) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
    if (ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      const mark = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()]+))/u.exec(text.slice(i));
      if (mark) { pending.push({ word: mark[2] ?? mark[3] ?? mark[4], dash: mark[1] === '-' }); flush(); i += mark[0].length - 1; continue; }
    }
    if (ch === '\n') {
      end(';');
      for (const doc of pending.splice(0)) {
        let at = i + 1;
        while (at < text.length) {
          const stop = text.indexOf('\n', at), line = text.slice(at, stop < 0 ? text.length : stop);
          at = stop < 0 ? text.length : stop + 1;
          if ((doc.dash ? line.replace(/^\t+/u, '') : line) === doc.word) break;
        }
        i = at - 1;
      }
      continue;
    }
    if (ch === '&' && text[i + 1] === '&') { end('&&'); i++; continue; }
    if (ch === '|' && text[i + 1] === '|') { end('||'); i++; continue; }
    if (ch === '|') { end('|'); continue; }
    if (ch === ';') { end(';'); continue; }
    if (ch === '&' && text[i - 1] !== '>' && text[i + 1] !== '>') { end('&'); continue; }
    if (ch === '(' || ch === ')') { flush(); raw += ' '; continue; }
    if (/\s/u.test(ch)) { flush(); raw += ch; continue; }
    word += ch; has = true; raw += ch;
  }
  end(null);
  if (out.length && out.at(-1).op === ';') out.at(-1).op = null;
  return out;
}

const assignment = /^[A-Za-z_]\w*=/u;
const inertPrograms = new Set(['echo', 'printf', 'cat', 'grep', 'rg']);
const gitValueOptions = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);

function place(base, path) {
  if (base === null || base === undefined) return null;
  if (path === undefined) return base;
  if (/[$`]/u.test(path)) return null;
  const home = path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path;
  return resolve(base, home);
}

// Drops what only wraps a command: assignments, env, command, time, sudo, nohup, timeout, nice, xargs.
function unwrap(input) {
  const words = [...input];
  while (words.length) {
    const first = words[0];
    if (assignment.test(first)) words.shift();
    else if (['env', 'command', 'time', 'sudo', 'nohup'].includes(first)) { words.shift(); while (words.length && (words[0].startsWith('-') || assignment.test(words[0]))) words.shift(); }
    else if (first === 'timeout') {
      words.shift();
      while (words.length && words[0].startsWith('-')) words.shift();
      if (words.length && /^\d+(?:\.\d+)?[smhd]?$/u.test(words[0])) words.shift();
    } else if (first === 'nice') {
      words.shift();
      if (words[0] === '-n') words.splice(0, 2); else if (words[0]?.startsWith('-')) words.shift();
    } else if (first === 'xargs') {
      words.shift();
      while (words.length && words[0].startsWith('-')) words.splice(0, ['-n', '-I', '-P', '-L', '-s'].includes(words[0]) ? 2 : 1);
    } else break;
  }
  return words;
}

// The commands of one Bash call: { program, words, git?, sub?, args?, dir, raw, op, rest, orFollowed, inert }.
// `dir` is where the command runs (a null dir is unknown); git's -C and a `cd` earlier in the line move it.
// `op` follows the command and `rest` holds the pieces after it: only a last command speaks for the call's result.
export function actions(command, cwd) {
  const result = [], pieces = segments(command);
  let dir = cwd ?? null;
  pieces.forEach((segment, index) => {
    const words = unwrap(segment.words);
    if (!words.length) return;
    if (words[0] === 'cd') { dir = place(dir, words[1]); return; }
    const action = { program: basename(words[0]), words, dir, raw: segment.raw, op: segment.op, rest: pieces.slice(index + 1),
      orFollowed: segment.op === '||', inert: inertPrograms.has(basename(words[0])) };
    if (action.program === 'git') {
      let i = 1, where = dir;
      for (; i < words.length; i++) {
        const word = words[i];
        if (!word.startsWith('-')) break;
        const [name, inline] = word.startsWith('--') && word.includes('=') ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)] : [word, undefined];
        let value = inline;
        if (inline === undefined && gitValueOptions.has(name)) value = words[++i];
        if (name === '-C') where = place(where, value);
        else if (name === '--work-tree') where = place(where, value);
        else if (name === '--git-dir') where = place(where, value?.replace(/[\\/]\.git$/u, '') ?? value);
      }
      action.sub = words[i];
      action.args = words.slice(i + 1);
      action.dir = where;
    }
    result.push(action);
  });
  return result;
}

// Whether a path is inside the repository: its main folder or any of its working trees.
export function sameRepo(dir, ctx) {
  if (!ctx?.trees) return true;
  if (dir === null || dir === undefined) return false;
  let real = dir;
  try { real = realpathSync(dir); } catch { /* a path that does not exist is compared as written */ }
  return ctx.trees.some(tree => real === tree || real.startsWith(tree + sep));
}

// A gh command that names another repository with -R/--repo is no command of this one.
function ghHere(action, ctx) {
  if (!ctx?.repoName) return true;
  const words = action.words;
  for (let i = 0; i < words.length; i++) {
    const inline = /^(?:--repo=|-R=?)(.+)$/u.exec(words[i]);
    const named = inline ? inline[1] : ['-R', '--repo'].includes(words[i]) ? words[i + 1] : undefined;
    if (named !== undefined) return named.toLowerCase() === ctx.repoName.toLowerCase();
  }
  return true;
}

// The commands of the successful Bash calls of a turn, each with the call it came from.
export function turnActions(toolUses, ctx) {
  const result = [];
  for (const use of toolUses ?? []) {
    if (use.name !== 'Bash' || typeof use.input?.command !== 'string' || !use.result || use.result.isError) continue;
    for (const action of actions(use.input.command, ctx?.cwd ?? ctx?.root ?? null)) result.push({ ...action, use });
  }
  return result;
}

const git = (action, name) => action.program === 'git' && action.sub === name && !action.inert;
const flag = (action, ...names) => action.args.some(arg => names.includes(arg));

// A real, finished `git push` of this repository. Lines the remote prints with `remote:` are not Git's own verdict.
export function isPush(action, ctx) {
  const text = (action.use?.result?.text ?? '').split('\n').filter(line => !line.startsWith('remote:')).join('\n');
  return git(action, 'push') && !flag(action, '--dry-run', '-n') && !action.orFollowed && sameRepo(action.dir, ctx) && !/rejected|error:|fatal:/iu.test(text);
}
export const isGit = (action, name, ctx) => git(action, name) && !action.orFollowed && sameRepo(action.dir, ctx);
export function isMerge(action, ctx) {
  return isGit(action, 'merge', ctx) && !flag(action, '--abort', '--quit', '--continue', '--dry-run') && action.args.some(arg => !arg.startsWith('-')) ||
    action.program === 'gh' && !action.orFollowed && action.words[1] === 'pr' && action.words[2] === 'merge' && !action.words.includes('--help') && ghHere(action, ctx);
}
const deployWord = /^(?:.*\/)?(?:deploy|release|ship)(?:\.(?:sh|mjs|cjs|js|ts|py|rb)|:[\w-]+)?$/u;
const deployTools = new Set(['vercel', 'netlify', 'firebase', 'fly', 'flyctl', 'wrangler']);
// Programs that read, list, move or search files: a deploy or test word they get is a name, not something they run.
const fileTools = new Set(['ls', 'mkdir', 'head', 'tail', 'cat', 'rm', 'cp', 'mv', 'code', 'open', 'less', 'vi', 'vim', 'nano', 'touch', 'stat', 'file',
  'grep', 'rg', 'find', 'echo', 'printf', 'wc', 'sed', 'awk', 'chmod', 'git', 'curl', 'wget', 'diff', 'tar', 'zip', 'ln', 'du', 'tree',
  'test', '[', 'pushd', 'popd', 'rmdir', 'realpath', 'shellcheck', 'scp', 'rsync', 'bat', 'nl', 'readlink', 'basename', 'dirname', 'man', 'which', 'type', 'whereis']);
const operands = action => action.words.slice(1).filter(word => !word.startsWith('-'));

// A deploy word counts as the program, as the script after `run`, as the script a program runs (not one it only checks),
// or as the one word after a program that is no file tool (`make release`); never as the name a file tool gets.
export function isDeploy(action, ctx) {
  if (action.inert || action.orFollowed || action.program === 'git') return false;
  const [first, second, third] = action.words;
  if (action.program === 'gh') return second === 'release' && third === 'create' && ghHere(action, ctx);
  if (deployTools.has(action.program)) return action.words.includes('--prod') || second === 'deploy';
  if (deployWord.test(first)) return true;
  if (fileTools.has(action.program)) return false;
  if (second === 'run' && deployWord.test(third ?? '')) return true;
  const script = operands(action)[0];
  const checking = action.words.some(word => ['-n', '--check', '-c', '--dry-run'].includes(word));
  if (!checking && script !== undefined && (script.startsWith('./') || /\.\w+$/u.test(script)) && deployWord.test(script)) return true;
  return deployWord.test(second ?? '');
}
export function isDeployStatus(action, ctx) {
  if (action.inert || action.orFollowed) return false;
  if (action.program === 'vercel') return ['inspect', 'ls', 'list'].includes(action.words[1]);
  if (action.program === 'gh') return ghHere(action, ctx) && ((action.words[1] === 'run' && ['view', 'watch'].includes(action.words[2])) ||
    (action.words[1] === 'api' && action.words.some(word => /deployments/u.test(word))));
  return false;
}
export const isFetch = action => !action.inert && !action.orFollowed && ['curl', 'wget'].includes(action.program) && action.words.some(word => /^https?:\/\//iu.test(word));

// A failure is a summary line with a number above zero, not the word in a test's name.
const bad = /# fail [1-9]\d*|\b[1-9]\d* failed\b|\b[1-9]\d* failing\b|Tests:.*\b[1-9]\d* failed|test result: FAILED|TEST FAILED|^FAIL\t|\b[1-9]\d* failures\b/mu;
const passed = text => /# fail 0\b/u.test(text) || /\b0 failures\b/u.test(text) || /TEST SUCCEEDED/u.test(text) || /^ok\s*\t/mu.test(text) || /\b0 failing\b/u.test(text) || /\d+ passed/u.test(text) || /Tests:\s+\d+ passed/u.test(text) || /test result: ok/u.test(text);

// A test run has a strong shape (a program named for tests, `test` as the subcommand, `run test`, node --test, -m <runner>),
// a weak one (`test` somewhere in the arguments of a program that is no file tool), or none.
function runsTests(action) {
  if (action.program === 'node') return action.words.includes('--test') ? 'strong' : false;
  if (action.program !== 'test' && action.program !== '[' && /test/iu.test(action.program)) return 'strong';
  if (fileTools.has(action.program)) return false;
  const [, second, third] = action.words, module = action.words[action.words.indexOf('-m') + 1];
  if (second === 'test' || (second === 'run' && third === 'test') || (action.words.includes('-m') && /test/iu.test(module ?? ''))) return 'strong';
  return action.words.slice(1).some(word => /test/iu.test(basename(word))) ? 'weak' : false;
}

// A test run is evidence when the call's output shows a passing summary and no failure mark anywhere, wherever
// the command stands in the line. Without a summary it counts only as the last command, not followed by ||, & or ;.
export function isTest(action) {
  const shape = action.inert ? false : runsTests(action);
  if (!shape) return false;
  const text = action.use?.result?.text ?? '';
  if (bad.test(text)) return false;
  if (passed(text)) return true;
  return shape === 'strong' && !action.orFollowed && action.op === null;
}
