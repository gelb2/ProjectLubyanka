import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The runner fingerprint binds these package files. The last row of the release table must be the digests of
// the files this package holds now: a release that changed one of them without adding a row would leave the
// tasks it dispatches unable to find their own fingerprint after the next version.
const pathOf = {
  'macos/verify': 'adapters/macos/verify.mjs', 'native/harness': 'adapters/native/harness.mjs', 'native-runtime': 'native-runtime.mjs',
  snapshot: 'src/core/shared/snapshot.mjs', lab: 'src/core/shared/lab.mjs', 'razbor-sandbox': 'razbor-sandbox.mjs',
  provider: 'src/core/shared/provider.mjs', 'verify-adapter': 'verify-adapter.mjs', 'worker-processes': 'src/core/sharashka/worker-processes.mjs',
  'macos/razbor': 'adapters/macos/razbor.mjs', 'native/verify': 'adapters/native/verify.mjs', 'native/target': 'adapters/native/target.mjs',
};

export async function checkRuntimeSealTable(packageDir) {
  const { runtimeSeals } = await import(pathToFileURL(join(packageDir, 'src/core/shared/formats.mjs')).href);
  const last = runtimeSeals.at(-1);
  const sha = label => createHash('sha256').update(readFileSync(join(packageDir, pathOf[label]))).digest('hex');
  const now = {
    entry: { macos: sha('macos/verify'), native: sha('native/harness') },
    files: Object.fromEntries(last.files.map(([label]) => [label, sha(label)])),
  };
  const sealed = { entry: { macos: last.entry.macos.sha256, native: last.entry.native.sha256 }, files: Object.fromEntries(last.files) };
  assert.deepEqual(Object.keys(sealed.files), Object.keys(pathOf).filter(label => !['macos/verify', 'native/harness'].includes(label)),
    'the last row binds the files the fingerprint binds, in order');
  const changed = [...(now.entry.macos !== sealed.entry.macos ? ['macos/verify'] : []), ...(now.entry.native !== sealed.entry.native ? ['native/harness'] : []),
    ...Object.keys(now.files).filter(label => now.files[label] !== sealed.files[label])];
  assert.deepEqual(changed, [], 'the release table needs a new row: these files changed since its last row (' + last.since + '–' + last.through + '): ' + changed.join(', '));
  return last;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] ?? fileURLToPath(new URL('../packages/lubyanka/', import.meta.url)));
  const row = await checkRuntimeSealTable(dir);
  console.log('Runtime seals: the last row of the release table (' + row.since + '–' + row.through + ') matches the hashed package files.');
}
