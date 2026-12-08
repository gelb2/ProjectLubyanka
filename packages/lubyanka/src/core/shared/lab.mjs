import {AsyncLocalStorage} from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import {readFileSync} from 'node:fs';
import {executeNative,identify} from '../../../native-runtime.mjs';
import {runGit} from './git.mjs';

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

export function command(program, args, cwd, options = {}) {
  const result = spawnSync(program, args, { cwd, maxBuffer, timeout: 120_000, ...options });
  if (result.error) throw result.error;
  return result;
}

export function git(root, args, options) {
  const result = runGit(root, args, options);
  if (result.status !== 0) throw new Error(result.stderr.toString().trim() || `Git 실행 실패 · ${args[0]}`);
  return result.stdout;
}

export function gitText(root, args) {
  return git(root, args).toString().trim();
}

export function imageId(root, configuration) {
  return identify(configuration);
}

// The tool folders and the time limit a command runs under are fixed where its task was issued: in the
// task's sealed checks, or in the configuration of the commit the work starts from. They are passed on
// from there. Nothing is read from the working copy or from a branch as it stands now, so neither an
// unfinished edit nor a later commit changes what a running task may read.
export function hostLimitsOf(config) {
  const limits={};
  if (config?.verifyTools!==undefined) limits.verifyTools=config.verifyTools;
  const ms=config?.checkTimeoutMs;
  if (ms!==undefined) {
    if (!Number.isSafeInteger(ms) || ms<1000 || ms>3600000) throw Error('checkTimeoutMs는 1000~3600000 사이의 정수여야 합니다.');
    limits.timeout=ms;
  }
  return limits;
}

export function runLab(root, revision, runtime, args, planInput, {reportInput, timeout=120000,verifyTools,measure=false}={}) {
  checkCancellation();
  identify(runtime);
  if (!Array.isArray(args) || typeof args[0]!=='string' || !args[0] || args[0].startsWith('-') ||
      args.some(arg=>typeof arg!=='string' || arg.includes('\0')) ||
      !Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647)
    throw Error('시험 명령 또는 실행 시간 한도 오류');
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(revision)) throw Error('고정한 Git 커밋 또는 트리가 필요합니다.');
  const actual=command('git',['--no-replace-objects','rev-parse','--verify','--end-of-options',revision],root);
  if (actual.status!==0 || actual.stdout.toString().trim()!==revision) throw Error('전체 Git 지문이 필요합니다.');
  const resolved=command('git',['--no-replace-objects','rev-parse','--verify','--end-of-options',revision+'^{tree}'],root);
  if (resolved.status!==0) throw Error('Git 후보 트리를 확인할 수 없습니다.');
  const report=reportInput===undefined?undefined:JSON.stringify(reportInput);
  if (report!==undefined && Buffer.byteLength(report)>20*1024*1024) throw Error('종료 검토 입력이 20 MiB를 넘습니다.');
  return executeWhileActive({root,tree:resolved.stdout.toString().trim(),args,timeout,report,
    plan:planInput===undefined?undefined:JSON.stringify(planInput),writable:true,verifyTools,measure,
    cancelFile:executionContext.getStore()?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE});
}

// Scouts and worker tools receive only their packet or their materialized, filtered workspace.
export function runPacket(root,runtime,args,packet,workspace) {
  checkCancellation();
  identify(runtime);
  const report=packet===undefined?undefined:JSON.stringify(packet);
  if (report!==undefined && Buffer.byteLength(report)>20*1024*1024) throw Error('격리 실행 입력 한도 오류');
  return executeWhileActive({args,root,packetOnly:true,workspace,report,timeout:120000,
    cancelFile:executionContext.getStore()?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE});
}

function executeWhileActive(packet) {
  try {return executeNative(packet);}
  finally {checkCancellation();}
}
