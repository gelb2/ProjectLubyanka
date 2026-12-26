import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../packages/lubyanka/', import.meta.url));
const workspace = await mkdtemp(join(tmpdir(), 'lubyanka-standalone-'));
const env = {
  ...process.env,
  // The installed copy's suite takes the tag and the fixture helpers from this repository.
  LUBYANKA_SOURCE_REPO: fileURLToPath(new URL('../', import.meta.url)),
  npm_config_cache: join(workspace, 'npm-cache'),
  npm_config_userconfig: join(workspace, 'npm-user.conf'),
  npm_config_globalconfig: join(workspace, 'npm-global.conf'),
};

function run(command, args, cwd, expected) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (expected !== undefined) {
    assert.equal(result.status, expected, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  }
  return result;
}

try {
  const installation = join(workspace, 'installation');
  const project = join(workspace, 'empty project');
  await mkdir(installation);
  await mkdir(project);
  await mkdir(join(project, 'docs'));
  const tarball = JSON.parse(run('npm', [
    'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', workspace,
  ], source, 0).stdout)[0];
  assert.deepEqual(tarball.files.map(entry => entry.path).sort(), [
    'README.en.md', 'src/core/README.en.md',
    'README.md', 'abort-review.mjs', 'adapters/followup-0.8.0.mjs', 'adapters/javascript/analysis.mjs', 'adapters/linux/verify.mjs', 'adapters/macos/verify.mjs', 'adapters/macos/razbor.mjs', 'adapters/native/verify.mjs', 'adapters/npm/self-upgrade.mjs', 'adapters/native/target.mjs', 'adapters/native/harness.mjs', 'adapters/session-kit.mjs', 'adapters/codex/session.json', 'adapters/codex/session.mjs', 'adapters/codex/fixtures/instruction-no-registration.json', 'adapters/codex/fixtures/instruction.json', 'adapters/codex/fixtures/session-start.json', 'adapters/codex/fixtures/stop.json', 'adapters/codex/fixtures/tool-before-inspect.json', 'adapters/codex/fixtures/tool-before-open.json', 'adapters/codex/fixtures/tool-before-package-other.json', 'adapters/codex/fixtures/tool-before-shell.json', 'adapters/codex/fixtures/tool-before-unknown.json', 'adapters/codex/fixtures/tool-before-workflow.json', 'src/core/session/port.mjs', 'src/core/session/records.mjs', 'src/core/session/workflow.mjs', 'src/core/session/mcp.mjs', 'src/core/session/device.mjs', 'session-port.test.mjs', 'session-core.cases.mjs', 'dispatch.mjs', 'dispatch.test.mjs', 'formats.test.mjs', 'ecn.mjs', 'engine.mjs', 'engine.test.mjs', 'execute.mjs', 'fallback.mjs', 'gate.mjs', 'gosplan.mjs', 'hooks.mjs', 'intake.mjs', 'intake.test.mjs', 'interface-handoff.mjs', 'lab.mjs', 'leash.mjs', 'lifecycle.mjs', 'managed.md',
    'managed.mjs', 'method-audit.mjs', 'method-audit.test.mjs', 'migrations/runtime-defaults.json', 'migrations/agents-0.5.2.txt', 'migrations/containment-0.8.0.json', 'oracle.mjs', 'oracle.test.mjs', 'package.json', 'pipeline-contract.mjs', 'pipeline-contract.test.mjs', 'pipeline.md', 'plan-authority.mjs', 'politruk.mjs', 'ports.test.mjs', 'procedure.md', 'project.mjs',
    'provider.mjs', 'provider.test.mjs', 'razbor-evidence.mjs', 'razbor-sandbox.mjs', 'razbor-store.mjs', 'razbor.mjs', 'razbor.test.mjs', 'report.mjs', 'self-critique.md', 'self-upgrade.mjs', 'session-install.mjs', 'session-run.mjs', 'session.mjs', 'refusals.pending.json', 'refusals.snapshot.json', 'refusals.test.mjs', 'sharashka.mjs', 'source-analysis.mjs', 'src/core/sharashka/abort-review.mjs', 'src/core/gosplan/dispatch.mjs', 'src/core/razbor/ecn.mjs', 'src/core/control/execute.mjs', 'src/core/control/fallback.mjs', 'src/core/gosplan/gosplan.mjs', 'src/core/control/halt.mjs', 'src/core/gosplan/intake.mjs', 'src/core/gosplan/owed.mjs', 'src/core/shared/git.mjs', 'src/core/shared/tree-delta.mjs', 'inspection.test.mjs', 'src/core/shared/formats.mjs', 'src/core/shared/formats-0.14.mjs', 'src/core/shared/legacy-inventory.mjs', 'src/core/shared/version.mjs', 'src/core/gosplan/carry.mjs', 'src/core/gosplan/interface-handoff.mjs', 'src/core/shared/pipeline-contract.mjs', 'src/core/politruk/politruk.mjs', 'src/core/shared/ports.mjs', 'src/core/razbor/razbor.mjs', 'src/core/shared/ssot.mjs', 'src/core/voenpred/voenpred.mjs', 'src/core/sharashka/worker-space.mjs', 'src/core/sharashka/worker.mjs', 'src/core/sharashka/worker-processes.mjs', 'ssot.mjs', 'src/core/README.md', 'src/core/gosplan/product-documents.mjs', 'src/core/shared/ledger-paths.mjs', 'src/core/sharashka/leash.mjs', 'src/core/sharashka/sharashka.mjs', 'src/core/politruk/visual-evidence.mjs', 'src/core/razbor/razbor-evidence.mjs', 'src/core/razbor/razbor-store.mjs', 'native-runtime.mjs', 'snapshot.test.mjs', 'src/core/shared/snapshot.mjs', 'src/core/shared/lab.mjs', 'src/core/shared/lifecycle.mjs', 'src/core/shared/provider.mjs', 'src/core/shared/refusal.mjs', 'src/core/shared/project.mjs', 'vendor/acorn/LICENSE', 'vendor/acorn/acorn.mjs', 'verify-adapter.mjs', 'visual-evidence.mjs', 'voenpred.mjs', 'worker-space.mjs', 'worker.mjs', 'change.test.mjs', 'policy-impact.test.mjs', 'src/core/shared/change-class.mjs', 'src/core/shared/policy-impact.mjs', 'src/core/shared/weakening.mjs', 'guard.mjs', 'session-guard.test.mjs', 'src/core/control/ledger-close.mjs', 'src/core/session-guard/claims.mjs', 'src/core/session-guard/config.mjs', 'src/core/session-guard/evidence.mjs', 'src/core/session-guard/guard.mjs', 'src/core/session-guard/hygiene.mjs', 'src/core/session-guard/install.mjs', 'src/core/session-guard/shell.mjs', 'src/core/session-guard/transcript.mjs',
  ].sort());
  run('npm', [
    'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(workspace, tarball.filename),
  ], installation, 0);

  const installed = join(installation, 'node_modules', tarball.name);
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  const installedTests = run('npm',['test','--offline'],installed,0).stdout;
  assert.match(installedTests,/# pass [1-9]\d*/u);
  assert.match(installedTests,/# fail 0/u);
  assert.deepEqual(manifest.bin, {lubyanka:'./managed.mjs','lubyanka-oracle':'./oracle.mjs'});
  // The package is published as a release of its repository. A registry refuses a private package.
  assert.equal(manifest.private, true);
  assert.equal(manifest.publishConfig, undefined);
  const policyPath = join(workspace, 'gost.json');
  const scopePath = join(workspace, 'scope.json');
  await writeFile(policyPath, JSON.stringify({ version: 1, method_locks: [], forbidden_shortcuts: [],
    protected_paths: ['oracle.json', 'AGENTS.md', 'docs/guide.md'], visual_tokens: {} }));
  const scope = { write: ['app.js'], read: [], snapshots: [], intentional_constraints: [] };
  const contractArgs = [join(installed, 'managed.mjs'), 'contract', policyPath, scopePath];
  await writeFile(scopePath, JSON.stringify(scope));
  run(process.execPath, contractArgs, installation, 0);
  await writeFile(scopePath, JSON.stringify({ ...scope, write: ['oracle.json'] }));
  run(process.execPath, contractArgs, installation, 1);
  await writeFile(scopePath, JSON.stringify({ ...scope, write: ['AGENTS.md'] }));
  assert.deepEqual(JSON.parse(run(process.execPath, contractArgs, installation, 0).stdout),
    { status: 'valid', version: 1 });
  await writeFile(scopePath, JSON.stringify({ ...scope, write: ['docs/guide.md'] }));
  const protectedDocument = run(process.execPath, contractArgs, installation, 1);
  assert.match(protectedDocument.stderr, /쓰기 경로가 보호 경로 또는 다른 쓰기 경로와 겹칩니다 · docs\/guide\.md/u);
  const pipelineTest = fileURLToPath(new URL('./pipeline.mjs', import.meta.url));
  process.stdout.write(run(process.execPath, [pipelineTest, join(installed, 'managed.mjs')], installation, 0).stdout);
  const executable = process.platform === 'win32' ? process.execPath : join(installation, 'node_modules', '.bin', 'lubyanka-oracle');
  const entry = process.platform === 'win32' ? [join(installed, 'oracle.mjs')] : [];
  const cli = (args, expected) => run(executable, [...entry, ...args], installation, expected);

  const relativeOracle = 'docs/검증 기준.json';
  const options = ['--oracle', relativeOracle];
  const oraclePath = join(project, relativeOracle);
  const reviewPath = join(workspace, 'review.json');
  cli(['init', project, ...options], 0);

  const critiquePath = join(project, 'LUBYANKA-SELF-CRITIQUE.md');
  const original = await readFile(critiquePath, 'utf8');
  const marker = '시험용 자아비판 원문 확인 표식';
  await writeFile(critiquePath, `${original}\n${marker}\n`);
  const started = cli(['start', project, reviewPath, ...options], 0);
  assert.match(started.stderr, /정답지 미판정/);
  assert.match(started.stdout, /전문 읽기/);
  cli(['check', project, ...options], 2);

  const oracle = JSON.parse(await readFile(oraclePath, 'utf8'));
  Object.assign(oracle.requirements[0], {
    source: '독립 시험 계약 · 항목 1개',
    scope: '격리된 시험용 출력',
    inputs: '입력 한 건',
    comparator: 'exact',
    expectedOrRule: '결과 1개',
    requiredEvidence: ['시험의 실제 출력'],
  });
  await writeFile(oraclePath, JSON.stringify(oracle));
  cli(['check', project, ...options], 0);

  const record = JSON.parse(await readFile(reviewPath, 'utf8'));
  record.review = {
    instruction: '정답지 기입 상태 확인',
    oracle: { status: 'updated', summary: '기준을 기입했다.', evidence: '시험 계약' },
    selfCritique: { status: 'retained', summary: '기존 기록을 유지했다.', evidence: '파일 내용과 대조' },
    codeReview: { result: 'not-applicable', argument: '시험 프로젝트에 제품 코드는 없다.' },
    remaining: [],
  };
  await writeFile(reviewPath, JSON.stringify(record));
  const finish = cli(['finish', project, reviewPath, '--json'], 0);
  assert.deepEqual(JSON.parse(finish.stdout).oracleIssues, []);
  await writeFile(oraclePath, JSON.stringify({ schemaVersion: 1, requirements: [] }));
  const unjudged = cli(['finish', project, reviewPath, '--json'], 0);
  assert.deepEqual(JSON.parse(unjudged.stdout).oracleIssues, ['요구 항목이 없습니다.']);

  const brokenReview = join(workspace, 'broken-review.json');
  const damaged = '{ 손상';
  await writeFile(oraclePath, damaged);
  assert.match(cli(['start', project, brokenReview, ...options], 1).stderr, /JSON으로 읽을 수 없습니다/);
  await assert.rejects(readFile(brokenReview), { code: 'ENOENT' });
  assert.equal(await readFile(oraclePath, 'utf8'), damaged);
  await writeFile(oraclePath, '{}');
  assert.match(cli(['start', project, brokenReview, ...options], 1).stderr, /schemaVersion은 1/);
  await assert.rejects(readFile(brokenReview), { code: 'ENOENT' });

  console.log(`오프라인 설치 통과 · ${tarball.name} · 패키지 파일 ${tarball.files.length}개`);
  console.log('init · start · check · finish 실행 확인 · 정상 0 / 미판정 2 / 손상 JSON·스키마 오류 1');
  console.log(`start 출력의 자아비판문 전문 표식 · ${started.stdout.includes(marker) ? '있음' : '없음'}`);
  console.log(`도입 전 문서 전용 finish · 종료 코드 ${finish.status}, 문서 검토 출력 · 미판정 정답지도 동일`);
  run(process.execPath, [
    '--input-type=module', '-e',
    "import { evaluateOracle } from 'lubyanka-oracle-scaffold'; if (typeof evaluateOracle !== 'function') process.exit(1);",
  ], installation, 0);
  console.log('공개 evaluateOracle API import 성공. 기존 명령의 호환 범위를 확인했습니다.');
  console.log('레지스트리 게시 차단 설정 확인');
} finally {
  await rm(workspace, { recursive: true, force: true });
}
