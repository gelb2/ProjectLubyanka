import {readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hash,stateDir} from './src/core/shared/project.mjs';
import {legacyAdapter,runAdapter} from './src/core/session/port.mjs';
import {sessionOutcome,afterClientExit,cancellationAttempt,submitCancellation} from './session.mjs';

const identifier=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

// The client may stream a reply before running Stop. The adapter consumes the stream privately and
// reports the thread it ran; only a receipt read independently from the installed controller is returned.
export async function runControlled(root,order,resume) {
  if (!order.trim() || (resume && !identifier.test(resume))) throw Error('지시 원문과 세션 ID를 확인하세요.');
  let priorSubmission;
  const cancelOrder=cancellationAttempt.test(order.trim());
  if (resume) {
    priorSubmission=JSON.parse(await readFile(join(stateDir(root),'sessions',hash(resume),'prompt.json'),'utf8')).submission;
    // A cancel does not depend on what the session was waiting for, nor on that state being readable.
    const prior=cancelOrder ? null : await sessionOutcome(root,hash(resume));
    if (!cancelOrder && !['input_required','approval_required','waiting'].includes(prior?.status)) throw Error('이 저장소에서 사용자 응답을 기다리는 세션이 필요합니다.');
  }
  const registration=JSON.parse(await readFile(join(stateDir(root),'session-workspace.json'),'utf8'));
  if (registration.root!==root) throw Error('현재 경로에서 session-install을 다시 실행하세요.');
  // A running native thread has one writer. Accept the control user's explicit
  // order here without opening a second client on that thread.
  if (resume && cancelOrder)
    return {...await submitCancellation(root,hash(resume),order),session:resume};
  const adapter=legacyAdapter(dirname(fileURLToPath(import.meta.url)));
  const {stdout}=await runAdapter(adapter,['run',registration.workspace,...(resume?[resume]:[])],order,{signals:true});
  const {session:thread,code,signal}=JSON.parse(stdout.trim().split('\n').at(-1));
  const key=hash(thread);
  const submission=JSON.parse(await readFile(join(stateDir(root),'sessions',key,'prompt.json'),'utf8'));
  if (submission.prompt!==order) {
    const current=await sessionOutcome(root,key);
    if (current?.status==='cancelled' && (current.interruptedHash ?? current.originalHash)===hash(order) && current.interruptedSubmission!==priorSubmission) return {...current,session:thread};
  }
  if ((!cancelOrder && submission.submission===priorSubmission) || submission.prompt!==order) throw Error('실행 원문과 세션의 지시가 다릅니다.');
  const receipt=await afterClientExit(root,key,submission.submission);
  if (!receipt) throw Error('ILLEGAL_HALT · 검증된 종결 또는 사용자 승인 요청이 없습니다. 클라이언트 종료 '+(signal ?? code));
  return {...receipt,session:thread};
}
