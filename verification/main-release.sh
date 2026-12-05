#!/usr/bin/env bash
set -euo pipefail
usage='usage: bash verification/main-release.sh [--publish [--supersede "<왜 이전 판을 모두 바꿔야 하는가>"]]'
supersede=''
case "$#:${1:-}:${2:-}" in
  0::|1:--publish:) ;;
  3:--publish:--supersede) supersede=$3; test -n "$supersede"; [[ "$supersede" != *$'\n'* ]] ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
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
# The publish gate takes under a minute: the main merge, one tarball, an empty-folder install and two quick checks.
# The installed and real-model suites are run on demand with verification/full-suite.sh.
mkdir "$candidate/live"
(cd "$candidate/live"; npm install --offline --ignore-scripts --no-fund --no-audit "$archive")
node verification/daemon-free.mjs "$candidate/live/node_modules/$name"
node verification/control-lease.mjs "$candidate/live/node_modules/.bin/lubyanka"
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
  # A run whose job no runner took has published nothing. The workflow is dispatched again: three dispatches at most.
  for attempt in 1 2 3; do
    run=$(gh api -H 'X-GitHub-Api-Version: 2026-03-10' \
      "repos/$repo/actions/workflows/release-publish.yml/dispatches" -f ref=main -f "inputs[supersede]=$supersede" --jq .workflow_run_id)
    [[ "$run" =~ ^[0-9]+$ ]]
    echo "https://github.com/$repo/actions/runs/$run"
    outcome=0
    bash verification/wait-npm-run.sh "$repo" "$run" "$head" || outcome=$?
    ((outcome == 75)) || break
  done
  ((outcome == 0))
  echo "RELEASED $name@$version sha512-$digest https://github.com/$repo/releases/download/v$version/$name-$version.tgz"
fi
