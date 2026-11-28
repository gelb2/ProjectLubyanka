import { isBuiltin } from 'node:module';
import { posix } from 'node:path';
import { parse } from '../../vendor/acorn/acorn.mjs';
import { baseFile } from '../../gosplan.mjs';

import { repoPath } from '../../pipeline-contract.mjs';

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

function imports({root,tree,path,text,paths}) {
  const files=new Set(paths);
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

const identifier=/^(?:default|[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*)$/u;
const data=/\.(?:json|ya?ml|toml|md|mdx|txt|rst|csv|png|jpe?g|gif|svg|webp|ico|pdf|lock|woff2?|ttf)$/iu;
function nameOf(node) {
  const name=node?.name ?? node?.value;
  if (typeof name!=='string' || !identifier.test(name)) throw Error('공개 이름의 정적 선언을 판독할 수 없습니다.');
  return name;
}
function binding(node) {
  if (node.type==='Identifier') return node.name;
  if (node.type==='AssignmentPattern') return binding(node.left)+'?';
  if (node.type==='RestElement') return '...'+binding(node.argument);
  if (node.type==='ObjectPattern') return '{'+node.properties.map(p=>p.type==='RestElement'?binding(p):nameOf(p.key)).join(',')+'}';
  if (node.type==='ArrayPattern') return '['+node.elements.map(p=>p ? binding(p) : '').join(',')+']';
  throw Error('공개 선언 인자 구문을 해석할 수 없습니다.');
}
function signature(name,node,names) {
  if (node?.type==='Identifier') node=names.get(node.name) ?? node;
  if (['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node?.type)) {
    return {name,kind:'function',parameters:node.params.map(binding),async:node.async,generator:node.generator};
  }
  if (['ClassDeclaration','ClassExpression'].includes(node?.type)) {
    const members=node.body.body.filter(m=>m.type!=='StaticBlock' && m.key?.type!=='PrivateIdentifier').map(m=>{
      if (m.computed) throw Error('동적 멤버는 호스트 선언 분석기가 필요합니다.');
      const result={name:nameOf(m.key),kind:m.kind ?? 'field',static:m.static};
      if (m.value?.params) result.parameters=m.value.params.map(binding);
      return result;
    });
    return {name,kind:'class',members};
  }
  return {name,kind:'value'};
}
const isModuleExports = node => node?.type==='MemberExpression' && !node.computed && node.object.name==='module' && node.property.name==='exports';
export function publicJs(path,text) {
  const ast=astFor(path,text), names=new Map(), exported=new Map();
  const add=(name,node)=>exported.set(name,signature(name,node,names));
  for (const row of ast.body) {
    const node=row.declaration ?? row;
    if (node.id?.name) names.set(node.id.name,node);
    for (const item of node.declarations ?? []) if (item.id.name) names.set(item.id.name,item.init);
  }
  const acceptedAssignments=new Set();
  for (const row of ast.body) {
    if (row.type==='ExportDefaultDeclaration') add('default',row.declaration);
    else if (row.type==='ExportAllDeclaration') exported.set(row.exported?.name ?? '*',{name:row.exported?.name ?? '*',kind:'re-export',source:row.source.value});
    else if (row.type==='ExportNamedDeclaration') {
      const node=row.declaration;
      if (node?.id) add(nameOf(node.id),node);
      for (const item of node?.declarations ?? []) add(nameOf(item.id),item.init);
      for (const spec of row.specifiers) {
        const exportedName=nameOf(spec.exported);
        if (row.source) exported.set(exportedName,{name:exportedName,kind:'re-export',from:nameOf(spec.local),source:row.source.value});
        else add(exportedName,spec.local);
      }
    } else if (row.expression?.type==='AssignmentExpression') {
      const {left,right}=row.expression;
      acceptedAssignments.add(row.expression);
      if (isModuleExports(left)) {
        if (right.type==='ObjectExpression') {
          for (const property of right.properties) {
            if (property.type!=='Property' || property.computed) throw Error('동적 CommonJS 공개 항목');
            add(nameOf(property.key),property.value);
          }
        } else if (right.type==='CallExpression' && right.callee.name==='require' && typeof right.arguments[0]?.value==='string') {
          exported.set('*',{name:'*',kind:'re-export',source:right.arguments[0].value});
        } else add('default',right);
      } else if (left.type==='MemberExpression' && (left.object.name==='exports' || isModuleExports(left.object))) {
        if (left.computed && left.property.type!=='Literal') throw Error('동적 CommonJS 공개 이름');
        add(nameOf(left.property),right);
      }
    }
  }
  visit(ast,node=>{
    const target=node.left;
    const owner=target?.object;
    if (node.type==='AssignmentExpression' && (isModuleExports(target) || isModuleExports(owner) || owner?.name==='exports') &&
        !acceptedAssignments.has(node)) throw Error('조건부 공개 API에는 호스트 선언 분석기가 필요합니다.');
    if (node.type==='CallExpression' && ['defineProperty','assign','defineProperties'].includes(node.callee.property?.name) &&
        node.arguments.some(arg=>arg.name==='exports' || isModuleExports(arg))) throw Error('동적 API에는 호스트 선언 분석기를 등록하세요.');
  });
  return [...exported.values()].sort((a,b)=>a.name.localeCompare(b.name,'en'));
}


import {readFileSync} from 'node:fs';
const {kind,payload}=JSON.parse(readFileSync(0,'utf8'));
let result;
if (kind==='imports') result=imports(payload);
else if (kind==='interfaces') {
  if (!data.test(payload.path) && !js.test(payload.path)) throw Error('어댑터가 지원하지 않는 파일입니다.');
  result={symbols:data.test(payload.path)?[]:publicJs(payload.path,payload.text)};
} else if (kind==='sourcePatch') {
  const symbols=publicJs(payload.path,payload.old_text);
  astFor(payload.path,payload.text);
  result={valid:symbols.some(row=>row.name===payload.symbol)};
} else throw Error('지원하지 않는 분석 포트');
console.log(JSON.stringify(result));
