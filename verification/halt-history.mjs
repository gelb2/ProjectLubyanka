// Validate incomplete copies of a real fixture journal without editing the execution evidence.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';

export async function checkHistory(bin,root,ledger) {
  const {validateHalts}=await import(join(dirname(realpathSync(bin)),'src/core/control/halt.mjs'));
  await validateHalts(root,ledger);
  const task=ledger.tasks.find(t=>t.state==='QUARANTINED');
  const final=task.decisions.at(-1);
  const sample=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-proof-history-')));
  const path=rev=>join(sample,'.git','lubyanka','gosplan',String(rev).padStart(12,'0'),'ledger.json');
  async function checkRevision(revision,change) {
    const file=path(revision),bytes=readFileSync(file),state=JSON.parse(bytes);
    change(state.tasks.find(t=>t.id===task.id));
    rmSync(file);writeFileSync(file,JSON.stringify(state));
    try {await assert.rejects(()=>validateHalts(sample,ledger),/^Error: ILLEGAL_HALT/u);}
    finally {writeFileSync(file,bytes);}
  }
  try {
    execFileSync('git',['init','-q',sample]);
    mkdirSync(join(sample,'.git','lubyanka'));
    cpSync(join(root,'.git','lubyanka','gosplan'),join(sample,'.git','lubyanka','gosplan'),{recursive:true});
    await checkRevision(final.revision-1,t=>{delete t.worker;});
    const decision=task.decisions.find(d=>d.action==='REMEASURE');
    if (decision) {
      const old=JSON.parse(readFileSync(path(decision.revision-1))).tasks.find(t=>t.id===task.id);
      const field=old.politruk?.digest?'politruk':'voenpred';
      await checkRevision(decision.revision,t=>{t[field]=old[field];});
      await checkRevision(final.revision-1,t=>{t[field]=old[field];});
    }
  } finally {rmSync(sample,{recursive:true,force:true});}
}
