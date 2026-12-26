import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = name => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');

// The session modes that run on a packed install without a model must be suites of the release command, or the compatibility
// they hold (device-compat) and the answers they check (unchanged-questions) are run by nobody.
test('the model-free session-installed modes are registered in release.mjs and full-suite.sh', () => {
  const release = read('release.mjs');
  const suites = new Set([...release.matchAll(/\['session-installed\.mjs',image,'([a-z-]+)'\]/gu)].map(match => match[1]));
  for (const mode of ['cancel', 'openings', 'amendments', 'actions', 'carry', 'worktree', 'device-compat', 'unchanged-questions', 'unchanged-rescouted'])
    assert.ok(suites.has(mode), mode + ' is not a suite of release.mjs');
  const full = read('full-suite.sh');
  for (const mode of ['device-compat', 'unchanged-questions', 'unchanged-rescouted']) assert.match(full, new RegExp('session-installed\\.mjs .* native ' + mode + '\\n', 'u'), mode);
});
