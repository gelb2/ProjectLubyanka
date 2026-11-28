import { extname } from 'node:path';
import { baseFile } from './gosplan.mjs';
import { git } from './lab.mjs';
import { hash } from './project.mjs';
import { repoPath } from './pipeline-contract.mjs';
import { astFor, hostAnalysis, visit } from './source-analysis.mjs';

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

function symbols(root,tree,path,origin) {
  if (data.test(path)) return [];
  const text=baseFile(root,tree,path).toString();
  const adapted=hostAnalysis(root,origin,'interfaces',{tree,path,text});
  if (adapted!==undefined) {
    if (!Array.isArray(adapted.symbols) || !adapted.symbols.every(symbol=>
      symbol && identifier.test(symbol.name) && ['function','class','type','value','interface'].includes(symbol.kind) &&
      Object.keys(symbol).every(k=>['name','kind','parameters','returns'].includes(k)) &&
      (symbol.parameters===undefined || Array.isArray(symbol.parameters) && symbol.parameters.every(s=>typeof s==='string' && /^[\p{L}\p{N}._$?:<>\[\], &|]+$/u.test(s))) &&
      (symbol.returns===undefined || typeof symbol.returns==='string' && /^[\p{L}\p{N}._$?:<>\[\], &|]+$/u.test(symbol.returns)))) throw Error('호스트 공개 선언의 형식 오류');
    return adapted.symbols;
  }
  if (!/\.(?:mjs|cjs|js)$/iu.test(path)) throw Error('공개 인터페이스 분석기를 등록하세요 · '+extname(path));
  return publicJs(path,text);
}
export function projectInterface(root,task,origin) {
  if (!task) return {task:null,files:[]};
  if (task.state!=='DONE' || !task.merged || task.offer?.merge!==task.merged) throw Error('확정된 태스크의 채택 기록이 필요합니다.');
  const parts=git(root,['diff','--name-status','--find-renames','-z',task.head,task.merged,'--']).toString().split('\0');
  const files=[];
  for (let index=0;index<parts.length-1;) {
    const status=parts[index++], before=parts[index++], after=status.startsWith('R')?parts[index++]:before;
    if (!repoPath(before) || !repoPath(after) || !/^(?:A|M|D|R\d+)$/u.test(status)) throw Error('공개 인계 파일 변경 종류 오류');
    const row={path:after,change:status[0]};
    if (status.startsWith('R')) row.previousPath=before;
    row.symbols=status==='D' ? [] : symbols(root,task.merged,after,origin);
    if (status!=='A') {
      const active=new Set(row.symbols.map(s=>s.name));
      row.removed=symbols(root,task.head,before,origin).map(s=>s.name).filter(name=>!active.has(name));
    }
    files.push(row);
  }
  const record={task:task.id,base:task.head,merged:task.merged,extractor:'acorn-8.17.0/host@'+origin,files};
  return {...record,digest:hash(JSON.stringify(record))};
}
