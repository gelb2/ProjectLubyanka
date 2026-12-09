// The pending list of the refusal-phrase check (packages/lubyanka/refusals.pending.json) must not grow past the one on
// origin/develop: not in any file, not in total. A hand-raised list passes the unit test, so the pull request check compares.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const listPath='packages/lubyanka/refusals.pending.json';

// Returns the problems (empty when the list stays within the ceiling). A missing ceiling means develop has no list yet.
export function ceilingProblems(current,ceiling) {
  if (ceiling===undefined) return [];
  const counts=list=>Object.entries(list?.files ?? {});
  const total=list=>counts(list).reduce((sum,[,n])=>sum+n,0);
  const problems=counts(current).filter(([file,n])=>n>(ceiling.files?.[file] ?? 0))
    .map(([file,n])=>`${file}: ${n} > ${ceiling.files?.[file] ?? 0} on develop`);
  if (total(current)>total(ceiling)) problems.push(`total: ${total(current)} > ${total(ceiling)} on develop`);
  return problems;
}

function developList(root) {
  const run=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  run(['rev-parse','--verify','--quiet','refs/remotes/origin/develop^{commit}']);
  if (!run(['ls-tree','refs/remotes/origin/develop','--',listPath]).trim()) return undefined;
  return JSON.parse(run(['show','refs/remotes/origin/develop:'+listPath]));
}

// Both sides are resolved to real paths: a call through a link must run the check, not end without one.
const real=path=>{ try { return realpathSync(path); } catch { return path; } };
if (process.argv[1] && real(process.argv[1])===real(fileURLToPath(import.meta.url))) {
  const root=process.argv[2] ?? '.';
  let ceiling;
  try { ceiling=developList(root); }
  catch (error) { console.error('origin/develop을 읽을 수 없습니다: '+String(error.stderr || error.message).trim()); process.exit(2); }
  const problems=ceilingProblems(JSON.parse(readFileSync(root+'/'+listPath,'utf8')),ceiling);
  if (problems.length) { console.error('거부 문구 대기 목록이 develop보다 늘었습니다:\n'+problems.join('\n')); process.exit(1); }
  console.log(ceiling===undefined ? 'develop에 대기 목록이 없어 통과' : 'PASS: 대기 목록이 develop 이하입니다');
}
