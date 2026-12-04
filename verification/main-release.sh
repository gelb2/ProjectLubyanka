#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in ''|--publish) ;; *) echo 'usage: bash verification/main-release.sh [--publish]' >&2; exit 2 ;; esac
root=$(git rev-parse --show-toplevel)
cd "$root"
check_main() {
  test "$(git symbolic-ref --short HEAD)" = main
  test -z "$(git status --porcelain)"
  bash verification/check-main.sh
}
check_main
candidate=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$candidate"' EXIT
mkdir "$candidate/source"
git archive --format=tar --output="$candidate/source.tar" HEAD
tar -xf "$candidate/source.tar" -C "$candidate/source"
cd "$candidate/source"
pkg=packages/lubyanka
name=$(node -p "require('./$pkg/package.json').name")
version=$(node -p "require('./$pkg/package.json').version")
(tarball_dir="$candidate"; cd "$pkg"; npm pack --offline --ignore-scripts --pack-destination "$tarball_dir" --silent)
archive="$candidate/$name-$version.tgz"
hash_file() { node -e "const fs=require('node:fs'),c=require('node:crypto');console.log(c.createHash('sha512').update(fs.readFileSync(process.argv[1])).digest('base64'))" "$1"; }
digest=$(hash_file "$archive")
# The main pull request already ran the document, branch, unit, standalone and installed suites on this tree.
# check_main confirmed that HEAD is that merge. This script adds the checks that need real model sessions.
mkdir "$candidate/live"
(cd "$candidate/live"; npm install --offline --ignore-scripts --no-fund --no-audit "$archive")
node verification/daemon-free.mjs "$candidate/live/node_modules/$name"
node verification/control-lease.mjs "$candidate/live/node_modules/.bin/lubyanka"
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native registered
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native upgrade state "$archive"
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native live
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native live-scout
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native cancel
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric native
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual native
mkdir "$candidate/previous"
npm install --prefix "$candidate/previous" --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org lubyanka-oracle-scaffold@0.12.2
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric disconnect
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric disconnect-unbound
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric orphan-recover
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric wrong-reference
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric missing-stop
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual wrong-reference
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual transient-capture
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native visual wrong-capture
node verification/fallback-trial.mjs "$candidate/live/node_modules/.bin/lubyanka" native v1 "$candidate/previous/node_modules/.bin/lubyanka"
node verification/partial-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native approval
for overlap in disconnect-claims duplicate-stop cancel-race cancel-audit missing-evidence invalid-evidence later-candidate-fault; do
  node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric "$overlap"
done
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native numeric baseline "$candidate/previous/node_modules/.bin/lubyanka"
# release.mjs already checks the v2 correction and purge budgets on this archive.
for fault in orphan timeout; do
  node verification/fallback-trial.mjs "$candidate/live/node_modules/.bin/lubyanka" native "$fault"
done
# These checks assert one judgment of a real model. The same build returned the other verdict in
# two of six runs on 2026-12-04, so a miss is retried and every attempt is printed.
judged() {
  local attempt
  for attempt in 1 2 3; do
    if "$@"; then echo "JUDGED attempt $attempt passed · ${*:2}"; return 0; fi
    echo "JUDGED attempt $attempt failed · ${*:2}" >&2
  done
  return 1
}
for sample in staleDoc wrongCode alignedDoc; do
  judged node verification/model-trial.mjs "$sample" "$candidate/live/node_modules/.bin/lubyanka"
done
judged node verification/razbor-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" native live
for sample in UNDER_SCOPED AUDITOR_OVERREACH GATE_GAP SESSION_BOUNDARY; do
  judged node verification/razbor-semantic.mjs "$candidate/live/node_modules/.bin/lubyanka" "$sample"
done
node verification/live-caption.mjs "$candidate/live/node_modules/.bin/lubyanka" native
bash verification/session-native.sh "$archive"
test "$(hash_file "$archive")" = "$digest"
cd "$root"
check_main
echo "VERIFIED $name@$version $(git rev-parse HEAD) sha512-$digest"
if [[ ${1:-} == --publish ]]; then
  repo=gelb2/ProjectLubyanka
  head=$(git rev-parse HEAD)
  owner=$(gh api "repos/$repo" --jq .owner.id)
  test "$(gh api user --jq .id)" = "$owner"
  gh api --silent "repos/$repo/statuses/$head" -f state=success \
    -f context=release/installed-candidate -f description="sha512-$digest"
  run=$(gh api -H 'X-GitHub-Api-Version: 2026-03-10' \
    "repos/$repo/actions/workflows/npm-publish.yml/dispatches" -f ref=main --jq .workflow_run_id)
  [[ "$run" =~ ^[0-9]+$ ]]
  echo "https://github.com/$repo/actions/runs/$run"
  bash verification/wait-npm-run.sh "$repo" "$run" "$head"
  echo "RELEASED $name@$version sha512-$digest"
fi
