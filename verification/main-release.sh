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
python3 verification/document-links.py
bash verification/wait-npm-run-test.sh
node --test verification/npm-candidate.test.mjs
bash verification/branch-route-test.sh
npm --prefix "$pkg" test --offline
node verification/standalone.mjs
node verification/release.mjs "$archive"
mkdir "$candidate/live"
(cd "$candidate/live"; npm install --offline --ignore-scripts --no-fund --no-audit "$archive")
node verification/control-lease.mjs "$candidate/live/node_modules/.bin/lubyanka"
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" registered
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" upgrade original "$archive"
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" live
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" live-scout
browser_image=$(docker build -q - < verification/continuation-browser.Dockerfile)
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" cancel
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric native
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "$browser_image" visual native
mkdir "$candidate/previous"
npm install --prefix "$candidate/previous" --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org lubyanka-oracle-scaffold@0.12.2
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric disconnect
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric disconnect-unbound
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric orphan-recover
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric wrong-reference
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric missing-stop
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "$browser_image" visual wrong-reference
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "$browser_image" visual transient-capture
node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "$browser_image" visual wrong-capture
node verification/fallback-trial.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" "$candidate/previous/node_modules/.bin/lubyanka" historical
node verification/partial-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" approval
for overlap in disconnect-claims duplicate-stop cancel-race cancel-audit missing-evidence invalid-evidence later-candidate-fault; do
  node verification/session-installed.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric "$overlap"
done
node verification/session-installed.mjs "$candidate/previous/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" numeric baseline
# release.mjs already checks the v2 correction and purge budgets on this archive.
for fault in orphan timeout "$candidate/previous/node_modules/.bin/lubyanka"; do
  node verification/fallback-trial.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}" "$fault"
done
for sample in staleDoc wrongCode alignedDoc; do
  node verification/model-trial.mjs "$sample" "$candidate/live/node_modules/.bin/lubyanka"
done
node verification/live-caption.mjs "$candidate/live/node_modules/.bin/lubyanka" "${LUBYANKA_TEST_IMAGE:-node:22-bookworm-slim}"
native_image=$(docker build -q - < verification/session-native.Dockerfile)
model_image=$(docker image inspect -f '{{.Id}}' "${LUBYANKA_TEST_MODEL_IMAGE:-lubyanka-razbor-providers:local}")
bash verification/session-native.sh "$archive" "$native_image" "$model_image"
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
