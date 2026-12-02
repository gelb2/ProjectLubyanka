#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { command, git, gitText } from './src/core/shared/lab.mjs';
import { latest } from './gosplan.mjs';
import {selectTask} from './dispatch.mjs';
import { signedRows } from './politruk.mjs';
import { installHooks, requireHooks } from './hooks.mjs';
import { hasWorktreeChanges, hash, stateDir, withLock } from './src/core/shared/project.mjs';

const entry = fileURLToPath(import.meta.url);
const cli = join(dirname(entry), 'managed.mjs');
const help =
  'For development call workflow begin first. Read tracked files with inspect. On scan the package drafts the applicable product documentation before dispatch; check its proposed changes with the requirements. Submit scope and basis with scan, then the reviewed plan with plan, then execute. Only Sharashka edits product files. Quote pending questions to the user. Report the verified task, commit and measurements.';
const tools = [
  {
    name: 'workflow',
    description: help,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['session', 'action'],
      properties: {
        session: { type: 'string' },
        action: {
          enum: ['begin', 'scan', 'approve', 'plan', 'execute', 'integrate', 'verify', 'finish', 'status'],
        },
        data: {
          type: 'object',
          description:
            'scan: {scope,basis:{contract},intake?}; scope maps TASK-01 etc. to {read,write,snapshots,intentional_constraints}. Each intentional constraint must quote that task verbatim. Set intake.kind to change for an existing behavior change. The tracked host GOST supplies verification commands. plan: {instruction,decisions}. verify: optional {scenario,manual}. finish: the host review object.',
        },
      },
    },
  },
  {
    name: 'inspect',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: 'Read a tracked text file from HEAD or list tracked paths.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { path: { type: 'string' }, prefix: { type: 'string' } },
    },
  },
];

async function atomic(path, data) {
  const temp = path + '.' + randomUUID();
  await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
  await rename(temp, path);
}
const jsonFile = async (path) => JSON.parse(await readFile(path, 'utf8'));
const sessionDir = (root, id) => {
  if (!/^[a-f0-9]{64}$/u.test(id)) throw Error('세션 식별자가 다릅니다.');
  return join(stateDir(root), 'sessions', id);
};
function managed(root, action, ...args) {
  const r = command(process.execPath, [cli, action, root, ...args], root, {
    timeout: 0,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (![0, 2].includes(r.status))
    throw Error(r.stderr.toString().trim() || r.stdout.toString().trim() || action + ' 실패');
  return JSON.parse(r.stdout);
}

function ticket(root, args) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical(value[key])]),
          )
        : value;
  return join(sessionDir(root, args.session), 'tool-' + hash(JSON.stringify(canonical(args))) + '.json');
}

async function optionalRecord(path) {
  try { return await jsonFile(path); }
  catch (error) { if (error.code==='ENOENT') return undefined; throw error; }
}

// Only package-owned state may cross a reporting boundary. Model prose is never a receipt.
export async function sessionOutcome(root,session) {
  const dir=sessionDir(root,session);
  const prompt=await optionalRecord(join(dir,'prompt.json'));
  if (!prompt) return null;
  const owner=await optionalRecord(join(dir,'owner.json'));
  const state=await optionalRecord(join(stateDir(root),'task.json'));
  if (!owner || !state || state.task!==owner.task) return null;
  if (state.finished && owner.submission===prompt.submission) {
    const report=await jsonFile(join(stateDir(root),'report-'+state.task+'-'+state.finished+'.json'));
    return {status:'done',task:state.task,verification:report.verification};
  }
  if (state.intake?.status==='pending' && owner.scan?.submission===prompt.submission) {
    const draft=managed(root,'intake','status');
    if (draft.status==='pending' && draft.record?.draft?.questions?.length)
      return {status:'input_required',task:state.task,questions:draft.record.draft.questions};
  }
  const ledger=await latest(root);
  if (ledger?.plan?.task!==state.task) return null;
  if (owner.offer?.submission===prompt.submission && ledger.tasks.some(t=>t.state==='POLITRUK_PASS' &&
      t.token===owner.offer.token && t.worker?.candidates.some(c=>c.id===t.winner && c.tree===owner.offer.tree)))
    return {status:'approval_required',task:state.task,tree:owner.offer.tree,token:owner.offer.token};
  const active=selectTask(ledger);
  const held=ledger.tasks.filter(t=>t.state==='QUARANTINED');
  if ((!active || active.state==='QUARANTINED') && held.length && held.every(t=>t.halt_proof))
    return {status:'quarantined',task:state.task,proofs:held.map(t=>t.halt_proof),
      completed:ledger.tasks.filter(t=>t.state==='DONE').map(t=>({id:t.id,head:t.merged}))};
  return null;
}

async function stopDecision(root,session) {
  const dir=sessionDir(root,session);
  const prompt=await optionalRecord(join(dir,'prompt.json'));
  if (!prompt || await sessionOutcome(root,session)) return {};
  const owner=await optionalRecord(join(dir,'owner.json'));
  const state=await optionalRecord(join(stateDir(root),'task.json'));
  let next = 'Continue the original workflow. Use its current state; obtain the approved outcome or a verified halt.';
  // A premature stop after plan verification itself dispatches the approved work.
  if (owner && state?.task===owner.task && state.receipts?.plan && !state.finished) {
    const ledger=await latest(root);
    if (ledger?.plan?.task === state.task && ledger.tasks.length && ledger.tasks.every(task => task.state === 'DONE')) {
      const action = state.receipts.feature ? 'workflow finish' : 'workflow verify';
      next = 'Task ' + state.task + ' is integrated. Use ' + action + ' for session ' + session + ' with the required evidence.';
    } else {
      const result=managed(root,'execute',join(dir,owner.task));
      if (result.status==='pending' && result.tree && result.token) {
        owner.offer={task:result.task,tree:result.tree,token:result.token,submission:prompt.submission};
        await atomic(join(dir,'owner.json'),JSON.stringify(owner));
      }
      if (await sessionOutcome(root,session)) return {};
    }
  }
  const reason='ILLEGAL_HALT '+prompt.submission+' · '+next;
  await atomic(join(dir,'illegal-halt.json'),JSON.stringify({submission:prompt.submission,task:owner?.task,reason}));
  return {decision:'block',reason};
}

export async function hook(event, root) {
  if (!event.session_id) throw Error('세션 식별자가 없습니다.');
  const session = hash(event.session_id);
  if (event.hook_event_name === 'Stop') return withLock(join(stateDir(root),'session-control'),()=>stopDecision(root,session));
  if (event.hook_event_name === 'UserPromptSubmit') {
    if (typeof event.prompt !== 'string' || !event.prompt.trim()) throw Error('사용자 원문이 없습니다.');
    const dir = sessionDir(root, session);
    const continuation=await optionalRecord(join(dir,'illegal-halt.json'));
    if (continuation && event.prompt===continuation.reason) return {};
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await atomic(
      join(dir, 'prompt.json'),
      JSON.stringify({ prompt: event.prompt, submission: randomUUID() }),
    );
    return {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: help + ' Session: ' + session,
      },
    };
  }
  if (event.hook_event_name !== 'PreToolUse') throw Error('지원하지 않는 세션 이벤트입니다.');
  if (event.tool_name === 'mcp__lubyanka__workflow' && event.tool_input?.session === session) {
    const prompt = await jsonFile(join(sessionDir(root, session), 'prompt.json'));
    await atomic(
      ticket(root, event.tool_input),
      JSON.stringify({ submission: prompt.submission, issued: Date.now() }),
    );
    return {};
  }
  if (
    ['mcp__lubyanka__inspect', 'tool_search', 'request_user_input', 'request_user_input_async'].includes(
      event.tool_name,
    )
  )
    return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        '제품 변경은 승인된 샤라시카 워커가 수행합니다. Use the lubyanka workflow and inspect tools.',
    },
  };
}

async function workflow(root, args) {
  const { session, action, data = {} } = args;
  const dir = sessionDir(root, session);
  const prompt = await jsonFile(join(dir, 'prompt.json'));
  const file = ticket(root, args);
  const receipt = await jsonFile(file).catch((error) => {
    if (error.code === 'ENOENT')
      throw Error('Codex 세션의 도구 승인 기록이 없습니다. 프로젝트 훅의 활성 상태를 확인하세요.');
    throw error;
  });
  await rm(file);
  if (receipt.submission !== prompt.submission || Date.now() - receipt.issued > 120000)
    throw Error('도구 승인 기록이 만료됐습니다.');
  const owner = join(dir, 'owner.json');
  if (action === 'begin') {
    let prior;
    try {
      prior = await jsonFile(owner);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const active = await jsonFile(join(stateDir(root), 'task.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    const ownership = await jsonFile(join(stateDir(root), 'session-owner.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (active && !active.finished && ownership?.task === active.task && active.task !== prior?.task)
      throw Error('다른 세션의 과업이 진행 중입니다.');
    let original = prompt.prompt;
    const resume = Boolean(prior && prior.task === active?.task && (active.failed || active.draftFailure));
    if (resume) original = prior.begin.instruction;
    else if (
      prior &&
      ((prior.task === active?.task && !active.finished) || prior.submission === prompt.submission)
    )
      return prior.begin;
    const directory = stateDir(root);
    const installed = await readFile(join(directory, 'hook-receipt.json')).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (installed) await requireHooks(root, directory);
    else await installHooks(root);
    const host = JSON.parse(gitText(root, ['show', 'HEAD:lubyanka.json']));
    const branch = gitText(root, ['symbolic-ref', '--short', 'HEAD']);
    if (branch === 'main' || branch === host.integrationBranch) {
      if (await hasWorktreeChanges(root, 'refs/heads/' + host.integrationBranch))
        throw Error(
          '기존 변경이 있는 통합 브랜치를 보존했습니다. 호스트의 깨끗한 기능 작업 트리에서 시작하세요.',
        );
      gitText(root, [
        'switch',
        '--no-overwrite-ignore',
        '-c',
        'lubyanka/' + prompt.submission,
        'refs/heads/' + host.integrationBranch,
      ]);
    }
    const order = join(dir, 'order-' + prompt.submission + '.txt');
    await atomic(order, original);
    const result = managed(root, 'begin', order, ...(resume ? ['--resume'] : []));
    const control = join(dir, result.task);
    await mkdir(control, { mode: 0o700 });
    await atomic(join(control, 'orders.md'), original);
    await atomic(
      owner,
      JSON.stringify({ task: result.task, submission: prompt.submission, begin: result }),
    );
    await atomic(
      join(stateDir(root), 'session-owner.json'),
      JSON.stringify({ task: result.task, session }),
    );
    return result;
  }
  const current = await jsonFile(owner);
  const state = await jsonFile(join(stateDir(root), 'task.json'));
  if (current.task !== state.task) throw Error('다른 지시가 활성화됐습니다.');
  const control = join(dir, current.task);
  if (action === 'scan') {
    if (
      Object.keys(data).some((k) => !['scope', 'basis', 'intake'].includes(k)) ||
      !data.scope ||
      !data.basis
    )
      throw Error('과업별 scope와 basis가 필요합니다.');
    if (Object.keys(data.basis).join() !== 'contract' || typeof data.basis.contract !== 'string')
      throw Error('기준 커밋의 정본 파일을 지정하세요.');
    const names = gitText(root, [
      'ls-tree',
      '--name-only',
      state.head,
      '--',
      'gost.json',
      'lubyanka.manifest.json',
    ])
      .split('\n')
      .filter(Boolean);
    if (
      names.length !== 1 ||
      JSON.parse(gitText(root, ['show', state.head + ':' + names[0]])).version !== 3
    )
      throw Error('세션 검측에는 기준 커밋에 등록한 GOST v3와 verify_commands가 필요합니다.');
    if (state.intake?.status === 'approved') throw Error('예심이 이미 봉인됐습니다.');
    const lastScan = current.scan;
    delete current.scan;
    await atomic(owner, JSON.stringify(current));
    if (!Object.hasOwn(data, 'intake')) await rm(join(control, 'intake.json'), { force: true });
    for (const [key, value] of Object.entries(data))
      await atomic(join(control, key + '.json'), JSON.stringify(value));
    const draft = managed(root, 'intake', 'scan', control);
    current.scan = lastScan?.digest === draft.digest ? lastScan : {
      digest: draft.digest,
      submission: (await jsonFile(join(dir, 'prompt.json'))).submission,
    };
    await atomic(owner, JSON.stringify(current));
    return draft;
  }
  if (action === 'approve') {
    const draft = managed(root, 'intake', 'status');
    if (draft.status === 'approved') return draft;
    const questions = draft.record?.draft?.questions;
    if (!questions || draft.status !== 'pending') throw Error('승인할 예심이 없습니다.');
    if (current.scan?.digest !== draft.digest) throw Error('봉인하기 전에 마지막 예심 범위 검사를 통과하세요.');
    let decision = { approveDefaults: true };
    if (questions.length) {
      const response = prompt.prompt.trim();
      if (current.scan.submission === prompt.submission)
        throw Error('예심 질문에 대한 사용자 응답이 필요합니다.');
      if (!/^(?:승인|기본값 승인|approve)$/iu.test(response)) {
        const answers = {};
        const parts = response.split(/[,\n]/u).map((s) => s.trim());
        for (const part of parts) {
          const matches = /^(\S+)\s+([AB])$/u.exec(part);
          if (matches) answers[matches[1]] = matches[2];
          else if (questions.length === 1 && /^[AB]$/u.test(part)) answers[questions[0].id] = part;
          else if (questions.length === 1 && response.startsWith('직접 입력 '))
            answers[questions[0].id] = { text: response.slice(6).trim() };
          else throw Error('질문 ID와 A/B 또는 기본값 승인으로 답하세요.');
        }
        decision = { answers };
      }
    }
    const path = join(control, 'reply.json');
    await atomic(path, JSON.stringify({ digest: draft.digest, decision }));
    return managed(root, 'intake', 'approve', path);
  }
  if (action === 'plan') {
    const path = join(control, 'plan.json');
    await atomic(path, JSON.stringify(data));
    managed(root, 'plan', path);
    return managed(root, 'verify', 'plan');
  }
  if (action === 'execute') {
    const result = managed(root, 'execute', control);
    if (result.status === 'pending' && result.token && result.tree) {
      const { task, token, tree } = result;
      if (current.offer?.token !== token || current.offer.tree !== tree) {
        current.offer = {
          task,
          token,
          tree,
          submission: (await jsonFile(join(dir, 'prompt.json'))).submission,
        };
        await atomic(owner, JSON.stringify(current));
      }
    }
    return result;
  }
  if (action === 'integrate') {
    const offer = current.offer;
    if (
      !offer ||
      offer.submission === prompt.submission ||
      !/^(?:승인|approve)$/iu.test(prompt.prompt.trim())
    )
      throw Error('현재 고위험 후보에 대한 사용자 승인이 필요합니다.');
    const path = join(control, 'integration.json');
    await atomic(path, JSON.stringify({ ...offer, decision: 'APPROVE' }));
    managed(root, 'settle', 'approve', path);
    return managed(root, 'execute', control);
  }
  if (action === 'verify') {
    const args = [];
    for (const key of ['manual', 'scenario']) {
      if (data[key] === undefined) continue;
      const path = join(control, key + '.json');
      await atomic(path, JSON.stringify(data[key]));
      args.push('--' + key + '-file', path);
    }
    return managed(root, 'verify', 'feature', ...args);
  }
  if (action === 'finish') {
    const record = await jsonFile(state.reviewPath);
    record.review = data;
    await atomic(state.reviewPath, JSON.stringify(record));
    const report=managed(root, 'finish', 'feature');
    await atomic(owner,JSON.stringify({...current,submission:prompt.submission}));
    return report;
  }
  if (action === 'status') {
    const ledger = await latest(root);
    const tasks = [];
    if (ledger?.plan?.task === state.task) {
      for (const row of ledger.tasks) {
        tasks.push({
          id: row.id,
          state: row.state,
          head: row.merged,
          halt_proof: row.halt_proof,
          workers: row.worker?.candidates?.map((c) => c.provider),
          machine: row.voenpred ? await signedRows(root, row.voenpred, 'voenpred_report.json') : undefined,
          auditors: row.politruk
            ? await signedRows(root, row.politruk, 'politruk_verdict.json')
            : undefined,
        });
      }
    }
    return {
      task: state.task,
      intake: state.intake?.status,
      branch: state.branch,
      tasks,
      receipts: Object.keys(state.receipts ?? {}),
      finished: state.finished,
    };
  }
  throw Error('지원하지 않는 과업 명령입니다.');
}

function inspect(root, { path, prefix = '' }) {
  if (path === undefined)
    return gitText(root, ['ls-tree', '-rz', '--name-only', 'HEAD'])
      .split('\0')
      .filter((p) => p && p.startsWith(prefix))
      .slice(0, 1000);
  if (
    typeof path !== 'string' ||
    !path ||
    path.startsWith('/') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw Error('저장소 상대 경로가 필요합니다.');
  return git(root, ['cat-file', 'blob', 'HEAD:' + path])
    .toString()
    .slice(0, 100000);
}

async function serve(root) {
  for await (const line of createInterface({ input: process.stdin })) {
    let request;
    try {
      request = JSON.parse(line);
      if (!Object.hasOwn(request, 'id')) continue;
      let result;
      switch (request.method) {
        case 'initialize':
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'lubyanka', version: '1' },
          };
          break;
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = { tools };
          break;
        case 'tools/call': {
          try {
            const { name, arguments: args = {} } = request.params;
            if (!tools.some((t) => t.name === name)) throw Error('지원하지 않는 도구입니다.');
            const value =
              name === 'workflow'
                ? await withLock(join(stateDir(root), 'session-control'), () => workflow(root, args))
                : inspect(root, args);
            result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
          } catch (error) {
            result = { isError: true, content: [{ type: 'text', text: error.message }] };
          }
          break;
        }
        default:
          throw Error('지원하지 않는 MCP 메서드입니다.');
      }
      console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    } catch (error) {
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request?.id ?? null,
          error: { code: -32601, message: error.message },
        }),
      );
    }
  }
}

if (process.argv[1] && (await realpath(process.argv[1])) === entry) {
  try {
    const mode = process.argv[2];
    if (mode === 'hook') {
      const event = JSON.parse(readFileSync(0, 'utf8'));
      const cwd = await realpath(event.cwd);
      const root = process.argv[3]
        ? await realpath(process.argv[3])
        : gitText(cwd, ['rev-parse', '--show-toplevel']);
      if (process.argv[4]) {
        const workspace = await realpath(process.argv[4]);
        const within = relative(root, cwd);
        if (cwd !== workspace && (isAbsolute(within) || within === '..' || within.startsWith('../')))
          throw Error('등록한 세션 폴더와 작업 저장소를 확인하세요.');
      }
      console.log(JSON.stringify(await hook(event, root)));
    } else if (mode === 'serve')
      await serve(
        await realpath(process.argv[3] || gitText(process.cwd(), ['rev-parse', '--show-toplevel'])),
      );
    else throw Error('세션 어댑터 명령 오류');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
