// The shell harness owns the workspace, profile and installed binary.
import {trustProjectHooks} from './continuation-native.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const workspace = process.cwd(),
  root = join(workspace, 'project');
const controlled=process.argv[2]==='controlled';
const order = 'Update the example greeting.';
mkdirSync(root);
const git = (...args) => execFileSync('git', args, { cwd: root });
const bin = process.argv[3];
const cli = (...args) => execFileSync(process.execPath, [bin,...args]);
git('init', '-qb', 'dev');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
cli('adopt', root);
cli('session-install', root, '--workspace', workspace, '--allow-workflow');
writeFileSync(join(root, 'greeting.txt'), 'old\n');
git('add', '.');
git('commit', '-qm', 'baseline');
// The fixed responses ask the native client to edit a fixture, then submit a real MCP begin call.
let client, continued=false;
let step = 0,
  denied = false,
  started = false;
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) {
    res.writeHead(404).end();
    return;
  }
  let raw = '';
  for await (const bytes of req) raw += bytes;
  const { input, tools } = JSON.parse(raw);
  for (const result of input.filter((row) => row.type === 'function_call_output')) {
    const text = JSON.stringify(result.output);
    if (result.call_id === 'call1') denied ||= text.includes('blocked by PreToolUse');
    if (result.call_id === 'call2') started ||= text.includes('selfCritique') && text.includes(order);
  }
  step++;
  if (step>3 && raw.includes('ILLEGAL_HALT')) {
    continued=true;
    res.writeHead(400).end('Stop continuation observed.');
    return;
  }
  let item;
  if (step <= 2) {
    const key = step === 1 ? 'exec_command' : 'workflow';
    const namespace = tools.find((group) => group.tools?.some((tool) => tool.name === key));
    const session = raw.match(/Session: ([a-f0-9]{64})/u)?.[1];
    item = {
      type: 'function_call',
      id: 'fc' + step,
      call_id: 'call' + step,
      name: key,
      ...(namespace ? { namespace: namespace.name } : {}),
      arguments: JSON.stringify(
        step === 1 ? { cmd: 'echo unchecked > project/greeting.txt' } : { action: 'begin', session },
      ),
    };
  } else {
    item = {
      type: 'message',
      id: 'done',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Probe finished.' }],
    };
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, event) => res.write('data: ' + JSON.stringify({ type, ...event }) + '\n\n');
  const response = { id: 'response-' + step, object: 'response', status: 'in_progress', output: [] };
  send('response.created', { response });
  send('response.output_item.added', { output_index: 0, item });
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', {
    response: {
      ...response,
      status: 'completed',
      output: [item],
      usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 },
    },
  });
  res.end();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const profile = process.env.CODEX_HOME;
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    join(profile, 'config.toml'),
    [
      'model = "gpt-5"',
      'model_provider = "fixture"',
      '[features]',
      'hooks = true',
      '[model_providers.fixture]',
      'name = "fixture"',
      'wire_api = "responses"',
      'base_url = "http://127.0.0.1:' + server.address().port + '/v1"',
      '[projects.' + JSON.stringify(workspace) + ']',
      'trust_level = "trusted"',
    ].join('\n'),
  );

  await trustProjectHooks(workspace,process.env);
  const orderFile=join(workspace,'order.txt');
  writeFileSync(orderFile,order);
  client = spawn(controlled?process.execPath:'codex', controlled?[bin,'session-run',root,orderFile]:['exec', '--skip-git-repo-check', '--ephemeral', '--json', order], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
  });
  let delivered=false,tail='';
  client.stdout.setEncoding('utf8').on('data',chunk=>{
    tail+=chunk;
    delivered ||= tail.includes('Probe finished.');
    tail=tail.slice(-64);
  });
  let diagnostic = '';
  client.stderr.on('data', (bytes) => {
    diagnostic = (diagnostic + bytes).slice(-4000);
  });
  const exit = await new Promise((resolve, reject) => {
    client.once('close', resolve);
    client.once('error', reject);
  });
  assert.equal(delivered,!controlled,'Premature answer visibility');
  console.log('Native '+(controlled?'controlled runner':'raw JSON')+' emitted provisional text: '+delivered);
  assert.ok(continued, 'Native Stop did not cause another model request · exit '+exit+' '+diagnostic);
  assert.equal(denied, true, 'Native client did not deny a direct edit');
  assert.equal(started, true, 'Native MCP did not begin the original order · ' + diagnostic);
  assert.equal(readFileSync(join(root, 'greeting.txt'), 'utf8'), 'old\n');
  console.log(
    'Native Codex: nested host checkout, direct edit denied by the client, approved workflow accepted the original order, premature Stop caused a continuation.',
  );
} finally {
  server.closeAllConnections();
  server.close();
}
