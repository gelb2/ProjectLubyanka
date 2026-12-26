#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { devNull } from 'node:os';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitText } from './src/core/shared/lab.mjs';
import { legacyAdapter } from './src/core/session/port.mjs';
import { serve } from './src/core/session/mcp.mjs';
import { refusal, SAME } from './src/core/shared/refusal.mjs';

// The old entry point. Registrations written up to 0.14.7 call `session.mjs hook` and `session.mjs serve`,
// and they keep working: `hook` hands the process to the adapter that declares the legacy entry, `serve`
// runs the core's tool server. The functions other files import come from the core.
export {
  afterClientExit, awaited, cancellationAttempt, cancellationOrder, selectedApproval, sessionOutcome, submitCancellation,
} from './src/core/session/workflow.mjs';

const entry = fileURLToPath(import.meta.url);

if (process.argv[1] && (await realpath(process.argv[1])) === entry) {
  // Replacement refs and grafts are local and unverified. No command of this package reads through them.
  process.env.GIT_NO_REPLACE_OBJECTS = '1';
  process.env.GIT_GRAFT_FILE = devNull;
  try {
    const mode = process.argv[2];
    if (mode === 'hook') {
      // The adapter reads the event from the same standard input and answers on the same output.
      const child = spawnSync(process.execPath, [legacyAdapter(dirname(entry)).entry, 'hook', ...process.argv.slice(3)], { stdio: 'inherit' });
      if (child.error) throw child.error;
      process.exitCode = child.status ?? 2;
    } else if (mode === 'serve')
      await serve(
        await realpath(process.argv[3] || gitText(process.cwd(), ['rev-parse', '--show-toplevel'])),
      );
    else throw refusal('SESSION-ADAPTER-COMMAND', 'INPUT', '세션 어댑터 명령 오류', { cause: SAME, next: 'hook 또는 serve로 부르세요.' });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
