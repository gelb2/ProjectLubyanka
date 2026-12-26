import { spawnSync } from 'node:child_process';
import { devNull } from 'node:os';
import { refusal, SAME } from './refusal.mjs';
const reportDefect = '패키지 결함입니다. 이 문구와 실행한 명령을 함께 보고하세요.';

// Every Git call of the package passes through runGit. How it runs follows from the subcommand, not
// from the caller: a sealed call reads neither the user's nor the system's configuration, and the
// environment of every call is rebuilt from a fixed list.
const SEALED = ['cat-file','check-ref-format','diff','diff-tree','for-each-ref','hash-object','log','ls-tree','merge-base',
  'read-tree','rev-list','rev-parse','show','show-ref','symbolic-ref','update-index','update-ref','write-tree'];
const USER = ['commit-tree','config','ls-remote','merge','merge-tree','remote','status','switch','worktree'];

const USER_KEEP = ['GIT_CONFIG_GLOBAL','GIT_CONFIG_SYSTEM','GIT_CONFIG_NOSYSTEM','GIT_ASKPASS','GIT_SSH','GIT_SSH_COMMAND','GIT_TERMINAL_PROMPT',
  // The identity a host supplies through the environment is what a package-made commit carries.
  'GIT_AUTHOR_NAME','GIT_AUTHOR_EMAIL','GIT_AUTHOR_DATE','GIT_COMMITTER_NAME','GIT_COMMITTER_EMAIL','GIT_COMMITTER_DATE'];
const HOOK_KEEP = ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_PREFIX','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_QUARANTINE_PATH'];
const FIXED_CONFIG = ['color.ui=false','color.diff=false','core.quotePath=true','core.pager=cat','log.showSignature=false','diff.renames=false',
  'diff.ignoreSubmodules=none','diff.relative=false','diff.noprefix=false','diff.mnemonicPrefix=false','i18n.logOutputEncoding=UTF-8'];
const maxBuffer = 64 * 1024 * 1024;

let hook;
// The entry point of a Git hook calls this once, before any other Git call. Only then do the variables
// Git passed to the hook stay in the environment.
export function hookContext() {
  hook = Object.fromEntries(HOOK_KEEP.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
}

export function subcommandOf(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-C' || arg === '-c' || arg === '--git-dir' || arg === '--work-tree' || arg === '--namespace') i++;
    else if (!arg.startsWith('-')) return arg;
  }
  throw refusal('GIT-NO-SUBCOMMAND', 'INTERNAL', 'Git 하위 명령이 없습니다.', { cause: SAME, next: reportDefect });
}

export function gitMode(name) {
  if (SEALED.includes(name)) return 'sealed';
  if (USER.includes(name)) return 'user';
  throw refusal('GIT-MODE-UNKNOWN', 'INTERNAL', `Git 하위 명령의 실행 환경이 정해지지 않았습니다 · ${name}`, { cause: SAME, next: reportDefect });
}

let safeDirectories;
function safeDirectoriesOf(root) {
  if (!safeDirectories) {
    const run = spawnSync('git', ['config', '--get-all', 'safe.directory'], { cwd: root, env: environment('user'), maxBuffer });
    safeDirectories = run.status === 0 ? run.stdout.toString().split('\n').filter(Boolean) : [];
  }
  return safeDirectories;
}

export function environment(mode, options = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value;
  for (const key of Object.keys(hook ?? {})) env[key] = hook[key];
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_GRAFT_FILE = devNull;
  env.GIT_PAGER = 'cat';
  if (mode === 'sealed') {
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_SYSTEM: devNull, GIT_CONFIG_GLOBAL: devNull,
      GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
  } else {
    for (const key of Object.keys(process.env)) {
      if (USER_KEEP.includes(key) || key.startsWith('GIT_SSL_') || key.startsWith('GIT_HTTP_')) env[key] = process.env[key];
    }
  }
  if (options.index) env.GIT_INDEX_FILE = options.index;
  return env;
}

export function runGit(root, args, options = {}) {
  const mode = gitMode(subcommandOf(args));
  const config = [...FIXED_CONFIG, ...(mode === 'sealed' ? ['core.attributesFile=' + devNull] : [])];
  if (mode === 'sealed' && root) for (const value of safeDirectoriesOf(root)) config.push('safe.directory=' + value);
  const full = ['-C', root, ...config.flatMap(value => ['-c', value]), ...args];
  const result = spawnSync('git', full, { cwd: root, maxBuffer, timeout: options.timeout ?? 120_000,
    env: environment(mode, options), input: options.input });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
