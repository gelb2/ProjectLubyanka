import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {configureWorkflow,approveWorkflow} from './workflow-project.mjs';

const bin=realpathSync(process.argv[2]), image=process.argv[3];
const temp=realpathSync(mkdtempSync(join(tmpdir(),'adr001-')));
const env={...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
const write=(root,path,data)=>writeFileSync(join(root,path),typeof data==='string'?data:JSON.stringify(data));
const {collectVisualEvidence}=await import(pathToFileURL(join(dirname(bin),'visual-evidence.mjs')));
const {inputFiles}=await import(pathToFileURL(join(dirname(bin),'intake.mjs')));
const {inspect}=await import(pathToFileURL(join(dirname(bin),'voenpred.mjs')));
const {workerSpace}=await import(pathToFileURL(join(dirname(bin),'worker-space.mjs')));
const {lockedPacket,candidateTree}=await import(pathToFileURL(join(dirname(bin),'worker.mjs')));
const {runVerification}=await import(pathToFileURL(join(dirname(bin),'verify-adapter.mjs')));
const {judgeScenarios}=await import(pathToFileURL(join(dirname(bin),'sharashka.mjs')));
const fixtures=[
  ['rn','Screen.tsx',"import {Text} from 'react-native'; export const Screen=()=> <Text>READY</Text>;"],
  ['ios','Feature.swift','import UIKit\n@MainActor public func view() -> UIView { UIView() } // READY'],
  ['web','route.ts',"export function GET() { return Response.json({status:'READY'}); }"],
  ['api','spec/jobs.py',"def job():\n    return 'READY'"],
];
try {
  for (const [name,file,good] of fixtures) {
    const root=join(temp,name), control=join(temp,name+'-input'), order='1. Restore the registered public response.\n';
    mkdirSync(root);mkdirSync(control);mkdirSync(join(root,'checks'));
    const git=(...args)=>execFileSync('git',args,{cwd:root,env,encoding:'utf8'}).trim();
    const cli=(action,args=[],exit=0)=>{
      const result=spawnSync(process.execPath,[bin,action,root,...args],{env,encoding:'utf8',timeout:60000});
      assert.equal(result.status,exit,result.stderr+result.stdout);return result.stdout?JSON.parse(result.stdout):{};
    };
    git('init','--template=','-q','-b','develop');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
    configureWorkflow(root,bin,env,image,'develop',[order]);const config=JSON.parse(readFileSync(join(root,'lubyanka.json')));
    delete config.analysisAdapter;
    const api=name==='api';
    const policyPath=api?'lubyanka.manifest.json':'gost.json';
    if (api) {
      mkdirSync(join(root,'spec'));
      config.containment={source_paths:['spec/**'],readable_paths:['**'],hidden_paths:['spec/reviewer.data']};
      for (const path of ['spec/rate.txt','spec/view.mdx','spec/reviewer.data','notes.data']) write(root,path,'host artifact');
    }
    const nativeVisual = name==='ios' && process.platform==='darwin';
    if (nativeVisual) {
      config.verifyAdapter='macos';
      const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=';
      writeFileSync(join(root,'reference.png'),Buffer.from(png,'base64'));
      const visual={reference:'reference.png',command:['/bin/sh','-c','test -d "$DEVELOPER_DIR" && /usr/bin/printf %s "$1"','capture',JSON.stringify({png})]};
      write(control,'checks.json',{'TASK-01':{visual}});
    }
    write(root,'lubyanka.json',config);
    const agents=readFileSync(join(root,'AGENTS.md'),'utf8');
    assert.doesNotMatch(agents,/테스트용 복제본/u);
    const previous=readFileSync(join(dirname(bin),'migrations/agents-0.5.2.txt'),'utf8');
    write(root,'AGENTS.md',agents+previous+'Local instructions\n');
    cli('adopt');assert.equal(readFileSync(join(root,'AGENTS.md'),'utf8'),agents+'Local instructions\n');
    write(root,'AGENTS.md',agents+previous.replace('2개','5개'));cli('adopt');
    assert.equal(readFileSync(join(root,'AGENTS.md'),'utf8'),agents+previous.replace('2개','5개'));
    write(root,file,good.replace('READY','OLD'));write(root,'contract.md','The registered response must be READY.');
    write(root,'checks/accept.sh','grep -q READY "$1" || { echo "missing required output" >&2; exit 27; }\n');
    const selector='**/*'+file.slice(file.lastIndexOf('.'));
    const policy={version:3,method_locks:[],protected_paths:['checks/**'],ssot_docs:name==='api'?[{doc_id:'contract',path:'bound.md',governs:[file],verified_by:['binding']}]:[],
      forbidden_patterns:[{id:'local-rule',scope_glob:selector,regex:'LOCAL_ONLY_'+name,reason:'Host-specific forbidden marker'}],
      verify_commands:[{id:'accept',cmd:['/bin/sh','checks/accept.sh',file],timeout_ms:8000,required:true}]};
    if (name==='api') {
      const binding=policy.ssot_docs[0];
      write(root,binding.path,'<!-- lubyanka-ssot '+JSON.stringify({...binding,section:'Contract'})+' -->\n# Contract\nThe queue contract is pinned.\n');
      write(root,'checks/bind.sh','grep -q BROKEN_BINDING "$1" && { echo drift >&2; exit 28; }\ntest -s bound.md\n');
      policy.verify_commands.push({id:'binding',cmd:['/bin/sh','checks/bind.sh',file],timeout_ms:8000,required:true});
    }
    if (api) {
      write(control,'orders.md',order);write(control,'basis.json',{});write(control,'scope.json',{});
      const withoutRootPolicy=git('write-tree');
      for (const version of [3,undefined]) {
        write(control,'gost.json',{...policy,version});
        await assert.rejects(inputFiles(root,withoutRootPolicy,control),/호스트 루트/u);
      }
      for (const version of [1,2]) {
        write(control,'gost.json',{version});
        const inputs=await inputFiles(root,withoutRootPolicy,control);
        assert.equal(JSON.parse(inputs['gost.json']).version,version);
      }
      rmSync(join(control,'gost.json'));
    }
    write(root,policyPath,policy);
    git('add','.');git('commit','-qm','host baseline');
    write(control,'orders.md',order);write(control,'basis.json',{contract:'contract.md'});
    write(control,'scope.json',{'TASK-01':{read:api?['spec/rate.txt','spec/view.mdx']:[],write:[file],snapshots:nativeVisual?['reference.png']:[],intentional_constraints:[]}});
    if (api) {
      write(root,'gost.json',policy);
      git('add','gost.json');const ambiguous=git('write-tree');
      await assert.rejects(inputFiles(root,ambiguous,control),/하나만/u);
      git('restore','--staged','gost.json');rmSync(join(root,'gost.json'));
      write(control,'gost.json',policy);write(control,'lubyanka.manifest.json',policy);
      await assert.rejects(inputFiles(root,'HEAD',control),/둘/u);
      rmSync(join(control,'gost.json'));rmSync(join(control,'lubyanka.manifest.json'));
    }
    cli('install-hooks');approveWorkflow(root,bin,env,join(control,'orders.md'),join(control,'plan.json'));
    write(control,'gost.json',{...policy,protected_paths:[]});cli('gosplan',['prepare',control],1);rmSync(join(control,'gost.json'));
    cli('gosplan',['prepare',control]);cli('gosplan',['dispatch']);
    const task=cli('gosplan',['status']).tasks[0], locked=await lockedPacket(root,task);
    assert.ok(locked['protected_hashes.json']['checks/accept.sh']);
    assert.ok(locked['protected_hashes.json'][policyPath]);
    if (api) {
      write(root,'lubyanka.json',{...config,containment:{hidden_paths:['spec/reviewer.data']}});
      git('add','lubyanka.json');
      const implicitTree=git('write-tree');
      git('restore','--staged','--worktree','lubyanka.json');
      const scoped={...locked['scope.json'],read:['spec/reviewer.data','checks/bind.sh','spec/view.mdx']};
      const implicit=workerSpace(root,implicitTree,scoped,locked,{origin:implicitTree});
      implicit.write({path:file,text:good});
      assert.equal(implicit.read(file).text,good);
      for (const path of scoped.read) assert.throws(()=>implicit.read(path),{code:'ENOENT'});
      const space=workerSpace(root,task.head,locked['scope.json'],locked,{origin:task.head});
      assert.equal(space.read('spec/rate.txt').text,'host artifact');
      assert.equal(space.read('spec/view.mdx').text,'host artifact');
      assert.throws(()=>space.write({path:'spec/rate.txt',text:'out'}),{code:'EACCES'});
      for (const path of ['notes.data','spec/reviewer.data','checks/bind.sh',policyPath]) {
        assert.throws(()=>space.read(path),{code:'ENOENT'});
      }
      assert.throws(()=>space.write({path:policyPath,text:'{}'}),{code:'EACCES'});
    }
    const documentation=locked['product-documents.json'].filter(d=>d.changed).map(({path,text})=>({path,text}));
    const documented=candidateTree(root,task.head,{write:documentation.map(d=>d.path)},documentation);
    function grade(text,extra={}) {
      const tree=candidateTree(root,documented,{write:[file]},[{path:file,text}]),id='portability';
      git('update-ref','refs/lubyanka/candidates/'+id,tree);
      return inspect(root,task,{id,tree,head:task.head,attempt:task.attempt,lockHash:task.lockHash},{...locked,...extra});
    }
    const pass=grade(good+'\n');assert.equal(pass.verdict,'PASS',JSON.stringify(pass));
    assert.equal(pass.observations.commands[0].exit_code,0);
    assert.equal(grade(good.replace('READY','BAD')).observations.commands[0].exit_code,27);
    assert.equal(grade(good+'\nLOCAL_ONLY_'+name).stage,'ANTI_CHEAT');
    assert.equal(grade(good+'\nLOCAL_ONLY_other').verdict,'PASS');
    if (name==='api') {
      const adapterFailure=grade(good,{'checks.json':{...locked['checks.json'],verifyAdapter:'missing-adapter'}});
      assert.equal(adapterFailure.verdict,'REJECT');
      assert.match(adapterFailure.observations.commands[0].summary,/missing-adapter.*Cannot find module/u);
      const failed=grade('BAD BROKEN_BINDING');
      assert.equal(failed.rule_id,'accept');
      assert.deepEqual(failed.observations.commands.map(row=>row.exit_code),[27]);
      const drift=grade(good+' # BROKEN_BINDING');
      assert.equal(drift.stage,'DOC_DRIFT');assert.equal(drift.rule_id,'binding');
      assert.deepEqual(drift.observations.commands.map(row=>row.exit_code),[0,28]);
      assert.match(drift.evidence,/bound\.md#Contract:2.*binding.*drift/);
      // Count actual container executions, including any calls omitted from the JSON report.
      const docker=execFileSync('/bin/sh',['-c','command -v docker'],{encoding:'utf8'}).trim();
      const trace=join(control,'commands'), wrapper=join(control,'docker'), originalPath=process.env.PATH;
      write(control,'docker','#!/bin/sh\nfor arg do case "$arg" in checks/*.sh) echo "$arg" >> "$LUBYANKA_PORT_TRACE" ;; esac; done\nexec "$LUBYANKA_PORT_DOCKER" "$@"\n');
      chmodSync(wrapper,0o700);
      try {
        process.env.PATH=control+':'+originalPath;process.env.LUBYANKA_PORT_DOCKER=docker;process.env.LUBYANKA_PORT_TRACE=trace;
        assert.equal(grade(good).verdict,'PASS');
        assert.deepEqual(readFileSync(trace,'utf8').trim().split('\n'),['checks/accept.sh','checks/bind.sh']);
      } finally {
        process.env.PATH=originalPath;delete process.env.LUBYANKA_PORT_DOCKER;delete process.env.LUBYANKA_PORT_TRACE;
      }
      for (const [cmd,timeout_ms] of [[['no-such-executable'],8000],[['sleep','3'],100]]) {
        const result=grade(good,{'gost.json':{...policy,verify_commands:[...policy.verify_commands.filter(r=>r.id==='binding'),{id:'unavailable',cmd,timeout_ms,required:true}]}});
        assert.equal(result.verdict,'REJECT');assert.equal(result.stage,'VERIFY');assert.equal(result.observations.commands.at(-1).id,'unavailable');
      }
      const scenario={id:'delivery',mode:'redelivery',target:'queue',input:'job',assertions:[{metric:'count',operator:'eq',expected:1}]};
      const target={task:'x',tree:'y',phase:'feature'};
      const observed=count=>({target,observations:[{...scenario,entry:'queue',actions:['deliver'],result:'ack',measurements:{count}}]});
      for (const [count,status] of [[1,'pass'],[2,'fail']]) assert.equal(judgeScenarios({version:1,scenarios:[scenario]},observed(count),target).status,status);
      write(control,'draft','이전 결과를 철회합니다.');assert.equal(cli('review-draft',[join(control,'draft')]).status,'clear');
    }
    if (name==='ios' && process.platform==='darwin') {
      const tree=candidateTree(root,documented,{write:[file]},[{path:file,text:good+'\n'}]);
      const visual=collectVisualEvidence(root,{tree,head:task.head},locked);
      assert.deepEqual(visual.map(item=>item.size),[[1,1],[1,1]]);
      assert.equal(visual[0].sha256,visual[1].sha256);
      const unavailable={...locked['checks.json'],visual:{reference:'reference.png',command:['/usr/bin/false']}};
      assert.throws(()=>collectVisualEvidence(root,{tree,head:task.head},{...locked,'checks.json':unavailable}),/렌더러 실패/u);
      const sdk=execFileSync('/usr/bin/xcrun',['--sdk','iphonesimulator','--show-sdk-path'],{encoding:'utf8'}).trim();
      const compile=['/bin/sh','-c','exec "$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc" -typecheck -target "$1" -sdk "$2" -module-cache-path "$TMPDIR/modules" Feature.swift','verify',
        (process.arch==='arm64'?'arm64':'x86_64')+'-apple-ios17.0-simulator',sdk];
      const native=(t,cmd)=>runVerification(root,t,{verifyAdapter:'macos'},cmd,60000);
      const valid=native(tree,compile);assert.equal(valid.exitCode,0,valid.stderr);
      const invalid=candidateTree(root,documented,{write:[file]},[{path:file,text:'import UIKit\nfunc invalid( -> UIView { }'}]);
      assert.notEqual(native(invalid,compile).exitCode,0);
      assert.notEqual(native(tree,['/bin/sh','-c','echo bad > Feature.swift']).exitCode,0);
      assert.notEqual(native(tree,['/bin/cat',join(control,'orders.md')]).exitCode,0);
      console.log('Swift SDK typecheck: valid UIKit source accepted; invalid declaration, candidate write and external file read rejected.');
    }
    const reply={status:'PROPOSED',changes:[{path:file,text:good+'\n'}],dissent:''};
    write(control,'fixture.json',{image,command:['node','-e','console.log('+JSON.stringify(JSON.stringify(reply))+')']});
    cli('worker',['run',join(control,'fixture.json')]);assert.equal(cli('voenpred').status,'pass');
    console.log(name+' installed: issued from host GOST, sealed glob, measured verifier exit 0/27 and host-specific pattern.');
  }
} finally {rmSync(temp,{force:true,recursive:true});}
