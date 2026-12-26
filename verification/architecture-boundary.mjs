import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {basename,dirname,extname,join,relative,resolve,sep} from 'node:path';
import {isBuiltin} from 'node:module';
import {fileURLToPath} from 'node:url';
import {parse} from '../packages/lubyanka/vendor/acorn/acorn.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const pkg=join(root,'packages/lubyanka');
// Producer-owned policy for the runtime. Fixtures, manuscripts and explicit adapters have separate owners.
const prohibited=/(?:react[-_ ]?native|(?:^|[^a-z])react(?:$|[^a-z])|next\.?js|xcode(?:build)?|ui(?:kit|view)|swift(?:ui|c)?|prisma|android|(?:^|[^a-z])ios(?:$|[^a-z])|(?:^|[^a-z])metro(?:$|[^a-z])|vasari|바사리|eslint-disable|ts2307|acorn|테스트용 복제본)/iu;
// Match static paths, commands and source selectors, including shell strings and regex literals.
const hostTooling=/(?:^|[^\w.-])(?:package\.json|node_modules|npm|npx|tsc)(?:$|[^\w.-])|\.(?:tsx?\??|jsx)(?:$|[^\w])/iu;
// Match execution arguments and shell commands. Historical receipts and deny lists are data.
const infrastructureTool = /(?:^|[\s;&|/])(?:docker(?:-compose)?|podman|bwrap|bubblewrap|apt-get|clang|ruby|lua(?:jit)?)(?=$|[\s;&|])/u;
const manifestName=/(?:^|\.)dockerfile(?:\.|$)|^(?:docker-)?compose(?:\.[\w-]+)*\.ya?ml$/iu;
const image=/(?:^|[\s'"`=])(?:[\w./-]+\/)?ubuntu(?:[:@][\w.:-]+|(?=\s|$|['"`]))/imu;
export function infrastructureAsset(path) {
  if (manifestName.test(basename(path))) return true;
  return /\.(?:mjs|cjs|js|json|sh|ya?ml)$/u.test(path) && image.test(readFileSync(path,'utf8'));
}
// The session device's core and its package-level entry points name no product (rule P-1): the product's event
// names, input fields, output shape and registration files belong to the adapter folder that translates for it.
const sessionProduct=/(?:codex|claude|anthropic|openai|UserPromptSubmit|(?:Pre|Post)ToolUse|SubagentStop|SessionStart|ConfigChange|hookSpecificOutput|permissionDecision|additionalContext|systemMessage|stop_hook_active|hooks\.json|config\.toml|settings(?:\.local)?\.json|\.mcp\.json|mcp__)/iu;
export const sessionCore=local=>/^src\/core\/session\//u.test(local) || ['session.mjs','session-install.mjs','session-run.mjs'].includes(local);
export function violations(source,file,{adapter=false,session=false}={}) {
  const found=[];
  let ast;
  try { ast=parse(source,{ecmaVersion:'latest',sourceType:'module',locations:true,allowHashBang:true}); }
  catch (error) {return [file+':'+(error.loc?.line ?? 1)+' · parse'];}
  const sourcePath=file.startsWith('packages/lubyanka/') ? resolve(root,file) : resolve(pkg,file);
  // The provider port may only re-export these two functions from the shipped adapter.
  if (sourcePath===join(pkg,'razbor-sandbox.mjs')) {
    const [entry]=ast.body;
    const forwardsPort=ast.body.length===1 && entry.type==='ExportNamedDeclaration' &&
      entry.source?.value==='./adapters/macos/razbor.mjs' &&
      entry.specifiers.every(spec=>spec.type==='ExportSpecifier' && spec.local.name===spec.exported.name) &&
      entry.specifiers.map(spec=>spec.local.name).sort().join(',')==='confined,sealAuditProviders';
    return forwardsPort?[]:[file+':1 · provider port'];
  }
  function permittedModule(specifier) {
    if (isBuiltin(specifier)) return true;
    if (!/^\.\.?\//u.test(specifier) || /[%?#\\]/u.test(specifier)) return false;
    const target=relative(pkg,resolve(dirname(sourcePath),specifier));
    return target!== '..' && !target.startsWith('..'+sep) &&
      !/(?:^|\/)(?:adapters|vendor|node_modules)(?:\/|$)/u.test(target) && !target.endsWith('.test.mjs');
  }
  function walk(node) {
    if (!node || typeof node.type!=='string') return;
    let text;
    if (node.type==='Identifier') text=node.name;
    else if (node.type==='Literal') text=node.regex?.pattern ?? (typeof node.value==='string'?node.value:'');
    else if (node.type==='TemplateElement') text=node.value.cooked;
    const ref=node.source ?? (node.type==='CallExpression' && node.callee?.name==='require' ? node.arguments[0] : undefined);
    if (ref && !adapter) {
      if (typeof ref.value!=='string' || !permittedModule(ref.value)) found.push(file+':'+node.loc.start.line);
    }
    const hostLiteral = node.type!=='Identifier' && text && hostTooling.test(text);
    if ((node.type==='TemplateElement' || (node.type==='Literal' && typeof node.value==='string')) && infrastructureTool.test(text)) found.push(file+':'+node.loc.start.line);
    if (session && text && sessionProduct.test(text)) found.push(file+':'+node.loc.start.line);
    if (!adapter && text && (hostLiteral || prohibited.test(text) || /(?:^|\/)adapters\/[^/'"+]+\/|(?:^|\/)vendor\//u.test(text))) found.push(file+':'+node.loc.start.line);
    for (const [key,child] of Object.entries(node)) if (key!=='loc') {
      if (Array.isArray(child)) child.forEach(walk); else walk(child);
    }
  }
  walk(ast);
  return [...new Set(found)];
}
function files(directory) {
  return readdirSync(directory,{withFileTypes:true}).flatMap(entry=>{
    const path=join(directory,entry.name);
    if (entry.isDirectory() && ['node_modules','.git'].includes(entry.name)) return [];
    if (entry.isSymbolicLink()) throw Error('런타임 검사 경로에 심볼릭 링크 · '+path);
    return entry.isDirectory()?files(path):[path];
  });
}
export function scan() {
  const meta=JSON.parse(readFileSync(join(pkg,'package.json')));
  const entries=[...Object.values(meta.bin),meta.exports].map(p=>resolve(pkg,p));
  const allFiles=files(pkg);
  const assets=allFiles.filter(infrastructureAsset).map(path=>relative(root,path)+':1 · infrastructure');
  const runtime=allFiles.filter(path=>{
    const local=relative(pkg,path);
    return !/^vendor\//u.test(local) && /\.[cm]?js$/u.test(local) && !/\.test\.mjs$/u.test(local);
  });
  const targets=[...new Set([...entries,...runtime,...files(join(pkg,'src/core')).filter(path=>extname(path)!=='.md'),...(existsSync(join(root,'src/core'))?files(join(root,'src/core')):[])])];
  return assets.concat(targets.flatMap(path=>{
    if (!['.js','.mjs','.cjs'].includes(extname(path))) return [relative(root,path)+':1 · unregistered source format'];
    return violations(readFileSync(path,'utf8'),relative(root,path),{adapter:relative(pkg,path).startsWith('adapters/'),session:sessionCore(relative(pkg,path))});
  }));
}
if (process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const result=scan();
  console.log(JSON.stringify({verdict:result.length?'REJECT':'PASS',category:result.length?'ARCHITECTURE_VIOLATION':'NONE',evidence:result}));
  if (result.length) process.exitCode=1;
}
