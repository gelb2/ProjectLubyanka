import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';

export function measureManuscripts(root) {
  const index=readFileSync(join(root,'README.md'),'utf8');
  const receipts=index.split(/\r?\n/u).filter(line=>/^\|\s*\d{4}\s*\|/u.test(line));
  const originals=join(root,'originals');
  const folders=readdirSync(originals,{withFileTypes:true});
  if (!receipts.length || receipts.length!==folders.length || folders.some(f=>!f.isDirectory())) throw Error('접수 건수와 원본 폴더가 다릅니다.');
  const seen=new Set();
  for (const line of receipts) {
    const [,id,link,,,checksum]=line.split('|').map(cell=>cell.trim());
    const match=/^\[[^\]]+\]\((?:<([^>]+)>|([^\s]+))\)$/u.exec(link);
    const parts=decodeURIComponent(match?.[1] ?? match?.[2] ?? '').split('/');
    const [directory,number,filename]=parts;
    if (seen.has(id) || parts.length!==3 || directory!=='originals' || number!==id || !filename ||
        filename==='.' || filename==='..' || !/^`[a-f0-9]{64}`$/u.test(checksum)) throw Error('접수 경로 또는 지문 오류 · '+id);
    const folder=join(originals,id);
    const files=readdirSync(folder);
    const path=join(folder,filename);
    if (!lstatSync(folder).isDirectory() || files.length!==1 || !lstatSync(path).isFile()) throw Error('정본 파일 수 또는 형식 오류 · '+id);
    const actual=createHash('sha256').update(readFileSync(path)).digest('hex');
    if (actual!==checksum.slice(1,-1)) throw Error('원고 지문 불일치 · '+id);
    seen.add(id);
  }
  return seen.size;
}
