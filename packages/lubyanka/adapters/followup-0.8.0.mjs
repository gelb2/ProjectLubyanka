// Compatibility with the signed local hook in manifests through 0.8.0.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {refusal} from '../src/core/shared/refusal.mjs';
const {entry,root,state,review,docs,directory}=JSON.parse(readFileSync(0,'utf8'));
const {requireFollowup}=await import(pathToFileURL(entry).href);
if (typeof requireFollowup!=='function') throw refusal('FOLLOWUP-FUNCTION', 'INPUT', '종료 확장에 requireFollowup 함수가 필요합니다.', { plain: true, cause: '종료 확장 모듈이 requireFollowup 함수를 내보내지 않습니다.', next: '종료 확장 모듈이 requireFollowup 함수를 내보내게 고친 뒤 같은 명령을 다시 실행하세요.' });
const value=await requireFollowup(root,state,review,docs,directory);
writeFileSync(3,JSON.stringify({value}));
