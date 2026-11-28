import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {measureManuscripts} from './manuscript-inventory.mjs';

test('preserve the attachment filename and raw binary bytes through Git and reject later changes',()=>{
  const temp=mkdtempSync(join(tmpdir(),'manuscript-'));
  try {
    const name='자료 (원문).pdf', relative='originals/0001/'+name;
    const bytes=Buffer.concat([Buffer.from('%PDF-1.7\r\n%'),Buffer.from([255,0,131,13,10])]);
    mkdirSync(join(temp,'originals/0001'),{recursive:true});
    const digest=b=>createHash('sha256').update(b).digest('hex');
    const receipt='| 0001 | [첨부](originals/0001/'+encodeURIComponent(name)+') | 시험 | 원문 | `'+digest(bytes)+'` |\n';
    writeFileSync(join(temp,'README.md'),receipt);
    writeFileSync(join(temp,relative),bytes);
    const git=(...args)=>execFileSync('git',args,{cwd:temp,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
    git('init','--template=','-q','-b','develop');
    writeFileSync(join(temp,'.gitattributes'),'originals/** -text -filter -ident\n');
    git('add','.');git('-c','user.name=Fixture','-c','user.email=f@example.invalid','commit','-qm','attachment');
    assert.equal(digest(git('show','HEAD:'+relative)),digest(bytes));assert.equal(measureManuscripts(temp),1);
    writeFileSync(join(temp,relative),Buffer.from(bytes).fill(0,1,2));assert.throws(()=>measureManuscripts(temp),/지문/u);
    writeFileSync(join(temp,relative),bytes);writeFileSync(join(temp,'README.md'),receipt+receipt);assert.throws(()=>measureManuscripts(temp));
  } finally {rmSync(temp,{force:true,recursive:true});}
});
