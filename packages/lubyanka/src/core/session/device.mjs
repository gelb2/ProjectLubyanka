import { mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { controlLease } from '../control/halt.mjs';
import { gitText } from '../shared/lab.mjs';
import { stateDir } from '../shared/project.mjs';
import { refusal, SAME } from '../shared/refusal.mjs';
import { mayCorrectFinish } from '../../../gate.mjs';
import { atomic, jsonFile, optionalRecord, sessionDir, ticket } from './records.mjs';
import { checkEvent, deny, pass } from './port.mjs';
import {
  cancellationAttempt, finishSettled, help, refuseStop, registeredSessionTool, sessionVerification,
  stopDecision, submitCancellation,
} from './workflow.mjs';

// Where the event happened: the repository root and the registered session folder, as real paths.
// The root is the registered one, or the repository the working folder belongs to.
async function placeOf(event) {
  const cwd = await realpath(event.cwd);
  const root = event.roots?.[0] ? await realpath(event.roots[0]) : gitText(cwd, ['rev-parse', '--show-toplevel']);
  if (event.workspace) {
    const workspace = await realpath(event.workspace);
    const within = relative(root, cwd);
    if (cwd !== workspace && (isAbsolute(within) || within === '..' || within.startsWith('../')))
      throw Error('등록한 세션 폴더와 작업 저장소를 확인하세요.');
  }
  return { cwd, root };
}

// The turn ends. The receipt of the end is written whatever the answer, then the open task decides.
function stopped(root, session) {
  return controlLease(root, 'session-control', async () => {
    const dir = sessionDir(root, session);
    const prompt = await optionalRecord(join(dir, 'prompt.json'));
    if (prompt) {
      const activity = await optionalRecord(join(dir, 'activity.json'));
      await atomic(join(dir, 'stop.json'), JSON.stringify({ session, submission: prompt.submission, id: randomUUID(), activity: activity?.id }));
    }
    try {
      const state = await optionalRecord(join(stateDir(root), 'task.json'));
      const pending = state?.pendingRequest;
      if (pending?.request.session === session && pending.request.submission === prompt?.submission) {
        if (pending.kind === 'finish') await finishSettled(root, session, prompt.submission);
        else await sessionVerification(root, state, pending.request, true);
      }
      return await stopDecision(root, session);
    } catch (error) {
      if (!prompt) throw error;
      return refuseStop(root, dir, prompt.submission, undefined, 'ILLEGAL_HALT ' + prompt.submission + ' · ' + error.message + ' · Check workflow status and retry on this task.');
    }
  });
}

async function instructed(root, session, text) {
  if (typeof text !== 'string' || !text.trim()) throw Error('사용자 원문이 없습니다.');
  const dir = sessionDir(root, session);
  const continuation = await optionalRecord(join(dir, 'illegal-halt.json'));
  if (continuation && text === continuation.reason) return pass('M-3');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const submission = randomUUID();
  // A statement that sets out to cancel is answered as one: taken when it is complete, refused with the
  // form when it is not. It is not stored as a new order.
  if (cancellationAttempt.test(text.trim())) {
    try {
      const receipt = await submitCancellation(root, session, text);
      return pass('M-3', { context: 'User cancelled task ' + receipt.task });
    } catch (error) {
      return deny('M-3', error.message);
    }
  }
  const nextPrompt = { prompt: text, submission };
  const blocked = await controlLease(root, 'session-control', async () => {
    const state = await optionalRecord(join(stateDir(root), 'task.json'));
    const pending = state?.pendingRequest;
    if (pending?.request.session === session) {
      const original = await jsonFile(join(dir, 'prompt.json'));
      if (mayCorrectFinish(pending, session, original)) {
        nextPrompt.correctionOf = pending.digest;
      } else {
        if (pending.request.submission !== original.submission) return '접수된 요청의 제출자가 변경됐습니다.';
        try {
          if (pending.kind === 'verify') await sessionVerification(root, state, pending.request, true);
          else await finishSettled(root, session, original.submission);
        } catch (error) {
          const latest = await jsonFile(join(stateDir(root), 'task.json'));
          if (latest.pendingRequest?.digest === pending.digest && mayCorrectFinish(latest.pendingRequest, session, original))
            nextPrompt.correctionOf = pending.digest;
          else if (latest.pendingRequest) return error.message;
        }
        if (!nextPrompt.correctionOf && (await jsonFile(join(stateDir(root), 'task.json'))).pendingRequest)
          return '기존 요청이 아직 정산되지 않았습니다.';
      }
    }
    await atomic(join(dir, 'prompt.json'), JSON.stringify(nextPrompt));
  });
  if (blocked) return deny('M-3', blocked);
  return pass('M-3', {
    context: (nextPrompt.correctionOf
      ? 'Read workflow status and submit a corrected workflow finish for the existing task. ' : '') + help + ' Session: ' + session,
  });
}

// A managed session works through the package's own tools. The one workflow call it makes is ticketed
// here so the tool can prove a hook saw it; a tool that opens no work tree or that the host registered is let through.
async function beforeTool(root, session, event) {
  const tool = event.tool;
  if (tool.class === 'package' && tool.package?.tool === 'workflow' && tool.package.args?.session === session) {
    const prompt = await jsonFile(join(sessionDir(root, session), 'prompt.json'));
    await atomic(join(sessionDir(root, session), 'activity.json'), JSON.stringify({ id: randomUUID(), submission: prompt.submission }));
    await atomic(ticket(root, tool.package.args), JSON.stringify({ submission: prompt.submission, issued: Date.now() }));
    return pass('M-1');
  }
  if (tool.class === 'package' && tool.package?.tool === 'inspect') return pass('M-1');
  if (tool.open === true) return pass('M-1');
  if (tool.class !== 'package' && registeredSessionTool(root, tool.name)) return pass('M-1');
  return deny('M-1',
    '이 세션은 루비얀카의 workflow와 inspect 도구로만 일합니다 · ' +
    (typeof tool.name === 'string' ? tool.name + ' · ' : '') +
    '제품 변경은 승인된 샤라시카 워커가 수행합니다. 작업 트리를 읽거나 쓰지 않는 도구는 통합 브랜치 lubyanka.json의 sessionTools에 이름을 등록하면 이 세션에서 쓸 수 있습니다. Use the lubyanka workflow and inspect tools.');
}

// The device's decision on one event (P-3). The caller supplies a port event and receives a decision; nothing else.
export async function decide(event) {
  checkEvent(event);
  const { root } = await placeOf(event);
  const session = event.session.id;
  if (event.kind === 'stop') return stopped(root, session);
  if (event.kind === 'instruction') return instructed(root, session, event.instruction.text);
  if (event.kind === 'tool-before') return beforeTool(root, session, event);
  throw refusal('SESSION-EVENT-UNSUPPORTED', 'INPUT', '지원하지 않는 세션 이벤트입니다.', {
    cause: SAME, next: '이 장치가 받는 사건(instruction, tool-before, stop)으로 보내세요.',
  });
}
