// Exercise the installed controller loop directly in the provider and state-machine fixtures.
import { dirname, join } from 'node:path';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [bin,root,...args] = process.argv.slice(2);
try {
  const api = await import(pathToFileURL(join(dirname(realpathSync(bin)),'execute.mjs')));
  const result = await api.execute(realpathSync(root),...args);
  console.log(JSON.stringify(result));
  if (['partial','pending'].includes(result.status)) process.exitCode = 2;
} catch (error) { console.error(error.message); process.exitCode = 1; }
