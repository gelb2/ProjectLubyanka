import {AsyncLocalStorage} from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync,closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const maxBuffer = 64 * 1024 * 1024;

export const executionContext=new AsyncLocalStorage();

// Set by the task controller before launching its isolated children.
export function checkCancellation() {
  const path=executionContext.getStore()?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE;
  if (!path) return;
  let body;
  try { body=readFileSync(path,'utf8'); }
  catch (error) { if (error.code==='ENOENT') return; throw error; }
  const receipt=JSON.parse(body);
  if (receipt.status!=='cancelled') throw Error('취소 영수증 형식 오류');
  throw Object.assign(Error('사용자가 취소한 과업입니다.'),{code:'CANCELLED',receipt});
}

export function containerLabels() {
  const context=executionContext.getStore();
  const owner=context?.owner ?? process.env.LUBYANKA_CONTAINER_OWNER;
  const marker=context?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE;
  if (owner && marker) writeFileSync(marker+'.containers','',{flag:'a',mode:0o600});
  return owner ? ['--label','lubyanka.task='+owner] : [];
}

export function command(program, args, cwd, options = {}) {
  const result = spawnSync(program, args, { cwd, maxBuffer, timeout: 120_000, ...options });
  if (result.error) throw result.error;
  return result;
}

export function git(root, args) {
  const result = command('git', ['-C', root, ...args], root);
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || `Git 실행 실패 · ${args[0]}`);
  return result.stdout;
}

export function gitText(root, args) {
  return git(root, args).toString().trim();
}

export function candidateGitEnv() {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !key.startsWith('GIT_') || ['GIT_CONFIG_GLOBAL','GIT_CONFIG_SYSTEM','GIT_CONFIG_NOSYSTEM'].includes(key)));
  return {...env,GIT_NO_REPLACE_OBJECTS:'1'};
}

export function sourceArchive(root, tree, directory, reportInput) {
  const sourceEnv=candidateGitEnv();
  const env={...sourceEnv,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_GLOBAL:'/dev/null'};
  const inspect = args => {
    const result = command('git', args, root, {env:sourceEnv});
    if (result.status !== 0) throw Error(result.stderr.toString().trim() || '후보 저장소 확인 실패');
    return result.stdout.toString();
  };
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(tree)) throw Error('후보의 Git 지문이 필요합니다.');
  // Legacy callers can supply a commit. Inspect and archive exactly its full tree.
  tree=inspect(['rev-parse','--verify','--end-of-options',tree+'^{tree}']).trim();
  const entries = inspect(['ls-tree', '-r', '-z', '--full-tree', tree]).split('\0');
  if (entries.some(entry => entry.startsWith('160000 '))) {
    throw new Error('Git 서브모듈의 실행 내용은 이 후보 트리에 없습니다.');
  }
  const objects = inspect(['rev-parse','--path-format=absolute','--git-path','objects']).trimEnd();
  if (/[\r\n]/.test(objects)) throw new Error('Git 객체 경로의 줄바꿈을 지원하지 않습니다.');
  const format = inspect(['rev-parse','--show-object-format']).trim();
  const bare = join(directory, 'objects.git');
  const archive = join(directory, 'source.tar');
  const initialized = command('git', ['init', '--quiet', '--bare', '--template=', `--object-format=${format}`, bare], directory, { env });
  if (initialized.status !== 0) throw new Error(initialized.stderr.toString().trim());
  mkdirSync(join(bare, 'info'), { recursive: true });
  writeFileSync(join(bare, 'info', 'attributes'), '* -export-ignore -export-subst -text -eol -ident -filter -working-tree-encoding\n');
  writeFileSync(join(bare, 'objects', 'info', 'alternates'), objects + '\n');
  const output = openSync(archive, 'wx', 0o600);
  try {
    if (reportInput) {
      writeFileSync(output, `${reportInput.length}\n`);
      writeFileSync(output, reportInput);
    }
    const result = command('git', ['--git-dir', bare, 'archive', '--format=tar', tree], directory, {
      env, stdio: ['ignore', output, 'pipe'],
    });
    if (result.status !== 0) throw new Error(result.stderr.toString().trim());
  } finally {
    closeSync(output);
  }
  return openSync(archive, 'r');
}

export function imageId(root, image) {
  if (typeof image !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]{0,255}$/.test(image)) {
    throw new Error('시험에 사용할 로컬 Docker 이미지를 지정하세요.');
  }
  const result = command('docker', ['image', 'inspect', '--format', '{{.Id}}', image], root);
  const id = result.stdout.toString().trim();
  if (result.status !== 0 || !/^sha256:[a-f0-9]{64}$/.test(id)) {
    throw new Error(result.stderr.toString().trim() || '로컬 Docker 이미지를 읽을 수 없습니다.');
  }
  return id;
}

export function runLab(root, tree, image, args, planInput, { reportInput, timeout } = {}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9./:@_-]{0,255}$/.test(image) ||
      !Array.isArray(args) || args.length === 0 ||
      !args.every(arg => typeof arg === 'string' && arg.length > 0 && !arg.includes('\0')) ||
      args[0].startsWith('-')) {
    throw new Error('시험에 사용할 로컬 Docker 이미지와 명령 배열을 지정하세요.');
  }
  const directory = mkdtempSync(join(tmpdir(), 'lubyanka-archive-'));
  const name = `lubyanka-${randomUUID()}`;
  let archive;
  try {
    const report = reportInput === undefined ? null : Buffer.from(JSON.stringify(reportInput));
    if (report && report.length > 20 * 1024 * 1024) throw new Error('종료 검토 입력이 20 MiB를 넘습니다.');
    archive = sourceArchive(root, tree, directory, report);
    const setup = report
      ? 'IFS= read -r bytes && head -c "$bytes" > /tmp/lubyanka-report.json && tar -xf - -C /work && cd /work && exec "$@" < /tmp/lubyanka-report.json'
      : 'tar -xf - -C /work && cd /work && exec "$@"';
    checkCancellation();
    const result = command('docker', [
      'run', '--rm', ...containerLabels(), '-i', '--name', name, '--pull=never', '--network=none', '--read-only',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128',
      '--memory=512m', '--cpus=2', '--user=65532:65532',
      '--tmpfs=/work:rw,exec,mode=1777,size=128m', '--tmpfs=/tmp:rw,mode=1777,size=32m',
      '--env=HOME=/tmp', ...(planInput ? ['--env=LUBYANKA_PLAN_JSON'] : []),
      '--entrypoint=/bin/sh', image,
      '-c', setup, 'lubyanka', ...args,
    ], root, {
      ...(timeout ? {timeout,killSignal:'SIGKILL'} : {}), stdio: [archive, 'pipe', 'pipe'], maxBuffer: 2 * 1024 * 1024,
      env: planInput ? { ...process.env, LUBYANKA_PLAN_JSON: JSON.stringify(planInput) } : process.env,
    });
    return {
      exitCode: result.status,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  } finally {
    if (archive !== undefined) {
      const cleaned = spawnSync('docker', ['rm', '-f', name], { cwd: root, stdio: 'ignore', timeout: 5_000 });
      if (cleaned.error?.code === 'ETIMEDOUT') console.error(`격리 컨테이너 정리 시간 초과 · ${name}`);
      closeSync(archive);
    }
    rmSync(directory, { recursive: true, force: true });
  }
}
