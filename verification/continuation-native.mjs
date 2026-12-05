import {checkHistory} from './halt-history.mjs';
// The client, hooks, MCP, worker, auditor and gates are real. Only the outer
// conversational model is scripted so its first Stop occurs at the same boundary.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {mkdirSync,realpathSync,readFileSync,writeFileSync,appendFileSync,readdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

// A private adapter preload changes only selected fixture invocations before isolation.
if (process.env.TRIAL_ADAPTER && process.argv[1]===process.env.TRIAL_ADAPTER) {
  const read=fs.readFileSync;
  fs.readFileSync=function(fd,...args) {
    const data=read.call(this,fd,...args);
    if (fd!==0) return data;
    const packet=JSON.parse(data);
    const command=packet.args;
    const index=command.indexOf('probe.cjs');
    if (index<0) return data;
    const action=command[index+2];
    if (action!==process.env.TRIAL_FAULT_ACTION) return data;
    const counter=process.env.TRIAL_COUNTER;
    let count=0;
    try { count=Number(read(counter,'utf8')); } catch(error) { if (error.code!=='ENOENT') throw error; }
    writeFileSync(counter,String(++count));
    if (count===1 || (action==='measure' && count===3)) command[index+2]='injected-'+action;
    const body=JSON.stringify(packet);
    return Buffer.isBuffer(data)?Buffer.from(body):body;
  };
  syncBuiltinESMExports();
}

async function listedHooks(root,env) {
  const client=spawn('codex',['app-server','--stdio'],{cwd:root,env,timeout:20000,stdio:['pipe','pipe','ignore']});
  const send=message=>client.stdin.write(JSON.stringify(message)+'\n');
  try {
    send({id:1,method:'initialize',params:{clientInfo:{name:'lubyanka-installation-test',version:'1'},capabilities:{experimentalApi:true}}});
    for await (const line of createInterface({input:client.stdout})) {
      const message=JSON.parse(line);
      if (message.error) throw Error(JSON.stringify(message.error));
      if (message.id===1) {
        send({method:'initialized',params:{}});
        send({id:2,method:'hooks/list',params:{cwds:[root]}});
      }
      if (message.id===2) return message.result.data[0].hooks;
    }
    throw Error('Client hook inventory missing');
  } finally { client.kill(); }
}

export async function trustProjectHooks(root,isolated,omitStop=false) {
  const config=join(isolated.CODEX_HOME,'config.toml');
  const hooks=(await listedHooks(root,isolated)).filter(h=>h.sourcePath===join(root,'.codex','hooks.json'));
  assert.equal(hooks.length,3,'Test installation must expose exactly three project hooks');
  const enabled=omitStop ? hooks.filter(hook=>hook.eventName.toLowerCase()!=='stop') : hooks;
  assert.equal(enabled.length,omitStop?2:3);
  for (const hook of enabled) appendFileSync(config,'\n[hooks.state.'+JSON.stringify(hook.key)+']\ntrusted_hash='+JSON.stringify(hook.currentHash)+'\n');
  const trusted=(await listedHooks(root,isolated)).filter(h=>enabled.some(item=>item.key===h.key));
  assert.ok(trusted.length===enabled.length && trusted.every(h=>h.enabled && h.trustStatus==='trusted'));
}

// The scripted outer client keeps its fixture profile. Real workers and reviewers use the same
// authenticated Codex model and effort on every host. No candidate answers are supplied here.
export function fixtureModelClient(temp,env) {
  const codex=execFileSync('which',['codex'],{env,encoding:'utf8'}).trim();
  const commands=join(temp,'clients'),launches=join(temp,'client-invocations');
  mkdirSync(commands);
  const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
  const workerProfile=env.CODEX_HOME?'export CODEX_HOME='+quote(env.CODEX_HOME):'unset CODEX_HOME';
  writeFileSync(join(commands,'codex'),[
    '#!/bin/sh',
    'for arg do',
    '  if [ "$arg" = --ignore-user-config ]; then',
    '    '+workerProfile,
    '    echo worker >> '+quote(launches),
    '    exec '+quote(codex)+' --no-daemon -m gpt-6.2-sol -c '+quote('model_reasoning_effort="low"')+' "$@"',
    '  fi',
    'done',
    'echo outer >> '+quote(launches),
    'exec '+quote(codex)+' "$@"',''
  ].join('\n'),{mode:0o700});
  return {env:{...env,PATH:commands+':'+env.PATH},launches};
}

export async function nativeCalibration(root,bin,order,env,mode,client) {
  const temp=dirname(root),profile=join(temp,'client-profile');
  mkdirSync(profile);
  const git=execFileSync('git',['rev-parse','--absolute-git-dir'],{cwd:root,encoding:'utf8'}).trim();
  const directory=join(git,'lubyanka');
  const read=path=>JSON.parse(readFileSync(path,'utf8'));
  const ledger=()=>{
    const revisions=join(directory,'gosplan');
    const latest=readdirSync(revisions).filter(n=>/^\d{12}$/u.test(n)).sort().at(-1);
    if (latest) return read(join(revisions,latest,'ledger.json'));
  };
  let step=0, failure, thread,overlap,clientEnv,recoverySample,cancelDecisions,cancelOwner;
  async function race(session) {
    const expires=Date.now()+(client==='cancel-audit'?600000:90000);
    let state;
    for (;;) {
      try { state=ledger(); } catch(error) { if (error.code!=='ENOENT') throw error; }
      const task=state?.tasks[0];
      if ((client==='cancel-audit'?task?.politruk:task?.worker)?.status==='RUNNING') break;
      if (['QUARANTINED','DONE'].includes(task?.state)) throw Error('Task reached '+task.state+' before the requested control boundary · '+(task.worker?.error ?? task.halt_proof?.reason ?? task.id));
      if (Date.now()>expires) throw Error('No active '+(client==='cancel-audit'?'auditor':'worker')+' to test the control boundary');
      await new Promise(r=>setTimeout(r,30));
    }
    const receipt=read(join(directory,'sessions',session,'stop.json'));
    assert.equal(receipt.session,session);
    const traces=readdirSync(join(profile,'sessions'),{recursive:true});
    const trace=traces.find(path=>typeof path==='string' && path.endsWith('.jsonl'));
    const first=JSON.parse(readFileSync(join(profile,'sessions',trace),'utf8').split('\n')[0]);
    const id=first.payload.id;
    assert.equal(createHash('sha256').update(id).digest('hex'),session);
    if (client==='orphan-recover') {
      const pid=state.tasks[0].worker.pid;
      const command=execFileSync('ps',['-o','command=','-p',String(pid)],{encoding:'utf8'});
      assert.ok(command.includes('managed.mjs') && command.includes('execute') && command.includes(root));
      process.kill(pid,'SIGKILL');
      return;
    }
    if (['cancel-race','cancel-audit'].includes(client)) {
      cancelDecisions=state.tasks[0].decisions ?? [];
      cancelOwner=(client==='cancel-audit'?state.tasks[0].politruk:state.tasks[0].worker).pid;
      assert.ok(Number.isSafeInteger(cancelOwner) && cancelOwner>1);
      process.kill(cancelOwner,0);
      const cancelRequest='취소 '+state.plan.task+' 실행 중인 작업을 시험에서 멈춘다';
      const path=join(temp,'cancel-order.txt');
      writeFileSync(path,cancelRequest);
      const child=spawn(process.execPath,[bin,'session-run',root,path,id],{cwd:root,env:clientEnv,stdio:['ignore','pipe','pipe']});
      let out='',err='';
      child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
      const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
      assert.equal(code,2,err);
      const outcome=JSON.parse(out);
      assert.equal(outcome.status,'cancelled');assert.equal(outcome.drained,true);
      const active=join(directory,'cancel-'+createHash('sha256').update(outcome.task).digest('hex')+'.json');
      assert.equal(read(active).drained,true);
      // Begin a separate task immediately, while the first client still owns its final response.
      const next=join(temp,'next-order.txt');
      writeFileSync(next,'Check the existing contract.');
      const started=JSON.parse(execFileSync(process.execPath,[bin,'begin',root,next,'--kind','answer'],{env,cwd:root,encoding:'utf8'}));
      assert.notEqual(started.task,outcome.task);
      return;
    }
    const stop=client==='duplicate-stop';
    const evt=stop?{hook_event_name:'Stop'}:{hook_event_name:'UserPromptSubmit',prompt:'취소 '+state.plan.task+' 실행 중인 작업을 시험에서 멈춘다'};
    const child=spawn(process.execPath,[join(dirname(realpathSync(bin)),'session.mjs'),'hook',root,root],
      {cwd:root,env,stdio:['pipe','pipe','pipe']});
    child.stdin.end(JSON.stringify({...evt,session_id:id,cwd:root}));
    let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
    const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
    assert.equal(code,0,err);assert.ok(JSON.parse(out));
  }
  const malformed = client === 'native' && mode === 'numeric';
  const actions=['begin','scan','approve','plan','execute',null,'verify',
    ...(malformed ? ['missing-instruction','missing-target','unexpected-scenario'] : []),'finish',null];
  let acceptedFiles;
  const captureAccepted = () => {
    const state=read(join(directory,'task.json'));
    return [join(directory,'task.json'),state.reviewPath,join(directory,state.receipts.feature.filename)]
      .map(path=>readFileSync(path,'utf8'));
  };
  const server=createServer(async(req,res)=>{
    try {
      if (!req.url.endsWith('/responses')) { res.writeHead(404).end();return; }
      const input=[];
      for await (const bytes of req) input.push(bytes);
      const body=JSON.parse(Buffer.concat(input));
      const raw=JSON.stringify(body);
      const session=raw.match(/Session: ([a-f0-9]{64})/u)?.[1];
      assert.ok(session,'Native UserPromptSubmit context missing');
      const action=actions[step++];
      if (action==='verify' && client==='orphan-recover') {
        res.writeHead(400).end('Client interrupted after loss of its controller process');
        return;
      }
      if (action==='verify' && ['disconnect','disconnect-unbound'].includes(client)) {
        assert.ok(raw.includes('ILLEGAL_HALT'));
        assert.equal(ledger().tasks[0].state,'DONE');
        res.writeHead(400).end('Client disconnected at the approved verification boundary');
        return;
      }
      assert.ok(step<=actions.length,'Unexpected additional client turn');
      if (step===6) {
        assert.ok(raw.includes('stop_probe_required'),'Missing Stop probe response: '+JSON.stringify(body.input.filter(item=>item.type==='function_call_output').at(-1)).slice(-1200));
        assert.ok(!readdirSync(directory).includes('gosplan'),'A worker was dispatched before Stop ran');
      }
      if (step===6 && ['duplicate-stop','cancel-race','cancel-audit','orphan-recover'].includes(client)) {
        overlap=race(session);
        overlap.catch(()=>{});
      }
      let item;
      if (action) {
        const args={action,session};
        if (malformed && ['missing-instruction','missing-target','unexpected-scenario','finish'].includes(action)) {
          if (acceptedFiles) assert.deepEqual(captureAccepted(),acceptedFiles);
          else acceptedFiles=captureAccepted();
          if (action==='missing-instruction') {args.action='finish';args.data={};}
          if (action==='missing-target') {args.action='finish';args.data={instruction:order,codeReview:{result:'fixed'}};}
          if (action==='unexpected-scenario') {args.action='verify';args.data={scenario:'merge'};}
          if (action==='finish') assert.match(raw,/미등록 시나리오/u);
        }
        if (action==='scan') args.data={scope:{'TASK-01':{write:['greeting.txt'],read:[],snapshots:[],intentional_constraints:['Preserve contract.md.']}},
          basis:{contract:'contract.md'},intake:{kind:'change'}};
        if (action==='plan') {
          const owner=read(join(directory,'sessions',session,'owner.json'));
          const doc=owner.begin.selfCritique[0];
          args.data={instruction:order,decisions:[{id:'CONTRACT',path:doc.path,quote:doc.content.trim().split('\n')[0],
            decision:'Read contract.md',reason:'Preserve the contract.',falsifier:'The contract is empty.'}]};
        }
        if (action==='verify') {
          assert.ok(raw.includes('ILLEGAL_HALT'),'Expected native Stop to request continuation');
          assert.equal(ledger().tasks[0].state,'DONE','A single native Stop must drive the actual correction and integration');
        }
        if (action==='finish') {
          const state=read(join(directory,'task.json'));
          const tree=state.receipts.feature.tree;
          args.data={instruction:order,remaining:[],oracle:{status:'retained',summary:'Measurement checked',evidence:'contract.md'},
            selfCritique:{status:'retained',summary:'Baseline retained',evidence:'contract.md'},
            codeReview:{result:'fixed',source:'greeting.txt',argument:'Calibrated greeting.',verification:'Measured the result.'},
            target:{task:state.task,phase:'feature',tree},claims:[{id:'CONTRACT',case:'contract',outcome:'verified',target:'feature:'+tree,
              statement:'Contract file is present',evidence:[{kind:'source',path:'contract.md',sha256:createHash('sha256').update(readFileSync(join(root,'contract.md'))).digest('hex')}]}]};
        }
        if (action==='finish' && client==='disconnect-claims') {
          const {finish}=await import(join(dirname(realpathSync(bin)),'gate.mjs'));
          const state=read(join(directory,'task.json')),original=readFileSync(state.reviewPath);
          const bad={...args.data,claims:[]};
          await assert.rejects(()=>finish(root,'feature',{task:state.task,previousHash:createHash('sha256').update(original).digest('hex'),review:bad}),/종료 주장/u);
          assert.ok(!read(join(directory,'task.json')).finished);
          assert.deepEqual(readFileSync(state.reviewPath),original);
          // Simulate a saved, unapproved draft from the previous implementation.
          const incomplete={...bad};
          delete incomplete.claims;
          writeFileSync(state.reviewPath,JSON.stringify({...JSON.parse(original),review:incomplete}));
          recoverySample=session;
          res.writeHead(400).end('Client disconnected with its unapproved draft.');
          return;
        }
        const namespace=body.tools.find(group=>group.tools?.some(tool=>tool.name==='workflow'));
        item={type:'function_call',id:'fc'+step,call_id:'call'+step,name:'workflow',...(namespace?{namespace:namespace.name}:{}),arguments:JSON.stringify(args)};
      } else item={type:'message',id:'message'+step,role:'assistant',content:[{type:'output_text',text:'End of trial turn.'}]};
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      const response={id:'response-'+step,object:'response',status:'in_progress',output:[]};
      const send=(type,event)=>res.write('data: '+JSON.stringify({type,...event})+'\n\n');
      send('response.created',{response});send('response.output_item.added',{output_index:0,item});send('response.output_item.done',{output_index:0,item});
      send('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:20,output_tokens:10,total_tokens:30}}});
      res.end();
    } catch(error) { failure=error;res.writeHead(400).end('fixture failure'); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const config=join(profile,'config.toml');
    writeFileSync(config,'model = "trial"\nmodel_provider = "fixture"\n[features]\nhooks = true\n[model_providers.fixture]\nname="fixture"\nwire_api="responses"\nbase_url="http://127.0.0.1:'+server.address().port+'/v1"\n[projects.'+JSON.stringify(root)+']\ntrust_level="trusted"\n');
    const isolated={...env,CODEX_HOME:profile};
    await trustProjectHooks(root,isolated,client==='missing-stop');
    const {env: modelEnv,launches}=fixtureModelClient(temp,env);
    const orderFile=join(temp,'only-user-order.txt');writeFileSync(orderFile,order);
    clientEnv={...modelEnv,CODEX_HOME:profile};
    if (['later-candidate-fault','transient-capture'].includes(client)) {
      clientEnv.TRIAL_COUNTER=join(temp,'measurement-count');
      clientEnv.TRIAL_FAULT_ACTION=client==='transient-capture'?'capture':'measure';
      clientEnv.TRIAL_ADAPTER=join(dirname(realpathSync(bin)),'adapters',...(process.platform==='darwin'?['macos','verify.mjs']:['native','harness.mjs']));
      clientEnv.NODE_OPTIONS=[clientEnv.NODE_OPTIONS,'--import='+import.meta.url].filter(Boolean).join(' ');
    }
    const child=spawn(process.execPath,[bin,'session-run',root,orderFile],{cwd:root,env:clientEnv,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
    const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
    if (overlap) await overlap;
    if (failure) throw failure;
    if (client==='disconnect-claims') {
      assert.ok(recoverySample);
      assert.equal(code,0,stderr);
      const state=read(join(directory,'task.json'));
      assert.equal(state.finished,'feature');
      const {afterClientExit}=await import(join(dirname(realpathSync(bin)),'session.mjs'));
      const {submission}=read(join(directory,'sessions',recoverySample,'prompt.json'));
      const repeated=await afterClientExit(root,recoverySample,submission);
      assert.deepEqual(repeated.verification,JSON.parse(stdout).verification);
      assert.equal(read(state.reviewPath).review.claims.length,1);
      console.log('Invalid collected and saved claims rejected; original preserved, fresh collection verified, repeated completion idempotent.');
      return;
    }
    if (client==='disconnect-unbound') {
      assert.equal(code,1,stderr);
      assert.match(stderr,/recoveryReport/u);
      assert.ok(!read(join(directory,'task.json')).finished);
      console.log('Disconnected client with no original report: no completion receipt.');
      return;
    }
    if (['cancel-race','cancel-audit'].includes(client)) {
      assert.equal(code,2,stderr);const result=JSON.parse(stdout);
      assert.equal(result.status,'cancelled');assert.equal(result.drained,true);
      const active=ledger().tasks[0];
      assert.equal(active.worker.session.length,36);
      if (client==='cancel-audit') {
        assert.equal(active.politruk.status,'RUNNING');assert.equal(active.politruk.digest,undefined);
        assert.ok(active.voenpred.digest);
      } else {
        assert.equal(active.worker.status,'RUNNING');assert.equal(active.worker.candidates.length,0);
        assert.equal(active.voenpred,undefined);assert.equal(active.politruk,undefined);
      }
      assert.equal(ledger().revision,result.revision);
      assert.deepEqual(active.decisions ?? [],cancelDecisions);
      assert.throws(()=>process.kill(cancelOwner,0),{code:'ESRCH'});
      assert.equal(readFileSync(join(root,'greeting.txt'),'utf8'),'old\n');
      console.log(client,'user cancellation returned by both runners, no later verdict or merge.');
      return;
    }
    if (client==='missing-stop') {
      assert.equal(code,1,stderr);
      assert.match(stderr,/ILLEGAL_HALT/u);
      assert.equal(step,6);
      assert.ok(!readdirSync(directory).includes('gosplan'));
      assert.equal(readFileSync(join(root,'greeting.txt'),'utf8'),'old\n');
      console.log('Missing native Stop: approved plan present, execute requested, zero task dispatches; controlled runner rejected exit.');
      return;
    }
    if (['wrong-reference','wrong-capture','missing-evidence','invalid-evidence','later-candidate-fault'].includes(client)) {
      assert.equal(code,2,stderr);
      assert.equal(JSON.parse(stdout).status,'quarantined');
      assert.equal(step,6);
      const [task]=ledger().tasks;
      assert.equal(task.halt_proof.reason,'RUNTIME_FAULT');
      await checkHistory(bin,root,ledger());
      const actions=client==='later-candidate-fault'?['REMEASURE','CORRECT','FAULT']:client==='wrong-capture'?['CORRECT','REMEASURE','FAULT']:['REMEASURE','FAULT'];
      const decisions=task.decisions.map(row=>row.action);
      const prior=task.decisions.slice(0,decisions.length-actions.length);
      const latestEvent=read(join(directory,'gosplan',String(task.decisions.at(-1).revision).padStart(12,'0'),'control-event.json'));
      assert.deepEqual(decisions.slice(-actions.length),actions,client+' reached '+latestEvent.code+' with '+decisions.join(', '));
      assert.ok(prior.length<3 && prior.every(ref=>ref.action==='PURGE'));
      for (const ref of prior) {
        const event=read(join(directory,'gosplan',String(ref.revision).padStart(12,'0'),'control-event.json'));
        assert.ok(event.prior?.refutation_evidence);
        console.log(client,'prior worker rejected',ref.revision,event.prior.refutation_evidence);
      }
      assert.equal(task.worker.candidates.length,1);
      assert.equal(readFileSync(join(root,'greeting.txt'),'utf8'),'old\n');
      if (client==='later-candidate-fault') {
        assert.equal(readFileSync(clientEnv.TRIAL_COUNTER,'utf8').trim(),'3');
        const events=task.decisions.slice(-3).map(ref=>read(join(directory,'gosplan',String(ref.revision).padStart(12,'0'),'control-event.json')));
        assert.equal(events[0].tree,events[1].tree);
        assert.notEqual(events[1].session,events[2].session);
        assert.notEqual(events[1].tree,events[2].tree);
      }
      console.log(client,actions.join(' -> '),'verified from independent records; no product change.');
      return;
    }
    if (code!==0) {
      const rejections=[];
      for (const dir of readdirSync(join(directory,'gosplan')).filter(n=>/^\d{12}$/u.test(n)).sort()) {
        const attempt=read(join(directory,'gosplan',dir,'ledger.json')).tasks[0];
        if (attempt.worker?.status==='FAILED') rejections.push([dir,'WORKER',attempt.worker.error]);
        for (const file of ['control-event.json','abort-review.json']) {
          try {
            const event=read(join(directory,'gosplan',dir,file));
            rejections.push([dir,file,event.action ?? 'ABORT_REVIEW',event.code ?? event.prior?.refutation_evidence ?? event.results?.map(row=>row.verdict)]);
          } catch(error) {if(error.code!=='ENOENT') throw error;}
        }
        for (const file of ['voenpred_report.json','politruk_verdict.json']) {
          try { for (const row of read(join(directory,'gosplan',dir,file))) if (row.verdict==='REJECT') rejections.push([dir,row.stage,row.evidence]); }
          catch (error) { if (error.code!=='ENOENT') throw error; }
        }
      }
      throw Error(JSON.stringify({code,launches:readFileSync(launches,'utf8').trim().split('\n'),rejections,stderr:stderr.slice(-1000),outcome:stdout.slice(0,300)}).slice(0,8000));
    }
    const result=JSON.parse(stdout);thread=result.session;
    assert.equal(result.status,'done');if (client==='orphan-recover') assert.ok([6,7].includes(step));
    else assert.equal(step,client==='disconnect'?7:actions.length);
    const [task]=ledger().tasks;
    if (client==='orphan-recover') assert.equal(task.decisions.filter(r=>r.action==='RECOVER').length,1);
    const corrections=task.decisions.filter(r=>r.action==='CORRECT');
    const rev=(n,file)=>read(join(directory,'gosplan',String(n).padStart(12,'0'),file));
    if (!corrections.length && !task.decisions?.some(d=>d.action==='PURGE')) {
      const winner=task.worker.candidates.find(c=>c.id===task.winner);
      const measured=rev(task.voenpred.revision,'voenpred_report.json').find(row=>row.target.tree===winner.tree);
      const audit=rev(task.politruk.revision,'politruk_verdict.json').find(row=>row.id===winner.id);
      assert.equal(measured.verdict,'PASS');assert.equal(audit.verdict,'PASS');
      assert.equal(measured.observations.commands[0].measurement.observed,18);
      throw Object.assign(Error('First candidate reached 18 without correction: '+thread+' '+winner.tree),{code:'NO_CORRECTION_OBSERVED'});
    }
    assert.equal(corrections.length,1);
    if (client==='transient-capture') {
      const retries=task.decisions.filter(item=>item.action==='REMEASURE');
      assert.equal(retries.length,1);
      const event=rev(retries[0].revision,'control-event.json');
      assert.equal(event.code,'CAPTURE_EVIDENCE');
      assert.equal(event.tree,task.worker.candidates[0].tree);
      assert.ok(task.politruk.revision>event.revision);
    }
    const event=rev(corrections[0].revision,'control-event.json');
    const first=rev(corrections[0].revision-1,'ledger.json').tasks[0];
    const rejected=rev(first.voenpred.revision,'voenpred_report.json')[0];
    const measured=rev(task.voenpred.revision,'voenpred_report.json')[0];
    const review=rev(task.politruk.revision,'politruk_verdict.json')[0];
    assert.notEqual(event.session,task.worker.session);assert.notEqual(event.tree,measured.target.tree);
    assert.equal(rejected.delta.observed,12);assert.equal(measured.observations.commands[0].measurement.observed,18);
    assert.deepEqual(measured.observations.commands[0].goal,rejected.observations.commands[0].goal);
    if (mode==='visual') assert.equal(review.images[0].sha256,review.images[1].sha256);
    console.log(JSON.stringify({mode,client,thread,inputs:1,id:task.id,workers:[event.session,task.worker.session],
      workerProviders:[first.worker.candidates[0].provider,task.worker.candidates[0].provider],candidates:[event.tree,measured.target.tree],measurements:[rejected.delta.observed,measured.observations.commands[0].measurement.observed],provider:review.provider,verdict:result.status}));
  } finally {server.closeAllConnections();server.close();}
}
