# Lubyanka · Sharashka

# This Is Not a Harness.
*(Ceci n'est pas un harnais.)*

If I claimed this was a harness, I would be using the same logic as someone who says a fly is a bird and a monkey is a human.
If I went around boasting that this was the perfect methodology for harnesses, agents, and skills, I would be no better than the snake-oil salesmen and con artists who use AI to fake their accomplishments and dupe people. I have no intention of joining them.

If you are looking for a precise, elegant theory of harnesses, close this repository. This is not a harness.
This is the last flailing of a person who scored zero on “Discuss harnesses,” a scrap of bytes left behind in an attempt to tie down a machine tens of thousands of times smarter than himself and keep it from going off and doing something else.

[Full developer’s statement](docs/DEVELOPER-STATEMENT.en.md) · [한국어 원문](docs/DEVELOPER-STATEMENT.md)

[한국어 README](README.md)

## Project overview

Lubyanka is a software development control system that binds user orders, product documentation, code changes, and independent verification into a single ledger. It restricts workers to an approved write scope with minimal inputs and merges only candidates that pass both automated inspection and independent review.

## Package modules

Execution runs through four stages—Gosplan intake and dispatch, Sharashka isolated production, Voenpred automated inspection, and Politruk independent review—followed by conditional post-mortem auditing by Razbor.

| Module | Role |
| --- | --- |
| [Gosplan](packages/lubyanka/src/core/README.en.md#gosplan) | Validates user orders, the GOST policy contract, task scopes, and product document drafts mapped in lubyanka.json, publishing a versioned ledger that seals each revision and task's raw order bytes, plan, and GOST, and dispatches ready tasks. |
| [Sharashka](packages/lubyanka/src/core/README.en.md#sharashka) | Runs disposable workers in isolation on a base tree pre-populated with approved product documents to produce code candidates or structured abort requests. |
| [Voenpred](packages/lubyanka/src/core/README.en.md#voenpred) | Inspects candidate trees for allowed paths, approved document bytes, protected files, and forbidden patterns, and runs host verification commands to record automated verdicts. |
| [Politruk](packages/lubyanka/src/core/README.en.md#politruk) | Compares user orders, approved documents, diffs, measurements, and visual evidence of inspected candidates in a fresh review session to issue semantic verdicts. |
| [Razbor](packages/lubyanka/src/core/README.en.md#razbor) | Runs on the configured host to open individual post-mortem audits on quarantine, purge history (anti-axioms), abort records, or changes to files governed by registered manifests, and runs periodic audits every configured number of DONE completions to produce defect coordinates and verified Engineering Change Notices (ECNs). |

[Controller, retries, and settlement](packages/lubyanka/src/core/README.en.md#control) · [Host policy and GOST](packages/lubyanka/src/core/README.en.md#host) · [CLI and local sessions](packages/lubyanka/src/core/README.en.md#cli)

[Theory, code, and tests by module](packages/lubyanka/src/core/README.en.md) · [Theory index and ADRs](docs/THEORY.en.md)

## Project references

- [Troubleshooting and the Docker-to-Ubuntu decision](docs/troubleshooting/README.en.md)
- [Project charter (Korean)](governance/PROJECT-CHARTER.md)
- [Methodology (Korean)](governance/LUBYANKA.md)
- [Oracle and research cases (Korean)](notes-research/README.md)
- [Execution contract (Korean)](packages/lubyanka/pipeline.md)
- [Library implementation plan (Korean)](notes-research/LUBYANKA-SHARASHKA-IMPLEMENTATION-PLAN.md)
- [Project oracle](lubyanka-oracle.json) · [Project self-critique (Korean)](LUBYANKA-SELF-CRITIQUE.md)

## Installation and verification

[Install the official npm package](packages/lubyanka/README.en.md#installation) · [Configure a local Codex session (Korean)](packages/lubyanka/managed.md#codex-세션에서-개발-지시-받기)

```sh
npm --prefix packages/lubyanka test --offline
node verification/standalone.mjs
node verification/release.mjs
```

Verification runs host-registered commands on a Git candidate snapshot with the runtime `image` key set to `native`. macOS runs these commands with its built-in sandbox. The `lubyanka-oracle` CLI provides templates and checks them. The `lubyanka` CLI ties the work order, plan, native host tests, Git changes, and completion records together. [Adoption and execution (Korean)](packages/lubyanka/managed.md) · [Release verification records (Korean)](verification/README.md)

This repository began with research and planning documents imported from Sass Control at commit `9e12d5dcf632573d01a38899de92c3216aa0e5cd` on `docs/lubyanka-library-plan-20261123`. Its integration branch was `dev` at the time of import and is now `develop`.
