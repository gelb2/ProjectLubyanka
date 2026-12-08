import { createInterface } from 'node:readline';
import { controlLease } from '../control/halt.mjs';
import { git, gitText } from '../shared/lab.mjs';
import { workflow, help } from './workflow.mjs';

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
            'scan: {scope,basis:{contract},intake?}; scope maps TASK-01 etc. to {read,write,snapshots,intentional_constraints}. Each intentional constraint must quote that task verbatim. Set intake.kind to change for an existing behavior change. The tracked host GOST supplies verification commands. plan: {instruction,decisions}. verify: omit scenario unless the host has registered a scenario inventory; supply original observations, never a stage name. finish: submit the host review with original instruction, target:{task,phase,tree}, claims and independent evidence. For missing fields call status and retry finish on this task.',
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

export async function serve(root) {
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
                ? await controlLease(root,'session-control', () => workflow(root, args))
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
