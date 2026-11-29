// Compatibility with the signed local hook in manifests through 0.8.0.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const {entry,root,state,review,docs,directory}=JSON.parse(readFileSync(0,'utf8'));
const {requireFollowup}=await import(pathToFileURL(entry).href);
if (typeof requireFollowup!=='function') throw Error('종료 확장에 requireFollowup 함수가 필요합니다.');
const value=await requireFollowup(root,state,review,docs,directory);
writeFileSync(3,JSON.stringify({value}));
