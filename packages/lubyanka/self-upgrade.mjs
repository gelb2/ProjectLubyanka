import {spawnSync} from 'node:child_process';
import {existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// This package reaches a host through a package manager. A delivery adapter knows what a change of
// this package's own version looks like in a host tree and confirms it against the official release.
export function selfUpgrade(root,base,tree) {
  const adapters=fileURLToPath(new URL('./adapters/',import.meta.url));
  for (const name of readdirSync(adapters).sort()) {
    const entry=join(adapters,name,'self-upgrade.mjs');
    if (!existsSync(entry)) continue;
    const child=spawnSync(process.execPath,[entry],{input:JSON.stringify({root,base,tree}),encoding:'utf8',timeout:120000,maxBuffer:1024*1024});
    if (child.error || child.status!==0) continue;
    let result;
    try { result=JSON.parse(child.stdout); } catch { continue; }
    if (result?.upgrade===true || result?.reason) return result;
  }
  return {upgrade:false};
}
