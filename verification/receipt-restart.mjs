// Loaded only in the disposable installed-client process. Kill it after an actual
// atomic rename, so neither a finally block nor an orderly shutdown can run.
import { syncBuiltinESMExports } from 'node:module';
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';

const rename = fs.rename.bind(fs);
fs.rename = async (from, to) => {
  await rename(from, to);
  const name = basename(to);
  let boundary = name;
  if (name === 'task.json') {
    const state = JSON.parse(await fs.readFile(to));
    if (state.pendingRequest?.prepared) boundary = 'prepared';
    else if (state.pendingRequest) boundary = state.pendingRequest.kind;
    else if (state.finished) boundary = 'finished';
  }
  if (boundary === process.env.LUBYANKA_TRIAL_BOUNDARY) process.kill(process.pid, 'SIGKILL');
};
syncBuiltinESMExports();
