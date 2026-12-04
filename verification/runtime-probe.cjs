// Test observer, loaded only by the isolated release fixtures. The package does not ship this file.
const processTools = require('node:child_process');
const {syncBuiltinESMExports} = require('node:module');
const fs = require('node:fs');
const path = require('node:path');

const original = processTools.spawnSync;
processTools.spawnSync = function (executable, args, options) {
  const entry = args?.[0];
  const adapter = typeof entry === 'string' && path.basename(entry) === 'verify.mjs';
  if (executable === process.execPath && adapter && typeof options?.input === 'string') {
    const packet = JSON.parse(options.input);
    const {LUBYANKA_TEST_TRACE:trace, LUBYANKA_TEST_SENSOR:sensor} = process.env;
    if (trace) fs.appendFileSync(trace, JSON.stringify(packet.args) + '\n');
    if (sensor && packet.args?.at(-1) === 'verify.cjs') {
      const sessions = path.join(sensor, 'sessions.jsonl');
      const countFile = path.join(sensor, 'sample-count');
      const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile)) : 0;
      const latest = fs.existsSync(sessions) && JSON.parse(fs.readFileSync(sessions,'utf8').trimEnd().split('\n').at(-1));
      if (latest?.id === 'TASK-02' && latest.role === 'auditor' && count < 2) {
        // The registered synthetic sensor observes a drift only on its first two merge checks.
        packet.args = ['/usr/bin/env', 'FIXTURE_SENSOR_OFFSET=0.4', ...packet.args];
        fs.writeFileSync(countFile, String(count + 1));
        options = {...options, input:JSON.stringify(packet)};
      }
    }
  }
  return original.call(this, executable, args, options);
};
syncBuiltinESMExports();
