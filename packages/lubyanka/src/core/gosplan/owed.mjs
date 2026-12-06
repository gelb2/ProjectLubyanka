import { pathsOverlap } from '../shared/pipeline-contract.mjs';

// Match the one-line reason accepted by session cancellation.
const reasonLine = /^(?=[^\p{L}\p{N}]*[\p{L}\p{N}])[^\s\p{Cc}](?:[^\p{Cc}\u2028\u2029]|\t){0,499}$/u;

export function validateDefer(value, campaign) {
  if (!value || Object.keys(value).sort().join(',') !== 'campaign,reason' || typeof value.campaign !== 'string') {
    throw Error('defer.json에 campaign과 reason만 지정하세요.');
  }
  if (value.campaign !== campaign) throw Error('defer.json의 campaign이 빚진 원장과 다릅니다.');
  if (typeof value.reason !== 'string' || !reasonLine.test(value.reason)) {
    throw Error('defer.json의 reason에 글자나 숫자가 든 500자 이내의 한 줄을 적으세요.');
  }
  return value.reason;
}

export function overlappingOwedPath(owed, paths) {
  if (!owed) return undefined;
  const reserved = owed.tasks.flatMap(task => [...task.write, ...task.expanded]);
  return paths.find(path => reserved.some(other => pathsOverlap(path, other)));
}
