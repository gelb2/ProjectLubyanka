#!/usr/bin/env bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
git init -q -b develop
git config user.name Tester
git config user.email tester@example.invalid
mkdir verification
cp "$src"/{branch-guard,install-branch-guard,sync-local}.sh verification/
git add .
git commit -qm initial
git branch main
bash verification/install-branch-guard.sh
git switch -qc feature develop
echo first > data
git add data
git commit -qm feature
git switch -q main
if git merge --no-ff feature -m 'wrong source' >/dev/null 2>&1; then exit 1; fi
git reset -q --hard HEAD
git switch -q develop
git merge -q --no-ff feature -m integrated
if git branch bad-start main >/dev/null 2>&1; then exit 1; fi
git branch next-feature develop
git switch -q main
git merge -q --no-ff develop -m promotion
test "$(git rev-parse 'main^{tree}')" = "$(git rev-parse 'develop^{tree}')"
before=$(git rev-parse main develop)
git pack-refs --all
test "$(git rev-parse main develop)" = "$before"
if git update-ref -d refs/heads/main "$(git rev-parse main)" >/dev/null 2>&1; then exit 1; fi
if git update-ref -d refs/heads/develop >/dev/null 2>&1; then exit 1; fi
test "$(git rev-parse main develop)" = "$before"
echo 'Branch checks passed: route, packing and protected deletions.'

# With a remote, shared branches mirror origin, commits are pushed, and merged worktrees are removed.
cd "$fixture"
git init -q --bare -b develop origin.git
mkdir seed && cd seed
git init -q -b develop
git config user.name Tester; git config user.email tester@example.invalid
mkdir verification
cp "$src"/{branch-guard,install-branch-guard,sync-local}.sh verification/
git add . && git commit -qm initial
git branch main
git remote add origin ../origin.git
git push -q origin develop main
cd "$fixture"
git clone -q origin.git work && cd work
git config user.name Tester; git config user.email tester@example.invalid
git branch main origin/main
bash verification/install-branch-guard.sh
echo local > local && git add local
if git commit -qm 'local develop' >/dev/null 2>&1; then exit 1; fi
git reset -q
git worktree add -q -b feature ../feature develop 2>/dev/null
cd ../feature
echo first > data && git add data && git commit -qm feature
test "$(git rev-parse feature)" = "$(git --git-dir=../origin.git rev-parse feature)"
echo second >> data && git add data
git -c core.hooksPath=/dev/null commit -qm unpushed
echo third >> data && git add data
if git commit -qm 'after unpushed' >/dev/null 2>&1; then exit 1; fi
git push -q origin feature
git commit -qm 'after push'
test "$(git rev-parse feature)" = "$(git --git-dir=../origin.git rev-parse feature)"
cd ../seed
git fetch -q origin && git merge -q --no-ff origin/feature -m 'Merge pull request' && git push -q origin develop
cd ../work
if git commit -q --allow-empty -m stale >/dev/null 2>&1; then exit 1; fi
for attempt in 1 2 3 4 5 6 7 8 9 10; do [ -d ../feature ] || break; sleep 1; done
test ! -d ../feature || { cat "$(git rev-parse --git-common-dir)/lubyanka-release-hooks/sync-local.log" >&2; exit 1; }
bash verification/sync-local.sh
test "$(git rev-parse develop)" = "$(git --git-dir=../origin.git rev-parse develop)"
if git rev-parse --verify --quiet refs/heads/feature >/dev/null; then exit 1; fi
echo 'Remote checks passed: mirror, pushed commits, stale refusal and merged worktree cleanup.'
