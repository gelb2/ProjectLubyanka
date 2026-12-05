// Decides whether a change between two host trees does nothing except raise the installed version
// of this package, pinned to the tarball of an official release.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {devNull,tmpdir} from 'node:os';
import {basename,join,posix} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

const {root,base,tree}=JSON.parse(readFileSync(0,'utf8'));
const own=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).name;
const exact=/^(\d+)\.(\d+)\.(\d+)$/u;
// This package is published as the tarball of a release of its repository. Up to 0.13.10 it came from
// the public registry: an exact registry version is recognised only as what a host moves away from.
const registry='https://registry.npmjs.org/';
const releases='https://github.com/gelb2/ProjectLubyanka/releases/download/v';
function declared(value) {
  if (typeof value!=='string') return null;
  if (exact.test(value)) return {version:value,resolved:registry+own+'/-/'+own+'-'+value+'.tgz',release:false};
  if (!value.startsWith(releases)) return null;
  const [tag,file,...more]=value.slice(releases.length).split('/');
  return !more.length && exact.test(tag) && file===own+'-'+tag+'.tgz' ? {version:tag,resolved:value,release:true} : null;
}
// Replacement refs and diff settings belong to the repository being judged. Neither may shape what is read.
const env={...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:devNull};
const git=(args,encoding='utf8')=>spawnSync('git',['-C',root,...args],{encoding,env,maxBuffer:512*1024*1024});
let scratch;
const answer=value=>{ if (scratch) rmSync(scratch,{recursive:true,force:true}); console.log(JSON.stringify(value)); process.exit(0); };
const no=()=>answer({upgrade:false});

if (![base,tree].every(id=>/^[a-f0-9]{40,64}$/u.test(id ?? ''))) no();
// Every entry of both trees is compared: mode, kind and object. Paths are kept byte for byte.
function entries(id) {
  const listed=git(['ls-tree','-r','-z','--full-tree',id],'latin1');
  if (listed.status!==0) no();
  const rows=new Map();
  for (const row of listed.stdout.split('\0')) {
    if (!row) continue;
    const tab=row.indexOf('\t'), [mode,kind,object]=row.slice(0,tab).split(' ');
    if (rows.has(row.slice(tab+1))) no();
    rows.set(row.slice(tab+1),{mode,kind,object});
  }
  return rows;
}
const [was,now]=[entries(base),entries(tree)];
const changed=[...new Set([...was.keys(),...now.keys()])].filter(path=>!isDeepStrictEqual(was.get(path),now.get(path)));
const named=name=>changed.find(path=>path===name || path.endsWith('/'+name));
const manifest=named('package.json'), lock=named('package-lock.json');
const folder=path=>path.slice(0,path.lastIndexOf('/')+1);
if (changed.length!==2 || !manifest || !lock || folder(manifest)!==folder(lock)) no();
// Both files stay what they were: regular files with the mode they had.
if ([manifest,lock].some(path=>was.get(path)?.mode!==now.get(path)?.mode)) no();
// A new file is what a serialiser writes for its content, give or take whitespace. A key written twice or
// a number that is not finite parses to something other than what the text shows, and is not that.
function written(text,value) {
  let out='', quoted=false, escaped=false;
  for (const char of text) {
    if (quoted) { out+=char; if (escaped) escaped=false; else if (char==='\\') escaped=true; else if (char==='"') quoted=false; }
    else if (char==='"') { quoted=true; out+=char; }
    else if (!' \n\r\t'.includes(char)) out+=char;
  }
  return out===JSON.stringify(value);
}
function read(rows,path,fresh) {
  const entry=rows.get(path);
  if (entry?.kind!=='blob' || !['100644','100755'].includes(entry.mode)) no();
  const shown=git(['cat-file','blob',entry.object],'buffer');
  if (shown.status!==0) no();
  let text, value;
  // In a new file a byte that is not UTF-8 would be read as a replacement character and compared as one.
  // The old file is only read for what it says.
  try { text=new TextDecoder('utf-8',{fatal:Boolean(fresh),ignoreBOM:Boolean(fresh)}).decode(shown.stdout); value=JSON.parse(text); } catch { no(); }
  if (fresh && !written(text,value)) no();
  return value;
}
const [before,after,lockBefore,lockAfter]=[read(was,manifest),read(now,manifest,true),read(was,lock),read(now,lock,true)];
const section=['dependencies','devDependencies','optionalDependencies'].find(key=>Object.hasOwn(before?.[key] ?? {},own));
const stated=section && before[section][own], wanted=section && after?.[section]?.[own];
const from=declared(stated), to=declared(wanted);
// The target is a release. A host does not move to the registry or back to it.
if (!from || !to || !to.release) no();
const newer=exact.exec(to.version).slice(1).map(Number), older=exact.exec(from.version).slice(1).map(Number);
const order=newer.map((part,index)=>part-older[index]).find(diff=>diff!==0) ?? 0;
if (order<=0) no();
const expectedManifest=structuredClone(before);
expectedManifest[section][own]=wanted;
// The order of keys is part of what a manifest says: the first matching export condition wins. The dependency
// sections are the exception. Their order means nothing and the package manager sorts them on every save.
const sections=['dependencies','devDependencies','optionalDependencies','peerDependencies'];
const listed=value=>value && typeof value==='object' && !Array.isArray(value);
const ordered=value=>JSON.stringify({...value,...Object.fromEntries(sections.filter(key=>listed(value[key]))
  .map(key=>[key,Object.fromEntries(Object.entries(value[key]).sort(([left],[right])=>left<right ? -1 : left>right ? 1 : 0))]))});
if (!isDeepStrictEqual(expectedManifest,after) || ordered(expectedManifest)!==ordered(after)) no();

// Everything in the lock file stays as it was except this package's own entries.
const path='node_modules/'+own;
const flags=['dev','optional','devOptional','peer'];
const plain=value=>value && typeof value==='object' && !Array.isArray(value);
const entry=lockAfter?.packages?.[path], prior=lockBefore?.packages?.[path];
if (lockBefore?.lockfileVersion!==lockAfter?.lockfileVersion || ![2,3].includes(lockAfter.lockfileVersion) ||
    !plain(prior) || !plain(entry) || prior.version!==from.version || lockBefore.packages['']?.[section]?.[own]!==stated) no();
const expectedLock=structuredClone(lockBefore);
expectedLock.packages[''][section][own]=wanted;
expectedLock.packages[path]=entry;
const legacy=lockAfter.dependencies?.[own], legacyPrior=lockBefore.dependencies?.[own];
if (legacyPrior) {
  // The older mirror in a version 2 lock file names a registry dependency by its version and a tarball
  // dependency by its address.
  if (!plain(legacy) || !plain(legacyPrior) || legacyPrior.version!==(from.release ? from.resolved : from.version)) no();
  expectedLock.dependencies[own]=legacy;
}
if (!isDeepStrictEqual(expectedLock,lockAfter)) no();

// The proposed tree is the old tree with these two files replaced and nothing else. It is built in a scratch
// index and compared by its id, so no entry, mode, empty folder or ordering can differ unseen.
scratch=mkdtempSync(join(tmpdir(),'lubyanka-raise-'));
const index={env:{...env,GIT_INDEX_FILE:join(scratch,'index')},encoding:'utf8'};
const replaced=Buffer.from([manifest,lock].map(file=>now.get(file).mode+' '+now.get(file).object+'\t'+file+'\0').join(''),'latin1');
// A split index would leave its shared part in the repository, and a file monitor would start a daemon there.
const scratched=['-C',root,'-c','core.splitIndex=false','-c','core.fsmonitor=false'];
const built=spawnSync('git',[...scratched,'read-tree',base],index).status===0 &&
  spawnSync('git',[...scratched,'update-index','-z','--index-info'],{...index,input:replaced}).status===0 &&
  spawnSync('git',[...scratched,'write-tree'],index);
const proposed=git(['rev-parse','--verify',tree+'^{tree}']);
if (!built || built.status!==0 || proposed.status!==0 || built.stdout.trim()!==proposed.stdout.trim()) no();

// The release tarball is fetched from its official address into a new, empty project folder, so that no
// project-level setting answers for it. Its bytes give the integrity and its own manifest gives the fields.
writeFileSync(join(scratch,'package.json'),'{}');
const fetched=spawnSync('npm',['pack',to.resolved,'--json','--ignore-scripts','--pack-destination',scratch,
  '--offline=false','--prefer-offline=false','--prefer-online','--replace-registry-host=never'],
  {encoding:'utf8',timeout:60000,cwd:scratch,maxBuffer:16*1024*1024});
let meta=null, integrity='';
try {
  if (fetched.status===0) {
    const file=join(scratch,basename(JSON.parse(fetched.stdout)[0].filename));
    integrity='sha512-'+createHash('sha512').update(readFileSync(file)).digest('base64');
    const shown=spawnSync('tar',['-xzOf',file,'package/package.json'],{encoding:'utf8',maxBuffer:16*1024*1024});
    if (shown.status===0) meta=JSON.parse(shown.stdout);
  }
} catch {}
if (!plain(meta) || meta.name!==own || meta.version!==to.version || !integrity)
  answer({upgrade:false,reason:'공식 릴리스에서 '+own+' '+to.version+'판을 받지 못했습니다 · '+to.resolved});
if (entry.integrity!==integrity) answer({upgrade:false,reason:'잠금 파일의 integrity가 공식 릴리스의 '+own+' '+to.version+'판과 다릅니다.'});

// The new entry is rebuilt from what the release holds and the flags of the old entry. A field the release
// does not hold, or a value it does not hold, is not this package. Commands are stored the way the package
// manager writes them into a lock file: by file name, without a leading "./".
const given=value=>value!==undefined && value!==null;
const commands=typeof meta.bin==='string' ? {[own]:meta.bin} : meta.bin;
const published={license:meta.license,engines:meta.engines,funding:meta.funding,
  bin:plain(commands) ? Object.fromEntries(Object.entries(commands).filter(([,file])=>typeof file==='string')
    .map(([name,file])=>[basename(name.replace(/\\|:/gu,'/')),posix.join('/',file).slice(1)])) : undefined};
function rebuilt(old,fields) {
  const made={version:to.version,resolved:to.resolved,integrity};
  for (const flag of flags) if (Object.hasOwn(old,flag)) made[flag]=old[flag];
  for (const key of fields) if (given(published[key])) made[key]=published[key];
  return made;
}
const differs=(actual,expected,optional=[])=>{
  const trimmed={...actual};
  for (const key of optional) if (!Object.hasOwn(trimmed,key) && Object.hasOwn(expected,key)) trimmed[key]=expected[key];
  return !isDeepStrictEqual(trimmed,expected);
};
// Older clients write neither the license nor the funding field. Their absence adds nothing.
// The older mirror holds the address as its version and no fields of the package.
const mirrored=old=>{ const {resolved,...rest}=rebuilt(old,[]); return {...rest,version:resolved}; };
if (differs(entry,rebuilt(prior,['license','engines','bin','funding']),['license','funding']) ||
    legacyPrior && !isDeepStrictEqual(legacy,mirrored(legacyPrior)))
  answer({upgrade:false,reason:'잠금 파일의 '+own+' 항목이 공식 릴리스 '+to.version+'판의 내용과 다릅니다.'});
answer({upgrade:true,from:from.version,to:to.version});
