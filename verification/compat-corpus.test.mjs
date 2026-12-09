// The current code reads every record the released versions 0.14.0 through 0.14.7 wrote (design 9, rule 27).
// The samples are bytes those versions' own CLIs wrote, copied by verification/compat-corpus.mjs. No network, no Git
// except one scratch repository for the halt proof.
import {strict as assert} from 'node:assert';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, '..', 'packages', 'lubyanka');
const {FormatError, acceptedRuntimeSeal, floorProblem, kinds, originOf, read, releasedRuntimeId, runtimeSeals, stamp} = await import(pathToFileURL(join(lib, 'src/core/shared/formats.mjs')));
const {readLedgerFile} = await import(pathToFileURL(join(lib, 'src/core/shared/ledger-paths.mjs')));
const {loadState} = await import(pathToFileURL(join(lib, 'src/core/shared/project.mjs')));
const {validateHalts} = await import(pathToFileURL(join(lib, 'src/core/control/halt.mjs')));
const {carryVersion} = await import(pathToFileURL(join(lib, 'src/core/gosplan/carry.mjs')));

const released = JSON.parse(readFileSync(join(here, 'released.json'), 'utf8'));
const corpus = join(here, 'compat-corpus');
const versions = released.versions.map(row => row.version);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'lubyanka-corpus-')));

// Every sample of every version with its parsed bytes.
const manifests = Object.fromEntries(versions.map(version => [version, existsSync(join(corpus, version, 'stages.json')) ? JSON.parse(readFileSync(join(corpus, version, 'stages.json'), 'utf8')) : undefined]));
const samples = versions.flatMap(version => (manifests[version]?.samples ?? []).map(row => {
  const bytes = readFileSync(join(corpus, version, row.file));
  return {...row, version, bytes, value: JSON.parse(bytes)};
}));

// What each kind looks like when damaged: the change that removes what the shape is told by.
const damage = {
  task: value => { const {hashes, ...rest} = value; return rest; },
  ledger: value => ({...value, version: 2}),
  evidence: value => { const {phase, ...rest} = value; return rest; },
  'hook-receipt': value => ({...value, other: 1}),
  'hook-origin': value => { const {previous, ...rest} = value; return rest; },
  tips: value => { const {tips, ...rest} = value; return rest; },
  remotes: value => ({...value, origin: 1}),
  report: value => [value],
  'draft-recheck': value => { const {draftHash, ...rest} = value; return rest; },
  cancel: value => { const {task, ...rest} = value; return rest; },
};
const readKinds = Object.keys(damage);

test('every released version has a corpus whose samples are the recorded bytes', () => {
  assert.deepEqual(versions, ['0.14.0', '0.14.1', '0.14.2', '0.14.3', '0.14.4', '0.14.5', '0.14.6', '0.14.7']);
  for (const version of versions) {
    const manifest = manifests[version];
    assert.ok(manifest, 'no corpus for ' + version);
    assert.equal(manifest.version, version);
    assert.deepEqual(manifest.notProduced, [], version + ': a scenario failed when the corpus was made');
    assert.deepEqual(Object.keys(manifest.normalised), ['root', 'package', 'node', 'temp', 'home']);
    assert.ok(existsSync(join(corpus, version, 'runtime.json')), 'no runtime.json for ' + version);
    // Every file in the folder is listed, and every listed file has the recorded hash.
    const listed = new Set(manifest.samples.map(row => row.file));
    const present = readdirSync(join(corpus, version), {recursive: true}).filter(name => name.endsWith('.json') && !['stages.json', 'runtime.json'].includes(name)).map(name => name.split('\\').join('/'));
    assert.deepEqual([...listed].sort(), present.sort(), version);
    for (const row of manifest.samples) assert.equal(sha256(readFileSync(join(corpus, version, row.file))), row.sha256, row.file);
    // What a released version can produce, by kind.
    const kindsHere = new Set(manifest.samples.map(row => row.kind));
    for (const kind of ['task', 'ledger', 'evidence', 'hook-receipt', 'hook-origin', 'tips', 'remotes', 'review', 'lock', 'journal', 'report', 'draft-recheck', 'cancel']) assert.ok(kindsHere.has(kind), version + ' has no ' + kind);
    const ledgers = manifest.samples.filter(row => row.kind === 'ledger');
    assert.ok(ledgers.some(row => row.stages.includes('issued')) && ledgers.some(row => row.stages.includes('dispatched')) && ledgers.some(row => row.stages.includes('settled')), version + ': ledger stages');
    assert.ok(ledgers.some(row => row.states?.includes('QUARANTINED') && row.haltProof), version + ': no quarantined ledger with a halt proof');
    assert.equal(ledgers.some(row => row.owed), version >= '0.14.6', version + ': owed is a 0.14.6 record');
    assert.equal(kindsHere.has('carry'), version === '0.14.7', version + ': carry archives are a 0.14.7 record');
    const tasks = manifest.samples.filter(row => row.kind === 'task').map(row => row.stage);
    for (const stage of ['begin', 'intake-draft', 'intake-approved', 'plan']) assert.ok(tasks.includes(stage), version + ' task stage ' + stage);
  }
});

test('the samples carry no local path and no stamp: they are what the released code wrote, as it wrote it', () => {
  assert.ok(samples.length > 300);
  for (const sample of samples) {
    assert.equal(sample.bytes.toString('utf8').match(/(?<![A-Za-z])\/(?:Users|home|private|var\/folders|tmp)\//u), null, sample.version + '/' + sample.file);
    if (sample.kind !== 'carry' && sample.kind !== 'review') assert.equal(sample.value.stamp, undefined, 'a record of ' + sample.version + ' has no format stamp: ' + sample.file);
  }
});

test('the current reader reads every sample of every released version as it is', () => {
  const shapes = new Set();
  for (const sample of samples.filter(row => readKinds.includes(row.kind))) {
    const where = sample.version + '/' + sample.file;
    const {value, origin} = read(sample.kind, sample.value, where);
    assert.deepEqual(value, sample.value, where + ': read as it is');
    assert.equal(origin.v, 0, where); assert.equal(origin.by, null, where);
    assert.match(origin.shape, new RegExp('^' + sample.kind + '/L\\d$', 'u'), where);
    assert.equal(originOf(value).shape, origin.shape);
    shapes.add(sample.kind + ':' + origin.shape);
  }
  // 0.14.x ledgers are the one continued shape; every task of these versions holds the intake marker.
  assert.deepEqual([...shapes].filter(shape => shape.startsWith('ledger:') || shape.startsWith('task:')).sort(), ['ledger:ledger/L4', 'task:task/L2']);
});

test('tasks are read by the loader, ledgers by the ledger reader, and a ledger of these versions is above the floor', async () => {
  const dir = scratch();
  try {
    for (const sample of samples.filter(row => ['task', 'ledger'].includes(row.kind))) {
      const where = sample.version + '/' + sample.file;
      if (sample.kind === 'task') {
        writeFileSync(join(dir, 'task.json'), sample.bytes);
        assert.deepEqual(await loadState(dir), sample.value, where);
      } else {
        writeFileSync(join(dir, 'ledger.json'), sample.bytes);
        const ledger = await readLedgerFile(dir);
        assert.deepEqual(ledger, sample.value, where);
        assert.equal(ledger.portProtocol, 4, where);
        assert.equal(floorProblem(ledger), undefined, where);
        assert.equal(ledger.settings, undefined, where + ': a 0.14.x ledger holds no settings seal; the legacy inventory is what lists it');
      }
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a record from a newer writer is refused naming the writer, a record of another kind and a damaged record are refused', () => {
  for (const sample of samples.filter(row => readKinds.includes(row.kind))) {
    const where = sample.version + '/' + sample.file;
    const newer = {stamp: {kind: sample.kind, v: kinds[sample.kind] + 1, by: '9.9.9'}, ...sample.value};
    assert.throws(() => read(sample.kind, newer, where), error => error instanceof FormatError && error.code === 'FORMAT_NEWER' && error.message.includes('9.9.9') && error.message.includes(where), where + ': newer');
    const other = {stamp: {kind: sample.kind === 'task' ? 'ledger' : 'task', v: 1, by: '9.9.9'}, ...sample.value};
    assert.throws(() => read(sample.kind, other, where), error => error.code === 'FORMAT_KIND', where + ': other kind');
    assert.throws(() => read(sample.kind, damage[sample.kind](sample.value), where), error => error instanceof FormatError && error.code === 'FORMAT_UNKNOWN' && error.message.includes(where), where + ': damaged');
    // Written out again, the record is in the current format, and what it says is the same.
    const again = read(sample.kind, stamp(sample.kind, sample.value), where);
    assert.deepEqual(again.value, sample.value, where + ': rewritten');
    assert.equal(again.origin.v, kinds[sample.kind]);
  }
});

test('records only a command reads: review records and carry archives hold the fields the current code looks for', () => {
  for (const sample of samples.filter(row => row.kind === 'review')) assert.equal(sample.value.version, 1, sample.file);
  const carries = samples.filter(row => row.kind === 'carry');
  assert.ok(carries.some(row => row.version === '0.14.7'));
  assert.ok(carries.every(row => row.version === '0.14.7'), 'only 0.14.7 keeps carry archives');
  for (const {value, file} of carries) {
    assert.equal(value.version, carryVersion, file);
    assert.ok(['pending', 'approved'].includes(value.status), file);
    for (const key of ['task', 'head', 'record', 'basis']) assert.ok(value[key] !== undefined, file + ' ' + key);
  }
});

test('the halt proof of a quarantined ledger of every version is confirmed by the current method, and a changed proof is an illegal halt', async () => {
  for (const version of versions) {
    const ledgers = samples.filter(row => row.version === version && row.kind === 'ledger' && row.scenario === 'quarantine');
    const quarantined = ledgers.filter(row => row.states?.includes('QUARANTINED') && row.haltProof);
    assert.ok(quarantined.length, version);
    const root = scratch();
    try {
      execFileSync('git', ['init', '-q', root]);
      for (const row of ledgers) {
        const dir = join(root, '.git', 'lubyanka', 'gosplan', String(row.revision).padStart(12, '0'));
        mkdirSync(dir, {recursive: true});
        writeFileSync(join(dir, 'ledger.json'), row.bytes);
      }
      for (const row of samples.filter(row => row.version === version && row.kind === 'journal')) {
        const dir = join(root, '.git', 'lubyanka', 'gosplan', String(row.revision).padStart(12, '0'));
        mkdirSync(dir, {recursive: true});
        writeFileSync(join(dir, row.name), row.bytes);
      }
      for (const row of samples.filter(row => row.version === version && row.kind === 'lock')) {
        const dir = join(root, '.git', 'lubyanka', 'gosplan', String(row.lockRevision).padStart(12, '0'), 'lock', row.task);
        mkdirSync(dir, {recursive: true});
        writeFileSync(join(dir, 'retry-budget.json'), row.bytes);
      }
      for (const row of quarantined) {
        const dir = join(root, '.git', 'lubyanka', 'gosplan', String(row.revision).padStart(12, '0'));
        const ledger = await readLedgerFile(dir);
        await validateHalts(root, ledger);
        const changed = structuredClone(ledger);
        const task = changed.tasks.find(row => row.state === 'QUARANTINED');
        task.halt_proof = {...task.halt_proof, reason: task.halt_proof.reason === 'PURGES_EXHAUSTED' ? 'VALID_ABORT' : 'PURGES_EXHAUSTED'};
        await assert.rejects(validateHalts(root, changed), /ILLEGAL_HALT/u, version + ': a changed proof');
      }
    } finally { rmSync(root, {recursive: true, force: true}); }
  }
});

test('the current CLI reads a restored 0.14.x ledger history without changing it (gosplan status)', () => {
  const managed = join(lib, 'managed.mjs');
  for (const version of versions) {
    const root = scratch();
    try {
      // The normalised paths are turned back into this scratch repository's path, the same way every time.
      const back = bytes => bytes.toString('utf8').split(manifests[version].normalised.root).join(root);
      const env = {PATH: process.env.PATH, HOME: process.env.HOME, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'};
      execFileSync('git', ['init', '-q', '-b', 'develop', root], {env});
      const state = join(root, '.git', 'lubyanka'), at = rev => join(state, 'gosplan', String(rev).padStart(12, '0'));
      const mine = samples.filter(row => row.version === version);
      const ledgers = mine.filter(row => row.kind === 'ledger' && row.scenario === 'quarantine');
      for (const row of ledgers) { mkdirSync(at(row.revision), {recursive: true}); writeFileSync(join(at(row.revision), 'ledger.json'), back(row.bytes)); }
      for (const row of mine.filter(row => row.kind === 'journal')) writeFileSync(join(at(row.revision), row.name), back(row.bytes));
      for (const row of mine.filter(row => row.kind === 'lock')) { mkdirSync(join(at(row.lockRevision), 'lock', row.task), {recursive: true}); writeFileSync(join(at(row.lockRevision), 'lock', row.task, 'retry-budget.json'), back(row.bytes)); }
      const files = () => Object.fromEntries(readdirSync(state, {recursive: true}).filter(name => /\.[a-z]+$/u.test(name)).sort().map(name => [name, sha256(readFileSync(join(state, name)))]));
      const before = files();
      const result = spawnSync(process.execPath, [managed, 'gosplan', root, 'status'], {env, encoding: 'utf8', timeout: 120000});
      assert.equal(result.status, 0, version + ' · ' + result.stderr.slice(-400));
      const status = JSON.parse(result.stdout);
      const newest = ledgers.at(-1);
      assert.equal(status.revision, newest.revision, version);
      assert.deepEqual(status.tasks.map(task => task.state), newest.states, version);
      // No restored record changes; the one file the current code adds is its inventory of the old state it found.
      const after = files();
      assert.deepEqual(Object.keys(after).filter(name => !(name in before)), ['legacy-inventory.json'], version);
      assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([name]) => name in before)), before, version + ': gosplan status changed the records');
      // The status of the quarantined revision itself shows the proof.
      if (!newest.haltProof) assert.ok(ledgers.some(row => row.haltProof), version);
    } finally { rmSync(root, {recursive: true, force: true}); }
  }
});

// --- design 9, rule 27 (3), (4), (5) ---------------------------------------------------------------------------------------------
// The host side of the runner fingerprint the corpus was written under, per version, and the pre-floor versions' own folders.
const runtimes = Object.fromEntries(versions.map(version => [version, JSON.parse(readFileSync(join(corpus, version, 'runtime.json'), 'utf8'))]));
const preFloorVersions = existsSync(join(corpus, 'pre-floor')) ? readdirSync(join(corpus, 'pre-floor')).sort() : [];
const preManifests = Object.fromEntries(preFloorVersions.map(version => [version, JSON.parse(readFileSync(join(corpus, 'pre-floor', version, 'stages.json'), 'utf8'))]));
const preSamples = preFloorVersions.flatMap(version => preManifests[version].samples.map(row => {
  const bytes = readFileSync(join(corpus, 'pre-floor', version, row.file));
  return {...row, version, bytes, value: JSON.parse(bytes)};
}));
const hostOf = runtime => ({platform: runtime.platform, arch: runtime.arch, release: runtime.release, host: runtime.host.map(hex => Buffer.from(hex, 'hex'))});
const imagesOf = (version, root = join(corpus, version), manifest = manifests[version]) =>
  manifest.samples.filter(row => row.kind === 'evidence').map(row => JSON.parse(readFileSync(join(root, row.file), 'utf8')).image).filter(image => /^sha256:/u.test(image));

test('runtime.json holds the host side of the fingerprint, and the release table gives back the fingerprint each released version sealed', () => {
  for (const version of versions) {
    const runtime = runtimes[version], images = imagesOf(version);
    assert.deepEqual(Object.keys(runtime), ['platform', 'arch', 'release', 'host'], version);
    assert.equal(runtime.host.length, 3, version);
    for (const digest of runtime.host) assert.match(digest, /^[0-9a-f]{64}$/u, version);
    assert.ok(images.length >= 5, version + ': the evidence carries the fingerprint');
    const [row] = runtimeSeals;
    for (const image of images) {
      assert.equal(releasedRuntimeId(row, hostOf(runtime)), image, version + ': the release table, recomputed with the host values, gives the sealed fingerprint');
      assert.deepEqual(acceptedRuntimeSeal(image, 'sha256:' + '0'.repeat(64), hostOf(runtime)), {sealed: image, sealedBy: row.since + '–' + row.through, ran: 'sha256:' + '0'.repeat(64)}, version);
      // A host digest that is not the one of the sealing host (another Node, sandbox runner or shell) is not accepted: RUNTIME_CHANGED, as before.
      for (const at of [0, 1, 2]) {
        const other = {...hostOf(runtime), host: hostOf(runtime).host.map((digest, i) => i === at ? Buffer.alloc(32, 1) : digest)};
        assert.equal(acceptedRuntimeSeal(image, 'x', other), undefined, version + ': host digest ' + at);
      }
      assert.equal(acceptedRuntimeSeal(image, 'x', {...hostOf(runtime), release: '99.0.0'}), undefined, version + ': another operating system release');
    }
  }
  // A table without the row does not give the fingerprint back: the check depends on the table.
  assert.equal(acceptedRuntimeSeal(imagesOf('0.14.7')[0], 'x', hostOf(runtimes['0.14.7']), []), undefined);
});

// The stage of design 9, rule 19, derived again from the bytes of a record (the generator names it from the step that left the record).
const stageOfTask = value => value.finished || value.receipts?.feature ? '검증됨' : value.plan ? '계획됨' : value.intake?.status === 'approved' ? '승인됨' : value.intake ? '승인 대기' : '착수됨';
const stageOfLedger = value => value.owed ? '미뤄 둠' : value.tasks.some(task => task.state === 'QUARANTINED') ? '격리됨'
  : value.tasks.every(task => task.state === 'DONE') ? '실행됨' : value.tasks.some(task => task.state !== 'PENDING') ? '실행 중' : '원장 발령됨';
const ruleNineteen = ['착수됨', '승인 대기', '승인됨', '계획됨', '원장 발령됨', '실행 중', '격리됨', '미뤄 둠', '실행됨', '검증됨'];

test('the stage each task and ledger sample was written in is the stage of design 9 rule 19, and the bytes say the same stage', () => {
  const seen = new Set();
  for (const version of versions) {
    const named = samples.filter(row => row.version === version && ['task', 'ledger'].includes(row.kind) && row.phase !== undefined);
    assert.ok(named.length >= 15, version);
    const here = new Set();
    for (const sample of named) {
      const where = version + '/' + sample.file;
      assert.ok(ruleNineteen.includes(sample.phase), where + ': ' + sample.phase);
      const derived = sample.kind === 'task' ? stageOfTask(sample.value) : stageOfLedger(sample.value);
      // The task of the verify-merge step still holds the feature receipt and the finish: it is verified.
      assert.equal(derived, sample.phase, where);
      seen.add(sample.phase); here.add(sample.phase);
    }
    for (const stage of ruleNineteen.filter(stage => stage !== '미뤄 둠' || version >= '0.14.6')) assert.ok(here.has(stage), version + ' has no sample of the stage ' + stage);
    assert.equal(here.has('미뤄 둠'), version >= '0.14.6', version + ': an owed ledger is a 0.14.6 record');
  }
  assert.deepEqual([...seen].sort(), [...ruleNineteen].sort());
  // Every task and ledger sample of a pre-floor version names its stage too.
  for (const sample of preSamples.filter(row => ['task', 'ledger'].includes(row.kind) && row.phase !== undefined))
    assert.equal(sample.kind === 'task' ? stageOfTask(sample.value) : stageOfLedger(sample.value), sample.phase, sample.version + '/' + sample.file);
});

test('pre-floor samples are what the published tarballs of versions below the floor wrote, and the current code reads them as history without throwing', () => {
  assert.ok(preFloorVersions.length >= 3, 'versions below the floor: ' + preFloorVersions);
  for (const version of preFloorVersions) {
    const manifest = preManifests[version];
    assert.ok(version < '0.14.0' || version.split('.')[1] < 14, version);
    assert.equal(manifest.preFloor, true);
    assert.match(manifest.tarballSha512, /^sha512-[A-Za-z0-9+/=]+$/u, version + ': the tarball it was run from');
    assert.deepEqual(manifest.notProduced, [], version);
    assert.ok(existsSync(join(corpus, 'pre-floor', version, 'runtime.json')), version);
    // The same seal rule as for the released versions: the table gives a fingerprint back where it covers the version, and not where it does not.
    const runtime = JSON.parse(readFileSync(join(corpus, 'pre-floor', version, 'runtime.json'), 'utf8'));
    for (const image of imagesOf(version, join(corpus, 'pre-floor', version), manifest)) {
      const accepted = acceptedRuntimeSeal(image, 'x', hostOf(runtime));
      assert.equal(accepted?.sealedBy ?? null, manifest.sealedBy, version);
    }
    for (const row of manifest.samples) assert.equal(sha256(readFileSync(join(corpus, 'pre-floor', version, row.file))), row.sha256, version + '/' + row.file);
  }
  // 0.13.9 and 0.13.10 are inside the row of the table; 0.13.1 and 0.13.8 are not: their seals are refused as before.
  assert.equal(preManifests['0.13.10'].sealedBy, '0.13.9–0.14.7');
  assert.equal(preManifests['0.13.8'].sealedBy, null);
  for (const sample of preSamples) {
    assert.equal(sample.bytes.toString('utf8').match(/(?<![A-Za-z])\/(?:Users|home|private|var\/folders|tmp)\//u), null, sample.version + '/' + sample.file);
    if (!readKinds.includes(sample.kind)) continue;
    const where = 'pre-floor ' + sample.version + '/' + sample.file;
    const {value, origin} = read(sample.kind, sample.value, where);
    assert.deepEqual(value, sample.value, where);
    assert.match(origin.shape, new RegExp('^' + sample.kind + '/L\\d$', 'u'), where);
    // A ledger is classified, not refused: floorProblem names a shape below the floor and says nothing of a shape the code continues.
    if (sample.kind === 'ledger') assert.doesNotThrow(() => floorProblem(sample.value), where);
  }
});

test('the corpus is reproducible: a task is numbered by its place in the scenario, so the evidence of a task keeps its name', () => {
  for (const version of versions) {
    for (const scenario of ['plain', 'quarantine', 'draft']) {
      const tasks = samples.filter(row => row.version === version && row.scenario === scenario && row.kind === 'task').map(row => row.value.task);
      const order = [...new Set(tasks)];
      const evidence = samples.filter(row => row.version === version && row.scenario === scenario && row.kind === 'evidence');
      for (const row of evidence) {
        const number = Number(/TASK(\d+)/u.exec(row.file)?.[1]);
        assert.ok(number >= 1 && number <= order.length, version + '/' + row.file);
        assert.equal(row.value.task, order[number - 1], version + '/' + row.file + ': TASK' + number + ' is the ' + number + '. task the scenario began');
      }
    }
  }
});

