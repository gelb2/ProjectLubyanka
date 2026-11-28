// Synthetic provider boundary for installed-CLI tests. Never used by the published package.
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
export function fixtureAbortAuditor(directory, env, verdict) {
  const folder=join(directory,'abort-auditor');
  mkdirSync(folder,{recursive:true});
  const file=join(folder,'claude');
  writeFileSync(file, `#!/usr/bin/env node
const fs=require('node:fs');
const input=fs.readFileSync(0,'utf8');
const packet=JSON.parse(input.slice(input.indexOf('without Markdown. Do not invoke tools.\\n')+'without Markdown. Do not invoke tools.\\n'.length));
if (!packet.claim || input.includes('PRIVATE_CANARY')) process.exit(9);
fs.appendFileSync(${JSON.stringify(join(folder,'sessions'))},process.pid+'\\n');
const result={verdict:${JSON.stringify(verdict)},coord:packet.claim.blocking_coord,evidence:'Pinned synthetic proof at '+packet.claim.blocking_coord};
console.log(JSON.stringify({subtype:'success',result:JSON.stringify(result)}));
`,{mode:0o755});
  return {...env,PATH:folder+':'+env.PATH};
}
