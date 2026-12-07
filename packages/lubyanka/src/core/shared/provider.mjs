import { checkCancellation } from './lab.mjs';
import { confined } from '../../../razbor-sandbox.mjs';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute } from 'node:path';
import { mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class Unavailable extends Error {}
// The code of a worker run that ended waiting for the other provider: no answer was usable and nobody is to blame.
export const waitingForProvider = 'EMPTY_ANSWER_WAIT';
// The code of a worker run that could not ask for a second opinion because of the provider itself: its command is not
// installed or may not run, or its login is gone. That is not waiting: nothing comes back by itself (decision 41).
export const refusedByProvider = 'PROVIDER_REFUSED';
// Only a quota or rate limit, an overload or a connection that did not answer, and a timeout come back on their own.
const waitingCodes = ['PROVIDER_QUOTA', 'PROVIDER_SERVICE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'];
export const comesBack = error => waitingCodes.includes(error?.code);
// The words for a provider that is not coming back, as they go to the person who has to act.
export function refusalCause(provider, error) {
  if (error?.code === 'PROVIDER_AUTHENTICATION') return { cause: provider + ' 로그인이 풀렸습니다', next: provider + '에 다시 로그인한 뒤' };
  if (['ENOENT', 'EACCES'].includes(error?.code)) return { cause: provider + ' 명령을 실행할 수 없습니다(' + (error.code === 'ENOENT' ? '설치되어 있지 않습니다' : '실행 권한이 없습니다') + ')', next: provider + ' 명령을 설치하고 실행할 수 있게 한 뒤' };
  return { cause: provider + '를 쓸 수 없습니다(' + String(error?.message ?? '알 수 없는 원인').split('\n')[0].slice(0, 200) + ')', next: provider + '를 쓸 수 있게 고친 뒤' };
}
// How long a wait has lasted, in the words a person reads: '방금 대기를 시작했습니다' or '2026-… 부터 3분째 대기 중'.
export function waitedWords(since, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  if (!Number.isFinite(seconds) || seconds < 5) return '방금 대기를 시작했습니다(' + since + ')';
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  const span = hours ? hours + '시간 ' + (minutes % 60) + '분' : minutes ? minutes + '분' : seconds + '초';
  return since + '부터 ' + span + '째 대기 중입니다';
}
export const otherProvider = name => name === 'codex' ? 'claude' : 'codex';

// The ledger records which file answered as a provider. A substitute on PATH has another path and digest.
const executables = new Map();
export function providerExecutable(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    let path;
    try { path = realpathSync(join(directory, name)); accessSync(path, constants.X_OK); }
    catch { continue; }
    const info = statSync(path), key = path + ':' + info.size + ':' + info.mtimeMs;
    if (!executables.has(key)) executables.set(key, {path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex')});
    return executables.get(key);
  }
  return null;
}

// Each model call leaves its wall-clock time and the token and cost figures the CLI reported.
// The ledger keeps them beside the assignment so a stage's cost can be read later.
const finished = [];
export function takeCalls() { return finished.splice(0); }
// The final text of each model reply is kept as read, before it is parsed, so an answer that carried no change
// can be read later as the model wrote it. Text beyond 262,144 bytes is cut to its first 65,536.
const replies = [];
export function takeAnswers() { return replies.splice(0); }
function keepReply(provider, text) {
  const bytes = Buffer.byteLength(text), whole = bytes <= 262144;
  const kept = whole ? text : Buffer.from(text).subarray(0, 65536).toString('utf8').replace(/\uFFFD+$/u, '');
  replies.push({ provider, sha256: createHash('sha256').update(text).digest('hex'), bytes, text: kept, truncated: !whole });
}
const counted = (target, key, value) => { if (Number.isFinite(value)) target[key] = value; };

export function assign(preferred, invoke) {
  if (!['codex', 'claude'].includes(preferred)) throw new Error('지원하지 않는 모델 제공자입니다.');
  takeCalls();
  const recorded = result => { const calls = takeCalls(); return calls.length ? { ...result, calls } : result; };
  try {
    return recorded({ preferred, provider: preferred, response: invoke(preferred), executable: providerExecutable(preferred) });
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    const alternate = otherProvider(preferred);
    return recorded({ preferred, provider: alternate, fallback: error.message, response: invoke(alternate), executable: providerExecutable(alternate) });
  }
}

export function unavailable(reason) {
  if (/rate.limit|quota|usage.limit|out of extra usage|hit your (?:\d+[- ]hour|session|weekly|monthly(?: spend)?) limit/i.test(reason)) return 'quota';
  if (/not logged in|login required|unauthorized|authentication failed|invalid.*token|please run.*login/i.test(reason)) return 'authentication';
  if (/connection refused|connection reset|connection failed|workspace routing discovery failed|could not connect|service unavailable|server overloaded|stream disconnected|unable to connect|\b(?:502|503|504)\b/i.test(reason)) return 'service';
}

export function oneShot(provider, instruction, packet, images = [], isolation, { timeout = 180000 } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-model-')));
  const output = join(dir, 'reply.json');
  let input = instruction + '\nReturn a single JSON object without Markdown. Do not invoke tools.\n' + JSON.stringify(packet);
  const call = { provider }, started = performance.now();
  try {
    const disabled = ['shell_tool', 'unified_exec', 'apps', 'multi_agent', 'memories', 'skill_search', 'hooks', 'plugins'];
    if (isolation) disabled.push('code_mode_host', 'browser_use', 'computer_use', 'image_generation', 'view_image',
      'multi_agent_v2', 'remote_plugin', 'goals', 'tool_suggest', 'sleep_tool', 'shell_snapshot', 'workspace_dependencies');
    const auditCodex = isolation ? ['--ignore-rules', '--enable', 'skip_host_skill_discovery',
      '-c', 'skills.include_instructions=false', '-c', 'mcp_servers={}', '-c', 'history.persistence="none"',
      '-c', 'analytics.enabled=false', '-c', 'tools.update_plan.enabled=false'] : [];
    const args = provider === 'codex'
      ? [...(isolation ? ['--no-daemon'] : []), 'exec', ...auditCodex, '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--json',
        ...disabled.flatMap(feature => ['--disable', feature]), '-c', 'web_search="disabled"',
        '-c', 'project_doc_max_bytes=0', '-c', 'approval_policy="never"', '-c', 'default_permissions="pipeline"',
        '-c', 'permissions.pipeline.filesystem={":workspace_roots"="read"}', '-c', 'permissions.pipeline.network.enabled=false', '-o', output, '-']
      : ['-p', ...(isolation ? ['--safe-mode', '--permission-mode', 'dontAsk', '--max-turns', '1'] : []), '--restricted', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--disable-slash-commands', '--no-session-persistence', '--setting-sources', '', '--output-format', 'json'];
    if (images.length && provider === 'codex') {
      for (const [index, image] of images.entries()) {
        const path = join(dir, index + '.png');
        writeFileSync(path, Buffer.from(image, 'base64'), {mode:0o400});
        args.splice(args.length - 1, 0, '--image', path);
      }
    } else if (images.length) {
      args.splice(-1,1,'stream-json','--input-format','stream-json','--verbose');
      const content = [{type:'text',text:input}, ...images.map(data=>({type:'image',source:{type:'base64',media_type:'image/png',data}}))];
      input = JSON.stringify({type:'user',message:{role:'user',content}}) + '\n';
    } else if (isolation && provider === 'claude') {
      args.splice(-1, 1, 'stream-json', '--verbose');
    }
    const options = { cwd: dir, input, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout, killSignal: 'SIGKILL' };
    checkCancellation();
    const run = isolation ? confined(provider,args,options,isolation) : spawnSync(provider,args,options);
    if (['ENOENT', 'EACCES', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(run.error?.code)) throw Object.assign(new Unavailable(provider + '/' + run.error.code),{code:run.error.code});
    if (run.error) throw run.error;
    let response;
    let diagnostic = '';
    if (provider === 'claude') {
      const raw = run.stdout.trim();
      const events = raw && (images.length || isolation) ? raw.split('\n').map(line=>JSON.parse(line)) : [];
      const envelope = events.length ? events.findLast(event=>event.type === 'result') ?? {} : raw ? JSON.parse(raw) : {};
      if (isolation && run.status === 0 && envelope.subtype === 'success') {
        const init = events.find(event=>event.type === 'system' && event.subtype === 'init');
        if (!Array.isArray(init?.tools) || init.tools.length || !Array.isArray(init.mcp_servers) || init.mcp_servers.length ||
            events.some(event=>event.message?.content?.some?.(block=>block.type.includes('tool_use'))) ||
            envelope.num_turns !== 1 || envelope.permission_denials?.length) throw Error('허용되지 않은 감사 세션 또는 모델 도구 호출입니다.');
      }
      counted(call, 'input_tokens', envelope.usage?.input_tokens);
      counted(call, 'output_tokens', envelope.usage?.output_tokens);
      counted(call, 'cached_input_tokens', envelope.usage?.cache_read_input_tokens);
      counted(call, 'cost_usd', envelope.total_cost_usd);
      if (envelope.is_error || run.status !== 0) diagnostic = String(envelope.result ?? run.stderr);
      else if (envelope.subtype === 'success') response = envelope.result;
    } else {
      const events = run.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
      if (events.some(e => e.item && (isolation ? !['reasoning', 'agent_message', 'error'].includes(e.item.type)
        : /command_execution|mcp_tool_call|web_search|file_change/.test(e.item.type)))) throw new Error('허용되지 않은 모델 도구 호출입니다.');
      const usage = events.findLast(e => e.type === 'turn.completed')?.usage;
      counted(call, 'input_tokens', usage?.input_tokens);
      counted(call, 'output_tokens', usage?.output_tokens);
      counted(call, 'cached_input_tokens', usage?.cached_input_tokens);
      if (run.status === 0 && events.some(e => e.type === 'turn.completed')) response = readFileSync(output, 'utf8');
      else diagnostic = events.filter(e => e.type === 'error' || e.type === 'turn.failed').map(e => e.message ?? e.error?.message).join(' ') || run.stderr;
    }
    if (typeof response !== 'string' || run.status !== 0) {
      const reason = unavailable(diagnostic);
      if (reason) throw Object.assign(new Unavailable(provider + '/' + reason),{code:'PROVIDER_'+reason.toUpperCase()});
      throw new Error(provider + ' 실행 실패 (exit ' + run.status + ')');
    }
    keepReply(provider, response);
    return JSON.parse(response);
  } finally {
    call.ms = Math.round(performance.now() - started);
    finished.push(call);
    rmSync(dir, { recursive: true, force: true });
  }
}
