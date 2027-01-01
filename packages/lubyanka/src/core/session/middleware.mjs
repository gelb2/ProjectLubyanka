import { refusal, SAME } from '../shared/refusal.mjs';

// The middleware contract of the session device: layers that wrap one call of the host's tool loop.
// The contract is the same for every host; a host's adapter only builds the event and runs the pipeline.
export const middlewareHooks = Object.freeze(['beforeCall', 'wrapTool', 'afterTurn', 'onStop']);
const stopping = new Set(['deny', 'hold', 'ask-user']);
const known = new WeakSet();

const shape = (cause, next) => refusal('SESSION-MIDDLEWARE-SHAPE', 'INPUT', '미들웨어 층 형식 오류', { cause, next });

function checkLayer(layer, index) {
  const where = `layers[${index}]`;
  if (!layer || typeof layer !== 'object' || Array.isArray(layer))
    throw shape(`미들웨어 층 형식 오류 · ${where}`, `${where}를 name과 훅 함수를 가진 객체로 고친 뒤 다시 만드세요.`);
  for (const [key, value] of Object.entries(layer)) {
    if (key === 'name') {
      if (typeof value !== 'string' || !value) throw shape(`미들웨어 층 형식 오류 · ${where}.name`, `${where}.name을 비어 있지 않은 문자열로 고치세요.`);
    } else if (!middlewareHooks.includes(key)) {
      throw shape(`미들웨어 층 형식 오류 · 알 수 없는 훅 ${key}`, `${where}에서 ${key}를 지우세요. 쓸 수 있는 훅: ${middlewareHooks.join(', ')}.`);
    } else if (typeof value !== 'function') {
      throw shape(`미들웨어 층 형식 오류 · ${where}.${key}`, `${where}.${key}를 함수로 고치세요.`);
    }
  }
  return layer;
}

export function createMiddlewarePipeline(layers = []) {
  if (!Array.isArray(layers)) throw shape('미들웨어 층 형식 오류 · layers', 'layers를 배열로 넘기세요.');
  const pipeline = Object.freeze({ layers: Object.freeze(layers.map((layer, index) => Object.freeze({ ...checkLayer(layer, index) }))) });
  known.add(pipeline);
  return pipeline;
}

const blocking = (value) => {
  if (value === undefined || value === null || typeof value !== 'object' || value.verdict === undefined || value.verdict === 'pass') return false;
  if (stopping.has(value.verdict)) return true;
  throw shape(`미들웨어 판정 형식 오류 · ${String(value.verdict)}`, 'beforeCall이 돌려주는 verdict를 pass, deny, hold, ask-user 가운데 하나로 고치세요.');
};

// One call through the pipeline. Returns the blocking verdict of a beforeCall, or the result of the
// call after the afterTurn layers. onStop always runs, last, innermost-out.
export async function runMiddleware(pipeline, ctx, execute = async () => undefined) {
  if (!known.has(pipeline)) throw shape('미들웨어 파이프라인 형식 오류', 'createMiddlewarePipeline으로 만든 파이프라인을 넘기세요.');
  if (typeof execute !== 'function') throw shape('미들웨어 실행 함수 형식 오류', 'execute를 함수로 넘기세요.');
  const layers = pipeline.layers;
  const outcome = { status: 'completed' };
  let primary, failed = false;
  try {
    for (const layer of layers) {
      if (!layer.beforeCall) continue;
      const verdict = await layer.beforeCall(ctx);
      if (blocking(verdict)) {
        Object.assign(outcome, { status: 'blocked', verdict });
        return verdict;
      }
    }
    let next = () => execute(ctx);
    for (const layer of [...layers].reverse()) {
      if (!layer.wrapTool) continue;
      const inner = next;
      next = () => layer.wrapTool(ctx, inner);
    }
    let result = await next();
    for (const layer of [...layers].reverse()) {
      if (!layer.afterTurn) continue;
      const seen = await layer.afterTurn(ctx, result);
      if (seen !== undefined) result = seen;
    }
    outcome.result = result;
    return result;
  } catch (error) {
    failed = true; primary = error;
    Object.assign(outcome, { status: 'failed', error });
    throw error;
  } finally {
    let cleanup, cleaned = false;
    for (const layer of [...layers].reverse()) {
      if (!layer.onStop) continue;
      try { await layer.onStop(ctx, outcome); }
      catch (error) { if (!cleaned) { cleaned = true; cleanup = error; } }
    }
    if (cleaned) {
      if (!failed) throw cleanup;
      if (primary && typeof primary === 'object' && Object.isExtensible(primary)) primary.cleanupError = cleanup;
    }
  }
}

// Adapts the session port's `decide(event)` onto the pipeline. The context carries the port event
// (`ctx.event`, or the event itself). A before-kind that is not a pass stops the call; a tool-after
// verdict that is not a pass replaces the result with the verdict.
export function composeGuardMiddleware(decide) {
  if (typeof decide !== 'function') throw shape('미들웨어 판정 함수 형식 오류', 'decide를 사건을 받는 함수로 넘기세요.');
  const eventOf = (ctx) => ctx?.event ?? ctx;
  const before = new Set(['instruction', 'tool-before', 'stop']);
  return {
    name: 'guard',
    async beforeCall(ctx) {
      const event = eventOf(ctx);
      if (!before.has(event?.kind)) return undefined;
      return decide(event);
    },
    async afterTurn(ctx) {
      const event = eventOf(ctx);
      if (event?.kind !== 'tool-after') return undefined;
      const verdict = await decide(event);
      return verdict && verdict.verdict !== 'pass' ? verdict : undefined;
    },
  };
}
