// Decides whether a change between two host trees does nothing except raise the installed version
// of this package, pinned to the tarball the public registry serves for that version.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {basename,dirname} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

const {root,base,tree}=JSON.parse(readFileSync(0,'utf8'));
const own=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).name;
const registry='https://registry.npmjs.org/';
const exact=/^(\d+)\.(\d+)\.(\d+)$/u;
const git=args=>spawnSync('git',['-C',root,...args],{encoding:'utf8',maxBuffer:64*1024*1024});
const answer=value=>{ console.log(JSON.stringify(value)); process.exit(0); };
const no=()=>answer({upgrade:false});

if (![base,tree].every(id=>/^[a-f0-9]{40,64}$/u.test(id ?? ''))) no();
const listed=git(['diff','--no-renames','--name-only','-z',base,tree,'--']);
if (listed.status!==0) no();
const changed=listed.stdout.split('\0').filter(Boolean);
const manifest=changed.find(path=>basename(path)==='package.json'), lock=changed.find(path=>basename(path)==='package-lock.json');
if (changed.length!==2 || !manifest || !lock || dirname(manifest)!==dirname(lock)) no();
function read(id,path) {
  const shown=git(['show',id+':'+path]);
  if (shown.status!==0) no();
  try { return JSON.parse(shown.stdout); } catch { no(); }
}
const [before,after,lockBefore,lockAfter]=[read(base,manifest),read(tree,manifest),read(base,lock),read(tree,lock)];
const section=['dependencies','devDependencies','optionalDependencies'].find(key=>Object.hasOwn(before[key] ?? {},own));
const from=section && before[section][own], to=section && after[section]?.[own];
if (!exact.test(from ?? '') || !exact.test(to ?? '')) no();
const newer=exact.exec(to).slice(1).map(Number), older=exact.exec(from).slice(1).map(Number);
const order=newer.map((part,index)=>part-older[index]).find(diff=>diff!==0) ?? 0;
if (order<=0) no();
const expectedManifest=structuredClone(before);
expectedManifest[section][own]=to;
if (!isDeepStrictEqual(expectedManifest,after)) no();

// Everything in the lock file stays as it was except this package's own entries.
const path='node_modules/'+own, tarball=registry+own+'/-/'+own+'-'+to+'.tgz';
const pinned=entry=>entry && entry.version===to && entry.resolved===tarball && typeof entry.integrity==='string' &&
  !['dependencies','optionalDependencies','peerDependencies','requires'].some(key=>Object.hasOwn(entry,key));
if (lockBefore.lockfileVersion!==lockAfter.lockfileVersion || ![2,3].includes(lockAfter.lockfileVersion) ||
    !lockBefore.packages?.[path] || !pinned(lockAfter.packages?.[path]) || lockBefore.packages['']?.[section]?.[own]!==from) no();
const expectedLock=structuredClone(lockBefore);
expectedLock.packages[''][section][own]=to;
expectedLock.packages[path]=lockAfter.packages[path];
if (lockBefore.dependencies?.[own]) {
  if (!pinned(lockAfter.dependencies?.[own]) || lockAfter.dependencies[own].integrity!==lockAfter.packages[path].integrity) no();
  expectedLock.dependencies[own]=lockAfter.dependencies[own];
}
if (!isDeepStrictEqual(expectedLock,lockAfter)) no();

const published=spawnSync('npm',['view',own+'@'+to,'dist.integrity','--registry='+registry],{encoding:'utf8',timeout:30000});
const integrity=published.status===0 ? published.stdout.trim() : '';
if (!integrity) answer({upgrade:false,reason:'공식 레지스트리에서 '+own+'@'+to+'의 integrity를 조회하지 못했습니다.'});
if (integrity!==lockAfter.packages[path].integrity) answer({upgrade:false,reason:'잠금 파일의 integrity가 공식 레지스트리의 '+own+'@'+to+'와 다릅니다.'});
answer({upgrade:true,from,to,manifest});
