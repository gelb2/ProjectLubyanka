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

## Outside work that gave us hints

We examined two skills made by Dominic (도미닉, GitHub: Dominic-DK). The source where we first learned about them is "Swift, iOS 방이었지만 요즘은 Ai토크 - 도미닉" (a developer chat room that began as a Swift and iOS room and is now called AI Talk). Both repositories are under the MIT license. We did not place the files of either skill in this repository. We point to them by URL.

### llm-assemble

[llm-assemble](https://github.com/Dominic-DK/llm-assemble) is a skill in which the main-session agent acts as the lead and runs Codex, Claude Code, Gemini CLI, and Antigravity from the command line to divide work among them. It compares file states before and after execution to judge write scope. It gets a review in a fixed format from a model of a different family. On 2026-12-11, we read a version received as an archive file. On 2026-12-16, we read commit dd9c3e1 of the official repository. We compared it against the code of Lubyanka 0.14.7 and 0.14.8. We did not run the tests of that skill.

The following items gave us hints.

- A question that does not change product files is not opened as a task.
- Reading does not require approval. Only the write scope is enforced. Read approval remains only for private data such as reference values for independent checks.
- The model assigned to the task runs the existing host tests itself before submission.
- The format of model responses is enforced with the schema option of the command-line tool.
- Before starting work, the model and hooks are each actually invoked once.
- The verdict is returned as a list of defects. The checked files and the unchecked scope are recorded in the log.
- Documents shared by multiple instructions are finalized first. The instructions are opened in parallel afterward.
- Antigravity is used as a third model provider.
- When invoking a model, shell API key environment variables are removed from the child process. This prevents a command-line tool signed in with a subscription from incurring pay-as-you-go charges.
- A spending cap is set per instruction and per day.
- The procedure is divided by the type of work. Questions without writes, changes with fixed content, and changes that alter product behavior are handled separately.
- For each run, the safeguards that were actually applied and the uninspected scope are written to the log.
- The files that the independent check actually read are verified from the log.

### hyper-goal

[hyper-goal](https://github.com/Dominic-DK/hyper-goal) is a skill that rewrites a one-line request into a goal with a higher standard and executes it. It does not include a feature list. It adds a constraint that requires connecting the entry point to core interactions first. It contains the author's experiment log. Four tasks were each run once under two conditions. It records a counterexample from one of those tasks, where the model spent all its time on foundational work and did not connect the interactive UI. On 2026-12-16, we read commit db693ad. We did not run the tests or scripts of that skill.

The following items gave us hints.

- In an instruction split into multiple tasks, tasks for the entry point and user flow are placed first. Host checks verify that the entry point opens and the core flow works before running partial checks.
- On a task set with fixed task prompts and check prompts, two versions are run to compare pass rates and attempt counts.

We do not adopt the method of inflating the goal itself. Lubyanka is a tool that enforces the scope of the original instruction. That method increases scope and cost.

### Status

As of 2026-12-16, nothing has been implemented. We decided to include six of the first eight items in the llm-assemble list in upcoming versions. The scope of read approval will be decided again when the approval step is revised. We put the Antigravity provider on hold. The remaining items are under review. Lubyanka has a different premise from the two skills. The two skills trust the main-session agent. Lubyanka does not trust even the main-session agent. Therefore, we do not adopt the enforcement methods of the two skills.

## Installation and verification

[Install the official npm package](packages/lubyanka/README.en.md#installation) · [Configure a local Codex session (Korean)](packages/lubyanka/managed.md#codex-세션에서-개발-지시-받기)

```sh
npm --prefix packages/lubyanka test --offline
node verification/standalone.mjs
node verification/release.mjs
```

Verification runs host-registered commands on a Git candidate snapshot with the runtime `image` key set to `native`. macOS runs these commands with its built-in sandbox. The `lubyanka-oracle` CLI provides templates and checks them. The `lubyanka` CLI ties the work order, plan, native host tests, Git changes, and completion records together. [Adoption and execution (Korean)](packages/lubyanka/managed.md) · [Release verification records (Korean)](verification/README.md)

This repository began with research and planning documents imported from Sass Control at commit `9e12d5dcf632573d01a38899de92c3216aa0e5cd` on `docs/lubyanka-library-plan-20261123`. Its integration branch was `dev` at the time of import and is now `develop`.
