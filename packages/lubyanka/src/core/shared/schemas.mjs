// Standardized contracts: a zero-dependency interpreter for the JSON Schema subset the three schemas use,
// plus the delivery builder and the receipt issuer built on top of it.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathsOverlap } from './pipeline-contract.mjs';
import { refusal } from './refusal.mjs';

export const schemaKinds = Object.freeze(['order-intake', 'task-delivery', 'handoff-receipt']);
export const supportedKeywords = Object.freeze([
  '$schema', 'title', 'description', 'type', 'const', 'enum', 'pattern', 'minLength', 'minimum', 'required',
  'properties', 'additionalProperties', 'items', 'minItems', 'uniqueItems', '$defs', '$ref',
]);
const schemaDir = fileURLToPath(new URL('../../../schemas/', import.meta.url));
const refPattern = /^#\/\$defs\/([A-Za-z0-9_-]+)$/u;

export function schemaPath(kind) {
  if (!schemaKinds.includes(kind)) throw refusal('SCHEMA-KIND-UNKNOWN', 'INPUT', '알 수 없는 스키마 종류', { cause: `${String(kind)}는 등록한 스키마 종류가 아닙니다.`, next: `스키마 종류를 ${schemaKinds.join('·')} 가운데 하나로 고친 뒤 같은 명령을 다시 실행하세요.` });
  return join(schemaDir, `${kind}.schema.json`);
}

export function loadSchema(kind) {
  const schema = JSON.parse(readFileSync(schemaPath(kind), 'utf8'));
  assertSupportedSchema(schema);
  return schema;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function assertSupportedSchema(schema) {
  const root = schema;
  const walk = (node, where) => {
    if (!isObject(node)) throw refusal('SCHEMA-NOT-OBJECT', 'INPUT', '스키마 노드가 객체가 아닙니다', { cause: `${where}의 값이 객체가 아닙니다.`, next: '스키마 노드를 객체로 고친 뒤 같은 명령을 다시 실행하세요.' });
    for (const key of Object.keys(node)) {
      if (!supportedKeywords.includes(key)) throw refusal('SCHEMA-KEYWORD-UNSUPPORTED', 'INPUT', '지원하지 않는 스키마 키워드', { cause: `${where}의 ${key}는 해석기가 지원하지 않는 키워드입니다.`, next: `${key} 키워드를 지운 뒤 같은 명령을 다시 실행하세요.` });
    }
    if ('$ref' in node) {
      const match = typeof node.$ref === 'string' ? refPattern.exec(node.$ref) : null;
      if (!match || !isObject(root.$defs) || !Object.hasOwn(root.$defs, match[1])) throw refusal('SCHEMA-REF-UNSUPPORTED', 'INPUT', '지원하지 않는 스키마 참조', { cause: `${where}의 $ref는 같은 파일의 #/$defs/이름 형태만 받습니다.`, next: '$ref를 같은 파일의 #/$defs/이름으로 고친 뒤 같은 명령을 다시 실행하세요.' });
    }
    if (isObject(node.properties)) for (const [name, child] of Object.entries(node.properties)) walk(child, `${where}/properties/${name}`);
    else if ('properties' in node) walk(null, `${where}/properties`);
    if (isObject(node.$defs)) for (const [name, child] of Object.entries(node.$defs)) walk(child, `${where}/$defs/${name}`);
    else if ('$defs' in node) walk(null, `${where}/$defs`);
    if ('items' in node) walk(node.items, `${where}/items`);
    if ('additionalProperties' in node && typeof node.additionalProperties !== 'boolean') walk(node.additionalProperties, `${where}/additionalProperties`);
  };
  walk(schema, '#');
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function typeMatches(type, value) {
  switch (type) {
    case 'object': return isObject(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    default: return false;
  }
}

function firstProblem(root, node, value, pointer) {
  if ('$ref' in node) return firstProblem(root, root.$defs[refPattern.exec(node.$ref)[1]], value, pointer);
  if ('type' in node && !typeMatches(node.type, value)) return `${pointer || '/'}의 형식이 ${node.type}이 아닙니다.`;
  if ('const' in node && canonicalJson(node.const) !== canonicalJson(value)) return `${pointer || '/'}의 값이 ${canonicalJson(node.const)}이 아닙니다.`;
  if ('enum' in node && !node.enum.some(option => canonicalJson(option) === canonicalJson(value))) return `${pointer || '/'}의 값이 ${canonicalJson(node.enum)} 가운데 하나가 아닙니다.`;
  if (typeof value === 'string') {
    if ('minLength' in node && [...value].length < node.minLength) return `${pointer || '/'}의 문자열이 ${node.minLength}자보다 짧습니다.`;
    if ('pattern' in node && !new RegExp(node.pattern, 'u').test(value)) return `${pointer || '/'}의 문자열이 패턴 ${node.pattern}에 맞지 않습니다.`;
  }
  if (typeof value === 'number' && 'minimum' in node && value < node.minimum) return `${pointer || '/'}의 값이 ${node.minimum}보다 작습니다.`;
  if (Array.isArray(value)) {
    if ('minItems' in node && value.length < node.minItems) return `${pointer || '/'}의 항목이 ${node.minItems}개보다 적습니다.`;
    if (node.uniqueItems === true) {
      const seen = new Set();
      for (const item of value) {
        const key = canonicalJson(item);
        if (seen.has(key)) return `${pointer || '/'}에 같은 항목이 두 번 있습니다.`;
        seen.add(key);
      }
    }
    if ('items' in node) for (let i = 0; i < value.length; i += 1) {
      const problem = firstProblem(root, node.items, value[i], `${pointer}/${i}`);
      if (problem) return problem;
    }
  }
  if (isObject(value)) {
    for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) return `${pointer || '/'}에 필수 필드 ${key}가 없습니다.`;
    const properties = node.properties ?? {};
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(properties, key)) {
        const problem = firstProblem(root, properties[key], value[key], `${pointer}/${key}`);
        if (problem) return problem;
      } else if (node.additionalProperties === false) return `${pointer || '/'}에 미등록 필드 ${key}가 있습니다.`;
      else if (isObject(node.additionalProperties)) {
        const problem = firstProblem(root, node.additionalProperties, value[key], `${pointer}/${key}`);
        if (problem) return problem;
      }
    }
  }
  return undefined;
}

export function validateAgainstSchema(schema, value, label) {
  assertSupportedSchema(schema);
  const problem = firstProblem(schema, schema, value, '');
  if (problem) throw refusal('SCHEMA-VIOLATION', 'INPUT', '스키마에 맞지 않는 기록', { cause: `${label}: ${problem}`, next: `${label}의 해당 필드를 스키마에 맞게 고친 뒤 같은 명령을 다시 실행하세요.` });
  return value;
}

// A safe path is relative, uses "/", and holds no empty, ".", ".." or Git-directory segment.
function safeRelative(path, label) {
  const bare = typeof path === 'string' && path.length > 1 ? path.replace(/\/$/u, '') : path;
  const segments = typeof bare === 'string' ? bare.split('/') : [];
  const bad = typeof bare !== 'string' || bare === '' || bare.startsWith('/') || bare.includes('\\') || bare.includes('\0')
    || segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.toLowerCase() === '.git');
  if (bad) throw refusal('CONTRACT-PATH-UNSAFE', 'INPUT', '안전하지 않은 상대 경로', { cause: `${label}의 ${JSON.stringify(path)}는 상대 경로가 아니거나 상위 이동·역슬래시·Git 폴더를 담고 있습니다.`, next: `${label}의 경로를 저장소 안의 상대 경로(/ 구분)로 고친 뒤 같은 명령을 다시 실행하세요.` });
  return bare;
}

export function validateOrderIntake(value) {
  validateAgainstSchema(loadSchema('order-intake'), value, 'order-intake');
  const allowed = value.allowed_changes.map(path => safeRelative(path, 'allowed_changes'));
  const forbidden = value.forbidden.map(path => safeRelative(path, 'forbidden'));
  for (const entry of value.fixed_baselines) safeRelative(entry.path, 'fixed_baselines');
  for (const left of allowed) for (const right of forbidden) {
    if (pathsOverlap(left, right)) throw refusal('ORDER-INTAKE-OVERLAP', 'INPUT', '허용 경로와 금지 경로가 겹칩니다', { cause: `allowed_changes의 ${left}와 forbidden의 ${right}가 겹칩니다.`, next: '겹치는 경로를 한쪽에서 지운 뒤 같은 명령을 다시 실행하세요.' });
  }
  const routing = value.routing;
  if (routing && routing.preferred !== undefined && !routing.allowed.includes(routing.preferred)) throw refusal('ORDER-INTAKE-ROUTING', 'INPUT', '선호 제공자가 허용 목록에 없습니다', { cause: `routing.preferred ${routing.preferred}가 routing.allowed에 없습니다.`, next: 'routing.preferred를 routing.allowed 안의 값으로 고치거나 allowed에 더한 뒤 같은 명령을 다시 실행하세요.' });
  return value;
}

export function validateTaskDelivery(value) {
  validateAgainstSchema(loadSchema('task-delivery'), value, 'task-delivery');
  const seen = new Set();
  for (const file of value.files) {
    const rel = safeRelative(file.path, 'files');
    if (seen.has(rel)) throw refusal('DELIVERY-DUPLICATE-PATH', 'INPUT', '납품 파일 목록에 중복 경로가 있습니다', { cause: `files에 ${rel}가 두 번 있습니다.`, next: 'files 목록에서 겹치는 경로를 지운 뒤 같은 명령을 다시 실행하세요.' });
    seen.add(rel);
  }
  return value;
}

export function validateHandoffReceipt(value) {
  return validateAgainstSchema(loadSchema('handoff-receipt'), value, 'handoff-receipt');
}

export function computeBundleSha256(files) {
  const hash = createHash('sha256');
  const ordered = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of ordered) hash.update(`${file.path}\0${file.sha256}\n`);
  return hash.digest('hex');
}

// Reads one file that must be a real file (no link at any level) inside root.
export function readSafeFile(root, path, label) {
  const rel = safeRelative(path, label);
  const full = join(root, ...rel.split('/'));
  const unsafe = cause => refusal('DELIVERY-FILE-UNSAFE', 'INPUT', '납품 파일이 안전한 일반 파일이 아닙니다', { cause: `${label}의 ${rel}: ${cause}`, next: '경로가 루트 안의 링크 없는 일반 파일을 가리키게 고친 뒤 같은 명령을 다시 실행하세요.' });
  let stat;
  try { stat = lstatSync(full); } catch { throw unsafe('파일이 없습니다.'); }
  if (stat.isSymbolicLink()) throw unsafe('심볼릭 링크입니다.');
  if (!stat.isFile()) throw unsafe('일반 파일이 아닙니다.');
  const realRoot = realpathSync(root);
  if (realpathSync(full) !== join(realRoot, ...rel.split('/')) || !realpathSync(full).startsWith(realRoot + sep)) throw unsafe('경로 중간에 링크가 있거나 루트 밖입니다.');
  return readFileSync(full);
}

const stamp = clock => {
  const now = clock();
  return (now instanceof Date ? now : new Date(now)).toISOString();
};

const normLower = value => value.normalize('NFC').toLowerCase().replace(/\/$/u, '');
const overlapsForbidden = (path, blocked) => {
  const a = normLower(path), b = normLower(blocked);
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/') || pathsOverlap(path, blocked);
};
const withinAllowed = (path, allowed) => {
  const norm = value => value.normalize('NFC').replace(/\/$/u, '');
  const p = norm(path);
  return allowed.some(entry => { const a = norm(entry); return p === a || p.startsWith(a + '/'); });
};

export function buildTaskDelivery({ root, project, intake, producer, qa, paths, commit, clock = () => new Date() }) {
  validateOrderIntake(intake);
  if (!Array.isArray(paths) || !paths.length) throw refusal('DELIVERY-PATHS-INVALID', 'INPUT', '납품 파일 경로 목록이 비어 있거나 배열이 아닙니다', { cause: 'paths는 하나 이상의 상대 경로를 담은 배열이어야 합니다.', next: 'paths에 납품할 상대 경로를 하나 이상 넣어 다시 실행하세요.' });
  const normalized = paths.map(path => safeRelative(path, 'paths'));
  for (const rel of normalized) {
    if (intake.forbidden.some(blocked => overlapsForbidden(rel, blocked))) {
      throw refusal('DELIVERY-PATH-FORBIDDEN', 'INPUT', '금지 경로의 파일은 납품할 수 없습니다', { cause: `paths의 ${rel}가 intake.forbidden과 겹칩니다.`, next: '금지 경로 파일을 paths에서 뺀 뒤 같은 명령을 다시 실행하세요.' });
    }
    if (!withinAllowed(rel, intake.allowed_changes)) {
      throw refusal('DELIVERY-PATH-OUTSIDE-SCOPE', 'INPUT', '허용 범위 밖의 파일은 납품할 수 없습니다', { cause: `paths의 ${rel}가 intake.allowed_changes 밖에 있습니다.`, next: 'intake.allowed_changes 안의 경로만 paths에 넣어 다시 실행하세요.' });
    }
  }
  const files = [...normalized].sort().map(path => {
    const bytes = readSafeFile(root, path, 'paths');
    return { path, bytes: bytes.length, sha256: sha256Bytes(bytes) };
  });
  const delivery = {
    version: 1,
    project,
    produced_at: stamp(clock),
    intake: { id: intake.id, revision: intake.revision, original_sha256: intake.original_sha256, canonical_sha256: sha256Bytes(Buffer.from(canonicalJson(intake))) },
    producer,
    qa,
    files,
    bundle_sha256: computeBundleSha256(files),
  };
  if (commit !== undefined) delivery.commit = commit;
  return validateTaskDelivery(delivery);
}

export function verifyAndIssueReceipt({ root, deliveryBytes, recipient, receivedCommit, clock = () => new Date() }) {
  let delivery;
  try { delivery = JSON.parse(Buffer.from(deliveryBytes).toString('utf8')); } catch {
    throw refusal('DELIVERY-PARSE', 'INPUT', '납품 기록을 JSON으로 읽을 수 없습니다', { cause: '납품 기록 바이트가 올바른 JSON이 아닙니다.', next: '납품 기록을 다시 만든 뒤 같은 명령을 다시 실행하세요.' });
  }
  validateTaskDelivery(delivery);
  if (computeBundleSha256(delivery.files) !== delivery.bundle_sha256) throw refusal('DELIVERY-BUNDLE-MISMATCH', 'INTEGRITY', '납품 묶음 해시가 파일 목록과 다릅니다', { cause: 'bundle_sha256이 files 목록으로 계산한 값과 다릅니다.', next: '납품 기록을 다시 만든 뒤 같은 명령을 다시 실행하세요.' });
  for (const file of delivery.files) {
    const bytes = readSafeFile(root, file.path, 'files');
    if (bytes.length !== file.bytes || sha256Bytes(bytes) !== file.sha256) throw refusal('DELIVERY-FILE-MISMATCH', 'INTEGRITY', '납품 파일이 기록과 다릅니다', { cause: `${file.path}의 크기나 해시가 납품 기록과 다릅니다.`, next: '파일을 납품 때의 내용으로 되돌리거나 납품 기록을 다시 만든 뒤 같은 명령을 다시 실행하세요.' });
  }
  const receipt = {
    version: 1,
    recipient,
    received_at: stamp(clock),
    received_commit: receivedCommit,
    project: delivery.project,
    delivery_sha256: sha256Bytes(deliveryBytes),
    bundle_sha256: delivery.bundle_sha256,
  };
  return validateHandoffReceipt(receipt);
}
