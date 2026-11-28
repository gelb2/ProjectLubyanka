import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { parse } from './vendor/acorn/acorn.mjs';
import { baseFile } from './gosplan.mjs';
import { git, gitText, imageId, runLab } from './lab.mjs';
import { repoPath } from './pipeline-contract.mjs';

const js = /\.(?:cjs|mjs|js)$/iu;
export function astFor(path,text) {
  const options={ecmaVersion:'latest',locations:true,allowHashBang:true};
  if (path.endsWith('.cjs')) return parse(text,{...options,sourceType:'commonjs'});
  try { return parse(text,{...options,sourceType:'module'}); }
  catch (error) {
    if (path.endsWith('.mjs')) throw error;
    return parse(text,{...options,sourceType:'commonjs'});
  }
}
export function visit(node,fn) {
  if (!node || typeof node!=='object') return;
  if (node.type) fn(node);
  for (const [key,value] of Object.entries(node)) {
    if (key==='loc') continue;
    if (Array.isArray(value)) for (const item of value) visit(item,fn);
    else if (value && typeof value==='object') visit(value,fn);
  }
}
export function trackedPaths(root,tree) {
  return git(root,['ls-tree','-r','--name-only','-z',tree]).toString().split('\0').filter(Boolean);
}
export function hostAnalysis(root,origin,kind,payload) {
  const policy=JSON.parse(baseFile(root,origin,'lubyanka.json'));
  const command=policy.analysisTools?.[kind];
  if (!command) return undefined;
  const result=runLab(root,origin,imageId(root,policy.image),command,undefined,{reportInput:payload});
  if (result.exitCode!==0) throw Error('프로젝트 분석기 실행 실패 · '+kind);
  return JSON.parse(result.stdout);
}
export function sourceImports(root,tree,path,origin) {
  const text=baseFile(root,tree,path).toString(), files=new Set(trackedPaths(root,tree));
  const adapted=hostAnalysis(root,origin,'imports',{tree,path,text,paths:[...files]});
  if (adapted!==undefined) {
    if (!Array.isArray(adapted.edges) || typeof adapted.complete!=='boolean' || !adapted.edges.every(e=>
      repoPath(e.to) && files.has(e.to) && Number.isSafeInteger(e.line) && e.line>0 && e.line<=text.split('\n').length)) throw Error('호스트 import 분석 근거 오류');
    return adapted;
  }
  if (!js.test(path)) return {complete:false,edges:[]};
  let ast;
  try { ast=astFor(path,text); }
  catch (error) {
    if (error instanceof SyntaxError) return {complete:false,edges:[]};
    throw error;
  }
  const edges=[];
  let complete=true, shadow=false;
  visit(ast,node=>{
    if ((node.id?.name==='require') || node.params?.some(p=>p.name==='require')) shadow=true;
  });
  visit(ast,node=>{
    const common=node.type==='CallExpression' && node.callee.type==='Identifier' && node.callee.name==='require';
    if (!common && !['ImportExpression','ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(node.type)) return;
    if (common && shadow) {complete=false;return;}
    const spec=common ? node.arguments[0] : node.source;
    if (!spec && !common) return;
    if (typeof spec?.value!=='string') {complete=false;return;}
    if (isBuiltin(spec.value)) return;
    if (!spec.value.startsWith('.')) {complete=false;return;}
    const base=posix.normalize(posix.join(posix.dirname(path),spec.value));
    const paths=[base];
    if (common) {
      paths.push(...['.js','.json','.node'].map(ext=>base+ext));
      if (files.has(base+'/package.json')) {
        const main=JSON.parse(baseFile(root,tree,base+'/package.json')).main;
        if (typeof main==='string') {
          const entry=posix.join(base,main);
          paths.push(entry,entry+'.js',entry+'.json',entry+'/index.js');
        }
      }
      paths.push(base+'/index.js',base+'/index.json',base+'/index.node');
    }
    const to=paths.find(p=>repoPath(p) && files.has(p));
    if (to) edges.push({to,line:node.loc.start.line}); else complete=false;
  });
  return {complete,edges};
}
