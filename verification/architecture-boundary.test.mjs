import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {infrastructureAsset,scan,violations} from './architecture-boundary.mjs';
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
    "spawnSync('docker',['run'])", "spawnSync('ruby',['script.rb'])", "execFile('lua',['driver.lua'])", "spawn('/usr/bin/bwrap',args)", "execFile('/usr/bin/clang',args)",
    "execFile('/usr/bin/npm',['test'])", "const cmd='cd app && npx tool'",
  ]) assert.deepEqual(violations(source,'src/core/fixture.mjs'),['src/core/fixture.mjs:1']);
  assert.deepEqual(violations("spawn('/usr/bin/bwrap',args)",'adapters/sample/verify.mjs',{adapter:true}),['adapters/sample/verify.mjs:1']);
  assert.deepEqual(violations("readFileSync(policy.path); spawnSync(rule.cmd, rule.args)",'core.mjs'),[]);
  assert.deepEqual(violations("import {readFile} from 'fs';",'src/core/fixture.mjs'),[]);
  assert.deepEqual(violations('// Swift example\nif (status !== 0) reject();','entry.mjs'),[]);
});

test('refuse container manifests and Ubuntu images among package assets',t=>{
  const dir=mkdtempSync(join(tmpdir(),'package-assets-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ['Dockerfile','worker.Dockerfile','Dockerfile.test','compose.override.yaml','docker-compose.yml'])
    assert.equal(infrastructureAsset(join(dir,name)),true,name);
  const path=join(dir,'config.yaml');
  for (const line of ['FROM ubuntu:22.04','image: ubuntu','"docker.io/library/ubuntu@sha256:123"']) {
    writeFileSync(path,line);
    assert.equal(infrastructureAsset(path),true,line);
  }
  writeFileSync(path,'runtime: native');
  assert.equal(infrastructureAsset(path),false);
});

test('the provider port can only forward the declared adapter functions',()=>{
  const bridge="export {confined,sealAuditProviders} from './adapters/macos/razbor.mjs';";
  assert.deepEqual(violations(bridge,'razbor-sandbox.mjs'),[]);
  for (const source of ['','export const confined=1;',bridge+"spawnSync('npm',['ls']);",bridge.replace('confined','other'),bridge.replace('macos','unregistered')])
    assert.ok(violations(source,'razbor-sandbox.mjs').length);
  assert.ok(violations(bridge,'src/core/shared/provider.mjs').length);
});
