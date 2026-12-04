# Execution modules and decision authority

[한국어](README.md)

Execution runs through four stages—Gosplan intake and dispatch, Sharashka isolated production, Voenpred automated inspection, and Politruk independent review—followed by conditional post-mortem auditing by Razbor.

| Module | Role |
| --- | --- |
| [Gosplan](#gosplan) | Validates user orders, the GOST policy contract, task scopes, and product document drafts mapped in lubyanka.json, publishing a versioned ledger that seals each revision and task's raw order bytes, plan, and GOST, and dispatches ready tasks. |
| [Sharashka](#sharashka) | Runs disposable workers in isolation on a base tree pre-populated with approved product documents to produce code candidates or structured abort requests. |
| [Voenpred](#voenpred) | Inspects candidate trees for allowed paths, approved document bytes, protected files, and forbidden patterns, and runs host verification commands to record automated verdicts. |
| [Politruk](#politruk) | Compares user orders, approved documents, diffs, measurements, and visual evidence of inspected candidates in a fresh review session to issue semantic verdicts. |
| [Razbor](#razbor) | Runs on the configured host to open individual post-mortem audits on quarantine, purge history (anti-axioms), abort records, or changes to files governed by registered manifests, and runs periodic audits every configured number of DONE completions to produce defect coordinates and verified Engineering Change Notices (ECNs). |

[Controller, retries, and settlement](#control) · [Host policy and GOST](#host) · [CLI and local sessions](#cli)

<a id="gosplan"></a>

## Gosplan

A scout checks scope files, product documents contractually mapped in lubyanka.json, and the GOST contract at the base commit to surface hidden assumptions and draft product document updates, publishing a ledger only after independent plan verification passes. It outputs a versioned ledger sealing each revision and task's raw order bytes, plan, and GOST, along with per-task lock directories, public interface handoffs, and dependency ordering. Writes to protected paths, duplicate policy manifests, missing documents, broken baseline checks, or circular dependencies block dispatch immediately.

- Theory · [0001](../../../../docs/THEORY.en.md#m0001) · [0003](../../../../docs/THEORY.en.md#m0003) · [0008](../../../../docs/THEORY.en.md#m0008)
- Code · [intake.mjs](gosplan/intake.mjs) · [gosplan.mjs](gosplan/gosplan.mjs) · [dispatch.mjs](gosplan/dispatch.mjs) · [product-documents.mjs](gosplan/product-documents.mjs) · [interface-handoff.mjs](gosplan/interface-handoff.mjs)
- Contract and plan · [Execution contract (Korean)](../../pipeline.md#예심과-원본) · [Implementation plan (Korean)](../../../../notes-research/module-plans/GOSPLAN.md)
- Verification · [session-installed.mjs](../../../../verification/session-installed.mjs) · [partial-installed.mjs](../../../../verification/partial-installed.mjs)

<a id="sharashka"></a>

## Sharashka

It invokes Codex by default and falls back to Claude when unavailable, constraining each worker to controller-enforced read/write paths and difficulty-based turn and wall-clock limits. It outputs a candidate Git tree or a structured ABORT with coordinates and minimal proof, while holding no authority to sign off tests or terminate the task. Out-of-scope write calls are rejected and may be corrected by the worker on the next turn, whereas wall-clock timeouts fail without producing a candidate, and worker-run helper builds never substitute for automated inspection.

- Theory · [0002](../../../../docs/THEORY.en.md#m0002) · [0004](../../../../docs/THEORY.en.md#m0004) · [0008](../../../../docs/THEORY.en.md#m0008)
- Code · [worker.mjs](sharashka/worker.mjs) · [worker-space.mjs](sharashka/worker-space.mjs) · [leash.mjs](sharashka/leash.mjs) · [abort-review.mjs](sharashka/abort-review.mjs) · [sharashka.mjs](sharashka/sharashka.mjs)
- Contract and plan · [Execution contract (Korean)](../../pipeline.md#샤라시카-실행) · [Implementation plan (Korean)](../../../../notes-research/module-plans/SHARASHKA.md)
- Verification · [amendment-v11-installed.mjs](../../../../verification/amendment-v11-installed.mjs) · [fallback-trial.mjs](../../../../verification/fallback-trial.mjs)

<a id="voenpred"></a>

## Voenpred

It runs host-registered verification commands and measurement checks from the GOST policy contract in order inside a file- and network-restricted native execution environment or a macOS sandbox, binding observations, exit codes, and output summaries to the ledger report. Only candidates passing all required checks advance to independent review, while metric shortfalls and simple build errors matching a host-registered pattern enter the local correction path. Tampering with approved documents or protected files triggers TAMPER rejection, bound document failures record DOC_DRIFT, and missing inputs or unreadable measurement files fail inspection.

- Theory · [0003](../../../../docs/THEORY.en.md#m0003) · [0008](../../../../docs/THEORY.en.md#m0008) · [0009](../../../../docs/THEORY.en.md#m0009)
- Code · [voenpred.mjs](voenpred/voenpred.mjs)
- Contract and plan · [Execution contract (Korean)](../../pipeline.md#보옌프레드-실행) · [Implementation plan (Korean)](../../../../notes-research/module-plans/VOENPRED.md)
- Verification · [pipeline.mjs](../../../../verification/pipeline.mjs) · [portability-installed.mjs](../../../../verification/portability-installed.mjs)

<a id="politruk"></a>

## Politruk

It prioritizes the provider different from candidate production—assigning Claude when Codex produced the candidate and Codex when Claude did—falling back to the alternate provider only on service, authentication, quota, or timeout failures and never on wrong answers or rejections alone. Politruk sends candidate evidence along with line and image coordinates to a fresh session for each review. The reviewer issues PASS or a classified rejection (MISSING_REQ, SCOPE_SHRINK, REGRESSION, CHEAT, OVERREACH, or VISUAL_DRIFT), binding one-line evidence to the report and advancing passed candidates to ledger recording and the shared control settlement path. It rejects doc-code mismatches, missing requirements, deception, and overreach, while relying on pinned orders and independent checks to mitigate shared model misreadings.

- Theory · [0001](../../../../docs/THEORY.en.md#m0001) · [0002](../../../../docs/THEORY.en.md#m0002) · [0004](../../../../docs/THEORY.en.md#m0004)
- Code · [politruk.mjs](politruk/politruk.mjs) · [visual-evidence.mjs](politruk/visual-evidence.mjs)
- Contract and plan · [Execution contract (Korean)](../../pipeline.md#폴리트루크-실행) · [Implementation plan (Korean)](../../../../notes-research/module-plans/POLITRUK.md)
- Verification · [model-trial.mjs](../../../../verification/model-trial.mjs) · [pipeline.mjs](../../../../verification/pipeline.mjs)

<a id="razbor"></a>

## Razbor

Razbor invokes a fresh CLI session in a new temporary directory with sealed termination events and failed candidate evidence, rejecting any response that records tool calls. It can skip routine completions and checks JSON, documentation sections, source declarations, and detection rules. Valid ECNs wait in a pending queue for user Ed25519 ratification, which prepares patches only in a dedicated branch and worktree of the owning repository without auto-applying to product branches. Any invalid item discards the entire proposal, model-generated shell commands never execute, and a moved base commit marks the ECN as STALE.

- Theory · [0007](../../../../docs/THEORY.en.md#m0007) · [0008](../../../../docs/THEORY.en.md#m0008)
- Code · [razbor.mjs](razbor/razbor.mjs) · [razbor-evidence.mjs](razbor/razbor-evidence.mjs) · [ecn.mjs](razbor/ecn.mjs) · [razbor-store.mjs](razbor/razbor-store.mjs)
- Contract and plan · [Execution contract (Korean)](../../pipeline.md#라즈보르-사후-감사와-gost-v2) · [Implementation plan (Korean)](../../../../notes-research/module-plans/RAZBOR.md)
- Verification · [Razbor 0.6.0 verification (Korean)](../../../../verification/razbor-0.6.0.md) · [razbor-installed.mjs](../../../../verification/razbor-installed.mjs) · [Installed audit results](../../../../verification/razbor-native-results.json) · [razbor-ratification.test.mjs](../../../../verification/razbor-ratification.test.mjs)

<a id="control"></a>

## Controller, retries, and settlement

The shared control layer orchestrates stage transitions, retry and purge branching, halt-proof verification, and settlement, enforcing ADR-002 termination authority in code. For convergent DELTA errors, it passes the prior code and a one-line error to a fresh worker for up to three local patches, while immediately discarding deception, overreach, and tampering and blocking on the third purge. Pre-completion halts (FAULT) quarantine only after verifying a halt_proof for budget exhaustion, confirmed abort, or runtime failure, and settlement commits land only when both signatures and pre-merge re-inspection match.

[0005](../../../../docs/THEORY.en.md#m0005) · [ADR-002](../../../../docs/THEORY.en.md#m0010) · [0011](../../../../docs/THEORY.en.md#m0011) · [execute.mjs](control/execute.mjs) · [fallback.mjs](control/fallback.mjs) · [halt.mjs](control/halt.mjs) · [Settlement contract (Korean)](../../pipeline.md#반려와-정산) · [fallback-trial.mjs](../../../../verification/fallback-trial.mjs)

<a id="host"></a>

## Host policy and GOST

Under ADR-001, the core owns execution order, isolation, integrity, and verdicts, while the host supplies build and verify commands, forbidden patterns, protected and hidden paths, and product documents via the root GOST contract and lubyanka.json. Verification adapters run host-registered checks on a temporary Git candidate snapshot under the `native` runtime (`image`: `native`) with file and network scope restrictions before discarding the temporary directory. Explicit verification adapters keep candidate files read-only. Source analysis adapters connect language-specific import, interface, and patch parsers. Because host and core depend only on configuration, containment, verification, and evidence port contracts, the core remains agnostic to host languages and frameworks.

[ADR-001](../../../../docs/THEORY.en.md#m0009) · [ports.mjs](shared/ports.mjs) · [ssot.mjs](shared/ssot.mjs) · [adapters](../../adapters) · [Host settings and ports (Korean)](../../pipeline.md#호스트-정책-포트) · [portability-installed.mjs](../../../../verification/portability-installed.mjs)

<a id="cli"></a>

## CLI and local sessions

The lubyanka CLI handles project adoption (adopt), Git hook installation, ledger preparation and dispatch (gosplan), end-to-end execution (execute), individual stages (worker, voenpred, politruk, retry, settle), and post-mortem audits (razbor) in the local working copy. Version 0.12.0 removed the remote SSH runner and receiver, leaving only lubyanka and lubyanka-oracle as installed binaries. lubyanka-oracle scaffolds and checks oracle and self-critique documents and verifies document updates and work-review records at finish, while evaluateOracle separately compares observed values against expected values. Local session registration and exit hooks continue running managed verify and finish, and session-run delivers only verified results without intermediate messages.

[CLI](../../README.en.md) · [engine.mjs](../../engine.mjs) · [oracle.mjs](../../oracle.mjs) · [session-install.mjs](../../session-install.mjs) · [session-run.mjs](../../session-run.mjs) · [Session setup (Korean)](../../managed.md#codex-세션에서-개발-지시-받기) · [session-installed.mjs](../../../../verification/session-installed.mjs)

## Verification scope

Public npm verification tests the pinned release installed from the official registry, whereas source candidate verification installs a local tarball of upcoming changes into a clean directory to test end-to-end flows, tampering, live models, and four-host portability. These repository tests validate package contracts using synthetic hosts and fixtures, while full product verification and acceptance remain the responsibility of each host's own verifiers.

[Release verification and reproduction commands (Korean)](../../../../verification/README.md) · [Official npm package](https://www.npmjs.com/package/lubyanka-oracle-scaffold)
