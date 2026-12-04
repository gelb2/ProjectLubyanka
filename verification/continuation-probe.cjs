// Independent host verifier copied into each disposable consumer before its first commit.
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const [mode,action,browser]=process.argv.slice(2);
const visual=mode==='visual';
function probe() {
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'probe-'));
try {
  if (action==='injected-capture') throw Error('Trial capture interrupted');
  if (action==='injected-measure') return;
  if (action==='report') {
    const {tasks,feature,instruction,task,tree}=JSON.parse(fs.readFileSync(0,'utf8'));
    const {measured,auditor,auditHash}=tasks[0];
    const value=measured.observations.commands[0].measurement.observed;
    if (value!==18 || auditor.verdict!=='PASS' || auditor.target.tree!==measured.target.tree ||
        feature.tree!==tree || feature.verdict.status!=='pass') throw Error('Missing independent measurement');
    const sha256=createHash('sha256').update(fs.readFileSync('contract.md')).digest('hex');
    console.log(JSON.stringify({instruction,remaining:[],target:{task,phase:'feature',tree},
      codeReview:{result:'fixed',source:'greeting.txt',argument:'Independent review '+auditHash,verification:'Width '+value},
      oracle:{status:'retained',summary:'Independent feature verification',evidence:tree},
      selfCritique:{status:'retained',summary:'Baseline preserved',evidence:auditHash},
      claims:[{id:'CONTRACT',case:'contract',outcome:'verified',target:'feature:'+tree,statement:'Contract file is present',evidence:[{kind:'source',path:'contract.md',sha256}]}]}));
    return;
  }
  const options={timeout:20000,killSignal:'SIGKILL',encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,HOME:dir,TMPDIR:dir}};
  const environment=visual ? execFileSync(browser,['--version'],options).trim()+' 400x300 @1' : 'numeric-v1';
  if (action==='environment') { console.log(environment); return; }
  const reference=action==='reference' || action==='alternate';
  const input=action==='alternate' ? 'hello!!!\n' : reference ? 'hello!!!!\n' : fs.readFileSync('greeting.txt','utf8');
  if (!/^hello!+\n$/u.test(input)) throw Error('Expected a single hello line with calibration marks');
  const marks=input.length-6;
  let width=10+2*marks;
  let png;
  if (visual) {
    const html=path.join(dir,'scene.html');
    fs.writeFileSync(html,'<body style="margin:0"><div id="bar" style="height:30px;background:blue;width:'+width+'px"></div><output></output><script>document.querySelector("output").dataset.width=bar.getBoundingClientRect().width</script>');
    const args=['--headless','--single-process','--no-zygote','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--hide-scrollbars','--force-device-scale-factor=1','--window-size=400,300','--user-data-dir='+path.join(dir,'profile')];
    const body=execFileSync(browser,[...args,'--dump-dom','file://'+html],options);
    width=Number(/data-width="(\d+)"/u.exec(body)[1]);
    if (reference || action==='capture') {
      const file=path.join(dir,'scene.png');
      execFileSync(browser,[...args,'--screenshot='+file,'file://'+html],options);
      png=fs.readFileSync(file);
    }
  }
  if (reference) { process.stdout.write(png ?? Buffer.from('width='+width+'\n')); return; }
  const ref=fs.readFileSync(visual?'reference.png':'reference.txt');
  const binding={environment,reference_sha256:createHash('sha256').update(ref).digest('hex')};
  if (action==='capture') console.log(JSON.stringify({...binding,png:png.toString('base64')}));
  else fs.writeFileSync(process.env.LUBYANKA_MEASUREMENT_FILE,JSON.stringify({...binding,value:width}));
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
probe();
