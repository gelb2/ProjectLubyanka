# Lubyanka CLI and oracle API

[한국어](README.md) · [Package modules](src/core/README.en.md)

Provides the lubyanka CLI, the lubyanka-oracle scaffold tool, and the evaluateOracle comparator on Node.js with zero external npm dependencies. A single package covers project adoption, ledger execution, automated inspection, independent review, and post-mortem audits.

## Installation

The CLI requires Node.js 20 or later. Adoption requires Git. Isolated runs require Docker and the local image selected by the host. The full repository test suite uses `node:22-bookworm-slim`. Install the current official npm release at its exact version.

```sh
lubyanka_version=$(npm view lubyanka-oracle-scaffold dist-tags.latest --registry=https://registry.npmjs.org/) &&
  npm install --save-dev --save-exact --registry=https://registry.npmjs.org/ "lubyanka-oracle-scaffold@$lubyanka_version"
npm exec -- lubyanka adopt /path/to/git-root
```

Use `npm ci` to reinstall from the lockfile. Compare the resolved tarball URL and integrity against the official registry. [Configuration and Git hooks (Korean)](managed.md#방법론이-없는-프로젝트에-도입) · [Local Codex sessions (Korean)](managed.md#codex-세션에서-개발-지시-받기)

## CLI and oracle API

```sh
lubyanka-oracle start /path/to/project /path/to/new-work-review.json
lubyanka-oracle check /path/to/project
lubyanka-oracle finish /path/to/project /path/to/new-work-review.json --json
```

Use lubyanka-oracle start, check, and finish to scaffold lubyanka-oracle.json and LUBYANKA-SELF-CRITIQUE.md, verify criterion completeness, and check updates and work-review records at finish. Exit codes for check are 0 (pass), 2 (missing or unresolved items), and 1 (usage or schema error), while actual product execution and source verification run separately.

Use `lubyanka execute <git-root> <orders-dir>` to run a prepared and approved ledger. [Execution contract and resume commands (Korean)](pipeline.md#원장-실행과-재개)
