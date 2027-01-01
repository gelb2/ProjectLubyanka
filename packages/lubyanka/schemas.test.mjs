import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertSupportedSchema, buildTaskDelivery, canonicalJson, computeBundleSha256, loadSchema, schemaKinds, schemaPath,
  sha256Bytes, validateAgainstSchema, validateHandoffReceipt, validateOrderIntake, validateTaskDelivery, verifyAndIssueReceipt,
} from './src/core/shared/schemas.mjs';

const hex = char => char.repeat(64);
const intake = () => ({
  version: 1, id: 'ORDER-1', revision: 1, original_sha256: hex('a'),
  allowed_changes: ['src', 'b.txt'], forbidden: ['docs'], fixed_baselines: [{ path: 'base.txt', sha256: hex('b') }],
  completion_criteria: ['tests pass'], capability_requirements: ['node'],
});
const refused = (fn, code) => assert.throws(fn, error => error.refusalCode === code, code);
const clock = () => new Date('2027-01-01T00:00:00.000Z');

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'schemas-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.txt'), 'alpha');
  writeFileSync(join(root, 'b.txt'), 'beta');
  return root;
}
const producer = { provider: 'fixture', model: 'fixture-1', session_id: 's1' };
const qa = { measurements: [], reviews: [{ name: 'review', sha256: hex('c') }] };

test('all schemas use only supported keywords and no remote $id', () => {
  for (const kind of schemaKinds) {
    const schema = loadSchema(kind);
    assertSupportedSchema(schema);
    assert.equal('$id' in schema, false);
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.ok(schemaPath(kind).endsWith(`schemas/${kind}.schema.json`));
    assert.doesNotMatch(readFileSync(schemaPath(kind), 'utf8'), /"\$id"|https?:\/\/(?!json-schema\.org\/draft\/2020-12\/schema)/u);
  }
  refused(() => assertSupportedSchema({ type: 'object', format: 'email' }), 'SCHEMA-KEYWORD-UNSUPPORTED');
  refused(() => assertSupportedSchema({ $ref: 'http://x/y' }), 'SCHEMA-REF-UNSUPPORTED');
  refused(() => schemaPath('nope'), 'SCHEMA-KIND-UNKNOWN');
});

test('interpreter covers its keywords', () => {
  const schema = { type: 'object', required: ['n'], additionalProperties: false, properties: { n: { type: 'integer', minimum: 2 }, s: { type: 'string', minLength: 2, pattern: '^a' }, l: { type: 'array', minItems: 1, uniqueItems: true, items: { enum: [1, 2] } } } };
  assert.doesNotThrow(() => validateAgainstSchema(schema, { n: 2, s: 'ab', l: [1, 2] }, 't'));
  for (const bad of [{ n: 1 }, { n: 2.5 }, { n: 2, s: 'a' }, { n: 2, s: 'ba' }, { n: 2, l: [] }, { n: 2, l: [1, 1] }, { n: 2, l: [3] }, { n: 2, x: 1 }, [], null]) refused(() => validateAgainstSchema(schema, bad, 't'), 'SCHEMA-VIOLATION');
});

test('order-intake: positive and negative', () => {
  assert.doesNotThrow(() => validateOrderIntake({ ...intake(), routing: { allowed: ['claude', 'codex'], preferred: 'codex', allow_single_provider_fallback: true }, budget_limit: { max_calls: 1, max_cost_usd: 0 }, metadata: {} }));
  const missing = intake(); delete missing.id;
  refused(() => validateOrderIntake(missing), 'SCHEMA-VIOLATION');
  refused(() => validateOrderIntake({ ...intake(), extra: 1 }), 'SCHEMA-VIOLATION');
  refused(() => validateOrderIntake({ ...intake(), original_sha256: hex('A') }), 'SCHEMA-VIOLATION');
  refused(() => validateOrderIntake({ ...intake(), original_sha256: 'abc' }), 'SCHEMA-VIOLATION');
  refused(() => validateOrderIntake({ ...intake(), completion_criteria: [] }), 'SCHEMA-VIOLATION');
  refused(() => validateOrderIntake({ ...intake(), routing: { allowed: ['claude'], bogus: 1 } }), 'SCHEMA-VIOLATION');
  refused(() => validateOrderIntake({ ...intake(), allowed_changes: ['docs/x.md'] }), 'ORDER-INTAKE-OVERLAP');
  refused(() => validateOrderIntake({ ...intake(), routing: { allowed: ['claude'], preferred: 'agy' } }), 'ORDER-INTAKE-ROUTING');
  for (const path of ['../x', 'a/../x', '/abs', 'a\\b', '.git/config', 'a/.git/x']) refused(() => validateOrderIntake({ ...intake(), allowed_changes: [path] }), 'CONTRACT-PATH-UNSAFE');
});

test('delivery and receipt schemas: positive and negative', () => {
  const root = workspace();
  try {
    const delivery = buildTaskDelivery({ root, project: 'p', intake: intake(), intakeBytes: Buffer.from('{}'), producer, qa, paths: ['src/a.txt'], commit: 'd'.repeat(40), clock });
    assert.doesNotThrow(() => validateTaskDelivery(delivery));
    const drop = key => { const copy = structuredClone(delivery); delete copy[key]; return copy; };
    refused(() => validateTaskDelivery(drop('bundle_sha256')), 'SCHEMA-VIOLATION');
    refused(() => validateTaskDelivery({ ...delivery, extra: 1 }), 'SCHEMA-VIOLATION');
    refused(() => validateTaskDelivery({ ...delivery, bundle_sha256: 'xyz' }), 'SCHEMA-VIOLATION');
    refused(() => validateTaskDelivery({ ...delivery, files: [] }), 'SCHEMA-VIOLATION');
    refused(() => validateTaskDelivery({ ...delivery, commit: 'abc' }), 'SCHEMA-VIOLATION');
    refused(() => validateTaskDelivery({ ...delivery, producer: { ...producer, provider: 'other' } }), 'SCHEMA-VIOLATION');
    const receipt = { version: 1, recipient: 'r', received_at: '2027-01-01T00:00:00.000Z', received_commit: 'e'.repeat(40), project: 'p', delivery_sha256: hex('1'), bundle_sha256: hex('2') };
    assert.doesNotThrow(() => validateHandoffReceipt(receipt));
    refused(() => validateHandoffReceipt({ ...receipt, extra: 1 }), 'SCHEMA-VIOLATION');
    refused(() => validateHandoffReceipt({ ...receipt, received_commit: 'zz' }), 'SCHEMA-VIOLATION');
    refused(() => validateHandoffReceipt({ ...receipt, received_at: 'yesterday' }), 'SCHEMA-VIOLATION');
    const noProject = { ...receipt }; delete noProject.project;
    refused(() => validateHandoffReceipt(noProject), 'SCHEMA-VIOLATION');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('builder rejects traversal, symlinks, out-of-scope, forbidden, empty allowed_changes, and missing files', () => {
  const root = workspace();
  try {
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs/secret.md'), 'nope');
    writeFileSync(join(root, 'extra.txt'), 'out');
    symlinkSync(join(root, 'b.txt'), join(root, 'link.txt'));
    symlinkSync(join(root, 'src'), join(root, 'linkdir'));
    const allAllowed = { ...intake(), allowed_changes: ['b.txt', 'src', 'link.txt', 'linkdir', 'missing.txt'] };
    const build = (path, order = allAllowed) => () => buildTaskDelivery({ root, project: 'p', intake: order, producer, qa, paths: [path], clock });
    refused(build('../x'), 'CONTRACT-PATH-UNSAFE');
    refused(build('docs/secret.md', intake()), 'DELIVERY-PATH-FORBIDDEN');
    refused(build('DOCS/secret.md', intake()), 'DELIVERY-PATH-FORBIDDEN');
    refused(build('extra.txt', intake()), 'DELIVERY-PATH-OUTSIDE-SCOPE');
    refused(build('b.txt', { ...intake(), allowed_changes: [] }), 'DELIVERY-PATH-OUTSIDE-SCOPE');
    refused(() => buildTaskDelivery({ root, project: 'p', intake: intake(), producer, qa, paths: [], clock }), 'DELIVERY-PATHS-INVALID');
    refused(() => buildTaskDelivery({ root, project: 'p', intake: intake(), producer, qa, paths: null, clock }), 'DELIVERY-PATHS-INVALID');
    refused(build('link.txt'), 'DELIVERY-FILE-UNSAFE');
    refused(build('linkdir/a.txt'), 'DELIVERY-FILE-UNSAFE');
    refused(build('missing.txt'), 'DELIVERY-FILE-UNSAFE');
    refused(build('src'), 'DELIVERY-FILE-UNSAFE');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('bundle hash is order independent and canonicalJson sorts keys', () => {
  const a = { path: 'a', sha256: hex('1') }; const b = { path: 'b', sha256: hex('2') };
  assert.equal(computeBundleSha256([a, b]), computeBundleSha256([b, a]));
  assert.equal(computeBundleSha256([a, b]), sha256Bytes(`a\0${hex('1')}\nb\0${hex('2')}\n`));
  assert.equal(canonicalJson({ b: [1, { d: 1, c: 2 }], a: 'x' }), '{"a":"x","b":[1,{"c":2,"d":1}]}');
});

test('deterministic build -> receipt roundtrip, canonical intake hash, and tamper detection', () => {
  const root = workspace();
  try {
    const order = intake();
    const reordered = Object.fromEntries(Object.entries(order).reverse());
    const args = { root, project: 'p', intake: order, producer, qa, paths: ['b.txt', 'src/a.txt'], commit: 'd'.repeat(40), clock };
    const delivery = buildTaskDelivery(args);
    assert.equal(canonicalJson(delivery), canonicalJson(buildTaskDelivery({ ...args, intake: reordered })));
    assert.equal(delivery.intake.canonical_sha256, sha256Bytes(Buffer.from(canonicalJson(order))));
    assert.deepEqual(delivery.files.map(f => f.path), ['b.txt', 'src/a.txt']);
    assert.equal(delivery.produced_at, '2027-01-01T00:00:00.000Z');
    refused(() => validateTaskDelivery({ ...delivery, files: [delivery.files[0], delivery.files[0]] }), 'DELIVERY-DUPLICATE-PATH');
    refused(() => validateTaskDelivery({ ...delivery, files: [{ ...delivery.files[0], path: '../escape.txt' }] }), 'CONTRACT-PATH-UNSAFE');
    const deliveryBytes = Buffer.from(JSON.stringify(delivery));
    const issue = () => verifyAndIssueReceipt({ root, deliveryBytes, recipient: 'me', receivedCommit: 'e'.repeat(40), clock });
    const receipt = issue();
    assert.deepEqual(receipt, issue());
    assert.equal(receipt.delivery_sha256, sha256Bytes(deliveryBytes));
    assert.equal(receipt.bundle_sha256, delivery.bundle_sha256);
    assert.equal(receipt.received_at, '2027-01-01T00:00:00.000Z');
    refused(() => verifyAndIssueReceipt({ root, deliveryBytes: Buffer.from('not json'), recipient: 'me', receivedCommit: 'e'.repeat(40), clock }), 'DELIVERY-PARSE');
    refused(() => verifyAndIssueReceipt({ root, deliveryBytes: Buffer.from(JSON.stringify({ ...delivery, bundle_sha256: hex('f') })), recipient: 'me', receivedCommit: 'e'.repeat(40), clock }), 'DELIVERY-BUNDLE-MISMATCH');
    writeFileSync(join(root, 'src/a.txt'), 'alphb');
    refused(issue, 'DELIVERY-FILE-MISMATCH');
    writeFileSync(join(root, 'src/a.txt'), 'alpha');
    assert.doesNotThrow(issue);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
