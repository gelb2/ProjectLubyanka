import { readFileSync, realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { decide } from '../src/core/session/device.mjs';
import { checkDecision, lower } from '../src/core/session/port.mjs';
import { refusal, SAME } from '../src/core/shared/refusal.mjs';

// The shared frame of a session adapter: the process it runs in, the declaration it reads, the core it calls.
// What a product says and how it wants the answer shaped stay in the adapter's own file.
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const readDeclaration = (dir) => JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
export const isEntry = (url) => Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(url);

// A tool of the package itself is told apart from the host's tools by the prefix the declaration names.
export function classify(declaration, name, input) {
  if (typeof name === 'string' && declaration.packagePrefix && name.startsWith(declaration.packagePrefix)) {
    const tool = name.slice(declaration.packagePrefix.length);
    return { class: 'package', name, package: { tool: ['workflow', 'inspect'].includes(tool) ? tool : 'device', args: input } };
  }
  const declared = declaration.tools?.find(row => row.name === name);
  if (declared) return { class: declared.class, name, ...(declared.open ? { open: true } : {}),
    ...(declared.class === 'shell' && typeof input?.command === 'string' ? { shell: { command: input.command, background: false } } : {}) };
  if (typeof input?.command === 'string') return { class: 'shell', name, shell: { command: input.command, background: false } };
  return { class: 'other', name };
}

// One hook is one process: read the product's event, ask the core, answer in the product's shape.
export async function runHook(adapter, args) {
  // Replacement refs and grafts are local and unverified. No command of this package reads through them.
  process.env.GIT_NO_REPLACE_OBJECTS = '1';
  process.env.GIT_GRAFT_FILE = devNull;
  const raw = JSON.parse(readFileSync(0, 'utf8'));
  const [root, workspace] = args;
  const event = adapter.toEvent(raw, { root, workspace });
  const value = lower(checkDecision(await decide(event)), adapter.declaration, event);
  console.log(JSON.stringify(adapter.fromDecision(value, raw)));
}

export async function main(adapter, [mode, ...args]) {
  try {
    if (mode === 'hook') await runHook(adapter, args);
    else if (mode === 'describe') console.log(JSON.stringify({ declaration: adapter.declaration }));
    else if (mode === 'install') console.log(JSON.stringify(await adapter.install(JSON.parse(readFileSync(0, 'utf8')))));
    else if (mode === 'run' && adapter.run) console.log(JSON.stringify(await adapter.run(args, readFileSync(0, 'utf8'))));
    else throw refusal('SESSION-ADAPTER-COMMAND', 'INPUT', '세션 어댑터 명령 오류', { cause: SAME, next: 'hook, describe, install, run 가운데 하나로 부르세요.' });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
