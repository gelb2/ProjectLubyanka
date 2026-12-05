import {baseFile} from '../../../gosplan.mjs';
import {hash,json} from '../shared/project.mjs';
import {hostLimitsOf} from '../shared/lab.mjs';
import {runVerification} from '../../../verify-adapter.mjs';

function png(data) {
  const bytes = Buffer.from(data,'base64');
  if (data !== bytes.toString('base64') || bytes.length < 45 || bytes.length > 1536 * 1024 ||
      bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' || bytes.toString('ascii',12,16) !== 'IHDR' ||
      bytes.toString('ascii',bytes.length-8,bytes.length-4) !== 'IEND') throw new Error('비어 있거나 손상된 PNG 캡처입니다.');
  const size = [bytes.readUInt32BE(16),bytes.readUInt32BE(20)];
  if (!size.every(n=>n > 0 && n <= 16384)) throw new Error('캡처 크기 오류');
  return {data,size,sha256:hash(bytes)};
}

export function collectVisualEvidence(root,candidate,locked) {
  const config = locked['checks.json'];
  const scope = locked['scope.json'];
  const goals=(locked['gost.json']?.verify_commands ?? []).filter(rule=>rule.goal?.capture);
  if (goals.length) {
    if (config.visual) throw Error('기준 화면의 출처가 두 곳입니다.');
    const images=[];
    for (const rule of goals) {
      const goal=rule.goal;
      const reference=baseFile(root,candidate.head,goal.reference);
      if (hash(reference)!==goal.sha256) throw Error('등록한 시각 기준 지문이 변경됐습니다.');
      const run=runVerification(root,candidate.tree,config,goal.capture,rule.timeout_ms);
      if (run.exitCode!==0) throw Error('후보 렌더러 실패');
      const capture=json(run.stdout,'후보 화면 증거');
      if (capture.environment!==goal.environment || capture.reference_sha256!==goal.sha256) throw Error('후보 화면이 봉인된 환경 또는 기준판과 다릅니다.');
      images.push(png(reference.toString('base64')),png(capture.png));
    }
    return images;
  }
  if (!scope.visual && !config.visual) return [];
  if (!scope.snapshots.includes(config.visual?.reference)) throw new Error('UI 기준 화면을 배차 전에 고정하세요.');
  const reference = baseFile(root,candidate.head,config.visual.reference);
  if (hash(reference) !== locked['baseline.json'].fixtures[config.visual.reference]) throw new Error('기준 화면 지문 불일치');
  const timeout=config.visual.timeout_ms ?? hostLimitsOf(config).timeout ?? 120000;
  if (!Number.isSafeInteger(timeout) || timeout<1 || timeout>2147483647) throw Error('캡처 시간 제한 오류');
  const run = runVerification(root,candidate.tree,config,config.visual.command,timeout);
  if (run.exitCode !== 0) throw new Error('후보 렌더러 실패');
  return [png(reference.toString('base64')),png(json(run.stdout,'실제 렌더링').png)];
}
