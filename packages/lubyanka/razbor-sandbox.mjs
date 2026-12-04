import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, chmodSync, closeSync, constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { identify } from './native-runtime.mjs';

const supported = ['codex', 'claude'];
function requireSandbox() {
  if (process.platform !== 'darwin') throw Error('이 호스트에서는 감사 CLI의 파일 격리를 검증할 수 없습니다.');
  accessSync('/usr/bin/sandbox-exec', constants.X_OK);
}

function digest(path) {
  const hash = createHash('sha256'), buf = Buffer.allocUnsafe(256 * 1024);
  const fd = openSync(path, 'r');
  try {
    let n;
    while ((n = readSync(fd, buf)) > 0) hash.update(buf.subarray(0, n));
  } finally { closeSync(fd); }
  return 'sha256:' + hash.digest('hex');
}

function installed(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const command = join(directory, name);
    if (!existsSync(command)) continue;
    const path = realpathSync(command);
    accessSync(path, constants.X_OK);
    const fd = openSync(path, 'r'), head = Buffer.alloc(128);
    try { readSync(fd, head); } finally { closeSync(fd); }
    if (head.toString().startsWith('#!/usr/bin/env node\n'))
      return {path, node:realpathSync(process.execPath)};
    if (head.toString().startsWith('#!')) {
      // The app's PATH launcher delegates to this signed native executable.
      const binary = join(dirname(path), '../CodexCLI.app/Contents/MacOS/codex');
      if (name === 'codex' && existsSync(binary)) return {path:realpathSync(binary)};
      throw Error('감사 CLI의 실제 실행 파일을 확인할 수 없습니다 · '+name);
    }
    return {path};
  }
}

// Registration seals the executable bytes selected by the host, including any Node interpreter.
export function sealAuditProviders() {
  requireSandbox();
  const providers = {};
  for (const name of supported) {
    const cli = installed(name);
    if (cli) providers[name] = {sha256:digest(cli.path), ...(cli.node && {node:digest(cli.node)})};
  }
  if (!Object.keys(providers).length) throw Error('등록할 감사 CLI를 찾을 수 없습니다.');
  return providers;
}

function bindCredential(provider, home) {
  const codex = provider === 'codex';
  const source = join((codex ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) ||
    join(homedir(),codex ? '.codex' : '.claude'),codex ? 'auth.json' : '.credentials.json');
  if (!existsSync(source)) return;
  if (!lstatSync(source).isFile()) throw Error('감사 CLI 인증 경로에 일반 파일이 필요합니다.');
  const file = realpathSync(source);
  symlinkSync(file, join(home, basename(file)));
  return file;
}

function stage(source, target, expected, native) {
  // Keep the inode of signed native executables. macOS may refuse to launch a copied app executable.
  if (native) {
    try { linkSync(source,target); }
    catch (error) { if (!['EXDEV','EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error; }
  }
  if (!existsSync(target)) {
    copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    chmodSync(target, 0o500);
  }
  if (digest(target) !== expected) throw Error('등록한 감사 CLI의 지문이 변경됐습니다. native로 다시 등록하세요.');
  return target;
}

export function confined(provider, args, options, config) {
  requireSandbox();
  try { identify(config.image); }
  catch (error) {
    if (error.code === 'RUNTIME_CHANGED') throw Object.assign(
      Error('감사 실행기 지문이 변경됐습니다. 기존 공개키·감사 설정을 유지하고 image를 native로 지정해 razbor configure를 다시 실행하세요.'), {code:error.code});
    throw error;
  }
  const pin = config.providers?.[provider];
  if (!supported.includes(provider) || !pin) {
    if (supported.includes(provider) && config.providers && !installed(provider)) return {error:Object.assign(Error('감사 CLI 없음'),{code:'ENOENT'})};
    throw Error('감사 CLI 지문이 없습니다. native로 다시 등록하세요.');
  }
  const cli = installed(provider);
  if (!cli) return {error:Object.assign(Error('감사 CLI 없음'),{code:'ENOENT'})};
  const stageDir = realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-audit-cli-')));
  try {
    const entry = stage(cli.path, join(stageDir,provider), pin.sha256, !cli.node);
    if (Boolean(cli.node) !== Boolean(pin.node)) throw Error('등록한 감사 CLI 형식이 변경됐습니다.');
    const executable = cli.node ? stage(cli.node,join(stageDir,'node'),pin.node,true) : entry;
    const home = join(stageDir,'home'), scratch = join(stageDir,'scratch');
    mkdirSync(home,{mode:0o700}); mkdirSync(scratch,{mode:0o700});
    const credential = bindCredential(provider,home);
    const reads=[entry, executable, '/dev/null', '/dev/urandom', '/dev/random','/private/etc/hosts',
      '/private/var/run/resolv.conf','/private/etc/ssl/cert.pem', ...(credential ? [credential] : [])];
    const directories=[home,scratch,options.cwd];
    const parents=new Set();
    for (const path of [...reads,...directories]) {
      for (let parent=dirname(path); !parents.has(parent); parent=dirname(parent)) parents.add(parent);
    }
    const select=(kind,paths)=>paths.map(path=>'('+kind+' '+JSON.stringify(path)+')').join(' ');
    const profile='(version 1)(deny default)(import "system.sb")(system-network)'+
      '(allow network-outbound (literal "/private/var/run/mDNSResponder") (remote tcp "*:443"))(allow sysctl-read)(deny process-fork)'+
      '(allow process-exec '+select('literal',[executable])+')(allow file-read-metadata '+select('literal',[...parents])+')'+
      '(allow file-map-executable '+select('literal',[executable])+')(allow file-read* '+select('literal',reads)+' '+select('subpath',directories)+')'+
      '(allow file-write* '+select('subpath',directories)+')(deny signal)(allow signal (target same-sandbox))';
    const env={PATH:'/usr/bin:/bin',HOME:home,TMPDIR:scratch,CLAUDE_CODE_TMPDIR:scratch,DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1'};
    env[provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = home;
    if (provider === 'codex') env.CODEX_CA_CERTIFICATE='/private/etc/ssl/cert.pem';
    for (const key of provider === 'codex' ? ['OPENAI_API_KEY','CODEX_API_KEY'] : ['ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN']) {
      if (process.env[key]) env[key]=process.env[key];
    }
    return spawnSync('/usr/bin/sandbox-exec',['-p',profile,executable,...(cli.node ? [entry] : []),...args],{...options,env});
  } finally { rmSync(stageDir,{recursive:true,force:true}); }
}
