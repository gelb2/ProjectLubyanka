#!/usr/bin/env node
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { gitText } from './src/core/shared/lab.mjs';
import { latest } from './gosplan.mjs';
import { requireDispatchPlan } from './plan-authority.mjs';
import { integrationIssuer, publishApproved } from './integration.mjs';
import { execute } from './execute.mjs';

// The administrator supplies both arguments in sshd's ForceCommand. The client
// can request only the run of a campaign already sealed by the control plane.
async function serve() {
  const [directory,image] = process.argv.slice(2);
  const action = process.env.SSH_ORIGINAL_COMMAND;
  if (!['run','status'].includes(action)) throw Error('요청은 run 또는 status 중 하나여야 합니다.');
  if (process.argv.length !== 4 || !isAbsolute(directory) || !/^sha256:[a-f0-9]{64}$/u.test(image)) {
    throw Error('관리자가 고정한 절대 저장소 경로와 모델 이미지 ID가 필요합니다.');
  }
  const uid = process.geteuid?.();
  if (!uid || process.getuid() !== uid || await realpath(directory) !== directory) throw Error('전용 비특권 계정의 실제 경로가 필요합니다.');
  const info = await lstat(directory);
  if (info.uid !== uid || !info.isDirectory() || (info.mode & 0o777) !== 0o700) {
    throw Error('정본은 제어 계정이 소유한 권한 0700의 디렉터리에 두세요.');
  }
  for (let path=dirname(directory);;path=dirname(path)) {
    const ancestor = await lstat(path);
    if (![0,uid].includes(ancestor.uid) || (ancestor.mode & 0o022)) {
      throw Error('다른 계정이 정본 경로를 교체할 수 있습니다 · '+path);
    }
    if (path === dirname(path)) break;
  }
  const gitDir = join(directory,'.git');
  if (gitText(directory,['rev-parse','--show-toplevel']) !== directory ||
      gitText(directory,['rev-parse','--path-format=absolute','--git-common-dir']) !== gitDir ||
      await realpath(gitDir) !== gitDir || !(await lstat(gitDir)).isDirectory()) {
    throw Error('정본 안에 독립된 Git 저장소가 필요합니다.');
  }
  for (const path of ['commondir','objects/info/alternates','objects/info/http-alternates']) {
    try { await lstat(join(gitDir,path)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw Error('공유 Git 저장 경로를 분리하세요 · '+path);
  }
  const ledger = await latest(directory);
  if (action === 'status') return {status:ledger?'registered':'unprepared', tasks:ledger?.tasks.map(({id,state,halt_proof})=>({id,state,halt_proof})) ?? []};
  if (!ledger?.intakeSeal || !ledger.plan) throw Error('제어 계층의 예심 승인·계획 검증·배차 준비가 필요합니다.');
  await requireDispatchPlan(directory,ledger);
  await integrationIssuer(directory);
  process.env.LUBYANKA_AUTHORITY_MODEL_IMAGE = image;
  const result = await execute(directory);
  if (!['done','partial','pending'].includes(result.status)) throw Error('배차 종료 상태를 확인할 수 없습니다.');
  const integration = result.status === 'done' ? await publishApproved(directory,result.head) : undefined;
  return {status:result.status,integration,head:result.head,id:result.id ?? result.task,state:result.state,halt_proof:result.halt_proof,tasks:result.tasks?.map(({id,state,head,halt_proof})=>({id,state,head,halt_proof}))};
}

try {
  const result = await serve();
  console.log(JSON.stringify(result));
  if (['pending','partial'].includes(result.status)) process.exitCode=2;
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
}
