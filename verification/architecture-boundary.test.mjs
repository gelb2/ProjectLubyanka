import assert from 'node:assert/strict';
import test from 'node:test';
import {scan,violations} from './architecture-boundary.mjs';
test('reject host branches and static dependencies in the producer and its package entry points',()=>{
  assert.deepEqual(scan(),[]);
  for (const source of ['if (name === "react-native") run();','switch (config.swift) {}','import("next/server");',
    "export {mount} from 'svelte';", "import('unlisted-framework');", "import('../../../outside.mjs');",
    'import "../adapters/javascript/analysis.mjs";','const flag = /VasariArtwork/i;']) {
    assert.deepEqual(violations(source,'src/core/fixture.mjs'),['src/core/fixture.mjs:1']);
  }
  for (const source of [
    "readFileSync(join(root,'package.json'))", "spawnSync('npm',['test'])", "spawnSync('npx',['tsc'])",
    "const path=root+'/node_modules/tools'", "if (file.endsWith('.tsx')) run()",
    "execFile('/usr/bin/npm',['test'])", "const cmd='cd app && npx tool'",
  ]) assert.deepEqual(violations(source,'src/core/fixture.mjs'),['src/core/fixture.mjs:1']);
  assert.deepEqual(violations("readFileSync(policy.path); spawnSync(rule.cmd, rule.args)",'core.mjs'),[]);
  assert.deepEqual(violations("import {readFile} from 'fs';",'src/core/fixture.mjs'),[]);
  assert.deepEqual(violations('// Swift example\nif (status !== 0) reject();','entry.mjs'),[]);
});
