// Host-reported cases, each checked on temporary Git repositories with the installed CLI.
// The case IDs match the feedback ledger kept outside this repository.
import {configureWorkflow} from './workflow-project.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const bin=resolve(process.argv[2]);
const base=realpathSync(mkdtempSync(join(tmpdir(),'lubyanka-feedback-')));
const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:base,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
  GIT_AUTHOR_NAME:'fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
const sh=(cmd,args,cwd)=>{ const r=spawnSync(cmd,args,{cwd,env,encoding:'utf8'}); return {code:r.status,out:((r.stdout||'')+(r.stderr||'')).trim(),stdout:r.stdout||''}; };
const ok=(r,what)=>{ assert.equal(r.code,0,what+' · '+r.out.slice(-400)); return r; };

function project({order='Read contract.md',config}={}) {
  const root=join(mkdtempSync(join(base,'p-')),'repo');
  mkdirSync(root);
  const git=(...a)=>sh('git',a,root);
  git('init','-q','-b','develop');
  configureWorkflow(root,bin,env,'native','develop',[order]);
  const path=join(root,'lubyanka.json'), settings=JSON.parse(readFileSync(path));
  settings.releaseBranch='main';
  config?.(settings,root);
  writeFileSync(path,JSON.stringify(settings));
  writeFileSync(join(root,'contract.md'),'fixed\n');
  writeFileSync(join(root,'README.md'),'a\n');
  git('add','.'); ok(git('commit','-qm','baseline'),'baseline'); git('branch','main');
  const at=cwd=>(action,...rest)=>sh(process.execPath,[bin,action,cwd,...rest],cwd);
  const side=(name,text)=>{ const file=join(root,'..',name); writeFileSync(file,text); return file; };
  return {root,git,order,at,cli:at(root),side};
}
function planned(p,cwd,ids) {
  const cli=p.at(cwd);
  const doc=JSON.parse(ok(cli('begin',p.side('order',p.order),'--kind','answer'),'begin').stdout).selfCritique[0];
  const quote=doc.content.trim().split('\n').find(line=>line.trim());
  ok(cli('plan',p.side('plan.json',JSON.stringify({instruction:p.order,decisions:ids.map(id=>({id,path:doc.path,quote,
    decision:'Read contract.md',reason:'r',falsifier:'f'}))}))),'plan');
  return cli('verify','plan');
}
const commit=(p,file,text,message)=>{ appendFileSync(join(p.root,file),text); ok(p.git('commit','-qam',message),message); return p.git('rev-parse','HEAD').out; };

try {
  { // F-01: the release branch takes integrated commits and refuses others.
    const p=project();
    commit(p,'README.md','b\n','integrated');
    ok(p.git('checkout','-q','-b','side','main'),'side'); const rogue=commit(p,'README.md','rogue\n','not integrated');
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks');
    ok(p.git('checkout','-q','main'),'main');
    const refused=p.git('merge','--ff-only','side');
    assert.notEqual(refused.code,0,'a commit outside the integration branch must not reach the release branch');
    ok(p.git('reset','-q','--hard','HEAD'),'reset');
    ok(p.git('merge','--ff-only','develop'),'release fast-forward to the integration commit');
    assert.equal(p.git('rev-parse','main').out,p.git('rev-parse','develop').out);
    assert.notEqual(p.git('rev-parse','main').out,rogue);
  }
  { // F-02: a shared branch follows the commit its recorded remote has, and nothing else.
    const p=project(), remote=join(p.root,'..','remote.git'), other=join(p.root,'..','other');
    ok(sh('git',['clone','-q','--bare',p.root,remote],base),'remote'); p.git('remote','add','origin',remote); p.git('fetch','-q');
    p.git('branch','--set-upstream-to=origin/develop','develop');
    ok(p.git('checkout','-q','-b','side'),'side'); const rogue=commit(p,'README.md','rogue\n','local only');
    ok(p.git('checkout','-q','develop'),'develop'); ok(p.cli('install-hooks'),'install-hooks');
    ok(sh('git',['clone','-q',remote,other],base),'clone'); const o=(...a)=>sh('git',a,other);
    o('checkout','-q','-b','feat/y'); appendFileSync(join(other,'README.md'),'c\n'); o('commit','-qam','pr');
    o('checkout','-q','develop'); o('merge','-q','--no-ff','-m','Merge PR','feat/y'); ok(o('push','-q','origin','develop'),'push');
    // A remote-tracking ref written locally is not what the remote has.
    ok(p.git('update-ref','refs/remotes/origin/develop',rogue),'spoofed tracking ref');
    assert.notEqual(p.git('merge','--ff-only','origin/develop').code,0,'a spoofed remote-tracking ref must not move the integration branch');
    ok(p.git('reset','-q','--hard','HEAD'),'reset');
    // Pushing another commit to the remote integration branch is refused before it leaves.
    assert.notEqual(p.git('push','-q','origin','side:develop').code,0,'only the local integration branch is pushed to the remote one');
    ok(p.git('pull','-q','--ff-only'),'pull the remote merge');
    assert.equal(p.git('rev-parse','develop').out,o('rev-parse','develop').out);
    assert.equal(p.git('status','--short').out,'');
    ok(p.cli('begin',p.side('order',p.order),'--kind','answer'),'begin after a recorded pull');
    // A remote repointed after install-hooks is not the recorded authority.
    const elsewhere=join(p.root,'..','elsewhere.git');
    ok(sh('git',['clone','-q','--bare',other,elsewhere],base),'second remote');
    ok(o('checkout','-q','-b','later'),'later'); appendFileSync(join(other,'README.md'),'d\n'); o('commit','-qam','later');
    ok(o('push','-q',elsewhere,'later:develop'),'push elsewhere');
    ok(p.git('remote','set-url','origin',elsewhere),'repoint');
    assert.notEqual(p.git('pull','-q','--ff-only').code,0,'a repointed remote must be registered again');
  }
  { // F-04: the plan record names requirements the reviewer linked to no passage; a host may refuse them.
    const rows=[{quote:'Change value.',ids:['VALUE']},{quote:'Keep wording.',ids:['VALUE']}];
    const setup=strict=>project({order:'Change value. Keep wording.',config(c,root) {
      c.reviewPlan=['node','-e','console.log(JSON.stringify('+JSON.stringify({accepted:true,reasons:['r'],coverage:rows})+'))'];
      c.checks.plan=[['node','-e','console.log(JSON.stringify({VALUE:true,COPY:true}))']];
      if (strict) c.strictPlanCoverage=true;
      const file=join(root,'lubyanka-oracle.json'), m=JSON.parse(readFileSync(file));
      m.requirements=['VALUE','COPY'].map(id=>({...m.requirements[0],requirementId:id})); writeFileSync(file,JSON.stringify(m)); }});
    const lenient=setup(false), shown=ok(planned(lenient,lenient.root,['VALUE','COPY']),'verify plan');
    assert.deepEqual(JSON.parse(shown.stdout).unlinkedRequirements,['COPY']);
    const strict=setup(true), refused=planned(strict,strict.root,['VALUE','COPY']);
    assert.equal(refused.code,1); assert.match(JSON.parse(refused.stdout).reason,/COPY/u);
  }
  { // F-05: evidence made in a linked worktree stays beside the ledger after the worktree is removed.
    const p=project(), tree=join(p.root,'..','wt'); ok(p.git('worktree','add','-q','-b','feat/w',tree),'worktree');
    const result=JSON.parse(ok(planned(p,tree,['CONTRACT']),'verify').stdout);
    const digest=createHash('sha256').update(readFileSync(result.evidence)).digest('hex');
    ok(p.git('worktree','remove',tree),'remove worktree');
    assert.equal(existsSync(result.evidence),false);
    assert.equal(createHash('sha256').update(readFileSync(result.archive)).digest('hex'),digest);
    assert.ok(result.archive.startsWith(join(p.root,'.git','lubyanka','archive')));
  }
  { // F-06: a phrase registered in decomposed form is found in a composed draft.
    const p=project({config(c) { c.reconsiderPhrases=['근거는 없습니다'.normalize('NFD')]; }});
    ok(p.cli('begin',p.side('order',p.order),'--kind','answer'),'begin');
    assert.equal(p.cli('review-draft',p.side('draft','이 결론의 근거는 없습니다.'.normalize('NFC'))).code,1);
  }
  { // F-07: a clone whose hooks path names a file gets the hooks installed.
    const p=project(); p.git('config','core.hooksPath','/dev/null');
    ok(p.cli('install-hooks'),'install-hooks over /dev/null');
    assert.match(p.git('config','--get','core.hooksPath').out,/lubyanka\/hooks$/u);
  }
  { // F-09: a missing argument names the action's usage, and a failed check is reported as such.
    const p=project({config(c) { c.checks.plan=[['node','-e','process.exit(3)']]; }});
    assert.equal(planned(p,p.root,['CONTRACT']).code,1);
    const missing=p.cli('plan'); assert.equal(missing.code,1); assert.match(missing.out,/lubyanka plan <Git 루트> <계획 JSON>/u);
    const after=p.cli('verify','plan'); assert.equal(after.code,1); assert.match(after.out,/plan 시험을 통과하지 못했습니다/u);
  }
  console.log('Host feedback: release and integration branches follow integrated or remote commits only, unlinked requirements shown, worktree evidence archived, composed and decomposed phrases matched, hooks installed over a file path, argument and failure messages named.');
} finally { rmSync(base,{recursive:true,force:true}); }
