import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { identify } from '../../native-runtime.mjs';
import { refusal, SAME } from '../../src/core/shared/refusal.mjs';

const supported = ['codex', 'claude'];
function requireSandbox() {
  if (process.platform !== 'darwin') throw refusal('RAZBOR-ADAPTER-PLATFORM', 'ENVIRONMENT', '이 호스트에서는 감사 CLI의 파일 격리를 검증할 수 없습니다.', { plain: true, cause: 'macOS가 아닌 호스트입니다.', next: 'macOS 호스트에서 같은 명령을 다시 실행하세요.' });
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

const appFiles = ['Info.plist','_CodeSignature/CodeResources','embedded.provisionprofile'];

function npmCodex(launcher) {
  const root = dirname(dirname(launcher)), manifest = join(root,'package.json');
  if (!existsSync(manifest)) return;
  const pkg = JSON.parse(readFileSync(manifest,'utf8'));
  if (pkg.name !== '@openai/codex') return;
  const declared = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.codex;
  if (!declared || realpathSync(join(root,declared)) !== launcher) throw refusal('RAZBOR-ADAPTER-NPM-LAUNCHER', 'ENVIRONMENT', 'Codex npm 실행 경로 불일치', { plain: true, cause: 'codex의 npm 패키지가 선언한 실행 경로가 PATH의 codex와 다릅니다.', next: '@openai/codex를 다시 설치한 뒤 같은 명령을 다시 실행하세요.' });
  const arch = {arm64:'aarch64',x64:'x86_64'}[process.arch];
  const name = '@openai/codex-darwin-'+process.arch;
  if (!arch || !Object.hasOwn(pkg.optionalDependencies ?? {},name)) throw refusal('RAZBOR-ADAPTER-NPM-DEPENDENCY', 'ENVIRONMENT', 'Codex npm 플랫폼 의존성 누락', { plain: true, cause: 'codex의 npm 패키지에 이 플랫폼의 선택 의존성이 없습니다.', next: '@openai/codex를 다시 설치한 뒤 같은 명령을 다시 실행하세요.' });
  let vendor = join(root,'vendor');
  try {
    const manifest = createRequire(launcher).resolve(name+'/package.json');
    const platform = JSON.parse(readFileSync(manifest,'utf8'));
    if (!platform.os?.includes('darwin') || !platform.cpu?.includes(process.arch) ||
        ![name,'@openai/codex'].includes(platform.name)) throw refusal('RAZBOR-ADAPTER-NPM-PLATFORM', 'ENVIRONMENT', 'Codex npm 플랫폼 패키지 불일치', { plain: true, cause: '플랫폼 패키지의 os·cpu·이름이 이 호스트와 맞지 않습니다.', next: '@openai/codex를 다시 설치한 뒤 같은 명령을 다시 실행하세요.' });
    vendor = join(dirname(manifest),'vendor');
  } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  const path = join(vendor,arch+'-apple-darwin','bin','codex');
  if (!existsSync(path)) throw refusal('RAZBOR-ADAPTER-NPM-BINARY', 'ENVIRONMENT', `Codex npm 플랫폼 실행 파일 누락 · ${name}`, { plain: true, cause: '플랫폼 패키지에 codex 실행 파일이 없습니다.', next: '@openai/codex를 다시 설치한 뒤 같은 명령을 다시 실행하세요.' });
  return {kind:'npm',path:realpathSync(path),launcher};
}

function installed(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    const command = join(directory, name);
    if (!existsSync(command)) continue;
    const path = realpathSync(command);
    accessSync(path, constants.X_OK);
    const fd = openSync(path, 'r'), head = Buffer.alloc(128);
    try { readSync(fd, head); } finally { closeSync(fd); }
    if (head.toString().startsWith('#!/usr/bin/env node\n')) {
      const npm = name === 'codex' ? npmCodex(path) : undefined;
      return npm ?? {kind:'node-wrapper',path,node:realpathSync(process.execPath)};
    }
    if (head.toString().startsWith('#!')) {
      const contents = join(dirname(path), '../CodexCLI.app/Contents');
      const binary = join(contents,'MacOS/codex');
      if (name === 'codex' && existsSync(binary)) return {kind:'app',path:realpathSync(binary),contents,launcher:path};
      throw refusal('RAZBOR-ADAPTER-REAL-BINARY', 'ENVIRONMENT', `감사 CLI의 실제 실행 파일을 확인할 수 없습니다 · ${name}`, { plain: true, cause: '스크립트 래퍼이고 알려진 앱 번들도 없습니다.', next: `${name} 명령을 공식 설치 방법으로 다시 설치해 실제 실행 파일이 PATH에서 보이게 한 뒤 같은 명령을 다시 실행하세요.` });
    }
    if (path.endsWith('.app/Contents/MacOS/'+name)) return {kind:'app',path,contents:dirname(dirname(path))};
    return {kind:'native',path};
  }
}

export function sealAuditProviders() {
  requireSandbox();
  const providers = {};
  for (const name of supported) {
    const cli = installed(name);
    if (!cli) continue;
    const pin = {kind:cli.kind,path:cli.path,sha256:digest(cli.path)};
    if (cli.node) Object.assign(pin,{nodePath:cli.node,node:digest(cli.node)});
    if (cli.launcher) pin.launcher = {path:cli.launcher,sha256:digest(cli.launcher)};
    if (cli.contents) pin.files = Object.fromEntries(appFiles.filter(file=>existsSync(join(cli.contents,file)))
      .map(file=>[file,digest(join(cli.contents,file))]));
    providers[name] = pin;
  }
  if (!Object.keys(providers).length) throw refusal('RAZBOR-ADAPTER-NO-CLI', 'ENVIRONMENT', '등록할 감사 CLI를 찾을 수 없습니다.', { plain: true, cause: 'PATH에 claude도 codex도 없습니다.', next: 'claude나 codex 명령을 설치해 PATH에 둔 뒤 razbor configure를 다시 실행하세요.' });
  return providers;
}

function bindCredential(provider, home) {
  const codex = provider === 'codex';
  const source = join((codex ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) ||
    join(homedir(),codex ? '.codex' : '.claude'),codex ? 'auth.json' : '.credentials.json');
  if (!existsSync(source)) return;
  if (!lstatSync(source).isFile()) throw refusal('RAZBOR-ADAPTER-CREDENTIAL', 'ENVIRONMENT', '감사 CLI 인증 경로에 일반 파일이 필요합니다.', { plain: true, cause: '인증 파일이 일반 파일이 아닙니다(링크·디렉터리).', next: '인증 파일(auth.json 또는 .credentials.json)을 링크가 아닌 일반 파일로 바꾼 뒤 같은 명령을 다시 실행하세요.' });
  const file = realpathSync(source);
  symlinkSync(file, join(home, basename(file)));
  return file;
}

function stage(source, target, expected, mode=0o500) {
  mkdirSync(dirname(target),{recursive:true,mode:0o700});
  copyFileSync(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  chmodSync(target,mode);
  if (digest(target) !== expected) throw refusal('RAZBOR-ADAPTER-STAGE-DIGEST', 'INTEGRITY', '등록한 감사 CLI의 지문이 변경됐습니다. native로 다시 등록하세요.', { plain: true, cause: '복사한 감사 CLI의 지문이 등록한 값과 다릅니다.', next: 'image를 native로 지정해 razbor configure를 다시 실행해 감사 CLI를 등록하세요.' });
  return target;
}

export function confined(provider, args, options, config) {
  requireSandbox();
  try { identify(config.image); }
  catch (error) {
    if (error.code === 'RUNTIME_CHANGED') throw Object.assign(
      refusal('RAZBOR-ADAPTER-RUNTIME-CHANGED', 'INTEGRITY', '감사 실행기 지문이 변경됐습니다.', { plain: true, cause: SAME, next: '기존 공개키·감사 설정을 유지하고 image를 native로 지정해 razbor configure를 다시 실행하세요.' }), {code:error.code});
    throw error;
  }
  const pin = config.providers?.[provider];
  if (!supported.includes(provider) || !pin) {
    if (supported.includes(provider) && config.providers && !installed(provider)) return {error:Object.assign(refusal('RAZBOR-ADAPTER-CLI-ABSENT', 'ENVIRONMENT', '감사 CLI 없음', { plain: true, cause: `${provider} 명령이 PATH에 없습니다.`, next: `${provider} 명령을 설치한 뒤 같은 명령을 다시 실행하세요.` }),{code:'ENOENT'})};
    throw refusal('RAZBOR-ADAPTER-NO-PIN', 'INTEGRITY', '감사 CLI 지문이 없습니다. native로 다시 등록하세요.', { plain: true, cause: '감사 설정에 이 제공자의 지문 등록이 없습니다.', next: 'image를 native로 지정해 razbor configure를 다시 실행해 감사 CLI를 등록하세요.' });
  }
  const cli = installed(provider);
  if (!cli) return {error:Object.assign(refusal('RAZBOR-ADAPTER-CLI-GONE', 'ENVIRONMENT', '감사 CLI 없음', { plain: true, cause: `${provider} 명령이 PATH에 없습니다.`, next: `${provider} 명령을 설치한 뒤 같은 명령을 다시 실행하세요.` }),{code:'ENOENT'})};
  const stageDir = realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-audit-cli-')));
  try {
    if (pin.kind !== cli.kind || pin.path !== cli.path || pin.nodePath !== cli.node ||
        pin.launcher?.path !== cli.launcher || (cli.launcher && digest(cli.launcher)!==pin.launcher.sha256))
      throw refusal('RAZBOR-ADAPTER-PIN-CHANGED', 'INTEGRITY', '등록한 감사 CLI 경로 또는 지문이 변경됐습니다. native로 다시 등록하세요.', { plain: true, cause: '지금 PATH의 감사 CLI가 등록한 경로·종류·지문과 다릅니다.', next: 'image를 native로 지정해 razbor configure를 다시 실행해 감사 CLI를 등록하세요.' });
    // Copy the checked bytes into a private directory outside the writable workspace.
    // A signed macOS bundle needs its own Info.plist, resource signature and provisioning profile.
    const contents = cli.contents && join(stageDir,basename(dirname(cli.contents)),'Contents');
    const metadata = contents ? appFiles.filter(file=>pin.files?.[file]).map(file=>
      stage(join(cli.contents,file),join(contents,file),pin.files[file],0o400)) : [];
    const entry = stage(cli.path,contents ? join(contents,'MacOS',basename(cli.path)) : join(stageDir,provider),pin.sha256);
    const executable = cli.node ? stage(cli.node,join(stageDir,'node'),pin.node) : entry;
    const home = join(stageDir,'home'), scratch = join(stageDir,'scratch');
    mkdirSync(home,{mode:0o700}); mkdirSync(scratch,{mode:0o700});
    const credential = bindCredential(provider,home);
    const reads=[entry, executable, ...metadata, '/dev/null', '/dev/urandom', '/dev/random','/private/etc/hosts',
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
