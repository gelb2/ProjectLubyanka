import { pathsOverlap } from '../shared/pipeline-contract.mjs';
import { refusal } from '../shared/refusal.mjs';

// Match the one-line reason accepted by session cancellation.
const reasonLine = /^(?=[^\p{L}\p{N}]*[\p{L}\p{N}])[^\s\p{Cc}](?:[^\p{Cc}\u2028\u2029]|\t){0,499}$/u;

export function validateDefer(value, campaign) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.ownKeys(value).length !== 2 ||
      !Object.hasOwn(value, 'campaign') || !Object.hasOwn(value, 'reason')) {
    throw refusal('OWED-DEFER-SHAPE', 'INPUT', 'defer.json에 campaign과 reason만 지정하세요.', {cause: 'defer.json에 campaign과 reason 밖의 키가 있거나 둘 중 하나가 없습니다.', next: 'defer.json에 campaign과 reason만 적은 뒤 같은 명령을 다시 실행하세요.'});
  }
  if (typeof value.campaign !== 'string' || value.campaign !== campaign) {
    throw refusal('OWED-DEFER-CAMPAIGN', 'INPUT', 'defer.json의 campaign이 빚진 원장과 다릅니다.', {cause: 'defer.json의 campaign이 미뤄 둘 원장의 campaign과 다릅니다.', next: 'defer.json의 campaign을 막고 있는 원장의 campaign(gosplan status)으로 고친 뒤 같은 명령을 다시 실행하세요.'});
  }
  if (typeof value.reason !== 'string' || !reasonLine.test(value.reason)) {
    throw refusal('OWED-DEFER-REASON', 'INPUT', 'defer.json의 reason에 글자나 숫자가 든 500자 이내의 한 줄을 적으세요.', {cause: 'defer.json의 reason이 글자나 숫자가 든 500자 이내의 한 줄이 아닙니다.', next: 'defer.json의 reason을 고친 뒤 같은 명령을 다시 실행하세요.'});
  }
  return value.reason;
}

export function orderPaths(scopes, documents, amendments) {
  return [
    ...Object.values(scopes).flatMap(scope => scope.write),
    ...Object.values(documents).flatMap(rows => rows.map(row => row.path)),
    ...Object.values(amendments ?? {}).flatMap(rows => rows.map(row => row.path)),
  ];
}

export function overlappingOwedPath(owed, paths) {
  if (!owed) return undefined;
  const reserved = owed.tasks.flatMap(task => [...task.write, ...task.expanded]);
  return paths.find(path => reserved.some(other => pathsOverlap(path, other)));
}
