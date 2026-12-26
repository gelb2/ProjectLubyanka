// The one place that builds a refusal: "<머리말> · 원인: <원인> · 다음: <할 일>".
// A test (refusals.test.mjs) keeps every other file from throwing a bare Error.
export const SAME = Symbol('lubyanka.refusal.same');
export const kinds = ['STATE', 'INPUT', 'POLICY', 'TREE', 'ENVIRONMENT', 'INTEGRITY', 'INTERNAL'];
const marker = Symbol.for('lubyanka.refusal');

const defaults = {
  ENVIRONMENT: () => '원인을 해결한 뒤 같은 명령을 다시 실행하세요. 과업 상태와 시도 횟수는 바뀌지 않았습니다.',
  INTEGRITY: () => '패키지 기록이 발령 때와 다릅니다. 백업이 있으면 되돌리세요. 되돌릴 수 없으면 lubyanka gosplan <Git 루트> status로 원장의 상태를 확인하고, 통합 브랜치의 끝에서 같은 지시로 다시 발령하세요.',
  INTERNAL: () => '패키지 결함입니다. 원인을 고친 뒤 같은 명령을 다시 실행하세요. 같은 거부가 계속되면 이 문구와 실행한 명령을 유지관리자에게 보고하세요.',
  INPUT: ({ name }) => name && `${name}을 고친 뒤 같은 명령을 다시 실행하세요.`,
  POLICY: ({ file, key }) => file && key && `통합 브랜치의 ${file}에서 ${key}를 고쳐 반영한 뒤 같은 명령을 다시 실행하세요.`,
  TREE: ({ commit, path }) => commit && path && `기준 커밋 ${String(commit).slice(0, 8)}의 ${path}를 확인하세요. 지시 폴더의 범위가 틀렸으면 고쳐 intake scan부터, 파일이 틀렸으면 통합 브랜치에 반영한 뒤 그 끝에서 다시 착수하세요.`,
};

export function refusal(code, kind, head, options = {}) {
  const { cause: given, next, data, code: legacyCode, ...rest } = options;
  const text = value => typeof value === 'string' && value.trim() !== '';
  if (!text(code) || !kinds.includes(kind) || typeof head !== 'string') throw new TypeError('refusal(code, kind, head, {cause, next}): 인자가 틀렸습니다.');
  // A head or a cause that a run builds from outside text (a child's stderr, a list of issues) can come out empty. The refusal is
  // still raised: building it must never throw another error in its place, because a classifier reads what is thrown (0.14.7 raised an
  // Error with the same code). An empty head is the code; an empty cause says the head is the cause.
  const lead = text(head) ? head : code;
  const cause = given === undefined || given === SAME || text(given) ? given : SAME;
  if (cause !== SAME && !text(cause)) throw new TypeError(`refusal ${code}: cause가 필요합니다(머리말이 곧 원인이면 SAME).`);
  const action = text(next) ? next : kind === 'STATE' ? undefined : defaults[kind]({ ...rest, ...data });
  if (!text(action)) throw new TypeError(`refusal ${code}: ${kind} 거부는 next가 필요합니다.`);
  // A cause that ends a sentence does not put its full stop in front of the separator ("…입니다. · 다음:"); the head keeps its own text.
  const message = cause === SAME ? `${lead} · 다음: ${action}` : `${lead} · 원인: ${cause.replace(/[.。]\s*$/u, '')} · 다음: ${action}`;
  return Object.assign(new Error(message), {
    refusalCode: code, kind, head: lead, causeText: cause === SAME ? lead : cause, next: action, ...(data === undefined ? {} : { data }), [marker]: true,
    // `.code` is what callers compare against and what the fault classifiers read: it is set only where 0.14.7 set one.
    ...(legacyCode === undefined ? {} : { code: legacyCode }),
  });
}

export const isRefusal = error => error instanceof Error && error[marker] === true;

// A text that already says its next step, in one of the forms the package and its children write.
const saysNext = /(?: · |\. |\n)다음: /u;

// What a child process refused, passed on as it said it: the head is the child's, and no head of ours is put in front.
export function relayed(text, code) {
  return Object.assign(new Error(text), { code, [marker]: !saysNext.test(text) ? undefined : true });
}

// Any error that is not a refusal (thrown by Node, Git or a not-yet-converted site) keeps its message and gets a next step.
// A message that already says what to do next keeps it as the only one.
export function unclassified(error) {
  if (isRefusal(error)) return error;
  const original = error instanceof Error ? error : new Error(String(error));
  const text = String(original.message || original.name || original);
  if (saysNext.test(text)) {
    const kept = Object.assign(new Error(text), { refusalCode: 'UNCLASSIFIED', ...(original.code === undefined ? {} : { code: original.code }), kind: 'ENVIRONMENT', head: text, causeText: text, data: { originalCode: original.code }, [marker]: true });
    kept.cause = original;
    if (original.warnings) kept.warnings = original.warnings;
    return kept;
  }
  const wrapped = refusal('UNCLASSIFIED', 'ENVIRONMENT', text, {
    cause: SAME,
    next: '원인을 고친 뒤 같은 명령을 다시 실행하세요. 원장이 있으면 lubyanka gosplan <Git 루트> status로 지금 상태를 확인하고, 같은 오류가 계속되면 이 문구와 실행한 명령을 유지관리자에게 보고하세요.',
    data: { originalCode: original.code },
  });
  wrapped.cause = original;
  if (original.warnings) wrapped.warnings = original.warnings;
  return wrapped;
}
